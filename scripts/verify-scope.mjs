import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const PORT = 3099;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), 'scope-verify-'));
const dbFile = join(dataDir, 'data', 'attendance.db');

const server = spawn('node', ['dist-server/index.js'], {
  env: { ...process.env, DATA_DIR: dataDir, DB_FILE: dbFile, PORT: String(PORT), NODE_ENV: 'test', DISABLE_SCHEDULER: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let ready = false;
server.stdout.on('data', (d) => { if (d.toString().includes('listening') || d.toString().includes('port')) ready = true; });
server.stderr.on('data', (d) => process.stderr.write(d));

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

function request(method, path, cookie, body) {
  return new Promise((resolve) => {
    const url = new URL(path, BASE);
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      },
    }, (res) => {
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => resolve({ status: res.statusCode, body: d, headers: res.headers }));
    });
    r.on('error', (e) => resolve({ status: 0, body: String(e) }));
    if (data) r.write(data);
    r.end();
  });
}

function extractCookie(res) {
  const sc = res.headers['set-cookie'];
  if (!sc) return null;
  const arr = Array.isArray(sc) ? sc : [sc];
  const c = arr.find((x) => x.startsWith('sid='));
  return c ? c.split(';')[0] : null;
}

async function main() {
  // wait for server
  for (let i = 0; i < 50; i++) { await wait(200); if (ready) break; }
  await wait(1000);

  // login admin
  let r = await request('POST', '/api/auth/login', null, { username: 'admin', password: 'Admin@12345' });
  const adminCookie = extractCookie(r);
  console.log('admin login', r.status);

  // create scoped user
  r = await request('POST', '/api/users', adminCookie, {
    username: 'scopeduser', fullName: 'Scoped User', password: 'Scoped@1234', roleId: 2,
    scopeContractors: [1], scopeLocations: ['Factory'], scopeDepartments: [],
  });
  console.log('create user', r.status);

  // create an employee under contractor 2 (other)
  r = await request('POST', '/api/employees', adminCookie, { empCode: 'OTHER1', name: 'Other Emp', contractorId: 2, workLocation: 'Factory', skillCategory: 'Skilled', idDocumentType: 'Citizenship', idNumber: '123', dailyWageRate: 500 });
  console.log('create other employee', r.status);
  let otherEmpId = null;
  try { otherEmpId = JSON.parse(r.body).id; } catch {}

  // create an employee under contractor 1 (own)
  r = await request('POST', '/api/employees', adminCookie, { empCode: 'OWN1', name: 'Own Emp', contractorId: 1, workLocation: 'Factory', skillCategory: 'Skilled', idDocumentType: 'Citizenship', idNumber: '124', dailyWageRate: 500 });
  let ownEmpId = null;
  try { ownEmpId = JSON.parse(r.body).id; } catch {}

  // login scoped user
  r = await request('POST', '/api/auth/login', null, { username: 'scopeduser', password: 'Scoped@1234' });
  const scopedCookie = extractCookie(r);
  console.log('scoped login', r.status);

  const lines = [];
  async function call(label, method, path, body) {
    const res = await request(method, path, scopedCookie, body);
    lines.push(`${method} ${path} -> ${res.status}`);
  }

  await call('emp list', 'GET', '/api/employees');
  if (ownEmpId) await call('emp own', 'GET', `/api/employees/${ownEmpId}`);
  if (otherEmpId) await call('emp other', 'GET', `/api/employees/${otherEmpId}`);
  if (otherEmpId) await call('emp save other', 'PUT', `/api/employees/${otherEmpId}`, { name: 'X' });
  await call('monthly', 'GET', '/api/attendance/month-grid?year=2026&month=12');
  await call('muster', 'GET', '/api/muster?year=2026&month=12');
  await call('lateearly', 'GET', '/api/late-early?from=2026-12-01&to=2026-12-31');
  await call('biometric', 'GET', '/api/biometric?from=2026-12-01&to=2026-12-31');
  await call('otlist', 'GET', '/api/ot-reconciliation/recon?from=2026-12-01&to=2026-12-31');
  if (otherEmpId) await call('otapprove', 'POST', '/api/ot-reconciliation/recon/approve', { items: [{ employeeId: otherEmpId, workDate: '2026-12-01' }], remarks: 'x' });
  await call('claims', 'GET', '/api/contractor-claims?year=2026&month=12');
  await call('report', 'GET', '/api/reports/daily_summary');
  await call('roster', 'POST', '/api/roster', { employeeId: otherEmpId, date: '2026-12-01', shiftId: 1, confirm: true });

  for (const l of lines) console.log(l);

  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
}

main().catch((e) => { console.error(e); server.kill(); process.exit(1); });
