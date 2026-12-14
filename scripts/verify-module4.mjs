import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), 'm4-verify-'));
const dbFile = join(dataDir, 'data', 'attendance.db');

const server = spawn('node', ['dist-server/index.js'], {
  env: { ...process.env, DATA_DIR: dataDir, DB_FILE: dbFile, PORT: String(PORT), NODE_ENV: 'test', DISABLE_SCHEDULER: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let ready = false;
server.stdout.on('data', (d) => { if (d.toString().includes('listening')) ready = true; });
server.stderr.on('data', (d) => process.stderr.write(d));

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }
function request(method, path, cookie, body) {
  return new Promise((resolve) => {
    const url = new URL(path, BASE);
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(url, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let d = ''; res.on('data', (c) => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d, headers: res.headers }));
    });
    r.on('error', (e) => resolve({ status: 0, body: String(e) }));
    if (data) r.write(data);
    r.end();
  });
}
function extractCookie(res) { const sc = res.headers['set-cookie']; if (!sc) return null; const arr = Array.isArray(sc) ? sc : [sc]; const c = arr.find((x) => x.startsWith('sid=')); return c ? c.split(';')[0] : null; }

async function main() {
  for (let i = 0; i < 50; i++) { await wait(200); if (ready) break; }
  await wait(1000);

  let r = await request('POST', '/api/auth/login', null, { username: 'admin', password: 'Admin@12345' });
  const adminCookie = extractCookie(r);

  // fetch roles first
  const rolesRes = await request('GET', '/api/roles', adminCookie);
  let roles = [];
  try { roles = JSON.parse(rolesRes.body).rows || []; } catch {}
  const hodRole = roles.find((x) => x.name === 'Department HOD');
  const secRole = roles.find((x) => x.name === 'Security Head');
  const viewerRole = roles.find((x) => x.name === 'Payroll User');

  // create HOD user (department 1)
  await request('POST', '/api/users', adminCookie, { username: 'hoduser', fullName: 'HOD User', password: 'Hoduser@1234', roleId: hodRole?.id, scopeDepartments: [1] });
  // create Security Head user
  if (secRole?.id) await request('POST', '/api/users', adminCookie, { username: 'sechead2', fullName: 'Sec Head2', password: 'Sechead@1234', roleId: secRole.id });
  // create viewer user (no edit) for pending change
  if (viewerRole?.id) await request('POST', '/api/users', adminCookie, { username: 'vieweruser', fullName: 'Viewer User', password: 'Viewer@12345', roleId: viewerRole.id });

  // create an employee under department 2 (outside HOD dept) for HOD test
  r = await request('POST', '/api/employees', adminCookie, { empCode: 'HODEMP', name: 'HOD Emp', contractorId: 1, workLocation: 'Factory', skillCategory: 'Skilled', idDocumentType: 'Citizenship', idNumber: '999', dailyWageRate: 500, departmentId: 2 });
  let hodEmpId = null; try { hodEmpId = JSON.parse(r.body).id; } catch {}

  // create an employee for pending change test
  r = await request('POST', '/api/employees', adminCookie, { empCode: 'PENDING1', name: 'Pending Emp', contractorId: 1, workLocation: 'Factory', skillCategory: 'Skilled', idDocumentType: 'Citizenship', idNumber: '998', dailyWageRate: 500 });
  let pendingEmpId = null; try { pendingEmpId = JSON.parse(r.body).id; } catch {}

  // login HOD
  r = await request('POST', '/api/auth/login', null, { username: 'hoduser', password: 'Hoduser@1234' });
  const hodCookie = extractCookie(r);

  // login security head
  r = await request('POST', '/api/auth/login', null, { username: 'sechead2', password: 'Sechead@1234' });
  const secCookie = extractCookie(r);

  // login viewer
  r = await request('POST', '/api/auth/login', null, { username: 'vieweruser', password: 'Viewer@12345' });
  const viewerCookie = extractCookie(r);

  const lines = [];
  async function call(label, method, path, cookie, body) {
    const res = await request(method, path, cookie, body);
    lines.push(`${method} ${path} -> ${res.status}`);
  }

  // HOD outside department OT approve -> 403
  if (hodEmpId) await call('hod ot approve outside', 'POST', '/api/overtime/recon/approve', hodCookie, { items: [{ employeeId: hodEmpId, workDate: '2026-12-01' }], remarks: 'x' });

  // Security Head: device list 200, bill/claims 403
  await call('sec devices', 'GET', '/api/devices', secCookie);
  await call('sec claims', 'GET', '/api/contractor-claims?year=2026&month=12', secCookie);
  await call('sec contractor rules', 'GET', '/api/contractor-rules', secCookie);
  await call('sec employees', 'GET', '/api/employees', secCookie);

  // Pending change: viewer PUT -> 202, record unchanged
  if (pendingEmpId) {
    const before = await request('GET', `/api/employees/${pendingEmpId}`, adminCookie);
    let beforeName = '';
    try { beforeName = JSON.parse(before.body).employee.name; } catch {}
    await call('viewer put employee', 'PUT', `/api/employees/${pendingEmpId}`, viewerCookie, { name: 'Changed Name' });
    const after = await request('GET', `/api/employees/${pendingEmpId}`, adminCookie);
    let afterName = '';
    try { afterName = JSON.parse(after.body).employee.name; } catch {}
    lines.push(`pending: before=${beforeName} after=${afterName} (should be unchanged)`);
    // approve
    const list = await request('GET', '/api/employee-change-requests', adminCookie);
    let reqId = null;
    try { const arr = JSON.parse(list.body); const r2 = arr.find((x) => x.employee_id === pendingEmpId); reqId = r2?.id; } catch {}
    if (reqId) {
      await call('approve change', 'POST', `/api/employee-change-requests/${reqId}/approve`, adminCookie, { remarks: 'ok' });
      const after2 = await request('GET', `/api/employees/${pendingEmpId}`, adminCookie);
      let afterName2 = '';
      try { afterName2 = JSON.parse(after2.body).employee.name; } catch {}
      lines.push(`after approve: ${afterName2} (should be Changed Name)`);
    }
  }

  // First login forces change
  await request('POST', '/api/auth/login', null, { username: 'vieweruser', password: 'Viewer@12345' });
  // viewer must_change_password? check /me not needed; change password
  const loginRes = await request('POST', '/api/auth/login', null, { username: 'vieweruser', password: 'Viewer@12345' });
  const vCookie = extractCookie(loginRes);
  const cp = await request('POST', '/api/auth/change-password', vCookie, { currentPassword: 'Viewer@12345', newPassword: 'Viewer@99999' });
  lines.push(`change-password -> ${cp.status}`);

  for (const l of lines) console.log(l);

  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
}

main().catch((e) => { console.error(e); server.kill(); process.exit(1); });
