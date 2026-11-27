#!/usr/bin/env node
/**
 * End-to-end check of the served preview: `npm run verify:preview`
 *
 * A listening port proves nothing. This script loads the running app the way the
 * preview panel does — fetches the built `index.html` and every asset it
 * references, signs in with a real account, then calls the API endpoints behind
 * the Employees, Biometric, Reconciliation, Import, Settings, Shifts and Muster
 * screens. It also confirms that every answer comes from the one central SQLite
 * database and that the seeded 15-minute late / 0-minute early-out grace policy
 * is in force.
 *
 * Usage:
 *   npm run verify:preview
 *   PREVIEW_BASE=http://127.0.0.1:3000 npm run verify:preview
 *   PREVIEW_HOST=my-preview.host npm run verify:preview   # send that Host header,
 *                                                        # exactly as the panel does
 *   PREVIEW_USER=hr PREVIEW_PASSWORD=Demo@12345 npm run verify:preview
 *
 * Exit code 0 means every check passed. Any failure prints the reason and exits 1.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = process.env.PORT || 3000;
const BASE = (process.env.PREVIEW_BASE || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
const HOST_HEADER = process.env.PREVIEW_HOST || '';
const USERNAME = process.env.PREVIEW_USER || 'hr';
const PASSWORD = process.env.PREVIEW_PASSWORD || 'Demo@12345';

// Same rule as server/src/config.ts, so the database check looks where the server writes.
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.platform === 'win32'
    ? path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'AttendanceSystem')
    : path.join(os.homedir(), '.local', 'share', 'attendance-system');

const results = [];
let cookie = '';

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

async function check(name, fn) {
  try {
    const detail = await fn();
    record(name, true, detail);
  } catch (err) {
    record(name, false, err?.message ?? String(err));
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function call(method, urlPath, body, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (HOST_HEADER) headers.Host = HOST_HEADER;
  if (cookie) headers.Cookie = cookie;
  let payload = body;
  if (body && typeof body !== 'string') {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(BASE + urlPath, { method, headers, body: payload, redirect: 'manual' });
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const pair = raw.split(';')[0];
    if (pair.startsWith('sid=')) cookie = pair;
  }
  const type = response.headers.get('content-type') || '';
  let data;
  if (type.includes('json')) data = await response.json().catch(() => null);
  else data = await response.text();
  return { status: response.status, data, type, headers: response.headers, bytes: Number(response.headers.get('content-length') || 0) };
}

function isoDay(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
}

function assetPaths(html) {
  const found = new Set();
  for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) found.add(match[1]);
  return [...found];
}

async function main() {
  console.log(`\n=== PREVIEW END-TO-END CHECK (${BASE}${HOST_HEADER ? `, Host: ${HOST_HEADER}` : ''}) ===\n`);

  // ------------------------------------------------------------ the served client
  let html = '';
  let assets = [];
  await check('Preview index.html is served with the app shell', async () => {
    const res = await call('GET', '/');
    assert(res.status === 200, `status ${res.status}`);
    assert(res.type.includes('text/html'), `content-type ${res.type}`);
    assert(String(res.data).includes('<div id="root">'), 'React mount point missing from the HTML');
    html = String(res.data);
    assets = assetPaths(html);
    assert(assets.length >= 2, `expected JS and CSS assets in the HTML, found ${assets.length}`);
    return `${res.data.length} bytes, ${assets.length} assets referenced`;
  });

  await check('Every referenced asset loads with the right content type', async () => {
    const loaded = [];
    for (const assetPath of assets) {
      const res = await call('GET', assetPath);
      assert(res.status === 200, `${assetPath} -> ${res.status}`);
      const type = res.type.split(';')[0];
      assert(assetPath.endsWith('.js') === type.includes('javascript'), `${assetPath} typed ${type}`);
      assert(assetPath.endsWith('.css') === type.includes('text/css'), `${assetPath} typed ${type}`);
      const size = Buffer.byteLength(String(res.data));
      assert(size > 1000, `${assetPath} is only ${size} bytes`);
      loaded.push(`${path.basename(assetPath)} ${size}b`);
    }
    return loaded.join(', ');
  });

  await check('A deep SPA route is served the same app shell', async () => {
    const res = await call('GET', '/employees');
    assert(res.status === 200, `status ${res.status}`);
    assert(String(res.data).includes('<div id="root">'), 'SPA shell not returned');
    return '/employees -> 200 text/html';
  });

  // ------------------------------------------------------------ sign-in
  await check(`Sign-in works with the documented account (${USERNAME})`, async () => {
    const res = await call('POST', '/api/auth/login', { username: USERNAME, password: PASSWORD });
    assert(res.status === 200, `status ${res.status}: ${JSON.stringify(res.data)}`);
    assert(cookie.startsWith('sid='), 'no session cookie was set');
    assert(res.data?.user?.username === USERNAME, `unexpected user ${JSON.stringify(res.data?.user)}`);
    const me = await call('GET', '/api/auth/me');
    assert(me.status === 200 && me.data?.user?.username === USERNAME, `/api/auth/me -> ${me.status}`);
    return `session cookie set, role=${res.data.user.roleName ?? res.data.user.role ?? 'n/a'}`;
  });

  // ------------------------------------------------------------ the screens' data
  const today = isoDay(0);
  let punchesTotal = 0;
  await check('Dashboard cards load', async () => {
    const res = await call('GET', `/api/dashboard?date=${today}`);
    assert(res.status === 200, `status ${res.status}: ${JSON.stringify(res.data)}`);
    assert(Number(res.data?.cards?.activeEmployees) > 0, 'no active employees in the dashboard');
    punchesTotal = Number(res.data?.cards?.totalBiometricRecords || 0);
    return `${res.data.cards.activeEmployees} employees, ${punchesTotal} biometric records, ${res.data.devices?.length ?? 0} devices`;
  });

  await check('Employees list and filter options load', async () => {
    const list = await call('GET', '/api/employees?page=1&pageSize=10');
    assert(list.status === 200 && Array.isArray(list.data?.rows) && list.data.rows.length > 0, `list -> ${list.status}`);
    const options = await call('GET', '/api/employees/options');
    assert(options.status === 200, `options -> ${options.status}`);
    assert(Array.isArray(options.data?.departments) && options.data.departments.length > 0, 'no departments returned');
    return `${list.data.total} employees, ${options.data.departments.length} departments`;
  });

  await check('Raw punches load from the central database', async () => {
    const res = await call('GET', `/api/biometric?from=${isoDay(-7)}&to=${today}&page=1&pageSize=20`);
    assert(res.status === 200 && Array.isArray(res.data?.rows), `status ${res.status}`);
    assert(res.data.rows.length > 0, 'no punches returned for the last 7 days');
    assert(Number(res.data.total) > 0, 'punch total is zero');
    return `${res.data.total} punches in the last 7 days`;
  });

  await check('Daily reconciliation has processed rows', async () => {
    let last = 'no rows';
    for (let offset = 0; offset >= -7; offset -= 1) {
      const day = isoDay(offset);
      const res = await call('GET', `/api/attendance/recon?date=${day}&pageSize=5`);
      assert(res.status === 200, `status ${res.status} for ${day}`);
      if (Array.isArray(res.data?.rows) && res.data.rows.length > 0) return `${day}: ${res.data.total} rows`;
      last = `${day}: 0 rows`;
    }
    throw new Error(`reconciliation empty for the last 8 days (${last})`);
  });

  await check('Import templates are available', async () => {
    const res = await call('GET', '/api/import/templates');
    assert(res.status === 200 && Array.isArray(res.data?.rows), `status ${res.status}`);
    assert(res.data.rows.length >= 3, `expected the 3 built-in templates, found ${res.data.rows.length}`);
    return `${res.data.rows.length} templates: ${res.data.rows.map((t) => t.name).join(', ')}`;
  });

  await check('Import history loads', async () => {
    const res = await call('GET', '/api/import/batches?pageSize=5');
    assert(res.status === 200 && Array.isArray(res.data?.rows), `status ${res.status}`);
    return `${res.data.total ?? res.data.rows.length} import batches`;
  });

  await check('Policy settings expose 15-minute late-in / 0-minute early-out grace', async () => {
    const res = await call('GET', '/api/settings');
    assert(res.status === 200, `status ${res.status}: ${JSON.stringify(res.data)}`);
    const settings = res.data.settings ?? {};
    assert(String(settings.default_grace_late) === '15', `late grace is ${settings.default_grace_late}, expected 15`);
    assert(String(settings.default_grace_early) === '0', `early-out grace is ${settings.default_grace_early}, expected 0`);
    return `late=${settings.default_grace_late} min, early=${settings.default_grace_early} min (editable in System Configuration)`;
  });

  await check('Shifts load with their grace values', async () => {
    const res = await call('GET', '/api/shifts');
    assert(res.status === 200 && Array.isArray(res.data?.rows) && res.data.rows.length > 0, `status ${res.status}`);
    const day = res.data.rows.find((s) => s.code === 'DAY') ?? res.data.rows[0];
    return `${res.data.rows.length} shifts; ${day.code} late=${day.grace_late_min} early=${day.grace_early_min}`;
  });

  await check('Muster roll grid loads for the current month', async () => {
    const now = new Date();
    const res = await call('GET', `/api/muster?year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`);
    assert(res.status === 200 && Array.isArray(res.data?.rows) && res.data.rows.length > 0, `status ${res.status}`);
    return `${res.data.rows.length} employees x ${res.data.days} days`;
  });

  // ------------------------------------------------------------ one single database
  await check('Everything above comes from the one central SQLite database', async () => {
    const res = await call('GET', '/api/system/info');
    assert(res.status === 200, `status ${res.status}: ${JSON.stringify(res.data)}`);
    const reported = String(res.data.databaseFile || '');
    assert(reported.endsWith('attendance.db'), `server reports ${reported || 'no database file'}`);
    assert(String(res.data.dataDirectory) === DATA_DIR, `server data directory ${res.data.dataDirectory}, expected ${DATA_DIR}`);

    const counts = new Map((res.data.tableCounts ?? []).map((row) => [row.table, Number(row.rows)]));
    const punches = counts.get('raw_punches') ?? 0;
    assert(punches > 0, 'raw_punches is empty');
    if (punchesTotal) assert(punches >= punchesTotal, `raw_punches ${punches} is below the dashboard count ${punchesTotal}`);

    const dbDir = path.dirname(reported);
    assert(fs.existsSync(dbDir), `database folder ${dbDir} does not exist`);
    const databases = fs.readdirSync(dbDir).filter((name) => name.endsWith('.db'));
    assert(databases.length === 1, `found ${databases.length} databases in ${dbDir}: ${databases.join(', ')}`);
    const employees = counts.get('employees') ?? 0;
    const templates = counts.get('import_templates') ?? 0;
    assert(employees > 0 && templates >= 3, `unexpected row counts (employees ${employees}, templates ${templates})`);
    return `${databases[0]}, ${punches} raw punches, ${employees} employees, ${templates} templates`;
  });

  const failures = results.filter((r) => !r.ok);
  console.log(`\n=== ${results.length - failures.length}/${results.length} checks passed ===`);
  if (failures.length) {
    console.log('\nFAILURES:');
    for (const failure of failures) console.log(` - ${failure.name}: ${failure.detail}`);
    console.log('\nIf the server is not running, start it with: npm run up');
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
