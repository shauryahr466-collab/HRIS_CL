/**
 * End-to-end walkthrough of the running attendance system over HTTP.
 * Exercises the same API calls each UI page makes, drives approval/import/
 * backup flows, and prints a per-flow PASS/FAIL summary.
 */
import ExcelJS from 'exceljs';

const BASE = process.env.BASE || 'http://127.0.0.1:3000/api';
const results = [];
let cookie = '';

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function req(method, path, body, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  let payload = body;
  if (body && !(body instanceof FormData) && typeof body !== 'string') {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + path, { method, headers, body: payload, redirect: 'manual' });
  const set = res.headers.getSetCookie?.() ?? [];
  for (const c of set) {
    const sid = c.split(';')[0];
    if (sid.startsWith('sid=')) cookie = sid;
  }
  const type = res.headers.get('content-type') || '';
  let data;
  if (opts.binary) data = Buffer.from(await res.arrayBuffer());
  else if (type.includes('json')) data = await res.json().catch(() => null);
  else data = await res.text();
  return { status: res.status, data, type, headers: res.headers };
}

async function check(name, fn) {
  try {
    const detail = await fn();
    record(name, true, detail);
  } catch (err) {
    record(name, false, err?.message ?? String(err));
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function login(username, password) {
  cookie = '';
  const res = await req('POST', '/auth/login', { username, password });
  assert(res.status === 200, `login ${username} returned ${res.status}: ${JSON.stringify(res.data)}`);
  return res.data;
}

const today = new Date().toISOString().slice(0, 10);

async function main() {
  console.log(`\n=== ATTENDANCE SYSTEM LIVE WALKTHROUGH (${BASE}) ===\n`);

  // ---------------------------------------------------------------- auth
  let adminLogin;
  await check('Login: admin with forced password change', async () => {
    adminLogin = await login('admin', 'Admin@12345');
    assert(adminLogin.user?.mustChangePassword === true, 'mustChangePassword is not true');
    return `user=${adminLogin.user.username}, role=${adminLogin.user.roleName}`;
  });

  await check('Forced password change rejects wrong current password', async () => {
    const res = await req('POST', '/auth/change-password', { currentPassword: 'wrong-pass', newPassword: 'Admin@12345x' });
    assert(res.status === 400 || res.status === 401, `expected rejection, got ${res.status}`);
    return `status ${res.status}`;
  });

  await check('Forced password change accepts strong password, then reset back', async () => {
    const res = await req('POST', '/auth/change-password', { currentPassword: 'Admin@12345', newPassword: 'Admin@12345x' });
    assert(res.status === 200, `change failed ${res.status}: ${JSON.stringify(res.data)}`);
    await login('admin', 'Admin@12345x');
    const me = await req('GET', '/auth/me');
    assert(me.data?.user?.mustChangePassword === false, 'flag not cleared after change');
    const reset = await req('POST', `/users/${me.data.user.id}/reset-password`, { newPassword: 'Admin@12345' });
    assert(reset.status === 200, `reset back failed ${reset.status}: ${JSON.stringify(reset.data)}`);
    const again = await login('admin', 'Admin@12345');
    assert(again.user?.mustChangePassword === true, 'reset did not force a new password');
    return 'changed, verified, reset to documented credential';
  });

  // ---------------------------------------------------------------- dashboard
  let deviceList = [];
  await check('Dashboard', async () => {
    const res = await req('GET', `/dashboard?date=${today}`);
    assert(res.status === 200, `status ${res.status}`);
    assert(res.data.cards && Number(res.data.cards.activeEmployees) > 0, 'no active employees');
    assert(Array.isArray(res.data.devices), 'devices missing');
    return `employees=${res.data.cards.activeEmployees}, punches=${res.data.cards.totalBiometricRecords}, devices=${res.data.devices.length}`;
  });

  // ---------------------------------------------------------------- employees
  let employeeId;
  await check('Employees list + detail + options', async () => {
    const list = await req('GET', '/employees?page=1&pageSize=10');
    assert(list.status === 200 && list.data.rows.length > 0, 'no employees');
    employeeId = list.data.rows[0].id;
    const detail = await req('GET', `/employees/${employeeId}`);
    assert(detail.status === 200 && detail.data.employee, 'employee detail missing');
    const opts = await req('GET', '/employees/options');
    assert(opts.status === 200 && opts.data.departments.length > 0, 'options missing');
    return `${list.data.total} employees, detail=${detail.data.employee.emp_code}`;
  });

  // ---------------------------------------------------------------- devices
  await check('Devices page: three real ZKTeco terminals disabled, no fake connection', async () => {
    const res = await req('GET', '/devices');
    assert(res.status === 200, `status ${res.status}`);
    deviceList = res.data.rows ?? res.data.devices ?? [];
    const real = deviceList.filter((d) => /^BRC|^MFP/.test(d.serial_number));
    assert(real.length === 3, `expected 3 real terminals, found ${real.length}`);
    for (const d of real) {
      assert(d.is_enabled === 0 || d.is_enabled === false, `${d.name} is enabled`);
      assert(d.connection_status !== 'connected', `${d.name} falsely reports connected`);
    }
    return real.map((d) => `${d.name}/${d.ip}/disabled`).join(', ');
  });

  // ---------------------------------------------------------------- punches
  let samplePunch;
  await check('Biometric raw punches + unmatched users', async () => {
    const to = today;
    const from = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const res = await req('GET', `/biometric?from=${from}&to=${to}&page=1&pageSize=20`);
    assert(res.status === 200 && res.data.rows.length > 0, `no punches (status ${res.status})`);
    samplePunch = res.data.rows[0];
    const un = await req('GET', '/biometric/unmatched');
    assert(un.status === 200, `unmatched status ${un.status}`);
    return `${res.data.total} punches in window; sample ${samplePunch.device_user_id} @ ${samplePunch.punch_time}`;
  });

  // ---------------------------------------------------------------- attendance
  await check('Attendance codes, reconciliation and muster', async () => {
    const codes = await req('GET', '/attendance/codes');
    assert(codes.status === 200 && codes.data.rows.some((c) => c.code === 'P'), 'codes missing');
    const recon = await req('GET', '/attendance/recon?date=2026-11-20&pageSize=5');
    assert(recon.status === 200 && recon.data.rows.length > 0, 'no reconciliation rows');
    const muster = await req('GET', '/muster?year=2026&month=11');
    assert(muster.status === 200 && muster.data.rows.length > 0, 'no muster rows');
    const dayKeys = Object.keys(muster.data.rows[0].days);
    assert(muster.data.from === '2026-11-01' && muster.data.to === '2026-11-30', `range ${muster.data.from}..${muster.data.to}`);
    assert(muster.data.days === 30, `day count ${muster.data.days}`);
    assert(dayKeys.length > 0 && dayKeys.every((k) => k.startsWith('2026-11-')), 'muster day keys wrong');
    return `${recon.data.total} recon rows on 2026-11-20; ${muster.data.rows.length} employees, ${dayKeys.length} processed days of 30`;
  });

  // ---------------------------------------------------------------- approvals
  await check('Daily approval through all stages, finalize, lock, reopen with reason', async () => {
    const list = await req('GET', '/attendance/recon?date=2026-11-21&pageSize=50');
    assert(list.status === 200, `recon ${list.status}`);
    const row = list.data.rows.find((r) => r.stage === 'draft') || list.data.rows[0];
    assert(row, 'no record to approve');
    const target = { ids: [row.employee_id], from: row.work_date, to: row.work_date };
    for (const stage of ['supervisor', 'hod', 'hr', 'finalize']) {
      const res = await req('POST', '/attendance/recon/approve', { target: stage, ...target });
      assert(res.status === 200, `${stage} failed ${res.status}: ${JSON.stringify(res.data)}`);
    }
    const detail = await req('GET', `/attendance/recon/${row.employee_id}/${row.work_date}`);
    assert(detail.data.row?.stage === 'finalized' && detail.data.row?.is_locked === 1, 'not finalized/locked');
    const reopen = await req('POST', '/attendance/recon/reopen', {
      employeeId: row.employee_id, workDate: row.work_date, reason: 'UI verification: device clock correction',
    });
    assert(reopen.status === 200, `reopen ${reopen.status}: ${JSON.stringify(reopen.data)}`);
    const after = await req('GET', `/attendance/recon/${row.employee_id}/${row.work_date}`);
    assert(after.data.row?.is_locked === 0, 'still locked after reopen');
    return `${row.emp_code ?? row.employee_id} ${row.work_date}: finalized, locked, reopened`;
  });

  // ---------------------------------------------------------------- leaves
  await check('Leaves: create + approve', async () => {
    const all = await req('GET', '/employees?pageSize=100');
    const emp = all.data.rows[Date.now() % all.data.rows.length];
    const types = await req('GET', '/leave-types');
    assert(types.status === 200 && types.data.rows.length > 0, 'no leave types');
    const create = await req('POST', '/leaves', {
      employeeId: emp.id, leaveTypeId: types.data.rows[0].id,
      fromDate: '2027-02-01', toDate: '2027-02-02', reason: 'UI verification leave',
    });
    assert(create.status === 200 || create.status === 201, `create ${create.status}: ${JSON.stringify(create.data)}`);
    const id = create.data.id ?? create.data.row?.id;
    const approve = await req('POST', `/leaves/${id}/approve`, { remarks: 'verified' });
    assert(approve.status === 200, `approve ${approve.status}: ${JSON.stringify(approve.data)}`);
    const list = await req('GET', '/leaves?status=approved&pageSize=50');
    assert(list.data.rows.some((r) => r.id === id), 'approved leave not listed');
    return `leave #${id} approved`;
  });

  // ---------------------------------------------------------------- force attendance
  await check('Force attendance: create + approve', async () => {
    const all = await req('GET', '/employees?pageSize=100');
    const emp = all.data.rows[(Date.now() + 7) % all.data.rows.length];
    const workDate = `2027-02-${String(3 + (Date.now() % 20)).padStart(2, '0')}`;
    const create = await req('POST', '/force-attendance', {
      employeeId: emp.id, workDate, inTime: '08:00', outTime: '17:00', reason: 'UI verification force attendance',
    });
    assert(create.status === 200 || create.status === 201, `create ${create.status}: ${JSON.stringify(create.data)}`);
    const id = create.data.id ?? create.data.row?.id;
    const approve = await req('POST', `/force-attendance/${id}/approve`, { remarks: 'verified' });
    assert(approve.status === 200, `approve ${approve.status}: ${JSON.stringify(approve.data)}`);
    return `force attendance #${id} approved`;
  });

  // ---------------------------------------------------------------- reports
  await check('Reports catalogue, data and Excel/PDF export', async () => {
    const cat = await req('GET', '/reports/catalog');
    assert(cat.status === 200 && cat.data.reports.length > 5, 'catalogue missing');
    const rep = await req('GET', '/reports/daily_detail?date=2026-11-20');
    assert(rep.status === 200 && Array.isArray(rep.data.rows) && Array.isArray(rep.data.columns), 'report shape wrong');
    const xlsx = await req('GET', '/reports/daily_detail/export?date=2026-11-20&format=xlsx', null, { binary: true });
    assert(xlsx.status === 200 && xlsx.data.length > 2000, `xlsx ${xlsx.status} ${xlsx.data.length}b`);
    const pdf = await req('GET', '/reports/daily_detail/export?date=2026-11-20&format=pdf', null, { binary: true });
    assert(pdf.status === 200 && pdf.data.length > 2000, `pdf ${pdf.status} ${pdf.data.length}b`);
    const musterX = await req('GET', '/muster/export?year=2026&month=11&format=xlsx', null, { binary: true });
    assert(musterX.status === 200 && musterX.data.length > 5000, `muster xlsx ${musterX.status}`);
    return `${rep.data.rows.length} rows; report xlsx ${xlsx.data.length}b, pdf ${pdf.data.length}b, muster ${musterX.data.length}b`;
  });

  // ---------------------------------------------------------------- import
  await check('Excel import: existing employee + existing punch re-uploaded => 0 inserted, duplicates skipped', async () => {
    const emps = await req('GET', '/employees?pageSize=1');
    const emp = emps.data.rows[0];
    const wbEmp = new ExcelJS.Workbook();
    const ws = wbEmp.addWorksheet('tbl_Master');
    ws.addRow(['Emp Code', 'Name', 'Department', 'Shift']);
    ws.addRow([emp.emp_code, emp.name, emp.department ?? 'Production', emp.shift_code ?? 'DAY']);
    const empBuf = Buffer.from(await wbEmp.xlsx.writeBuffer());

    const fd = new FormData();
    fd.append('file', new Blob([empBuf]), `existing-employees-${Date.now()}.xlsx`);
    fd.append('kind', 'employees');
    const preview = await req('POST', '/import/preview', fd);
    assert(preview.status === 200, `preview ${preview.status}: ${JSON.stringify(preview.data)}`);
    assert(preview.data.ready >= 1, 'employee row not ready');
    const commit = await req('POST', '/import/commit', {
      fileHash: preview.data.fileHash, kind: 'employees', mapping: preview.data.mapping,
      policy: 'skip_existing', fileName: preview.data.fileName,
    });
    assert(commit.status === 200, `commit ${commit.status}: ${JSON.stringify(commit.data)}`);
    assert(commit.data.inserted === 0, `expected 0 inserted, got ${commit.data.inserted}`);
    assert(commit.data.skipped >= 1, `expected skipped duplicates, got ${commit.data.skipped}`);
    return `employees: inserted 0, skipped ${commit.data.skipped}`;
  });

  await check('Excel import: existing biometric punch re-uploaded => 0 inserted, duplicate skipped', async () => {
    const bio = samplePunch.device_user_id;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Bio');
    ws.addRow(['Department', 'Name', 'No.', 'Date/Time']);
    const t = new Date(samplePunch.punch_time.replace(' ', 'T'));
    ws.addRow(['Production', 'Existing', bio, t]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const fd = new FormData();
    fd.append('file', new Blob([buf]), `existing-punch-${Date.now()}.xlsx`);
    fd.append('kind', 'punches');
    const preview = await req('POST', '/import/preview', fd);
    assert(preview.status === 200, `preview ${preview.status}: ${JSON.stringify(preview.data)}`);
    const commit = await req('POST', '/import/commit', {
      fileHash: preview.data.fileHash, kind: 'punches', mapping: preview.data.mapping,
      policy: 'update', fileName: preview.data.fileName,
    });
    assert(commit.status === 200, `commit ${commit.status}: ${JSON.stringify(commit.data)}`);
    assert(commit.data.inserted === 0, `expected 0 inserted, got ${commit.data.inserted}`);
    assert(commit.data.skipped >= 1, `expected duplicate skip, got ${commit.data.skipped}`);
    const batches = await req('GET', '/import/batches?pageSize=5');
    assert(batches.status === 200 && batches.data.rows.length > 0, 'import history empty');
    return `punches: inserted 0, skipped ${commit.data.skipped}; batch ${commit.data.batchId}`;
  });

  // ---------------------------------------------------------------- users/roles
  await check('Users, roles, permission catalogue and modules', async () => {
    const users = await req('GET', '/users?pageSize=200');
    assert(users.status === 200 && users.data.rows.length >= 7, 'users missing');
    const roles = await req('GET', '/roles');
    assert(roles.status === 200 && roles.data.rows.length >= 8, 'roles missing');
    const role = await req('GET', `/roles/${roles.data.rows[0].id}`);
    assert(role.status === 200 && role.data.permissions.length > 0, 'role permissions missing');
    const cat = await req('GET', '/permissions/catalog');
    assert(cat.status === 200 && cat.data.modules.length > 10 && cat.data.actions.length > 4, 'permission catalogue incomplete');
    const mods = await req('GET', '/modules');
    assert(mods.status === 200 && mods.data.rows.length > 10, 'modules missing');
    return `${users.data.rows.length} users, ${roles.data.rows.length} roles, ${cat.data.modules.length} modules`;
  });

  // ---------------------------------------------------------------- audit
  await check('Audit trail list, detail and Excel export', async () => {
    const from = '2026-01-01';
    const list = await req('GET', `/audit?from=${from}&to=${today}&pageSize=20`);
    assert(list.status === 200 && list.data.rows.length > 0, 'no audit rows');
    const id = list.data.rows[0].id;
    const detail = await req('GET', `/audit/${id}`);
    assert(detail.status === 200 && detail.data.row?.id === id, 'audit detail missing');
    const xlsx = await req('GET', `/audit/export?from=${from}&to=${today}`, null, { binary: true });
    assert(xlsx.status === 200 && xlsx.data.length > 2000, `export ${xlsx.status} ${xlsx.data.length}b`);
    return `${list.data.total} entries; detail #${id}; export ${xlsx.data.length}b`;
  });

  // ---------------------------------------------------------------- settings
  await check('System configuration exposes 15-minute late / 0-minute early grace as editable', async () => {
    const res = await req('GET', '/settings');
    assert(res.status === 200, `status ${res.status}`);
    const s = res.data.settings;
    assert(String(s.default_grace_late) === '15', `late grace is ${s.default_grace_late}`);
    assert(String(s.default_grace_early) === '0', `early grace is ${s.default_grace_early}`);
    const put = await req('PUT', '/settings', { settings: { ...s, default_grace_late: '15', default_grace_early: '0', company_phone: s.company_phone ?? '' } });
    assert(put.status === 200, `save ${put.status}: ${JSON.stringify(put.data)}`);
    const after = await req('GET', '/settings');
    assert(String(after.data.settings.default_grace_late) === '15' && String(after.data.settings.default_grace_early) === '0', 'values changed unexpectedly');
    const info = await req('GET', '/system/info');
    assert(info.status === 200 && info.data.tableCounts.length > 5, 'system info missing');
    return 'grace late=15, early=0, save round-trip verified';
  });

  // ---------------------------------------------------------------- backup
  await check('Backup create, integrity, restore and post-restore login', async () => {
    const before = await req('GET', '/backups');
    assert(before.status === 200, `list ${before.status}`);
    const create = await req('POST', '/backups');
    assert(create.status === 200 || create.status === 201, `create ${create.status}: ${JSON.stringify(create.data)}`);
    assert(create.data.integrity === 'ok', `integrity ${create.data.integrity}`);
    const id = create.data.id;
    const restore = await req('POST', `/backups/${id}/restore`, { confirm: true });
    assert(restore.status === 200, `restore ${restore.status}: ${JSON.stringify(restore.data)}`);
    assert(restore.data.integrity === 'ok', 'post-restore integrity not ok');
    await login('admin', 'Admin@12345');
    const health = await req('GET', '/health');
    assert(health.status === 200 && health.data.integrity === 'ok', 'health after restore');
    return `backup #${id} (${create.data.fileName}) restored, safety ${restore.data.safetyCopy}`;
  });

  // ---------------------------------------------------------------- SPA routes
  await check('SPA routes served for every page', async () => {
    const routes = ['/', '/employees', '/devices', '/biometric', '/processing', '/reconciliation', '/late-early', '/muster', '/import-export', '/reports', '/leaves', '/force-attendance', '/users', '/audit', '/backup', '/settings', '/shifts', '/roster'];
    for (const r of routes) {
      const res = await fetch('http://127.0.0.1:3000' + r, { headers: { Cookie: cookie } });
      const html = await res.text();
      assert(res.status === 200 && html.includes('<div id="root">'), `${r} -> ${res.status}`);
    }
    return `${routes.length} routes serve the SPA shell`;
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== ${results.length - failed.length}/${results.length} flows passed ===`);
  if (failed.length) {
    console.log('\nFAILURES:');
    for (const f of failed) console.log(` - ${f.name}: ${f.detail}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
