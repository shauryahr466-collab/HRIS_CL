#!/usr/bin/env node
/**
 * Proves HR's own Excel layouts round-trip on the current code, end to end.
 *
 *   npm run verify:excel
 *
 * It builds its own throw-away `DATA_DIR`/database under the OS temp folder and
 * starts the built server on it, then signs in with that fresh database's seeded
 * `admin` account — never a demo login, never the plant's database. The live
 * database is only read to record its counts and integrity_check before and after.
 *
 * What it shows, through the real HTTP API and the stored mapping templates:
 *   1. the Bio layout (Department | Name | No. | Date/Time) and the analysis
 *      tbl_Master layout are imported using the templates stored in the database;
 *   2. re-uploading the identical workbook is detected as a duplicate file and
 *      inserts nothing instead of duplicating rows;
 *   3. "download original file" returns the stored upload byte for byte, so HR's
 *      format is unchanged;
 *   4. the byte-identity check bites: after replacing the stored upload with a
 *      re-rendered workbook, the same download no longer matches;
 *   5. the app's own raw-punch export (title/meta block above the table) is
 *      re-imported with 0 inserted and every row reported as skipped;
 *   6. a shift saved without a grace value follows the Settings policy: at the
 *      15-minute default the same 09:10 punch is not late, and at 0 minutes it
 *      is 10 minutes late.
 *
 * Needs the built backend (`npm run build`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {
  assertUnderTemp,
  describeLive,
  freshDataDir,
  liveSnapshot,
  liveUnchanged,
  root,
} from './verify-isolated.mjs';
import { freePort, startThrowawayServer, stopServer } from './throwaway-server.mjs';

const SERVER_ENTRY = path.join(root, 'dist-server', 'index.js');
const ADMIN_USER = 'admin';
// The fresh throw-away database is seeded with this password, so the check never
// depends on an account that exists in the plant's database.
const ADMIN_PASSWORD = 'Proof@12345';

const results = [];
let base = '';
let cookie = '';

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function check(name, fn) {
  try {
    record(name, true, await fn());
  } catch (err) {
    record(name, false, err?.message ?? String(err));
  }
}

async function api(method, apiPath, body, isForm = false) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body && !isForm) headers['content-type'] = 'application/json';
  const res = await fetch(base + '/api' + apiPath, {
    method,
    headers,
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw new Error(`${method} ${apiPath} -> ${res.status}: ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data)}`);
  return data;
}

async function workbookBuffer(sheetName, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function upload(fileName, kind, buffer) {
  const fd = new FormData();
  fd.append('file', new Blob([buffer]), fileName);
  fd.append('kind', kind);
  return api('POST', '/import/preview', fd, true);
}

// Commit either through a stored template or with the preview's own mapping.
function commit(preview, { template, mapping, fileName, policy = 'update' }) {
  return api('POST', '/import/commit', {
    fileHash: preview.fileHash,
    kind: template?.kind ?? 'punches',
    mapping: mapping ?? JSON.parse(template.mapping_json),
    templateId: template?.id,
    policy,
    fileName,
  });
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function getFile(apiPath) {
  const res = await fetch(`${base}/api${apiPath}`, { headers: { cookie }, signal: AbortSignal.timeout(30000) });
  const bytes = Buffer.from(await res.arrayBuffer());
  assert(res.ok, `GET ${apiPath} -> ${res.status}`);
  return { bytes, disposition: res.headers.get('content-disposition') || '' };
}

async function pushPunch(line) {
  const res = await fetch(`${base}/iclock/cdata?SN=GRACE-PROOF&table=ATTLOG`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: line,
    signal: AbortSignal.timeout(15000),
  });
  assert(res.ok, `punch push -> ${res.status} ${await res.text()}`);
}

async function main() {
  assert(fs.existsSync(SERVER_ENTRY), `backend build missing at ${path.relative(root, SERVER_ENTRY)}. Run "npm run build" first.`);

  const liveBefore = liveSnapshot();
  console.log(`\n=== HR-EXCEL ROUND-TRIP CHECK ===`);
  console.log(`Live database before: ${describeLive(liveBefore)}\n`);

  const scratch = freshDataDir('attendance-excel-roundtrip');
  assertUnderTemp(scratch.dir);
  console.log(`Throw-away data folder: ${scratch.dir}\n`);

  let server = null;
  let killOnExit = null;
  try {
    const port = await freePort();
    const started = await startThrowawayServer({
      entry: SERVER_ENTRY,
      dataDir: scratch.dir,
      port,
      logFile: scratch.logFile,
      extraEnv: { INITIAL_ADMIN_PASSWORD: ADMIN_PASSWORD },
    });
    server = started.child;
    killOnExit = started.killOnExit;
    base = `http://127.0.0.1:${port}`;

    await check('Sign in to the throw-away database as its seeded admin', async () => {
      const login = await api('POST', '/auth/login', { username: ADMIN_USER, password: ADMIN_PASSWORD });
      assert(login?.user?.username === ADMIN_USER, `signed in as ${JSON.stringify(login?.user?.username)}`);
      assert(cookie.startsWith('sid='), 'no session cookie was set');
      return `${ADMIN_USER} on the isolated database (no demo account used)`;
    });

    let bioTemplate;
    let masterTemplate;
    await check('The stored mapping templates are read from the central database', async () => {
      const { rows } = await api('GET', '/import/templates');
      assert(Array.isArray(rows) && rows.length >= 3, `expected the 3 built-in templates, found ${rows?.length ?? 0}`);
      bioTemplate = rows.find((t) => t.name.startsWith('Bio export'));
      masterTemplate = rows.find((t) => t.name.startsWith('Analysis workbook - tbl_Master'));
      assert(bioTemplate, 'the Bio export template is missing');
      assert(masterTemplate, 'the tbl_Master template is missing');
      return `#${bioTemplate.id} ${bioTemplate.name}; #${masterTemplate.id} ${masterTemplate.name}`;
    });

    // ------------------------------------------------------------ tbl_Master
    const masterFileName = 'analysis-tbl_Master.xlsx';
    const masterBuffer = await workbookBuffer('tbl_Master', [
      ['Emp ID', 'Name', 'Department', 'Shift', 'Biometric ID'],
      ['TPL-EMP-01', 'Template Verified Employee', 'Production', 'DAY', '9501'],
    ]);
    let masterBatchId = 0;

    await check('The analysis tbl_Master workbook imports through its stored template', async () => {
      const preview = await upload(masterFileName, 'employees', masterBuffer);
      assert(preview.ready === 1 && preview.rejected === 0, `preview read ready=${preview.ready} rejected=${preview.rejected}`);
      // The stored template maps only the layout's columns; auto-mapping also lists
      // the fields this layout does not carry (as null). The columns it does map
      // must be exactly the template's.
      const storedMapping = JSON.parse(masterTemplate.mapping_json);
      for (const [field, column] of Object.entries(storedMapping)) {
        assert(preview.mapping[field] === column, `the template maps ${field} to column ${column}, the server found ${preview.mapping[field]}`);
      }
      const result = await commit(preview, { template: masterTemplate, fileName: masterFileName });
      masterBatchId = result.batchId;
      assert(result.inserted === 1 && result.rejected === 0, `commit inserted=${result.inserted} rejected=${result.rejected}`);
      const employees = await api('GET', '/employees?pageSize=10&search=TPL-EMP-01');
      const found = (employees.rows || []).find((e) => e.emp_code === 'TPL-EMP-01');
      assert(found, 'the imported employee is not in the employee master');
      assert(String(found.biometric_id) === '9501', `biometric id stored as ${found.biometric_id}`);
      return `batch #${masterBatchId}: 1 employee inserted (TPL-EMP-01, biometric 9501)`;
    });

    await check('Re-uploading the identical tbl_Master file duplicates nothing', async () => {
      const preview = await upload(masterFileName, 'employees', masterBuffer);
      assert(preview.duplicateFile === true, 'the identical file was not detected as a duplicate');
      assert(preview.previousImport?.id === masterBatchId, `previous import reported as #${preview.previousImport?.id}`);
      const result = await commit(preview, { template: masterTemplate, fileName: masterFileName, policy: 'skip_existing' });
      assert(result.inserted === 0 && result.updated === 0, `the repeat import inserted ${result.inserted} / updated ${result.updated}`);
      return `duplicate of batch #${masterBatchId} detected; 0 inserted, 0 updated`;
    });

    // ------------------------------------------------------------ Bio layout
    const bioFileName = 'bio-export-2026-12-01.xlsx';
    const bioBuffer = await workbookBuffer('Bio', [
      ['Department', 'Name', 'No.', 'Date/Time'],
      ['Production', 'Template Verified Employee', '9501', '12/01/2026 08:03:12 AM'],
      ['Production', 'Template Verified Employee', '9501', '12/01/2026 05:04:55 PM'],
    ]);
    const bioSha = sha256(bioBuffer);
    let bioBatchId = 0;

    await check('The Bio layout workbook imports through its stored template', async () => {
      const preview = await upload(bioFileName, 'punches', bioBuffer);
      assert(preview.ready === 2 && preview.rejected === 0, `preview read ready=${preview.ready} rejected=${preview.rejected}`);
      const storedMapping = JSON.parse(bioTemplate.mapping_json);
      for (const [field, column] of Object.entries(storedMapping)) {
        assert(preview.mapping[field] === column, `the template maps ${field} to column ${column}, the server found ${preview.mapping[field]}`);
      }
      const result = await commit(preview, { template: bioTemplate, fileName: bioFileName });
      bioBatchId = result.batchId;
      assert(result.inserted === 2 && result.rejected === 0, `commit inserted=${result.inserted} rejected=${result.rejected}`);
      return `batch #${bioBatchId}: 2 punches inserted from Department | Name | No. | Date/Time`;
    });

    await check('Re-uploading the identical Bio workbook adds no punches', async () => {
      const preview = await upload(bioFileName, 'punches', bioBuffer);
      assert(preview.duplicateFile === true, 'the identical Bio file was not detected as a duplicate');
      assert(preview.previousImport?.id === bioBatchId, `previous import reported as #${preview.previousImport?.id}`);
      const result = await commit(preview, { template: bioTemplate, fileName: bioFileName });
      assert(result.inserted === 0, `the repeat import inserted ${result.inserted} punch(es)`);
      assert(result.skipped === 2, `the repeat import skipped ${result.skipped} row(s), expected 2`);
      return `duplicate of batch #${bioBatchId} detected; 0 inserted, 2 skipped`;
    });

    // ------------------------------------------- the app's own export, re-imported
    await check("The app's own raw-punch export re-imports without adding a punch", async () => {
      const exported = await getFile('/export/raw-punches?from=2026-12-01&to=2026-12-01');
      const fileName = 'raw-punches-roundtrip.xlsx';
      const preview = await upload(fileName, 'punches', exported.bytes);
      assert(
        Array.isArray(preview.headers) && preview.headers.includes('Punch Date & Time (AD)'),
        `the header row was not found below the export's title block: ${JSON.stringify(preview.headers)}`,
      );
      assert(preview.totalRows === 2 && preview.ready === 2, `preview read ${preview.totalRows} data row(s), ${preview.ready} ready`);
      const result = await commit(preview, { mapping: preview.mapping, fileName, policy: 'skip_existing' });
      assert(result.inserted === 0 && result.skipped === 2, `re-import inserted=${result.inserted} skipped=${result.skipped}, expected 0 inserted / 2 skipped`);
      return `${exported.bytes.length}-byte export parsed under its title block; 0 inserted, 2 skipped`;
    });

    // --------------------------------------- grace policy (Settings -> calculation)
    await check('A shift with no grace follows the Settings default, and changing it changes late minutes', async () => {
      const initial = await api('GET', '/settings');
      assert(String(initial.settings.default_grace_late) === '15', `default_grace_late is ${initial.settings.default_grace_late}, expected 15`);

      const shift = await api('POST', '/shifts', {
        code: 'GINH',
        name: 'Grace inherit check',
        startTime: '09:00',
        endTime: '17:00',
        graceLate: null,
        graceEarly: null,
      });
      const shifts = await api('GET', '/shifts');
      const saved = (shifts.rows || []).find((s) => s.id === shift.id);
      assert(saved, 'the new shift is missing from the shift master');
      assert(saved.grace_late_min === null && saved.grace_early_min === null, `stored grace is ${saved.grace_late_min}/${saved.grace_early_min}, expected null (inherit)`);

      const device = await api('POST', '/devices', {
        name: 'Grace proof device',
        serialNumber: 'GRACE-PROOF',
        protocol: 'push',
        isEnabled: false,
      });
      const contractor = await api('POST', '/contractors', { code: 'GRACE', name: 'Grace Policy Contractor', isActive: true });
      const employee = await api('POST', '/employees', {
        empCode: 'GRACE-01',
        name: 'Grace Policy Verification',
        biometricId: '9502',
        biometricDeviceId: device.id,
        contractorId: contractor.id,
        workLocation: 'Factory',
        skillCategory: 'Unskilled',
        idDocumentType: 'Citizenship',
        idNumber: '12345',
        shiftId: shift.id,
      });
      await pushPunch('9502\t2026-12-01 09:10:00\t0\t1');

      const lateFor = async () => {
        const res = await api('GET', `/analysis/late-early?from=2026-12-01&to=2026-12-01&employeeId=${employee.id}`);
        return res.rows || [];
      };
      const reprocess = () => api('POST', '/processing/run', { from: '2026-12-01', to: '2026-12-01', employeeIds: [employee.id] });

      await reprocess();
      const atDefault = await lateFor();
      assert(atDefault.length === 0, `a 09:10 punch was already late under the 15-minute default: ${JSON.stringify(atDefault[0])}`);

      await api('PUT', '/settings', { settings: { default_grace_late: 0 } });
      await reprocess();
      const atZero = await lateFor();
      assert(atZero.length === 1, `with a 0-minute policy the punch was not reported late (${atZero.length} row(s))`);
      const minutes = Number(atZero[0].late_minutes);
      assert(minutes === 10, `late minutes at a 0-minute policy are ${minutes}, expected 10`);
      return 'shift saved with null grace inherited the 15-minute default (not late); at policy 0 the same punch is 10 minutes late';
    });

    // ------------------------------------------------------------ download
    let storedPath = '';
    await check('"Download original file" returns the stored upload byte for byte', async () => {
      const detail = await api('GET', `/import/batches/${bioBatchId}`);
      storedPath = detail.batch?.stored_path || '';
      assert(storedPath && fs.existsSync(storedPath), `the batch's stored file is missing (${storedPath || 'no path'})`);
      const download = await getFile(`/import/batches/${bioBatchId}/file`);
      assert(download.disposition.toLowerCase().includes('attachment'), `content-disposition is ${download.disposition}`);
      assert(download.disposition.includes(bioFileName), `content-disposition does not name ${bioFileName}: ${download.disposition}`);
      assert(sha256(download.bytes) === bioSha, `downloaded bytes differ from the upload (sha ${sha256(download.bytes)} vs ${bioSha})`);
      assert(sha256(fs.readFileSync(storedPath)) === bioSha, 'the stored upload itself is not the uploaded file');

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(download.bytes);
      const ws = wb.worksheets[0];
      assert(ws.name === 'Bio', `downloaded workbook sheet is "${ws.name}", expected "Bio"`);
      const headers = ws.getRow(1).values.slice(1).map(String);
      assert(
        JSON.stringify(headers) === JSON.stringify(['Department', 'Name', 'No.', 'Date/Time']),
        `downloaded headers are ${JSON.stringify(headers)}`,
      );
      const firstCell = ws.getRow(2).getCell(4).value;
      assert(String(firstCell) === '12/01/2026 08:03:12 AM', `the first Date/Time cell is ${JSON.stringify(firstCell)}`);
      return `${download.bytes.length} bytes, sha256 ${bioSha.slice(0, 16)}…, sheet "Bio" with HR's headers and date format`;
    });

    await check('The byte-identity check fails when the stored upload is replaced (negative control)', async () => {
      assert(storedPath, 'no stored path was available for the control');
      const original = fs.readFileSync(storedPath);
      const reRendered = await workbookBuffer('Bio', [
        ['Department', 'Name', 'No.', 'Date/Time', 'Re-rendered by the app'],
        ['Production', 'Template Verified Employee', '9501', '12/01/2026 08:03:12 AM', 'x'],
      ]);
      try {
        fs.writeFileSync(storedPath, reRendered);
        const tampered = await getFile(`/import/batches/${bioBatchId}/file`);
        assert(
          sha256(tampered.bytes) !== bioSha,
          'the download still matched the original upload even though the stored file had been replaced, so the byte check proves nothing',
        );
        const tamperedSha = sha256(tampered.bytes);
        fs.writeFileSync(storedPath, original);
        const restored = await getFile(`/import/batches/${bioBatchId}/file`);
        assert(sha256(restored.bytes) === bioSha, 'the original upload was not restored byte for byte');
        return `replaced file downloaded as ${tamperedSha.slice(0, 16)}… (mismatch detected); original restored and matching again`;
      } finally {
        if (sha256(fs.readFileSync(storedPath)) !== bioSha) fs.writeFileSync(storedPath, original);
      }
    });
  } finally {
    if (server) await stopServer(server, killOnExit);
    server = null;
    const liveAfter = liveSnapshot();
    const unchanged = liveUnchanged(liveBefore, liveAfter);
    record('Live plant database untouched', unchanged.ok, unchanged.detail);
    try {
      scratch.remove();
    } catch (err) {
      console.log(`\nNote: could not delete ${scratch.dir}: ${err.message}`);
    }
  }

  const failures = results.filter((r) => !r.ok);
  console.log(`\n=== ${results.length - failures.length}/${results.length} checks passed ===`);
  if (failures.length) {
    console.log('\nFAILURES:');
    for (const failure of failures) console.log(` - ${failure.name}: ${failure.detail}`);
  }
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error(`\nEXCEL ROUND-TRIP CHECK FAILED: ${err?.message ?? err}`);
  process.exit(1);
});
