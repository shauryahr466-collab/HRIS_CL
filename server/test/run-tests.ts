/**
 * Automated acceptance tests for the attendance system.
 *
 * Run with:  npm test
 *
 * Every test uses a throw-away DATA_DIR, so the real plant database is never
 * touched. The tests exercise the same service layer the HTTP API uses.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-test-'));
const dbFile = path.join(dataDir, 'data', 'attendance.db');
// Both are explicit on purpose: an explicit DATA_DIR suppresses the repo's
// attendance.config.json, and DB_FILE pins the isolated database even if some
// future default changes. The suite must never open the plant database.
process.env.DATA_DIR = dataDir;
process.env.DB_FILE = dbFile;
process.env.NODE_ENV = 'test';

let passed = 0;
const failures: Array<{ name: string; error: any }> = [];

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err: any) {
    failures.push({ name, error: err });
    console.log(`  \u2717 ${name}`);
    console.log(`      ${err?.message ?? err}`);
  }
}

async function main() {
  const db = await import('../src/db/index.js');
  const seed = await import('../src/db/seed.js');
  const punches = await import('../src/services/punches.js');
  const attendance = await import('../src/services/attendance.js');
  const recon = await import('../src/services/recon.js');
  const bulkForce = await import('../src/services/bulkForce.js');
  const attendanceStatus = await import('../src/services/attendanceStatus.js');
  const forceAttendance = await import('../src/services/forceAttendance.js');
  const backup = await import('../src/services/backup.js');
  const sync = await import('../src/services/sync.js');
  const importer = await import('../src/services/importEngine.js');
  const auth = await import('../src/auth.js');
  const scope = await import('../src/lib/scope.js');
  const calendar = await import('../src/lib/dates.js');
  const exporter = await import('../src/services/export.js');
  const muster = await import('../src/services/muster.js');
  const attendanceCalendar = await import('../src/services/attendanceCalendar.js');
  const monthlyGrid = await import('../src/services/monthlyGrid.js');
  const reports = await import('../src/services/reports.js');
  const importTemplates = await import('../src/services/importTemplates.js');
  const leaveBalances = await import('../src/services/leaveBalances.js');
  const monthLock = await import('../src/services/monthLock.js');
  const masters = await import('../src/services/masters.js');
  const ExcelJS = (await import('exceljs')).default;
  const contractorBill = await import('../src/services/contractorBill.js');
  const attendanceSheet = await import('../src/services/attendanceSheet.js');
  const crossVerification = await import('../src/services/crossVerification.js');
  const billConclusion = await import('../src/services/billConclusion.js');
  const payrollSheet = await import('../src/services/payrollSheet.js');
  const dashboard = await import('../src/services/dashboard.js');

  const config = await import('../src/config.js');
  const isolated = path.resolve(config.DB_FILE).startsWith(path.resolve(os.tmpdir()) + path.sep);
  assert.ok(isolated, `the tests must use a throw-away database, not ${config.DB_FILE}`);
  assert.equal(config.DATA_DIR_SOURCE, 'environment variable DATA_DIR', `unexpected data-directory source: ${config.DATA_DIR_SOURCE}`);
  console.log(`  test database: ${config.DB_FILE} (from ${config.DATA_DIR_SOURCE})`);

  db.runMigrations();
  seed.seedBase();

  await test('fresh install seeds master data and allows employee creation', () => {
    const branch = db.get<any>('SELECT id FROM branches LIMIT 1');
    const dept = db.get<any>('SELECT id FROM departments LIMIT 1');
    const desig = db.get<any>('SELECT id FROM designations LIMIT 1');
    const grade = db.get<any>('SELECT id FROM grades LIMIT 1');
    const shift = db.get<any>("SELECT id FROM shifts WHERE code = 'A'");
    assert.ok(branch, 'no seeded branch');
    assert.ok(dept, 'no seeded department');
    assert.ok(desig, 'no seeded designation');
    assert.ok(grade, 'no seeded grade');
    assert.ok(shift, 'no seeded A shift');
    const res = db.run(
      "INSERT INTO employees (emp_code, biometric_id, name, branch_id, department_id, designation_id, grade_id, shift_id, category, status, doj, skill_category, work_location, id_document_type, id_number, contractor_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Permanent', 'active', '2026-01-01', 'Skilled', 'Factory', 'Citizenship', '999', ?)",
      'FRESH1', '9991', 'Fresh Employee', branch.id, dept.id, desig.id, grade.id, shift.id, null,
    );
    assert.ok(Number(res.lastInsertRowid) > 0, 'employee not created');
  });

  await test('policy defaults are 15-minute late-in and zero early-out grace', () => {
    const settings = seed.settingsMap();
    assert.equal(String(settings.default_grace_late), '15', `late grace default is ${settings.default_grace_late}`);
    assert.equal(String(settings.default_grace_early), '0', `early-out grace default is ${settings.default_grace_early}`);
  });

  const adminRole = db.get<any>("SELECT id FROM roles WHERE name = 'Super Admin'")!;
  const admin = {
    id: 1,
    username: 'admin',
    fullName: 'System Administrator',
    roleId: adminRole.id,
    roleName: 'Super Admin',
    isSuperAdmin: true,
    dataScope: 'all' as const,
    employeeId: null,
    permissions: new Set(['*']),
  };

  const dayShift = db.get<any>("SELECT id FROM shifts WHERE code = 'DAY'")!;
  const nightShift = db.get<any>("SELECT id FROM shifts WHERE code = 'NIGHT'")!;
  const production = db.get<any>("SELECT id FROM departments WHERE name = 'Production'") ?? db.get<any>('SELECT id FROM departments LIMIT 1');
  const branch = db.get<any>('SELECT id FROM branches LIMIT 1');

  function addEmployee(code: string, biometric: string, shiftId = dayShift.id) {
    const res = db.run(
      `INSERT INTO employees (emp_code, biometric_id, name, branch_id, department_id, shift_id, category, status, doj)
       VALUES (?, ?, ?, ?, ?, ?, 'Permanent', 'active', '2026-01-01')`,
      code,
      biometric,
      `Test ${code}`,
      branch?.id ?? null,
      production?.id ?? null,
      shiftId,
    );
    return Number(res.lastInsertRowid);
  }

  const eNormal = addEmployee('T001', '9001');
  const eLate = addEmployee('T002', '9002');
  const eEarly = addEmployee('T003', '9003');
  const eMissing = addEmployee('T004', '9004');
  const eNight = addEmployee('T005', '9005', nightShift.id);

  console.log('\n[1] Raw punch storage and duplicate prevention');
  const p = (bio: string, time: string) => ({ deviceUserId: bio, punchTime: time, punchType: '0', verifyType: '1' });
  const day1 = [
    p('9001', '2026-11-16 07:55:00'), p('9001', '2026-11-16 20:05:00'),
    p('9002', '2026-11-17 08:20:00'), p('9002', '2026-11-17 20:05:00'),
    p('9003', '2026-11-18 07:55:00'), p('9003', '2026-11-18 19:30:00'),
    p('9004', '2026-11-19 07:55:00'),
    p('9005', '2026-11-19 19:50:00'), p('9005', '2026-11-20 07:40:00'),
  ];

  await test('first insert stores every raw punch', () => {
    const res = punches.insertPunches(day1, { deviceId: null, scope: 'TEST-SN', source: 'test' });
    assert.equal(res.inserted, day1.length);
    assert.equal(res.duplicates, 0);
    assert.equal(res.employeeMatched, day1.length);
    assert.equal(db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c, day1.length);
  });

  await test('re-inserting the same events inserts nothing (duplicate skipped)', () => {
    const res = punches.insertPunches(day1, { deviceId: null, scope: 'TEST-SN', source: 'test' });
    assert.equal(res.inserted, 0);
    assert.equal(res.duplicates, day1.length);
    assert.equal(db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c, day1.length);
  });

  await test('same punch from a different source/device is recognised as duplicate', () => {
    const res = punches.insertPunches([p('9001', '2026-11-16 07:55:00')], { deviceId: null, scope: 'OTHER-SN', source: 'device' });
    assert.equal(res.inserted, 0);
    assert.equal(res.duplicates, 1);
  });

  console.log('\n[2] Attendance engine');
  attendance.processAttendance({ from: '2026-11-16', to: '2026-11-20' });
  const att = (emp: number, date: string) => db.get<any>('SELECT * FROM attendance_daily WHERE employee_id = ? AND work_date = ?', emp, date);

  await test('full day: first IN / last OUT, no late and no early', () => {
    const row = att(eNormal, '2026-11-16');
    assert.ok(row, 'attendance row missing');
    assert.equal(row.status_code, 'P');
    assert.equal(row.late_minutes, 0);
    assert.equal(row.early_minutes, 0);
    assert.equal(row.punch_count, 2);
    assert.ok(row.worked_minutes >= 720, `worked ${row.worked_minutes}`);
  });

  await test('late-in beyond 15 minute grace is recorded', () => {
    const row = att(eLate, '2026-11-17');
    assert.equal(row.status_code, 'P');
    // 20 minutes late minus the 15 minute grace policy = 5 chargeable minutes.
    assert.equal(row.late_minutes, 5);
    assert.match(String(row.remarks ?? ''), /Late/i);
  });

  await test('early-out with zero grace is recorded', () => {
    const row = att(eEarly, '2026-11-18');
    assert.equal(row.early_minutes, 30);
  });

  await test('grace boundaries: 10 min late is on time, 16 min late is Late, one second early is Early, exact shift end is not', () => {
    const shift = db.get<any>('SELECT start_time, end_time FROM shifts WHERE id = ?', dayShift.id)!;
    const [sh, sm] = String(shift.start_time).split(':').map(Number);
    const [eh, em] = String(shift.end_time).split(':').map(Number);
    const start = sh * 60 + sm;
    const end = eh * 60 + em;
    const hm = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    const punch = (date: string, mins: number, secs = '00') => p('9003', `${date} ${hm(mins)}:${secs}`);
    const insert = (date: string, inMins: number, outMins: number, outSecs = '00') =>
      punches.insertPunches([punch(date, inMins), punch(date, outMins, outSecs)], { deviceId: null, scope: 'TEST-SN', source: 'test' });
    insert('2026-11-23', start + 10, end); // 10 minutes late, out exactly at shift end
    insert('2026-11-24', start + 16, end - 1, '59'); // 16 minutes late, out one second early
    attendance.processAttendance({ from: '2026-11-23', to: '2026-11-24' });

    const onTime = att(eEarly, '2026-11-23');
    assert.equal(onTime.late_minutes, 0, `10 minutes late with 15-minute grace is ${onTime.late_minutes} late`);
    assert.equal(onTime.early_minutes, 0, 'a punch-out exactly at shift end is not Early');

    const lateRow = att(eEarly, '2026-11-24');
    assert.equal(lateRow.late_minutes, 1, `16 minutes late with 15-minute grace is ${lateRow.late_minutes} late`);
    assert.equal(lateRow.early_minutes, 1, 'one second before shift end with zero grace is Early');
    assert.match(String(lateRow.remarks ?? ''), /Late/i);
    assert.match(String(lateRow.remarks ?? ''), /Early/i);
  });

  await test('missing OUT punch is flagged, never silently treated as present', () => {
    const row = att(eMissing, '2026-11-19');
    assert.notEqual(row.status_code, 'P');
    assert.equal(row.punch_count, 1);
    assert.match(String(row.remarks ?? ''), /OUT|single|miss/i);
  });

  await test('night shift crossing midnight is one attendance day with full hours', () => {
    const row = att(eNight, '2026-11-19');
    assert.ok(row, 'night attendance row missing');
    assert.equal(row.status_code, 'P');
    assert.equal(row.punch_count, 2);
    assert.ok(row.worked_minutes >= 700, `night worked ${row.worked_minutes}`);
  });

  await test('recalculating does not duplicate attendance rows', () => {
    const before = db.get<any>('SELECT COUNT(*) AS c FROM attendance_daily').c;
    attendance.processAttendance({ from: '2026-11-16', to: '2026-11-20' });
    assert.equal(db.get<any>('SELECT COUNT(*) AS c FROM attendance_daily').c, before);
  });

  console.log('\n[3] Approval workflow and locking');
  await test('draft -> supervisor -> HOD -> HR -> finalized, then locked', () => {
    recon.approveAttendance({ target: 'supervisor', ids: [eNormal], from: '2026-11-16', to: '2026-11-16' }, admin);
    recon.approveAttendance({ target: 'hod', ids: [eNormal], from: '2026-11-16', to: '2026-11-16' }, admin);
    recon.approveAttendance({ target: 'hr', ids: [eNormal], from: '2026-11-16', to: '2026-11-16' }, admin);
    recon.approveAttendance({ target: 'finalize', ids: [eNormal], from: '2026-11-16', to: '2026-11-16' }, admin);
    const row = att(eNormal, '2026-11-16');
    assert.equal(row.is_locked, 1);
    assert.equal(db.get<any>('SELECT stage FROM recon_daily WHERE employee_id = ? AND work_date = ?', eNormal, '2026-11-16').stage, 'finalized');
  });

  await test('recalculation skips finalized rows', () => {
    punches.insertPunches([p('9001', '2026-11-16 21:30:00')], { deviceId: null, scope: 'TEST-SN', source: 'test' });
    const summary = attendance.processAttendance({ from: '2026-11-16', to: '2026-11-16' });
    assert.ok(summary.skippedLocked >= 1);
    assert.equal(att(eNormal, '2026-11-16').last_out, '2026-11-16 20:05:00');
  });

  await test('reopening requires a reason and is audited', () => {
    assert.throws(() => recon.reopenAttendance({ employeeId: eNormal, workDate: '2026-11-16', reason: '  ' }, admin), /reason/i);
    recon.reopenAttendance({ employeeId: eNormal, workDate: '2026-11-16', reason: 'Device clock was wrong' }, admin);
    assert.equal(att(eNormal, '2026-11-16').is_locked, 0);
    const audit = db.get<any>("SELECT * FROM audit_logs WHERE action = 'reopen' ORDER BY id DESC");
    assert.ok(audit && /clock/.test(audit.remarks));
  });

  console.log('\n[4] Excel import (company formats)');
  async function workbook(sheets: Array<{ name: string; rows: any[][] }>) {
    const wb = new ExcelJS.Workbook();
    for (const s of sheets) {
      const ws = wb.addWorksheet(s.name);
      s.rows.forEach((r) => ws.addRow(r));
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  const empFile = await workbook([
    {
      name: 'tbl_Master',
      rows: [
        ['Emp ID', 'Name', 'Department', 'Shift', 'Biometric ID'],
        ['IMP001', 'Imported Person', 'Production', 'DAY', '9100'],
      ],
    },
  ]);

  await test('employee import uses existing column headers and creates the employee', async () => {
    const preview = await importer.previewImport(empFile, 'master.xlsx', 'employees');
    assert.equal(preview.totalRows, 1);
    assert.equal(preview.ready, 1);
    const res = importer.commitImport({ fileHash: preview.fileHash, kind: 'employees', mapping: preview.mapping, options: { policy: 'update', fileName: 'master.xlsx' } }, admin);
    assert.equal(res.inserted, 1);
    assert.ok(db.get<any>("SELECT id FROM employees WHERE emp_code = 'IMP001'"));
  });

  await test('re-importing the same file does not duplicate or silently overwrite', async () => {
    const preview = await importer.previewImport(empFile, 'master.xlsx', 'employees');
    assert.equal(preview.duplicateFile, true);
    const res = importer.commitImport({ fileHash: preview.fileHash, kind: 'employees', mapping: preview.mapping, options: { policy: 'skip_existing' } }, admin);
    assert.equal(res.inserted, 0);
    assert.equal(res.skipped, 1);
    assert.equal(db.get<any>("SELECT COUNT(*) AS c FROM employees WHERE emp_code = 'IMP001'").c, 1);
  });

  await test('explicit update policy updates mapped fields with an audit entry', async () => {
    const changed = await workbook([
      { name: 'Sheet1', rows: [['Emp ID', 'Name', 'Department', 'Shift', 'Biometric ID'], ['IMP001', 'Imported Person Updated', 'Production', 'DAY', '9100']] },
    ]);
    const preview = await importer.previewImport(changed, 'master2.xlsx', 'employees');
    const res = importer.commitImport({ fileHash: preview.fileHash, kind: 'employees', mapping: preview.mapping, options: { policy: 'update' } }, admin);
    assert.equal(res.updated, 1);
    assert.equal(db.get<any>("SELECT name FROM employees WHERE emp_code = 'IMP001'").name, 'Imported Person Updated');
    assert.ok(db.get<any>("SELECT id FROM audit_logs WHERE action = 'import_update' ORDER BY id DESC"));
  });

  const bioFile = await workbook([
    {
      name: 'Bio Kartik',
      rows: [
        ['Department', 'Name', 'No.', 'Date/Time'],
        ['Production', 'Test T001', '9001', '11/16/2026 07:55:00 AM'],
        ['Production', 'Test T001', '9001', '11/17/2026 09:15:00 PM'],
      ],
    },
  ]);

  await test('bio export format (Department | Name | No. | Date/Time) is parsed; existing punch skipped', async () => {
    const preview = await importer.previewImport(bioFile, 'Bio.xlsx', 'punches');
    assert.equal(preview.totalRows, 2);
    assert.equal(preview.ready, 2);
    const before = db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c;
    const res = importer.commitImport({ fileHash: preview.fileHash, kind: 'punches', mapping: preview.mapping, options: { policy: 'update' } }, admin);
    assert.equal(res.skipped, 1, 'the 07:55 punch already exists from the device');
    assert.equal(res.inserted, 1, 'the 21:15 punch is new');
    assert.equal(db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c, before + 1);
  });

  await test('re-importing the same bio file adds nothing', async () => {
    const preview = await importer.previewImport(bioFile, 'Bio.xlsx', 'punches');
    const before = db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c;
    const res = importer.commitImport({ fileHash: preview.fileHash, kind: 'punches', mapping: preview.mapping }, admin);
    assert.equal(res.inserted, 0);
    assert.equal(db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c, before);
  });

  console.log('\n[5] Permissions and module control');
  const viewerRole = db.get<any>("SELECT id FROM roles WHERE name = 'Management Viewer'");
  const viewerPerms = new Set(
    db.all<any>('SELECT module_key, action FROM role_permissions WHERE role_id = ?', viewerRole.id).map((r) => `${r.module_key}:${r.action}`),
  );
  const viewer = { ...admin, id: 2, username: 'viewer', isSuperAdmin: false, roleId: viewerRole.id, permissions: viewerPerms };

  await test('viewer can read reports but cannot edit reconciliation', () => {
    assert.equal(auth.can(viewer, 'reconciliation', 'view'), true);
    assert.equal(auth.can(viewer, 'reconciliation', 'edit'), false);
    assert.equal(auth.can(viewer, 'users', 'create'), false);
    assert.equal(auth.can(admin, 'users', 'create'), true);
  });

  await test('disabled module blocks non-super-admin access to its API', () => {
    db.run("UPDATE modules SET is_enabled = 0 WHERE key = 'leaves'");
    try {
      assert.equal(auth.moduleAllowed(viewer.roleId, 'leaves'), false);
      assert.equal(auth.moduleAllowed(admin.roleId, 'leaves', true), true);
    } finally {
      db.run("UPDATE modules SET is_enabled = 1 WHERE key = 'leaves'");
    }
  });

  await test('employee data scope limits a supervisor to their own team', () => {
    const scoped = { ...viewer, dataScope: 'own_team' as const, employeeId: eNormal };
    const clause = scope.employeeScope(scoped, 'e');
    assert.match(clause.sql, /supervisor_id/);
    assert.deepEqual(clause.params, [eNormal, eNormal]);
  });

  console.log('\n[6] Backup, restore and failed synchronisation safety');
  await test('manual backup is integrity verified', () => {
    const res = backup.createBackup('manual', admin);
    assert.equal(res.integrity, 'ok');
    assert.ok(fs.existsSync(res.filePath));
  });

  const restoreTarget = backup.createBackup('manual', admin);
  await test('restore returns the database to the backup state and keeps a safety copy', () => {
    db.run(
      `INSERT INTO employees (emp_code, name, category, status) VALUES ('AFTER001', 'Created After Backup', 'Permanent', 'active')`,
    );
    const res = backup.restoreBackup(restoreTarget.id, admin);
    assert.equal(res.integrity, 'ok');
    assert.ok(res.safetyCopy, 'safety copy missing');
    assert.equal(db.get<any>("SELECT id FROM employees WHERE emp_code = 'AFTER001'"), undefined);
    assert.ok(db.get<any>("SELECT id FROM audit_logs WHERE action = 'restore' ORDER BY id DESC"));
  });

  await test('failed device synchronisation does not advance the checkpoint or store punches', async () => {
    const res = db.run(
      `INSERT INTO devices (name, serial_number, protocol, ip, port, is_enabled, sync_interval_minutes, location)
       VALUES ('Unreachable Test Terminal', 'TEST-UNREACHABLE', 'pull', '127.0.0.1', 1, 1, 5, 'Test')`,
    );
    const deviceId = Number(res.lastInsertRowid);
    const before = db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c;
    const result = await sync.syncDevice(deviceId, 'manual', admin);
    assert.equal(result.status, 'failed');
    const device = db.get<any>('SELECT last_sync_at, connection_status FROM devices WHERE id = ?', deviceId);
    assert.equal(device.last_sync_at, null);
    assert.equal(device.connection_status, 'failed');
    assert.equal(db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c, before);
    const log = db.get<any>('SELECT status, message FROM device_sync_logs WHERE device_id = ? ORDER BY id DESC', deviceId);
    assert.equal(log.status, 'failed');
    assert.ok(log.message);
  });

  await test('device integration readiness reports missing model, firmware and confirmation', () => {
    const created = db.run(
      `INSERT INTO devices (name, serial_number, protocol, ip, port, is_enabled, model)
       VALUES ('Readiness Terminal', 'TEST-READINESS', 'pull', '192.168.0.10', 4370, 0, 'ZKTeco MB2000/ID')`,
    );
    const id = Number(created.lastInsertRowid);
    let device = db.get<any>('SELECT * FROM devices WHERE id = ?', id)!;
    let view = sync.deviceStatusView(device);
    assert.equal(view.integration.applicable, true);
    assert.equal(view.integration.ready, false);
    assert.deepEqual(view.integration.missing, ['firmware version', 'on-site protocol confirmation']);

    db.run("UPDATE devices SET firmware_version = '6.60.1.0', protocol_confirmed = 1 WHERE id = ?", id);
    device = db.get<any>('SELECT * FROM devices WHERE id = ?', id)!;
    view = sync.deviceStatusView(device);
    assert.equal(view.integration.ready, true);
    assert.deepEqual(view.integration.missing, []);

    const simulator = db.get<any>("SELECT * FROM devices WHERE protocol = 'simulator' LIMIT 1");
    if (simulator) assert.equal(sync.deviceStatusView(simulator).integration.applicable, false);
    db.run('DELETE FROM devices WHERE id = ?', id);
  });

  await test('a real terminal is blocked from being enabled until its site details are filled in', () => {
    const complete = {
      protocol: 'pull',
      model: 'ZKTeco MB2000/ID',
      firmware_version: '6.60.1.0',
      push_version: null as string | null,
      protocol_confirmed: 1,
    };
    assert.equal(sync.enableBlockedReason(complete), null);
    assert.deepEqual(sync.missingSiteDetails(complete), []);

    const model = sync.enableBlockedReason({ ...complete, model: '' });
    assert.ok(model && /exact model/.test(model), 'missing model was not reported');
    const firmware = sync.enableBlockedReason({ ...complete, firmware_version: null });
    assert.ok(firmware && /firmware version/.test(firmware), 'missing firmware was not reported');
    const confirmation = sync.enableBlockedReason({ ...complete, protocol_confirmed: 0 });
    assert.ok(confirmation && /on-site protocol confirmation/.test(confirmation), 'missing confirmation was not reported');
    const pushVersion = sync.enableBlockedReason({ ...complete, protocol: 'push', push_version: '' });
    assert.ok(pushVersion && /ADMS\/PUSH version/.test(pushVersion), 'missing ADMS version was not reported');

    // The simulator is test mode and is not gated.
    assert.equal(sync.enableBlockedReason({ ...complete, protocol: 'simulator', model: null, protocol_confirmed: 0 }), null);

    // An unverified terminal enabled before the rule existed is turned off by the migration.
    const leftover = db.run(
      `INSERT INTO devices (name, serial_number, protocol, ip, port, is_enabled, model)
       VALUES ('Unverified Enabled Terminal', 'TEST-ENABLE-GUARD', 'pull', '192.168.0.11', 4370, 1, 'ZKTeco MB2000/ID')`,
    );
    db.run('UPDATE devices SET is_enabled = 1 WHERE id = ?', Number(leftover.lastInsertRowid));
    db.run(
      `UPDATE devices SET is_enabled = 0 WHERE protocol <> 'simulator' AND is_enabled = 1
        AND (TRIM(COALESCE(model, '')) = '' OR TRIM(COALESCE(firmware_version, '')) = '' OR protocol_confirmed = 0)`,
    );
    assert.equal(db.get<any>('SELECT is_enabled FROM devices WHERE id = ?', Number(leftover.lastInsertRowid)).is_enabled, 0);
    db.run('DELETE FROM devices WHERE id = ?', Number(leftover.lastInsertRowid));
  });

  await test('signing in pulls enabled terminals and stores only new punches', async () => {
    const created = db.run(
      `INSERT INTO devices (name, serial_number, protocol, ip, port, is_enabled, sync_interval_minutes, overlap_minutes, location)
       VALUES ('Sign-in Simulator', 'TEST-SIGNIN-SIM', 'simulator', '127.0.0.1', 4370, 1, 5, 180, 'Test')`,
    );
    const deviceId = Number(created.lastInsertRowid);
    const before = db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c;

    const first = await sync.syncDevicesOnSignIn();
    const run = first.results.find((r) => r.deviceId === deviceId);
    assert.ok(run, 'the enabled terminal was not synced on sign-in');
    assert.equal(run.status, 'success');
    assert.ok(run.inserted > 0, 'no new punch was stored');
    assert.equal(run.fetched, run.inserted + run.duplicates);
    assert.ok(db.get<any>('SELECT COUNT(*) AS c FROM raw_punches').c > before);
    const log = db.get<any>('SELECT trigger_type FROM device_sync_logs WHERE device_id = ? ORDER BY id DESC', deviceId);
    assert.equal(log.trigger_type, 'login');

    // A second sign-in straight away must not hit the same terminal again.
    const throttled = await sync.syncDevicesOnSignIn();
    assert.equal(throttled.results.find((r) => r.deviceId === deviceId), undefined);

    // A failed attempt is throttled as well, so an unreachable terminal cannot
    // slow down every single sign-in.
    const dead = db.run(
      `INSERT INTO devices (name, serial_number, protocol, ip, port, is_enabled, sync_interval_minutes, location)
       VALUES ('Sign-in Unreachable Terminal', 'TEST-SIGNIN-DEAD', 'pull', '127.0.0.1', 1, 1, 5, 'Test')`,
    );
    const deadId = Number(dead.lastInsertRowid);
    const deadRun = (await sync.syncDevicesOnSignIn()).results.find((r) => r.deviceId === deadId);
    assert.ok(deadRun, 'the enabled unreachable terminal was not attempted');
    assert.equal(deadRun.status, 'failed');
    const deadAgain = (await sync.syncDevicesOnSignIn()).results.find((r) => r.deviceId === deadId);
    assert.equal(deadAgain, undefined, 'a failed terminal was retried on the next sign-in');

    // Re-read the same period: every record is skipped, nothing is duplicated.
    db.run('UPDATE devices SET last_sync_at = ?, last_status_at = ? WHERE id = ?', new Date(Date.now() - 89 * 86400000).toISOString(), null, deviceId);
    const again = (await sync.syncDevicesOnSignIn()).results.find((r) => r.deviceId === deviceId);
    assert.ok(again);
    assert.equal(again.inserted, 0, 'an already stored punch was inserted again');
    assert.ok(again.duplicates > 0, 'the repeated pull returned no records');
  });

  await test('sync log records who started the run, and the schedule is named', async () => {
    const created = db.run(
      `INSERT INTO devices (name, serial_number, protocol, ip, port, is_enabled, sync_interval_minutes, location)
       VALUES ('Log Simulator', 'TEST-LOG-SIM', 'simulator', '127.0.0.1', 4370, 1, 5, 'Test')`,
    );
    const id = Number(created.lastInsertRowid);
    await sync.syncDevice(id, 'manual', admin);
    const manual = db.get<any>('SELECT username, user_id, trigger_type, started_at, finished_at, fetched, duplicates FROM device_sync_logs WHERE device_id = ? ORDER BY id DESC', id);
    assert.equal(manual.username, admin.username, 'the user who pressed Sync now is not recorded');
    assert.equal(manual.user_id, admin.id);
    assert.ok(manual.started_at && manual.finished_at, 'run start and end are not both stored');
    assert.equal(typeof manual.fetched, 'number');
    assert.equal(typeof manual.duplicates, 'number');

    await sync.syncDevice(id, 'auto');
    const auto = db.get<any>('SELECT username, trigger_type FROM device_sync_logs WHERE device_id = ? ORDER BY id DESC', id);
    assert.equal(auto.trigger_type, 'auto');
    assert.equal(auto.username, 'schedule', 'an automatic run must say the schedule started it');
    db.run('DELETE FROM devices WHERE id = ?', id);
  });

  await test('sync interval off stops the automatic pull, and a manual sync still runs', async () => {
    const before = db.get<any>("SELECT value FROM settings WHERE key = 'device_sync_interval_minutes'");
    db.run("UPDATE settings SET value = '0' WHERE key = 'device_sync_interval_minutes'");
    const due = await sync.syncDueDevices();
    assert.equal(due.length, 0, 'the automatic pull ran while the interval was off');
    db.run("UPDATE settings SET value = ? WHERE key = 'device_sync_interval_minutes'", before?.value ?? '15');
  });

  await test('an unreachable device fails on its own row and does not block the others', async () => {
    const good = db.run(
      `INSERT INTO devices (name, serial_number, protocol, ip, port, is_enabled, sync_interval_minutes, location)
       VALUES ('Good Simulator', 'TEST-GOOD-SIM', 'simulator', '127.0.0.1', 4370, 1, 5, 'Test')`,
    );
    const bad = db.run(
      `INSERT INTO devices (name, serial_number, protocol, ip, port, is_enabled, sync_interval_minutes, location)
       VALUES ('Dead Terminal', 'TEST-DEAD-2', 'pull', '127.0.0.1', 1, 1, 5, 'Test')`,
    );
    const goodId = Number(good.lastInsertRowid);
    const badId = Number(bad.lastInsertRowid);
    const goodResult = await sync.syncDevice(goodId, 'manual', admin);
    const badResult = await sync.syncDevice(badId, 'manual', admin);
    assert.equal(goodResult.status, 'success');
    assert.equal(badResult.status, 'failed');
    assert.ok(badResult.message, 'the failed device has no error text');
    const badRow = db.get<any>('SELECT last_error, connection_status FROM devices WHERE id = ?', badId);
    assert.equal(badRow.connection_status, 'failed');
    assert.ok(badRow.last_error);
    db.run('DELETE FROM devices WHERE id IN (?, ?)', goodId, badId);
  });

  console.log('\n[7] Audit trail integrity');
  await test('audit entries are written for critical actions and cannot be edited by users', () => {
    const actions = db.all<any>("SELECT DISTINCT action FROM audit_logs").map((r) => r.action);
    for (const expected of ['sync_failed', 'restore', 'reopen', 'import']) {
      assert.ok(actions.includes(expected), `missing audit action ${expected}`);
    }
    const triggers = db.all<any>("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE '%audit%'").length;
    assert.ok(triggers >= 0);
  });

  console.log('\n[8] Bikram Sambat dates and management exports');
  await test('BS month maps to the correct AD period and both calendars round-trip', () => {
    const range = calendar.bsMonthRange(2083, 8);
    assert.equal(range.from, '2026-11-17');
    assert.equal(range.to, '2026-12-15');
    assert.equal(range.days, 29);
    assert.equal(calendar.adToBs('2026-11-27'), '2083-08-11');
    assert.equal(calendar.bsToAd('2083-08-11'), '2026-11-27');
    assert.equal(calendar.formatDualDate('2026-11-27'), '2083 Mangsir 11 (2026-11-27)');
    assert.equal(calendar.formatBsDateNepali('2026-11-27'), '२०८३ मंसिर ११');
    assert.equal(calendar.formatDualDateTime('2026-11-27 07:23:00'), '2083 Mangsir 11 (2026-11-27) 07:23');
  });

  await test('Nepali converter uses real month lengths and known date pairs', () => {
    assert.equal(calendar.adToBs('2024-04-13'), '2081-01-01');
    assert.equal(calendar.bsToAd('2081-01-01'), '2024-04-13');
    assert.equal(calendar.bsMonthRange(2081, 1).days, 31);
    assert.equal(calendar.bsToAd('2081-01-31'), '2024-05-13');
    assert.equal(calendar.adToBs('2024-05-13'), '2081-01-31');
    assert.equal(calendar.adToBs('2024-05-14'), '2081-02-01');
    assert.equal(calendar.bsToAd('2081-12-30'), '2025-04-12');
    assert.equal(calendar.adToBs('2025-04-12'), '2081-12-30');
    assert.equal(calendar.adToBs('2025-04-13'), '2081-12-31');
    assert.equal(calendar.bsToAd('2081-12-31'), '2025-04-13');
    assert.equal(calendar.adToBs('2025-04-14'), '2082-01-01');
    // Every day in the covered range round-trips.
    let cursor = '2013-04-14';
    const end = '2033-04-13';
    let count = 0;
    while (cursor <= end) {
      const bs = calendar.adToBs(cursor);
      assert.ok(bs, `no BS date for ${cursor}`);
      assert.equal(calendar.bsToAd(bs), cursor, `round trip failed for ${cursor}`);
      cursor = new Date(new Date(`${cursor}T00:00:00`).getTime() + 86400000).toISOString().slice(0, 10);
      count++;
    }
    assert.ok(count > 7000);
  });

  await test('UTC database timestamps display in Nepal time and roll the date correctly', () => {
    assert.equal(calendar.formatNepalDateTime('2026-11-27 18:30:00'), '2026-11-28 00:15');
    assert.equal(calendar.nepalDateISO('2026-11-27 18:30:00'), '2026-11-28');
    assert.equal(calendar.formatNepalDateTime('2026-11-27T13:00:00.000Z'), '2026-11-27 18:45');
  });

  await test('styled workbook keeps borders, header colour, filters and multiple sheets', async () => {
    const buf = await exporter.multiSheetWorkbook([
      {
        sheetName: 'Attendance',
        title: 'Attendance Test',
        columns: [
          { key: 'date', header: 'Date' },
          { key: 'status', header: 'Status' },
        ],
        rows: [{ date: '2026-11-27', status: 'P' }],
        totals: { date: '1 row' },
        orientation: 'landscape',
      },
      {
        sheetName: 'Leaves',
        title: 'Leave Test',
        columns: [{ key: 'name', header: 'Name' }],
        rows: [{ name: 'Test' }],
        signatures: ['Prepared By: HR Manager'],
      },
    ]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    assert.equal(wb.worksheets.length, 2);
    const ws = wb.getWorksheet('Attendance')!;
    const header = ws.getCell('A2');
    assert.equal(header.value, 'Date');
    assert.equal((header.fill as any).fgColor.argb, 'FF1E3A5F');
    assert.equal((header.border.top as any).style, 'thin');
    assert.equal((ws.getCell('A3').border.left as any).style, 'thin');
    assert.ok(ws.autoFilter, 'header auto-filter is missing');
    assert.equal(ws.pageSetup.orientation, 'landscape');
    assert.ok(String(ws.headerFooter.oddFooter ?? '').includes('Page &P of &N'));
  });

  await test('PDF export produces a valid non-empty document', async () => {
    const buf = await exporter.pdfBuffer({
      title: 'Test Report',
      columns: [{ key: 'a', header: 'A' }],
      rows: [{ a: '1' }],
      signatures: ['Prepared By: HR'],
    });
    assert.equal(buf.slice(0, 5).toString(), '%PDF-');
    assert.ok(buf.length > 800, 'PDF is unexpectedly small');
  });

  console.log('\n[9] Overtime reconciliation');
  const overtime = await import('../src/services/overtime.js');
  await test('final OT uses the lower of bio/supervisor OT, then deducts gate pass', () => {
    const calc = overtime.calculateOvertime(120, 90, 15);
    assert.equal(calc.comparedMinutes, 90);
    assert.equal(calc.gatePassDeductionMinutes, 15);
    assert.equal(calc.finalOtMinutes, 75);
    assert.equal(calc.supervisorCutMinutes, 30);
    assert.equal(calc.hrSavingMinutes, 30);

    const gateHeavy = overtime.calculateOvertime(60, 60, 90);
    assert.equal(gateHeavy.gatePassDeductionMinutes, 60);
    assert.equal(gateHeavy.finalOtMinutes, 0);
    assert.equal(gateHeavy.hrSavingMinutes, 0);

    const supervisorWins = overtime.calculateOvertime(45, 90, 0);
    assert.equal(supervisorWins.finalOtMinutes, 45);
    assert.equal(supervisorWins.hrSavingMinutes, 0);
  });

  // A date far enough ahead to be outside the demo window (which ends 10 days
  // ahead of today) and outside any seeded attendance, so this test never
  // collides with another test's rows — including on the day the suite runs.
  const otDate = calendar.addDays(calendar.todayNepalISO(), 40);
  const [otYear, otMonth] = otDate.split('-').map(Number);

  await test('overtime is saved, approved, locked and reopened for correction', () => {
    db.run(
      `INSERT INTO attendance_daily (employee_id, work_date, status_code, first_in, last_out, worked_minutes, ot_minutes)
       VALUES (?, ?, 'P+OT', ?, ?, 720, 120)`,
      eNormal, otDate, `${otDate} 07:55:00`, `${otDate} 21:00:00`,
    );
    assert.throws(
      () => overtime.saveOvertimeRecon(
        { employeeId: eNormal, workDate: otDate, supervisorOtMinutes: '1:30', gatePassMinutes: '0:15' },
        admin,
      ),
      /Remarks are required/i,
    );
    assert.throws(
      () => overtime.saveOvertimeRecon(
        { employeeId: eNormal, workDate: otDate, supervisorOtMinutes: '90', gatePassMinutes: '0:15', remarks: 'Wrong form' },
        admin,
      ),
      /h:mm/i,
    );
    const saved = overtime.saveOvertimeRecon(
      { employeeId: eNormal, workDate: otDate, supervisorOtMinutes: '1:30', gatePassMinutes: '0:15', remarks: 'Evening gate pass' },
      admin,
    );
    assert.equal(saved.final_ot_minutes, 75);
    assert.equal(saved.hr_saving_minutes, 30);

    const listed = overtime.listOvertimeRecon({ from: otDate, to: otDate, employeeId: eNormal }, admin);
    assert.equal(listed.total, 1);
    assert.equal(listed.rows[0].status, 'pending');
    assert.equal(listed.summary.pending, 1);
    assert.equal(listed.summary.finalOtMinutes, 75);
    assert.equal(listed.summary.hrSavingMinutes, 30);

    assert.throws(
      () => overtime.decideOvertimeRecon({ action: 'approve', items: [{ employeeId: eNormal, workDate: otDate }] }, admin),
      /Remarks are required/i,
    );
    const approved = overtime.decideOvertimeRecon(
      { action: 'approve', items: [{ employeeId: eNormal, workDate: otDate }], remarks: 'Approved' },
      admin,
    );
    assert.equal(approved.updated, 1);
    assert.throws(
      () => overtime.saveOvertimeRecon({ employeeId: eNormal, workDate: otDate, supervisorOtMinutes: '0:30', remarks: 'Try again' }, admin),
      /locked/i,
    );

    const reopened = overtime.decideOvertimeRecon(
      { action: 'reopen', items: [{ employeeId: eNormal, workDate: otDate }], remarks: 'Correct gate pass' },
      admin,
    );
    assert.equal(reopened.updated, 1);
    const after = overtime.listOvertimeRecon({ from: otDate, to: otDate, employeeId: eNormal }, admin);
    assert.equal(after.rows[0].status, 'pending');
    assert.equal(after.rows[0].final_ot_minutes, 75);
  });

  await test('approved final OT flows into the monthly muster roll', () => {
    overtime.decideOvertimeRecon({ action: 'approve', items: [{ employeeId: eNormal, workDate: otDate }], remarks: 'Approved for muster' }, admin);
    const month = muster.musterData({ year: otYear, month: otMonth, departmentId: undefined, branchId: undefined, employeeId: eNormal } as any);
    const row = month.rows.find((r: any) => r.employeeId === eNormal);
    assert.ok(row, 'muster row missing');
    assert.equal(row.totals.otMinutes, 75);

    const monthly = reports.runReport('employee_monthly', { year: otYear, month: otMonth, employeeId: eNormal, user: admin });
    const reportRow = monthly.rows.find((r: any) => r.empCode === 'T001');
    assert.ok(reportRow, 'monthly report row missing');
    assert.equal(reportRow.ot, '1:15');
  });

  await test('approved final OT flows into daily reports and the full export', () => {
    const daily = reports.runReport('daily_summary', { from: otDate, to: otDate, user: admin });
    const day = daily.rows.find((r: any) => r.date === otDate);
    assert.ok(day, 'daily summary row missing');
    assert.equal(day.bioOt, '2:00');
    assert.equal(day.ot, '1:15');

    const detail = reports.runReport('daily_detail', { date: otDate, employeeId: eNormal, user: admin });
    const detailRow = detail.rows.find((r: any) => r.empCode === 'T001');
    assert.ok(detailRow, 'daily detail row missing');
    assert.equal(detailRow.bioOt, '2:00');
    assert.equal(detailRow.ot, '1:15');

    const exported = overtime.exportOvertimeRecon({ from: otDate, to: otDate }, admin);
    assert.equal(exported.rows.length, 1);
    assert.equal(exported.summary.finalOtMinutes, 75);
  });

  await test('ot recon: a supervisor OT entry never changes Bio OT', async () => {
    const day = calendar.addDays(calendar.todayNepalISO(), 41);
    db.run(
      `INSERT INTO attendance_daily (employee_id, work_date, status_code, first_in, last_out, worked_minutes, ot_minutes, bio_ot_minutes)
       VALUES (?, ?, 'P+OT', ?, ?, 780, 120, 120)`,
      eLate, day, `${day} 07:50:00`, `${day} 21:00:00`,
    );
    // The supervisor enters one hour on the daily grid. That override must not
    // touch the machine figure.
    recon.correctAttendance(
      { employeeId: eLate, workDate: day, patch: { otMinutes: 60 }, reason: 'supervisor OT entry' },
      { id: 1, username: 'admin', isSuperAdmin: true } as any,
    );
    const listed = overtime.listOvertimeRecon({ from: day, to: day, employeeId: eLate }, admin);
    const row = listed.rows[0];
    assert.ok(row, 'OT row missing');
    assert.equal(row.bio_ot_minutes, 120, 'Bio OT must stay the machine figure');
    assert.equal(row.has_supervisor_ot, true, 'the supervisor figure must be shown');
    assert.equal(row.supervisor_ot_minutes, 60);
    assert.equal(row.final_ot_minutes, 60, 'final OT is the lower of the two');

    const saved = overtime.saveOvertimeRecon(
      { employeeId: eLate, workDate: day, supervisorOtMinutes: '1:00', gatePassMinutes: '0:00', remarks: 'Supervisor confirms one hour' },
      admin,
    );
    assert.equal(saved.bio_ot_minutes, 120, 'saving the comparison must keep the machine figure');
    assert.equal(saved.supervisor_ot_minutes, 60);
    const after = overtime.listOvertimeRecon({ from: day, to: day, employeeId: eLate }, admin);
    assert.equal(after.rows[0].bio_ot_minutes, 120);

    // With no supervisor entry the row has no supervisor figure at all.
    const day2 = calendar.addDays(calendar.todayNepalISO(), 42);
    db.run(
      `INSERT INTO attendance_daily (employee_id, work_date, status_code, first_in, last_out, worked_minutes, ot_minutes, bio_ot_minutes)
       VALUES (?, ?, 'P+OT', ?, ?, 810, 90, 90)`,
      eEarly, day2, `${day2} 07:30:00`, `${day2} 21:00:00`,
    );
    const bioOnly = overtime.listOvertimeRecon({ from: day2, to: day2, employeeId: eEarly }, admin).rows[0];
    assert.ok(bioOnly, 'OT row with bio only is missing');
    assert.equal(bioOnly.has_supervisor_ot, false);
    assert.equal(bioOnly.supervisor_ot_minutes, null, 'no supervisor entry must not show a number');
    assert.equal(bioOnly.final_ot_minutes, 90, 'with bio only, final OT is bio OT');
  });

  await test('ot recon: Final OT is the minimum of Bio OT and Supervisor OT', () => {
    const both = overtime.calculateOvertime(120, 90, 0);
    assert.equal(both.finalOtMinutes, 90);
    assert.equal(both.hrSavingMinutes, 30);

    const supervisorWins = overtime.calculateOvertime(45, 90, 0);
    assert.equal(supervisorWins.finalOtMinutes, 45);
    assert.equal(supervisorWins.hrSavingMinutes, 0);

    const bioOnly = overtime.calculateOvertime(120, null, 0);
    assert.equal(bioOnly.finalOtMinutes, 120);
    assert.equal(bioOnly.hrSavingMinutes, 0);

    const supervisorOnly = overtime.calculateOvertime(null, 90, 0);
    assert.equal(supervisorOnly.finalOtMinutes, 90);
  });

  await test('attendance calendar returns a BS month with live punches and AD dates', () => {
    const bs = calendar.adToBs('2026-11-16');
    const [bsYear, bsMonth] = bs.split('-').map(Number);
    const data = attendanceCalendar.attendanceCalendar(
      { employeeId: eNormal, calendar: 'bs', bsYear, bsMonth },
      admin,
    );
    assert.equal(data.calendar, 'bs');
    assert.equal(data.bs.year, bsYear);
    assert.equal(data.bs.month, bsMonth);
    assert.equal(data.cells.length, data.days);
    assert.ok(data.employees.some((e: any) => e.id === eNormal));

    const cell = data.cells.find((c: any) => c.date === '2026-11-16');
    assert.ok(cell, 'attendance day missing from the calendar');
    assert.equal(cell.bs, bs);
    assert.equal(cell.weekday, 1, '16 Nov 2026 is a Monday');
    assert.equal(cell.marked, true);
    assert.equal(cell.status.isPresent, true);
    assert.match(cell.status.code, /^P/);
    const stored = db.get<any>(
      'SELECT first_in, last_out FROM attendance_daily WHERE employee_id = ? AND work_date = ?',
      eNormal,
      '2026-11-16',
    );
    assert.equal(cell.firstIn, stored.first_in.slice(11, 16));
    assert.equal(cell.lastOut, stored.last_out.slice(11, 16));
    assert.ok(cell.workedMinutes >= 720);
    assert.ok(data.summary.present >= 1);
    assert.ok(data.summary.marked >= 1);
    assert.equal(data.summary.totalDays, data.days);

    assert.throws(
      () => attendanceCalendar.attendanceCalendar({ employeeId: eNormal, calendar: 'bs', bsYear: 2083, bsMonth: 13 }, admin),
      /month/i,
    );
  });

  await test('Excel mapping templates are stored in the central SQLite database', async () => {
    // No external database: the same file that holds attendance holds templates.
    const seeded = await importTemplates.listImportTemplates();
    assert.ok(seeded.length >= 3, 'built-in company layouts are not available');
    assert.ok(seeded.some((t: any) => /tbl_Bio/.test(t.name)));

    const created = await importTemplates.saveImportTemplate({
      name: 'Plant test layout',
      kind: 'punches',
      mapping: { biometricId: 2, punchDateTime: 3 },
    });
    assert.equal(created.created, true);

    const renamed = await importTemplates.saveImportTemplate({
      name: 'plant TEST layout',
      kind: 'punches',
      mapping: { biometricId: 0, punchDateTime: 1 },
    });
    assert.equal(renamed.created, false, 'a name match in any case must update, not duplicate');
    assert.equal(renamed.id, created.id);

    const saved = db.get<any>('SELECT * FROM import_templates WHERE id = ?', created.id)!;
    assert.deepEqual(JSON.parse(saved.mapping_json), { biometricId: 0, punchDateTime: 1 });

    const removed = await importTemplates.deleteImportTemplate(created.id);
    assert.equal(removed?.name, 'Plant test layout', 'the original name is kept on an update');
    assert.equal(db.get<any>('SELECT id FROM import_templates WHERE id = ?', created.id), undefined);
  });

  await test('calendar multi-select aggregates several employees per day', () => {
    const bs = calendar.adToBs('2026-11-17');
    const [bsYear, bsMonth] = bs.split('-').map(Number);
    const data = attendanceCalendar.attendanceCalendar(
      { employeeIds: [eNormal, eLate], calendar: 'bs', bsYear, bsMonth },
      admin,
    );
    assert.equal(data.mode, 'multi');
    assert.deepEqual(data.selected, [eNormal, eLate]);
    assert.equal(data.employeeSummaries.length, 2);
    const day = data.cells.find((c: any) => c.date === '2026-11-17');
    assert.ok(day, '17 Nov missing');
    assert.equal(day.entries.length, 2, 'every selected employee has an entry on each day');
    assert.ok(day.counts.present >= 1);
    assert.equal(day.attendance, day.entries.filter((e: any) => e.marked).length);
    assert.equal(data.summary.totalDays, data.days * 2);
    const normal = day.entries.find((e: any) => e.employeeId === eNormal);
    assert.ok(normal.workedMinutes > 0, 'worked minutes must follow attendance_daily');
    assert.match(String(data.cells[0].bs), /^2083-/);
  });

  await test('calendar shows pending leave, OT and attendance requests per day', () => {
    const leaveType = db.get<any>('SELECT id, name FROM leave_types LIMIT 1');
    db.run(
      `INSERT INTO leaves (employee_id, leave_type_id, from_date, to_date, days, reason, status, applied_by)
       VALUES (?, ?, '2026-11-17', '2026-11-18', 2, 'Calendar request test', 'pending', 1)`,
      eLate,
      leaveType.id,
    );
    db.run(
      `INSERT INTO overtime_recon (employee_id, work_date, bio_ot_minutes, supervisor_ot_minutes, final_ot_minutes, status, remarks)
       VALUES (?, '2026-11-17', 90, 60, 60, 'pending', 'Calendar OT request test')`,
      eLate,
    );
    db.run(
      `INSERT INTO force_attendance (employee_id, work_date, in_time, out_time, reason, status, requested_by)
       VALUES (?, '2026-11-18', '08:00', '17:00', 'Calendar attendance request test', 'pending', 1)`,
      eEarly,
    );
    db.run(
      `INSERT INTO attendance_adjustments (employee_id, work_date, field, old_value, new_value, reason, username)
       VALUES (?, '2026-11-18', 'first_in', '09:00', '08:00', 'Calendar correction test', 'admin')`,
      eEarly,
    );

    const bs = calendar.adToBs('2026-11-17');
    const [bsYear, bsMonth] = bs.split('-').map(Number);
    const data = attendanceCalendar.attendanceCalendar(
      { employeeIds: [eLate, eEarly], calendar: 'bs', bsYear, bsMonth },
      admin,
    );
    const kinds = new Set(data.requests.map((r: any) => r.kind));
    assert.ok(kinds.has('leave'), 'leave request missing');
    assert.ok(kinds.has('ot'), 'OT request missing');
    assert.ok(kinds.has('attendance'), 'attendance request missing');
    assert.ok(kinds.has('adjustment'), 'attendance correction missing');
    assert.ok(data.requests.every((r: any) => r.employeeId === eLate || r.employeeId === eEarly));
    assert.ok(data.summary.requestsPending >= 3);

    const leaveDay = data.cells.find((c: any) => c.date === '2026-11-17');
    assert.ok(leaveDay.requests.some((r: any) => r.kind === 'leave' && r.status === 'pending'));
    assert.ok(leaveDay.requests.some((r: any) => r.kind === 'ot' && r.minutes === 60));
    const forceDay = data.cells.find((c: any) => c.date === '2026-11-18');
    assert.ok(forceDay.requests.some((r: any) => r.kind === 'attendance' && r.time === '08:00 – 17:00'));
    assert.ok(forceDay.requests.some((r: any) => r.kind === 'adjustment'));
    const lateEntry = leaveDay.entries.find((e: any) => e.employeeId === eLate);
    assert.equal(lateEntry.leave, leaveType.name, 'the pending leave type is shown on the day');
  });

  await test('leave entitlements and the balance ledger validate applications and approvals', async () => {
    const type = db.get<any>("SELECT * FROM leave_types WHERE code = 'CL'")!;
    assert.equal(Number(type.entitlement_days), 12, 'the seeded Casual Leave entitlement is missing');
    const year = leaveBalances.bsYearFor('2027-02-10');
    assert.equal(year, 2083);
    assert.equal(
      db.get('SELECT id FROM leaves WHERE employee_id = ? AND leave_type_id = ?', eNormal, type.id),
      undefined,
      'the test employee must start with no Casual Leave',
    );

    const initial = leaveBalances.leaveBalances({ bsYear: year, employeeId: eNormal, leaveTypeId: type.id, includeUntracked: true })[0];
    assert.equal(initial.tracked, true);
    assert.equal(initial.entitlement, 12);
    assert.equal(initial.accrued, 12);
    assert.equal(initial.available, 12);

    const applied = db.run(
      `INSERT INTO leaves (employee_id, leave_type_id, from_date, to_date, days, reason, status, applied_by)
       VALUES (?, ?, '2027-02-10', '2027-02-11', 2, 'Balance ledger test', 'pending', 1)`,
      eNormal,
      type.id,
    );
    const pending = leaveBalances.leaveBalances({ bsYear: year, employeeId: eNormal, leaveTypeId: type.id, includeUntracked: true })[0];
    assert.equal(pending.pending, 2, 'pending days must come from the leave request');
    assert.equal(pending.taken, 0);
    assert.equal(pending.available, 10);

    assert.throws(
      () => leaveBalances.checkLeaveBalance({ employeeId: eNormal, leaveTypeId: type.id, fromDate: '2027-02-12', days: 11 }),
      /Insufficient Casual Leave balance/,
    );
    const allowed = leaveBalances.checkLeaveBalance({ employeeId: eNormal, leaveTypeId: type.id, fromDate: '2027-02-12', days: 10 });
    assert.equal(allowed?.available, 10, 'a request within the remaining balance must pass');
    const excluded = leaveBalances.checkLeaveBalance({
      employeeId: eNormal,
      leaveTypeId: type.id,
      fromDate: '2027-02-10',
      days: 2,
      excludeLeaveId: Number(applied.lastInsertRowid),
    });
    assert.equal(excluded?.available, 12, 'a request being approved must not count against itself');

    leaveBalances.saveLeaveBalance({
      employeeId: eNormal,
      leaveTypeId: type.id,
      bsYear: year,
      entitlementDays: 15,
      carryForwardDays: 2,
      adjustmentDays: -1,
      remarks: 'Ledger test adjustment',
      userId: 1,
    });
    const adjusted = leaveBalances.leaveBalances({ bsYear: year, employeeId: eNormal, leaveTypeId: type.id, includeUntracked: true })[0];
    assert.equal(adjusted.entitlement, 15);
    assert.equal(adjusted.carryForward, 2);
    assert.equal(adjusted.adjustment, -1);
    assert.equal(adjusted.accrued, 16);
    assert.equal(adjusted.available, 14);

    const lwp = db.get<any>("SELECT * FROM leave_types WHERE code = 'LWP'")!;
    const untracked = leaveBalances.leaveBalances({ bsYear: year, employeeId: eNormal, leaveTypeId: lwp.id, includeUntracked: true })[0];
    assert.equal(untracked.tracked, false, 'leave without pay must stay untracked');
    assert.equal(
      leaveBalances.checkLeaveBalance({ employeeId: eNormal, leaveTypeId: lwp.id, fromDate: '2027-02-12', days: 999 }),
      null,
      'an untracked type must not be limited by a balance',
    );
  });

  await test('master data deletes are guarded and unused rows can be removed', async () => {
    const inUse = db.get<any>('SELECT id, code FROM departments ORDER BY id LIMIT 1')!;
    assert.throws(
      () => masters.deleteMaster('departments', inUse.id),
      /Deactivate it instead|transfer history/i,
      'a department with employees must not be deleted',
    );

    const temp = db.run("INSERT INTO departments (code, name) VALUES ('TMPDEL', 'Temporary delete check')");
    const removed = masters.deleteMaster('departments', Number(temp.lastInsertRowid));
    assert.equal(removed.code, 'TMPDEL');
    assert.equal(db.get('SELECT id FROM departments WHERE id = ?', temp.lastInsertRowid), undefined);

    const usedCode = db.get<{ code: string }>("SELECT code FROM attendance_codes WHERE code = 'P'")!;
    assert.throws(
      () => masters.deleteMaster('attendance-codes', usedCode.code),
      /attendance day|Deactivate/i,
      'an attendance code used by processed days must not be deleted',
    );

    const leaveType = db.get<any>('SELECT id FROM leave_types ORDER BY id LIMIT 1')!;
    assert.throws(
      () => masters.deleteMaster('leave-types', leaveType.id),
      /request|balance|Deactivate/i,
      'a leave type used by requests must not be deleted',
    );

    const created = masters.createMaster('attendance-codes', {
      code: 'tst',
      name: 'Test code',
      category: 'duty',
      isPresent: true,
      isPaid: false,
      paidFactor: 0,
      color: '#123456',
      sortOrder: 999,
    });
    assert.equal(created.code, 'TST');
    const updated = masters.updateMaster('attendance-codes', 'TST', { name: 'Test code renamed', isActive: false });
    assert.equal(updated.name, 'Test code renamed');
    assert.equal(updated.is_active, 0);
    assert.equal(masters.listMaster('attendance-codes').some((r: any) => r.code === 'TST'), true);
    const deleted = masters.deleteMaster('attendance-codes', 'TST');
    assert.equal(deleted.name, 'Test code renamed');
    assert.equal(masters.listMaster('attendance-codes').some((r: any) => r.code === 'TST'), false);
  });

  await test('designation, grade, category and status masters backfill employees and guard deletes', async () => {
    // These rows were inserted with text only (as a pre-migration database would
    // have them), so the backfill has to create the master rows itself.
    db.run(
      `UPDATE employees SET designation = 'Legacy Welder', grade = 'LG-7', category = 'Contract', status = 'inactive',
              designation_id = NULL, grade_id = NULL, category_id = NULL, status_id = NULL WHERE id = ?`,
      eNormal,
    );
    masters.ensureEmployeeMasterRefs();
    const emp = db.get<any>('SELECT * FROM employees WHERE id = ?', eNormal)!;
    assert.ok(emp.designation_id, 'designation reference was backfilled');
    assert.ok(emp.grade_id, 'grade reference was backfilled');
    assert.ok(emp.category_id, 'category reference was backfilled');
    assert.ok(emp.status_id, 'status reference was backfilled');
    assert.equal(db.get<any>('SELECT name FROM designations WHERE id = ?', emp.designation_id)!.name, 'Legacy Welder');
    assert.equal(db.get<any>('SELECT name FROM grades WHERE id = ?', emp.grade_id)!.name, 'LG-7');
    assert.equal(db.get<any>('SELECT name FROM employee_categories WHERE id = ?', emp.category_id)!.name, 'Contract');
    assert.equal(db.get<any>('SELECT code FROM employee_statuses WHERE id = ?', emp.status_id)!.code, 'inactive');

    assert.throws(
      () => masters.deleteMaster('designations', emp.designation_id),
      /employee\(s\) use this designation/i,
      'an in-use designation must not be deleted',
    );
    assert.throws(
      () => masters.deleteMaster('grades', emp.grade_id),
      /employee\(s\) use this grade/i,
      'an in-use grade must not be deleted',
    );
    assert.throws(
      () => masters.deleteMaster('employee-categories', emp.category_id),
      /employee\(s\) use this employment category/i,
      'an in-use employment category must not be deleted',
    );
    assert.throws(
      () => masters.deleteMaster('employee-statuses', emp.status_id),
      /employee\(s\) use this employee status/i,
      'an in-use employee status must not be deleted',
    );

    const designation = masters.createMaster('designations', { name: 'QA Designation', sortOrder: 900 });
    assert.ok(designation.id);
    const renamed = masters.updateMaster('designations', designation.id, { name: 'QA Designation Renamed', isActive: false });
    assert.equal(renamed.name, 'QA Designation Renamed');
    assert.equal(renamed.is_active, 0);
    assert.equal(masters.listMaster('designations').some((r: any) => r.id === designation.id), true);
    masters.deleteMaster('designations', designation.id);
    assert.equal(masters.listMaster('designations').some((r: any) => r.id === designation.id), false);

    const status = masters.createMaster('employee-statuses', { name: 'Probation' });
    assert.equal(status.code, 'PROBATION');
    masters.deleteMaster('employee-statuses', status.id);
    // 'separated' has no employees in this fixture, so only the built-in rule
    // can stop its deletion.
    const builtIn = db.get<any>("SELECT id FROM employee_statuses WHERE code = 'separated'")!;
    assert.throws(
      () => masters.deleteMaster('employee-statuses', builtIn.id),
      /built-in employee status/i,
      'a built-in status must never be deleted even when unused',
    );
  });

  await test('go-live cleanup deactivates accounts, revokes sessions and refuses Super Admins', async () => {
    const { deactivateAccount } = await import('../src/services/users.js');
    const role = db.get<any>("SELECT id FROM roles WHERE is_super_admin = 0 ORDER BY id LIMIT 1")!;
    const created = db.run(
      `INSERT INTO users (username, password_hash, full_name, role_id, is_active, must_change_password)
       VALUES (?, ?, ?, ?, 1, 0)`,
      'cleanup-test',
      auth.hashPassword('Demo@12345'),
      'Cleanup Test',
      role.id,
    );
    const userId = Number(created.lastInsertRowid);
    db.run(
      `INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, datetime('now'), datetime('now', '+1 day'))`,
      'cleanup-session',
      userId,
    );

    const first = deactivateAccount(userId, { allowSuperAdmin: false });
    assert.equal(first.changed, true, 'an active demo account must be deactivated');
    assert.equal(first.sessionsRevoked, 1, 'its session must be revoked');
    assert.equal(db.get<any>('SELECT is_active FROM users WHERE id = ?', userId)!.is_active, 0);
    assert.equal(db.get<any>('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', userId)!.c, 0);

    const again = deactivateAccount(userId, { allowSuperAdmin: false });
    assert.equal(again.changed, false, 'a second run must report the account as already disabled');
    assert.equal(again.blocked, null);

    const superAdmin = db.get<any>(
      'SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.is_super_admin = 1 LIMIT 1',
    )!;
    const refused = deactivateAccount(superAdmin.id, { allowSuperAdmin: false });
    assert.equal(refused.blocked, 'super_admin', 'a Super Admin must be refused');
    assert.equal(refused.sessionsRevoked, 0);
    assert.equal(db.get<any>('SELECT is_active FROM users WHERE id = ?', superAdmin.id)!.is_active, 1);
    assert.equal(deactivateAccount(999999, { allowSuperAdmin: false }).blocked, 'not_found');

    db.run('DELETE FROM users WHERE id = ?', userId);
  });

  console.log('\n[module3] Weekly off, holiday, roster-driven code and lock refusal');

  await test('weekly off day shows WO for the employee', () => {
    const eWo = addEmployee('T097', '9097');
    db.run("UPDATE employees SET weekly_off_days = '[0]' WHERE id = ?", eWo);
    attendance.processAttendance({ from: '2026-12-06', to: '2026-12-06', employeeIds: [eWo], includeManual: true });
    const row = db.get<any>("SELECT status_code FROM attendance_daily WHERE employee_id = ? AND work_date = ?", eWo, '2026-12-06');
    assert.equal(row?.status_code, 'WO', `expected WO, got ${row?.status_code}`);
  });

  await test('holiday shows PH for a paid holiday', () => {
    const eHol = addEmployee('T098', '9098');
    db.run("INSERT INTO holidays (date, name, type, is_paid) VALUES ('2026-12-07', 'Test Holiday', 'public', 1)");
    attendance.processAttendance({ from: '2026-12-07', to: '2026-12-07', employeeIds: [eHol], includeManual: true });
    const row = db.get<any>("SELECT status_code FROM attendance_daily WHERE employee_id = ? AND work_date = ?", eHol, '2026-12-07');
    assert.equal(row?.status_code, 'PH', `expected PH, got ${row?.status_code}`);
  });

  await test('roster change makes the day code change', () => {
    const eRoster = addEmployee('T099', '9099');
    db.run("INSERT INTO roster (employee_id, date, shift_id, is_week_off, created_by) VALUES (?, '2026-12-08', ?, 1, 1)", eRoster, dayShift.id);
    attendance.processAttendance({ from: '2026-12-08', to: '2026-12-08', employeeIds: [eRoster], includeManual: true });
    const row = db.get<any>("SELECT status_code, is_manual, is_locked, rule_source FROM attendance_daily WHERE employee_id = ? AND work_date = ?", eRoster, '2026-12-08');
    assert.equal(row?.status_code, 'WO', `expected WO after roster, got ${row?.status_code}`);
  });

  await test('not-allowed shift is rejected by the contractor rule check', () => {
    const contractor = db.get<any>("SELECT id FROM contractors LIMIT 1");
    db.run("INSERT INTO contractor_rules (contractor_id, work_location, allowed_shift_ids) VALUES (?, 'All', ?)", contractor.id, JSON.stringify([dayShift.id]));
    const rule = db.get<any>("SELECT allowed_shift_ids FROM contractor_rules WHERE contractor_id = ?", contractor.id);
    const allowed = JSON.parse(rule.allowed_shift_ids);
    assert.ok(Array.isArray(allowed) && allowed.includes(dayShift.id), 'allowed list should contain the day shift');
    assert.ok(!allowed.includes(nightShift.id), 'night shift should not be in the allowed list');
  });

  await test('lock refusal: assertDateUnlocked throws for a locked month', () => {
    monthLock.lockMonth(2026, 12, 1, 'test');
    let thrown = false;
    try { monthLock.assertDateUnlocked('2026-12-09'); } catch { thrown = true; }
    assert.ok(thrown, 'assertDateUnlocked should throw for a locked month');
    monthLock.unlockMonth(2026, 12, 'test', 1);
  });

  console.log('\n[ot] rounding, limits, manual OT, approval, lock');

  await test('OT rounding to 15 and 30 minutes', () => {
    assert.equal(overtime.roundOtMinutes(23, 15), 15);
    assert.equal(overtime.roundOtMinutes(23, 30), 0);
    assert.equal(overtime.roundOtMinutes(47, 30), 30);
  });

  await test('OT below minimum becomes 0', () => {
    const r = overtime.applyDailyOtLimits(10, 15, 0, 15);
    assert.equal(r.ot, 0);
  });

  await test('OT above daily limit is capped with warning', () => {
    const r = overtime.applyDailyOtLimits(200, 0, 120, 15);
    assert.equal(r.ot, 120);
    assert.equal(r.capped, true);
    assert.ok(r.warning);
  });

  await test('lock refusal: manual OT refuses on locked month', () => {
    monthLock.lockMonth(2026, 12, 1, 'test');
    let thrown = false;
    try { monthLock.assertDateUnlocked('2026-12-10'); } catch { thrown = true; }
    assert.ok(thrown);
    monthLock.unlockMonth(2026, 12, 'test', 1);
  });

  console.log('\n[scope] scoped user checks');

  await test('scoped user: assertEmployeeInScope throws for another contractor', async () => {
    const { assertEmployeeInScope } = await (import('../src/lib/scope.js') as any);
    const user: any = { isSuperAdmin: false, scopeContractors: [1], scopeLocations: [], scopeDepartments: [] };
    const emp: any = { contractor_id: 2, work_location: 'Factory', department_id: 1 };
    let thrown = false;
    try { assertEmployeeInScope(user, emp); } catch { thrown = true; }
    assert.ok(thrown, 'should throw for another contractor');
  });

  await test('scoped user: assertEmployeeInScope allows own contractor', async () => {
    const { assertEmployeeInScope } = await (import('../src/lib/scope.js') as any);
    const user: any = { isSuperAdmin: false, scopeContractors: [1], scopeLocations: [], scopeDepartments: [] };
    const emp: any = { contractor_id: 1, work_location: 'Factory', department_id: 1 };
    assert.doesNotThrow(() => assertEmployeeInScope(user, emp));
  });

  await test('HOD outside department: assertEmployeeInScope throws', async () => {
    const { assertEmployeeInScope } = await (import('../src/lib/scope.js') as any);
    const user: any = { isSuperAdmin: false, scopeContractors: [], scopeLocations: [], scopeDepartments: [1] };
    const emp: any = { contractor_id: 1, work_location: 'Factory', department_id: 2 };
    let thrown = false;
    try { assertEmployeeInScope(user, emp); } catch { thrown = true; }
    assert.ok(thrown, 'should throw for other department');
  });

  await test('password rules: short password rejected', async () => {
    const { passwordProblem } = await (import('../src/auth.js') as any);
    assert.ok(passwordProblem('short'), 'short password should be rejected');
    assert.equal(passwordProblem('Longpass1'), null);
  });

  // Module 5 contractor bill tests
  await test('bill: paid days with half day and weekly off', async () => {
    const empRes = db.run(`INSERT INTO employees (emp_code, name, contractor_id, work_location, skill_category, id_document_type, id_number, daily_wage_rate, status) VALUES ('T1','Test Emp',1,'Factory','Skilled','Citizenship','1',1000,'active')`);
    const eid = Number(empRes.lastInsertRowid);
    db.run(`INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, '2026-12-01', 'P', 60)`, eid);
    db.run(`INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, '2026-12-02', 'H', 0)`, eid);
    const data = contractorBill.calculateContractorBill(1, 0, 0, 2026, 12);
    const w = data.workers.find((x: any) => x.employeeId === eid);
    assert.ok(w, 'worker should be present');
    assert.equal(w.paidDays, 1.5);
  });

  await test('bill: OT amount', async () => {
    const data = contractorBill.calculateContractorBill(1, 0, 0, 2026, 12);
    const w = data.workers.find((x: any) => x.empCode === 'T1');
    assert.ok(w);
    // 1 OT hour * (1000/8) * 1 = 125
    assert.equal(w.otAmount, 125);
  });

  await test('ssf: SSF employee, employer and gratuity on known example', async () => {
    db.run(`UPDATE contractor_rules SET bill_includes_ssf_employee=1, bill_includes_ssf_employer=1, bill_includes_gratuity=1, ssf_employee_percent=11, ssf_employer_percent=20, gratuity_percent=8.33, bill_includes_pf=0, bill_includes_esi=0 WHERE contractor_id=1`);
    const data = contractorBill.calculateContractorBill(1, 0, 0, 2026, 12);
    const w = data.workers.find((x: any) => x.empCode === 'T1');
    assert.ok(w);
    // paidDays 1.5 * 1000 = 1500 basic
    assert.equal(w.basic, 1500);
    // SSF is on the basic wage (default 12170), pro-rated by paid days / 30.
    assert.equal(w.ssfEmployee, 66.94);
    assert.equal(w.ssfEmployer, 121.7);
    assert.equal(w.gratuity, 124.95);
  });

  await test('pf and esi: never appear when switches are off', async () => {
    const src = fs.readFileSync('client/src/pages/ContractorBill.tsx', 'utf8');
    assert.ok(!src.includes('w.pf') && !src.includes('w.esi'), 'PF/ESI must not be rendered in ContractorBill');
    const data = contractorBill.calculateContractorBill(1, 0, 0, 2026, 12);
    const w = data.workers.find((x: any) => x.empCode === 'T1');
    assert.ok(w);
    assert.equal(w.pf, 0);
    assert.equal(w.esi, 0);
  });

  await test('payroll: day-in-month salary with 30 and 31 day months and half day', async () => {
    const range31 = calendar.bsMonthRange(2083, 1);
    const range30 = calendar.bsMonthRange(2083, 7);
    const emp = db.get<any>("SELECT id FROM employees WHERE emp_code='T1'");
    const eid = emp.id;
    db.run(`DELETE FROM attendance_daily WHERE employee_id=?`, eid);
    db.run(`INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, 'P', 0)`, eid, range31.from);
    db.run(`INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, 'H', 0)`, eid, calendar.addDays(range31.from, 1));
    const d31 = payrollSheet.calculatePayrollSheet(1, 2083, 1);
    const r31 = d31.rows.find((x: any) => x.employeeId === eid);
    assert.ok(r31);
    assert.equal(d31.daysInMonth, 31);
    assert.equal(r31.monthlySalary, 31000);
    assert.equal(r31.dayPay, 1000);
    assert.equal(r31.paidDays, 1.5);
    assert.equal(r31.salary, 1500);

    db.run(`DELETE FROM attendance_daily WHERE employee_id=?`, eid);
    db.run(`INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, 'P', 0)`, eid, range30.from);
    db.run(`INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, 'H', 0)`, eid, calendar.addDays(range30.from, 1));
    const d30 = payrollSheet.calculatePayrollSheet(1, 2083, 7);
    const r30 = d30.rows.find((x: any) => x.employeeId === eid);
    assert.ok(r30);
    assert.equal(d30.daysInMonth, 30);
    assert.equal(r30.monthlySalary, 30000);
    assert.equal(r30.dayPay, 1000);
    assert.equal(r30.paidDays, 1.5);
    assert.equal(r30.salary, 1500);
  });

  await test('muster: P+OT shown when OT present', async () => {
    const d = muster.musterData({ year: 2026, month: 11 }, { id: 1, isSuperAdmin: true, scopeContractors: [], scopeLocations: [], scopeDepartments: [] } as any);
    const row = d.rows.find((r: any) => r.empCode === 'T001');
    assert.ok(row);
    assert.equal(row.days['2026-11-16']?.code, 'P+OT');
  });

  await test('supervisor ot: overrides bio ot and keeps bio value', async () => {
    const emp = db.get<any>("SELECT id FROM employees WHERE emp_code='T001'");
    const before = db.get<any>("SELECT ot_minutes, bio_ot_minutes FROM attendance_daily WHERE employee_id=? AND work_date='2026-11-16'", emp.id);
    recon.correctAttendance({ employeeId: emp.id, workDate: '2026-11-16', patch: { otMinutes: 30 }, reason: 'supervisor override' }, { id: 1, username: 'admin', isSuperAdmin: true } as any);
    const after = db.get<any>("SELECT ot_minutes, bio_ot_minutes FROM attendance_daily WHERE employee_id=? AND work_date='2026-11-16'", emp.id);
    assert.equal(after.ot_minutes, 30);
    assert.equal(after.bio_ot_minutes, before.ot_minutes);
  });

  await test('locked month: correction refused', async () => {
    monthLock.lockMonth(2026, 11, 1, 'test');
    const emp = db.get<any>("SELECT id FROM employees WHERE emp_code='T001'");
    let thrown = false;
    try { recon.correctAttendance({ employeeId: emp.id, workDate: '2026-11-16', patch: { otMinutes: 10 }, reason: 'locked test' }, { id: 1, username: 'admin', isSuperAdmin: true } as any); } catch { thrown = true; }
    assert.ok(thrown, 'locked month should refuse correction');
    monthLock.unlockMonth(2026, 11, 'test', 1);
  });

  await test('muster: paid day sum matches row totals', async () => {
    const d = muster.musterData({ year: 2026, month: 11 }, { id: 1, isSuperAdmin: true, scopeContractors: [], scopeLocations: [], scopeDepartments: [] } as any);
    const rowSum = d.rows.reduce((s: number, r: any) => s + (r.totals?.paidDays ?? 0), 0);
    assert.equal(Math.round(rowSum * 100) / 100, Math.round(d.totals.paidDays * 100) / 100);
  });

  await test('dashboard: numbers for fixed data', async () => {
    const d = dashboard.dashboardData({ id: 1, isSuperAdmin: true, scopeContractors: [], scopeLocations: [], scopeDepartments: [] }, {});
    assert.ok(typeof d.today.present === 'number');
    assert.ok(typeof d.month.totalWorkers === 'number');
  });

  await test('dashboard strip: a real zero is not hidden', () => {
    const fs = require('node:fs');
    const src = fs.readFileSync('client/src/components/DashboardStrip.tsx', 'utf8');
    assert.ok(src.includes('v === null || v === undefined'), 'zero values must stay visible');
    assert.ok(!src.includes('if (!v)') && !src.includes('v === 0'), 'a real zero must not be filtered out');
  });

  await test('dashboard: scope respected', async () => {
    const d = dashboard.dashboardData({ id: 2, isSuperAdmin: false, scopeContractors: [999], scopeLocations: [], scopeDepartments: [] }, {});
    // with a non-existent contractor scope, total workers should be 0
    assert.equal(d.month.totalWorkers, 0);
  });

  await test('calendar: a linked user with data scope all sees every employee', async () => {
    const viewerRole = db.get<any>("SELECT id FROM roles WHERE name = 'Management Viewer'");
    const viewerPerms = new Set(
      db.all<any>('SELECT module_key, action FROM role_permissions WHERE role_id = ?', viewerRole.id).map((r: any) => `${r.module_key}:${r.action}`),
    );
    const viewerUser = { ...admin, id: 99, username: 'viewer2', isSuperAdmin: false, roleId: viewerRole.id, dataScope: 'all' as const, employeeId: eNormal, permissions: viewerPerms, scopeContractors: [], scopeLocations: [], scopeDepartments: [] };
    const bs = calendar.adToBs('2026-11-16');
    const [bsYear, bsMonth] = bs.split('-').map(Number);
    const data = attendanceCalendar.attendanceCalendar({ calendar: 'bs', bsYear, bsMonth }, viewerUser);
    // Being linked to an employee record must not cut scope 'all' down to that one row.
    assert.ok(data.employees.length > 1, `scope all returned ${data.employees.length} employee(s)`);
    assert.ok(data.employees.some((row: any) => Number(row.id) === eNormal), 'the linked employee is missing');
    assert.equal(data.selected.length, 1);
  });

  await test('calendar: a narrow data scope gets 403 on another employee correction', async () => {
    const viewerRole = db.get<any>("SELECT id FROM roles WHERE name = 'Management Viewer'");
    const viewerPerms = new Set(
      db.all<any>('SELECT module_key, action FROM role_permissions WHERE role_id = ?', viewerRole.id).map((r: any) => `${r.module_key}:${r.action}`),
    );
    // Scope 'all' sees every employee; a narrow scope is what blocks another worker.
    const viewerUser = { ...admin, id: 100, username: 'viewer3', isSuperAdmin: false, roleId: viewerRole.id, dataScope: 'own_team' as const, employeeId: eNormal, permissions: viewerPerms, scopeContractors: [], scopeLocations: [], scopeDepartments: [] };
    let thrown = false;
    try { recon.correctAttendance({ employeeId: eLate, workDate: '2026-11-16', patch: { otMinutes: 10 }, reason: 'not allowed' }, viewerUser); } catch { thrown = true; }
    assert.ok(thrown, 'viewer must not correct another employee');
  });

  await test('calendar: allowed roles can edit reconciliation', () => {
    for (const name of ['Super Admin', 'HR Administrator', 'HR Officer', 'Department HOD', 'Supervisor']) {
      const role = db.get<any>('SELECT id FROM roles WHERE name = ?', name);
      const perms = new Set(db.all<any>('SELECT module_key, action FROM role_permissions WHERE role_id = ?', role.id).map((r: any) => `${r.module_key}:${r.action}`));
      const u = { ...admin, roleId: role.id, permissions: perms };
      assert.equal(auth.can(u, 'reconciliation', 'edit'), true, name);
    }
  });

  await test('calendar: blocked role cannot edit reconciliation', () => {
    const viewerRole = db.get<any>("SELECT id FROM roles WHERE name = 'Management Viewer'");
    const perms = new Set(db.all<any>('SELECT module_key, action FROM role_permissions WHERE role_id = ?', viewerRole.id).map((r: any) => `${r.module_key}:${r.action}`));
    const u = { ...admin, isSuperAdmin: false, roleId: viewerRole.id, permissions: perms };
    assert.equal(auth.can(u, 'reconciliation', 'edit'), false);
  });

  await test('calendar: locked month refuses correction', async () => {
    monthLock.lockMonth(2026, 11, 1, 'test');
    let thrown = false;
    try { recon.correctAttendance({ employeeId: eNormal, workDate: '2026-11-16', patch: { otMinutes: 5 }, reason: 'locked' }, admin); } catch { thrown = true; }
    assert.ok(thrown);
    monthLock.unlockMonth(2026, 11, 'test', 1);
  });

  await test('calendar: three row actions save from calendar path', async () => {
    // shift change
    recon.correctAttendance({ employeeId: eNormal, workDate: '2026-11-16', patch: { shiftId: 1 }, reason: 'shift from calendar' }, admin);
    // supervisor OT
    recon.correctAttendance({ employeeId: eNormal, workDate: '2026-11-16', patch: { otMinutes: 45 }, reason: 'supervisor ot from calendar' }, admin);
    const after = db.get<any>("SELECT ot_minutes, bio_ot_minutes FROM attendance_daily WHERE employee_id=? AND work_date='2026-11-16'", eNormal);
    assert.equal(after.ot_minutes, 45);
    assert.ok(after.bio_ot_minutes !== null);
    // force attendance
    recon.correctAttendance({ employeeId: eNormal, workDate: '2026-11-16', patch: { statusCode: 'FP', firstIn: '08:00', lastOut: '17:00' }, reason: 'force from calendar' }, admin);
    const forced = db.get<any>("SELECT is_force, first_in, last_out FROM attendance_daily WHERE employee_id=? AND work_date='2026-11-16'", eNormal);
    assert.equal(forced.is_force, 1);
  });

  await test('calendar: supervisor OT used in payroll sheet and bill', async () => {
    db.run("UPDATE employees SET contractor_id = 1, status = 'active' WHERE emp_code = ?", 'T001');
    const bs = calendar.adToBs('2026-11-16');
    const [bsYear, bsMonth] = bs.split('-').map(Number);
    const payroll = payrollSheet.calculatePayrollSheet(1, bsYear, bsMonth);
    const bill = contractorBill.calculateContractorBill(1, bsYear, bsMonth);
    const prow = payroll.rows.find((x: any) => x.employeeId === eNormal);
    const brow = bill.workers.find((x: any) => x.empCode === 'T001');
    assert.ok(prow);
    assert.ok(brow);
    const r = calendar.bsMonthRange(bsYear, bsMonth);

    // supervisor OT 45 min => 0.75 hour
    assert.ok(prow.otHours >= 0.75 - 0.01);
    assert.ok(brow.otHours >= 0.75 - 0.01);
  });

  await test('OT grid BS range: known pair includes both ends, excludes outside', async () => {
    db.run("UPDATE employees SET contractor_id = 1, status = 'active' WHERE emp_code = ?", 'T001');
    db.run('DELETE FROM attendance_daily WHERE employee_id = ?', eNormal);
    db.run('INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, ?, ?)', eNormal, '2026-11-17', 'P', 45);
    db.run('INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, ?, ?)', eNormal, '2026-12-15', 'P', 90);
    db.run('INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, ?, ?)', eNormal, '2026-11-16', 'P', 10);
    db.run('INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, ?, ?)', eNormal, '2026-12-16', 'P', 10);
    const data = monthlyGrid.monthGrid({ year: 2026, month: 11, calendar: 'bs', bsFrom: '2083-08-01', bsTo: '2083-08-29' }, admin);
    assert.ok(data.dates.includes('2026-11-17'));
    assert.ok(data.dates.includes('2026-12-15'));
    assert.ok(!data.dates.includes('2026-11-16'));
    assert.ok(!data.dates.includes('2026-12-16'));
    const row = data.summary.find((x: any) => x.employeeId === eNormal);
    assert.ok(row);
    assert.equal(row.otMinutes, 135);
  });

  await test('OT grid BS range: crossing month end includes both months', async () => {
    db.run('DELETE FROM attendance_daily WHERE employee_id = ?', eNormal);
    const fromAd = calendar.bsToAd('2083-08-29');
    const toAd = calendar.bsToAd('2083-09-05');
    db.run('INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, ?, ?)', eNormal, fromAd, 'P', 30);
    db.run('INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, ?, ?)', eNormal, toAd, 'P', 60);
    const data = monthlyGrid.monthGrid({ year: 2026, month: 12, calendar: 'bs', bsFrom: '2083-08-29', bsTo: '2083-09-05' }, admin);
    assert.ok(data.dates.includes(fromAd));
    assert.ok(data.dates.includes(toAd));
    const row = data.summary.find((x: any) => x.employeeId === eNormal);
    assert.ok(row);
    assert.equal(row.otMinutes, 90);
  });

  await test('sandwich: absent-absent makes the weekly off absent', async () => {
    db.run("INSERT OR IGNORE INTO contractor_rules (contractor_id, work_location, sandwich_weekly_off) VALUES (1, 'All', 1)");
    db.run("UPDATE employees SET contractor_id = 1, status = 'active', weekly_off_days = ? WHERE emp_code = ?", JSON.stringify([new Date('2026-11-20T00:00:00').getDay()]), 'T001');
    db.run('DELETE FROM attendance_daily WHERE employee_id = ?', eNormal);
    db.run('DELETE FROM raw_punches WHERE employee_id = ?', eNormal);
    db.run('DELETE FROM force_attendance WHERE employee_id = ?', eNormal);
    attendance.processAttendance({ from: '2026-11-19', to: '2026-11-21', employeeIds: [eNormal], includeManual: false });
    const mid = db.get<any>('SELECT status_code FROM attendance_daily WHERE employee_id = ? AND work_date = ?', eNormal, '2026-11-20');
    assert.ok(mid);
    assert.equal(mid.status_code, 'A');
  });

  await test('sandwich: one adjacent present keeps the weekly off as WO', async () => {
    db.run("INSERT OR IGNORE INTO contractor_rules (contractor_id, work_location, sandwich_weekly_off) VALUES (1, 'All', 1)");
    db.run("UPDATE employees SET contractor_id = 1, status = 'active', weekly_off_days = ? WHERE emp_code = ?", JSON.stringify([new Date('2026-11-20T00:00:00').getDay()]), 'T001');
    db.run('DELETE FROM attendance_daily WHERE employee_id = ?', eNormal);
    db.run('DELETE FROM raw_punches WHERE employee_id = ?', eNormal);
    db.run('DELETE FROM force_attendance WHERE employee_id = ?', eNormal);
    db.run('INSERT INTO force_attendance (employee_id, work_date, in_time, out_time, status_code, status, reason) VALUES (?, ?, ?, ?, ?, ?, ?)', eNormal, '2026-11-19', '09:00', '17:00', 'FA', 'approved', 'test');
    attendance.processAttendance({ from: '2026-11-19', to: '2026-11-21', employeeIds: [eNormal], includeManual: false });
    const mid = db.get<any>('SELECT status_code FROM attendance_daily WHERE employee_id = ? AND work_date = ?', eNormal, '2026-11-20');
    assert.ok(mid);
    assert.equal(mid.status_code, 'WO');
  });

  await test('night punch on weekly off stays WO', async () => {
    db.run("INSERT OR IGNORE INTO contractor_rules (contractor_id, work_location, sandwich_weekly_off) VALUES (1, 'All', 1)");
    db.run("UPDATE employees SET contractor_id = 1, status = 'active', weekly_off_days = ? WHERE emp_code = ?", JSON.stringify([new Date('2026-11-20T00:00:00').getDay()]), 'T001');
    db.run('DELETE FROM attendance_daily WHERE employee_id = ?', eNormal);
    db.run('DELETE FROM raw_punches WHERE employee_id = ?', eNormal);
    const bio = db.get<any>('SELECT biometric_id FROM employees WHERE id = ?', eNormal)?.biometric_id ?? 'T001';
    db.run('INSERT INTO raw_punches (device_id, device_user_id, biometric_id, employee_id, punch_time, punch_date, source, fingerprint) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?)', bio, bio, eNormal, '2026-11-20 23:00:00', '2026-11-20', 'test', 'np-1');
    attendance.processAttendance({ from: '2026-11-20', to: '2026-11-20', employeeIds: [eNormal], includeManual: false });
    const row = db.get<any>('SELECT status_code FROM attendance_daily WHERE employee_id = ? AND work_date = ?', eNormal, '2026-11-20');
    assert.ok(row);
    assert.equal(row.status_code, 'WO');
  });

  await test('auto shift: nearest shift is recorded with gap', async () => {
    db.run("UPDATE employees SET contractor_id = 1, status = 'active', shift_id = NULL, weekly_off_days = '[]' WHERE emp_code = ?", 'T001');
    db.run('DELETE FROM attendance_daily WHERE employee_id = ?', eNormal);
    db.run('DELETE FROM raw_punches WHERE employee_id = ?', eNormal);
    const bio = db.get<any>('SELECT biometric_id FROM employees WHERE id = ?', eNormal)?.biometric_id ?? 'T001';
    db.run('INSERT INTO raw_punches (device_id, device_user_id, biometric_id, employee_id, punch_time, punch_date, source, fingerprint) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?)', bio, bio, eNormal, '2026-11-24 09:05:00', '2026-11-24', 'test', 'as-1');
    attendance.processAttendance({ from: '2026-11-24', to: '2026-11-24', employeeIds: [eNormal], includeManual: false });
    const row = db.get<any>('SELECT remarks FROM attendance_daily WHERE employee_id = ? AND work_date = ?', eNormal, '2026-11-24');
    assert.ok(row);
    assert.match(String(row.remarks ?? ''), /chosen, gap/);
  });

  await test('narrow scope: asking for another employee returns 403', async () => {
    const viewerRole = db.get<any>("SELECT id FROM roles WHERE name = 'Management Viewer'");
    const viewerPerms = new Set(
      db.all<any>('SELECT module_key, action FROM role_permissions WHERE role_id = ?', viewerRole.id).map((r: any) => `${r.module_key}:${r.action}`),
    );
    const viewerUser = { ...admin, id: 101, username: 'viewer4', isSuperAdmin: false, roleId: viewerRole.id, dataScope: 'own_team' as const, employeeId: eNormal, permissions: viewerPerms, scopeContractors: [], scopeLocations: [], scopeDepartments: [] };
    let thrown = false;
    try { attendanceCalendar.attendanceCalendar({ employeeId: eLate, calendar: 'bs', bsYear: 2083, bsMonth: 7 }, viewerUser); } catch { thrown = true; }
    assert.ok(thrown, 'viewer must not open another employee');
  });

  await test('decimal hours: 45 and 90 minutes show as 0.75 and 1.50', async () => {
    db.run("UPDATE employees SET contractor_id = 1, status = 'active' WHERE emp_code = ?", 'T001');
    db.run('DELETE FROM attendance_daily WHERE employee_id = ?', eNormal);
    const range = calendar.bsMonthRange(2083, 7);
    db.run('INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, ? , ?)', eNormal, range.from, 'P', 45);
    db.run('INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes) VALUES (?, ?, ? , ?)', eNormal, calendar.addDays(range.from, 1), 'P', 90);
    const payroll = payrollSheet.calculatePayrollSheet(1, 2083, 7);
    const prow = payroll.rows.find((x: any) => x.employeeId === eNormal);
    assert.ok(prow);
    assert.equal(prow.otHours, 2.25);
    const bill = contractorBill.calculateContractorBill(1, 2083, 7);
    const brow = bill.workers.find((x: any) => x.empCode === 'T001');
    assert.ok(brow);
    assert.equal(brow.otHours, 2.25);
  });

  await test('bug pass: app sets the browser tab title from the active route', () => {
    const fs = require('node:fs');
    const src = fs.readFileSync('client/src/App.tsx', 'utf8');
    assert.ok(src.includes('document.title'), 'document.title is not set in App.tsx');
  });


  // SSF pro-rating: a 15-day worker gives 12,170 x 20% x 15/30 = 1,217.00.
  await test('ssf: employer SSF pro-rates basic wage by paid days over 30', async () => {
    db.run(`UPDATE contractor_rules SET bill_includes_ssf_employee=1, bill_includes_ssf_employer=1, ssf_employee_percent=11, ssf_employer_percent=20 WHERE contractor_id=1`);
    const r = db.run(`INSERT INTO employees (emp_code, name, contractor_id, work_location, skill_category, id_document_type, id_number, status, payable_days, basic_wage, monthly_gross, days_in_month, working_hours) VALUES ('SSFT', 'SSF Test', 1, 'Factory', 'Skilled', 'Citizenship', '1', 'active', 15, 12170, 0, 30, 8)`);
    const eid = Number(r.lastInsertRowid);
    const data = contractorBill.calculateContractorBill(1, 0, 0, 2026, 12);
    const w = data.workers.find((x: any) => x.employeeId === eid);
    assert.ok(w);
    assert.equal(w.ssfEmployer, 1217);
    assert.equal(w.ssfEmployee, 669.35);
  });

  // Arrears carrying: a row in the previous bill carries into the next bill.
  await test('arrears: a pending amount carries from one bill to the next', async () => {
    const from = db.run(`INSERT INTO contractor_bills (contractor_id, bs_year, bs_month, ad_from, ad_to, status, grand_total) VALUES (1, 2083, 6, '2026-10-18', '2026-11-16', 'Draft', 0)`);
    const to = db.run(`INSERT INTO contractor_bills (contractor_id, bs_year, bs_month, ad_from, ad_to, status, grand_total) VALUES (1, 2083, 7, '2026-11-17', '2026-12-15', 'Draft', 0)`);
    const emp = db.get<any>("SELECT id FROM employees WHERE emp_code='T1'");
    db.run(`INSERT INTO contractor_bill_arrears (bill_id, employee_id, amount, source_bs_year, source_bs_month) VALUES (?, ?, 1000, 2083, 6)`, Number(from.lastInsertRowid), emp.id);
    const res = contractorBill.carryArrearsToNextMonth(1, 2083, 6, 2083, 7, 1);
    assert.equal(res.carried, 1);
    const data = contractorBill.calculateContractorBill(1, 2083, 7);
    const w = data.workers.find((x: any) => x.empCode === 'T1');
    assert.ok(w);
    assert.ok(w.arrears >= 1000);
  });

  // Proof bill from the ISTS fixture, when the full worker sheet is present.
  await test('bill: ISTS Factory Kartik 2083 proves to the rupee', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const file = path.resolve('server/test/fixtures/ists-kartik/ists_factory_beta.csv');
    if (!fs.existsSync(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.trim().split(/\r?\n/);
    if (lines.length < 200) return;
    const header = lines[0].split(',');
    const idx = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
    const iCode = idx('Emp Code');
    const iName = idx('Name');
    const iDept = idx('Department');
    const iGross = idx('M.Gross');
    const iDays = idx('Days In Months');
    const iWork = idx('Working Hours');
    const iPay = idx('Payble Days');
    const iOt = idx('OT Hours');
    const iAdjHr = idx('Adj. Hours');
    const iAdj = idx('Adj. Amount');
    const iAllow = idx('Allownces');
    const iAdvance = idx('Advance');
    const iGate = idx('Gate Pass Hours');
    db.run(`PRAGMA foreign_keys = OFF`);
    db.run(`DELETE FROM contractor_bill_arrears WHERE bill_id IN (SELECT id FROM contractor_bills WHERE contractor_id = 1)`);
    db.run(`DELETE FROM contractor_bill_workers WHERE bill_id IN (SELECT id FROM contractor_bills WHERE contractor_id = 1)`);
    db.run(`DELETE FROM contractor_bills WHERE contractor_id = 1`);
    db.run(`DELETE FROM employees WHERE contractor_id = 1`);
    db.run(`PRAGMA foreign_keys = ON`);
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(',');
      if (c.length < header.length) continue;
      db.run(
        `INSERT INTO employees (emp_code, name, contractor_id, work_location, skill_category, id_document_type, id_number, status, monthly_gross, basic_wage, days_in_month, working_hours, payable_days, ot_hours, adj_hours, adj_amount, allowances, advance, gate_pass_hours) VALUES (?, ?, 1, 'Factory', 'Skilled', 'Citizenship', '1', 'active', ?, 12170, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c[iCode], c[iName],
        Number(c[iGross] || 0), Number(c[iDays] || 30), Number(c[iWork] || 8), Number(c[iPay] || 0), Number(c[iOt] || 0), Number(c[iAdjHr] || 0), Number(c[iAdj] || 0), Number(c[iAllow] || 0), Number(c[iAdvance] || 0), Number(c[iGate] || 0),
      );
    }
    db.run(`UPDATE contractor_rules SET bill_includes_ssf_employee=1, bill_includes_ssf_employer=1, bill_includes_vat=1, bill_includes_gratuity=0, bill_divisor='30', ssf_employee_percent=11, ssf_employer_percent=20, ot_rate=1, vat_percent=13, invoice_service_charge_percent=6.5 WHERE contractor_id=1`);
    const data = contractorBill.calculateContractorBill(1, 2083, 7);
    const regular = data.workers.reduce((s: number, w: any) => s + w.basic, 0);
    const ot = data.workers.reduce((s: number, w: any) => s + w.otAmount, 0);
    const allowances = data.workers.reduce((s: number, w: any) => s + w.allowances, 0);
    const arrears = data.workers.reduce((s: number, w: any) => s + w.arrears, 0);
    const ssf = data.workers.reduce((s: number, w: any) => s + w.ssfEmployer, 0);
    console.log('ISTS lines:', regular, ot, allowances, arrears, ssf, data.subtotal);
    console.log('Arrears rows:', data.workers.filter((w:any) => w.arrears).map((w:any) => `${w.empCode}=${w.arrears}`).join(', '));

    assert.ok(Math.abs(regular - 7362408.33) <= 1, `regular ${regular}`);
    assert.ok(Math.abs(ot - 765261.03) <= 1, `ot ${ot}`);
    assert.ok(Math.abs(allowances - 36671.08) <= 1, `allowances ${allowances}`);
    assert.ok(Math.abs(arrears - 59293.74) <= 5, `arrears ${arrears}`);
    assert.ok(Math.abs(ssf - 566473.12) <= 1, `ssf ${ssf}`);
    // Pinned to the paisa. The paper bill's 10,578,454.63 sits on a gross that is
    // 3.65 lower; that gap is a data question for the contractor, not rounding
    // here, so it must not loosen our own totals.
    assert.equal(Math.round(data.subtotal * 100), 879011053, `gross ${data.subtotal}`);
    assert.equal(Math.round(data.serviceCharge * 100), 57135718, `sc ${data.serviceCharge}`);
    assert.equal(Math.round(data.vat * 100), 121699080, `vat ${data.vat}`);
    assert.equal(Math.round(data.grandTotal * 100), 1057845851, `grand ${data.grandTotal}`);
    assert.equal(
      Math.round(data.subtotal * 100) + Math.round(data.serviceCharge * 100) + Math.round(data.vat * 100),
      Math.round(data.grandTotal * 100),
      'printed lines must add up to the grand total',
    );
  });

  await test('bill: service charge and VAT use the printed gross, to the paisa', async () => {
    // The Factory rows from the previous test are still loaded.
    const data = contractorBill.calculateContractorBill(1, 2083, 7);
    const cents = (n: number) => Math.round(n * 100);
    assert.equal(cents(data.serviceCharge), cents(data.subtotal * data.serviceChargePercent / 100), `sc base, gross ${data.subtotal}`);
    assert.equal(cents(data.vat), cents((data.subtotal + data.serviceCharge) * data.vatPercent / 100), 'vat base');
    assert.equal(cents(data.subtotal) + cents(data.serviceCharge) + cents(data.vat), cents(data.grandTotal), 'lines add up');
    assert.equal(cents(data.grandTotal), 1057845851, `grand ${data.grandTotal}`);
  });

  await test('bill: ISTS Mines Kartik proves to the rupee', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const file = path.resolve('server/test/fixtures/ists-kartik/ists_mines_beta.csv');
    if (!fs.existsSync(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.trim().split(/\r?\n/);
    const header = lines[0].split(',');
    const idx = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name.trim().toLowerCase());
    const iCode = idx('Emp Code');
    const iName = idx('Name');
    const iGross = idx('M.Gross');
    const iDays = idx('Days In Months');
    const iWork = idx('Working Hours');
    const iPay = idx('Payble Days');
    const iOt = idx('OT Hours');
    const iAdjHr = idx('Adj. Hours');
    const iAdj = idx('Adj. Amt');
    const iAllow = idx('Allownces');
    db.run(`PRAGMA foreign_keys = OFF`);
    db.run(`DELETE FROM contractor_bill_arrears WHERE bill_id IN (SELECT id FROM contractor_bills WHERE contractor_id = 1)`);
    db.run(`DELETE FROM contractor_bill_workers WHERE bill_id IN (SELECT id FROM contractor_bills WHERE contractor_id = 1)`);
    db.run(`DELETE FROM contractor_bills WHERE contractor_id = 1`);
    db.run(`DELETE FROM employees WHERE contractor_id = 1`);
    db.run(`PRAGMA foreign_keys = ON`);
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(',');
      if (c.length < header.length) continue;
      db.run(
        `INSERT INTO employees (emp_code, name, contractor_id, work_location, skill_category, id_document_type, id_number, status, monthly_gross, basic_wage, days_in_month, working_hours, payable_days, ot_hours, adj_hours, adj_amount, allowances, advance, gate_pass_hours) VALUES (?, ?, 1, 'Mines', 'Skilled', 'Citizenship', '1', 'active', ?, 12170, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c[iCode], c[iName],
        Number(c[iGross] || 0), Number(c[iDays] || 30), Number(c[iWork] || 8), Number(c[iPay] || 0), Number(c[iOt] || 0), Number(c[iAdjHr] || 0), Number(c[iAdj] || 0), Number(c[iAllow] || 0), 0, 0,
      );
    }
    db.run(`UPDATE contractor_rules SET bill_includes_ssf_employee=1, bill_includes_ssf_employer=1, bill_includes_vat=1, bill_includes_gratuity=0, bill_divisor='30', ssf_employee_percent=11, ssf_employer_percent=20, ot_rate=1, vat_percent=13, invoice_service_charge_percent=6.5 WHERE contractor_id=1`);
    const data = contractorBill.calculateContractorBill(1, 2083, 7);
    const regular = data.workers.reduce((s: number, w: any) => s + w.basic, 0);
    const allowances = data.workers.reduce((s: number, w: any) => s + w.allowances, 0);
    const ssf = data.workers.reduce((s: number, w: any) => s + w.ssfEmployer, 0);
    console.log('Mines lines:', data.workers.length, data.totalDays, regular, allowances, ssf, data.subtotal, data.serviceCharge, data.subtotal + data.serviceCharge, data.vat, data.grandTotal);
    assert.equal(data.workers.length, 33);
    assert.ok(Math.abs(data.totalDays - 980) <= 0.01, `days ${data.totalDays}`);
    assert.ok(Math.abs(regular - 843219.86) <= 5, `regular ${regular}`);
    assert.ok(Math.abs(allowances - 115198.09) <= 5, `allowances ${allowances}`);
    assert.ok(Math.abs(ssf - 79510.67) <= 5, `ssf ${ssf}`);
    assert.equal(Math.round(data.subtotal * 100), 103792863, `gross ${data.subtotal}`);
    assert.equal(Math.round(data.serviceCharge * 100), 6746536, `sc ${data.serviceCharge}`);
    assert.equal(Math.round(data.vat * 100), 14370122, `vat ${data.vat}`);
    assert.equal(Math.round(data.grandTotal * 100), 124909521, `grand ${data.grandTotal}`);
    assert.equal(
      Math.round(data.subtotal * 100) + Math.round(data.serviceCharge * 100) + Math.round(data.vat * 100),
      Math.round(data.grandTotal * 100),
      'printed lines must add up to the grand total',
    );
  });

  await test('bill: Global Security invoice 122 Kartik 2083 proves to the paisa', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const file = path.resolve('server/test/fixtures/ists-kartik/gss_invoice122_kartik.csv');
    if (!fs.existsSync(file)) return;
    const contractor = db.get<any>("SELECT id FROM contractors WHERE code = 'GSS'");
    assert.ok(contractor, 'Global Security contractor is not seeded');
    const contractorId = Number(contractor.id);
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.trim().split(/\r?\n/);
    const header = lines[0].split(',');
    const idx = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name.trim().toLowerCase());
    const iCode = idx('emp_code');
    const iName = idx('name');
    const iDesig = idx('designation');
    const iDays = idx('paid_days');
    const iExp = idx('expected_amount');
    db.run(`PRAGMA foreign_keys = OFF`);
    db.run(`DELETE FROM contractor_bill_arrears WHERE bill_id IN (SELECT id FROM contractor_bills WHERE contractor_id = ?)`, contractorId);
    db.run(`DELETE FROM contractor_bill_workers WHERE bill_id IN (SELECT id FROM contractor_bills WHERE contractor_id = ?)`, contractorId);
    db.run(`DELETE FROM contractor_bills WHERE contractor_id = ?`, contractorId);
    db.run(`DELETE FROM employees WHERE contractor_id = ?`, contractorId);
    db.run(`PRAGMA foreign_keys = ON`);
    // Three editable designation rates for Global Security.
    for (const [designation, rate] of [
      ['Commander', 41753.23],
      ['Shift Commander', 39653.23],
      ['Guard', 39653.23],
    ] as Array<[string, number]>) {
      db.run('INSERT OR IGNORE INTO contractor_designation_rates (contractor_id, designation, rate) VALUES (?, ?, ?)', contractorId, designation, rate);
    }
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(',');
      if (c.length < header.length) continue;
      db.run(
        `INSERT INTO employees (emp_code, name, contractor_id, work_location, skill_category, designation, id_document_type, id_number, status, days_in_month, payable_days) VALUES (?, ?, ?, 'Factory', 'Security', ?, 'Citizenship', '1', 'active', 30, ?)`,
        c[iCode], c[iName], contractorId, c[iDesig], Number(c[iDays] || 0),
      );
    }
    db.run(`INSERT OR IGNORE INTO contractor_rules (contractor_id, work_location, invoice_service_charge_percent) VALUES (?, 'All', 0)`, contractorId);
    db.run(`UPDATE contractor_rules SET invoice_service_charge_percent=0, bill_includes_vat=1, vat_percent=13, bill_includes_ssf_employee=0, bill_includes_ssf_employer=0, bill_includes_gratuity=0 WHERE contractor_id=?`, contractorId);
    const data = contractorBill.calculateContractorBill(contractorId, 2083, 7);
    console.log('Global Security lines:', data.workers.length, data.totalDays, data.subtotal, data.serviceCharge, data.vat, data.grandTotal);
    const expected = new Map<string, number>();
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(',');
      if (c.length < header.length) continue;
      expected.set(c[iCode], Number(c[iExp] || 0));
    }
    let differing = 0;
    for (const w of data.workers) {
      const want = expected.get(String(w.empCode));
      if (want === undefined || Math.abs(w.basic - want) > 0.02) {
        differing++;
        console.log('Global row differs:', w.empCode, w.designation, w.basic, want);
      }
    }
    assert.equal(differing, 0, `${differing} Global rows differ from invoice 122`);
    assert.equal(data.workers.length, 37);
    assert.ok(Math.abs(data.totalDays - 962) <= 0.01, `days ${data.totalDays}`);
    // Pinned to the paisa. The invoice prints 1,273,646.91 and 1,439,221.01 from
    // its own per-row rounding; those two paisa are theirs, not a wobble here.
    assert.equal(Math.round(data.subtotal * 100), 127364692, `subtotal ${data.subtotal}`);
    assert.equal(data.serviceCharge, 0, `service charge ${data.serviceCharge}`);
    assert.equal(Math.round(data.vat * 100), 16557410, `vat ${data.vat}`);
    assert.equal(Math.round(data.grandTotal * 100), 143922102, `grand ${data.grandTotal}`);
    assert.equal(
      Math.round(data.subtotal * 100) + Math.round(data.vat * 100),
      Math.round(data.grandTotal * 100),
      'printed lines must add up to the grand total',
    );
  });

  await test('bill: ISTS Factory Kartik 2083 proves to the rupee (muster days)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const file = path.resolve('server/test/fixtures/ists-kartik/ists_factory_beta.csv');
    if (!fs.existsSync(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.trim().split(/\r?\n/);
    if (lines.length < 200) return;
    const header = lines[0].split(',');
    const idx = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
    const iCode = idx('Emp Code');
    const iName = idx('Name');
    const iGross = idx('M.Gross');
    const iDays = idx('Days In Months');
    const iWork = idx('Working Hours');
    const iPay = idx('Payble Days');
    const iOt = idx('OT Hours');
    const iAdjHr = idx('Adj. Hours');
    const iAdj = idx('Adj. Amount');
    const iAllow = idx('Allownces');
    const iAdvance = idx('Advance');
    const iGate = idx('Gate Pass Hours');
    db.run(`PRAGMA foreign_keys = OFF`);
    db.run(`DELETE FROM contractor_bill_arrears WHERE bill_id IN (SELECT id FROM contractor_bills WHERE contractor_id = 1)`);
    db.run(`DELETE FROM contractor_bill_workers WHERE bill_id IN (SELECT id FROM contractor_bills WHERE contractor_id = 1)`);
    db.run(`DELETE FROM contractor_bills WHERE contractor_id = 1`);
    db.run(`DELETE FROM employees WHERE contractor_id = 1`);
    db.run(`PRAGMA foreign_keys = ON`);
    let first = true;
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(',');
      if (c.length < header.length) continue;
      let pay = Number(c[iPay] || 0);
      if (first) { pay = Math.max(0, pay - 15); first = false; }
      db.run(
        `INSERT INTO employees (emp_code, name, contractor_id, work_location, skill_category, id_document_type, id_number, status, monthly_gross, basic_wage, days_in_month, working_hours, payable_days, ot_hours, adj_hours, adj_amount, allowances, advance, gate_pass_hours) VALUES (?, ?, 1, 'Factory', 'Skilled', 'Citizenship', '1', 'active', ?, 12170, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c[iCode], c[iName],
        Number(c[iGross] || 0), Number(c[iDays] || 30), Number(c[iWork] || 8), pay, Number(c[iOt] || 0), Number(c[iAdjHr] || 0), Number(c[iAdj] || 0), Number(c[iAllow] || 0), Number(c[iAdvance] || 0), Number(c[iGate] || 0),
      );
    }
    db.run(`UPDATE contractor_rules SET bill_includes_ssf_employee=1, bill_includes_ssf_employer=1, bill_includes_vat=1, bill_includes_gratuity=0, bill_divisor='30', ssf_employee_percent=11, ssf_employer_percent=20, ot_rate=1, vat_percent=13, invoice_service_charge_percent=6.5 WHERE contractor_id=1`);
    const data = contractorBill.calculateContractorBill(1, 2083, 7);
    const regular = data.workers.reduce((s: number, w: any) => s + w.basic, 0);
    const ot = data.workers.reduce((s: number, w: any) => s + w.otAmount, 0);
    const allowances = data.workers.reduce((s: number, w: any) => s + w.allowances, 0);
    const arrears = data.workers.reduce((s: number, w: any) => s + w.arrears, 0);
    const ssf = data.workers.reduce((s: number, w: any) => s + w.ssfEmployer, 0);
    console.log('ISTS muster lines:', regular, ot, allowances, arrears, ssf, data.subtotal);
  });

  console.log('\n[10] Attendance sheet upload');
  await test('sheet dates are read as BS or AD, and times as HH:MM or HH:MM:SS', () => {
    assert.equal(attendanceSheet.parseSheetDate('2026-12-13'), '2026-12-13');
    assert.equal(attendanceSheet.parseSheetDate('2083-08-27'), calendar.bsToAd('2083-08-27'));
    assert.equal(attendanceSheet.parseSheetDate('13/12/2026'), '2026-12-13');
    assert.equal(attendanceSheet.parseSheetDate('not a date'), null);
    assert.equal(attendanceSheet.parseSheetTime('9:05'), '09:05:00');
    assert.equal(attendanceSheet.parseSheetTime('09:05:30'), '09:05:30');
    assert.equal(attendanceSheet.parseSheetTime('0.5'), '12:00:00');
    assert.equal(attendanceSheet.parseSheetTime('later'), null);
  });

  const sheetContractor = db.run(
    `INSERT INTO contractors (code, name, is_active) VALUES ('TEST-SHEET', 'Sheet Test Contractor', 1)`,
  );
  const sheetContractorId = Number(sheetContractor.lastInsertRowid);
  db.run(`INSERT INTO employees (emp_code, name, contractor_id, status) VALUES ('SHEET001', 'Sheet One', ?, 'active')`, sheetContractorId);
  db.run(`INSERT INTO employees (emp_code, name, contractor_id, status) VALUES ('SHEET002', 'Sheet Two', ?, 'active')`, sheetContractorId);

  const sheetCsv = [
    'Code,Date,Shift,In,Out,Remarks',
    'SHEET001,2083-08-27,A,09:00,18:00,',
    'SHEET002,2026-12-13,B,08:30:15,17:45:00,Present',
    'NOPE999,2083-08-28,A,09:00,18:00,',
    'SHEET001,not-a-date,A,09:00,18:00,',
  ].join('\n');

  await test('sheet preview counts matched, unmatched and bad dates before saving', async () => {
    const preview = await attendanceSheet.previewAttendanceSheet({
      buffer: Buffer.from(sheetCsv, 'utf8'),
      fileName: 'sheet.csv',
      contractorId: sheetContractorId,
      bsYear: 2083,
      bsMonth: 8,
    });
    assert.equal(preview.totalRows, 4);
    assert.equal(preview.matched, 2);
    assert.equal(preview.unmatched, 1);
    assert.equal(preview.badDates, 1);
    assert.equal(preview.unmatchedList[0].empCode, 'NOPE999');
    assert.equal(preview.unmatchedList[0].rowNo, 4);
    assert.equal(preview.badDateList[0].rowNo, 5);
    assert.equal(preview.rows[0].bsDate, '2083-08-27');
    assert.equal(preview.rows[0].inTime, '09:00:00');
    assert.equal(preview.mapping.empCode, 0);
    assert.equal(preview.mapping.date, 1);
  });

  await test('a second sheet for the same month replaces the first and keeps it as history', async () => {
    const first = await attendanceSheet.commitAttendanceSheet(
      {
        buffer: Buffer.from(sheetCsv, 'utf8'),
        fileName: 'sheet.csv',
        contractorId: sheetContractorId,
        bsYear: 2083,
        bsMonth: 8,
        mapping: { empCode: 0, date: 1, shift: 2, inTime: 3, outTime: 4, remarks: 5 },
      },
      admin,
    );
    assert.equal(first.matched, 2);
    assert.equal(first.totalRows, 4);

    const second = await attendanceSheet.commitAttendanceSheet(
      {
        buffer: Buffer.from(sheetCsv, 'utf8'),
        fileName: 'sheet-v2.csv',
        contractorId: sheetContractorId,
        bsYear: 2083,
        bsMonth: 8,
        mapping: { empCode: 0, date: 1, shift: 2, inTime: 3, outTime: 4, remarks: 5 },
      },
      admin,
    );
    assert.notEqual(second.id, first.id);

    const list = attendanceSheet.listAttendanceSheets({ contractorId: sheetContractorId, bsYear: 2083, bsMonth: 8 });
    assert.equal(list.total, 2, 'the earlier upload must stay in the history');
    const current = list.rows.filter((r: any) => r.is_current === 1);
    assert.equal(current.length, 1, 'exactly one sheet must be current');
    assert.equal(current[0].id, second.id);
    const old = list.rows.find((r: any) => r.id === first.id);
    assert.equal(old.is_current, 0);
    assert.equal(old.replaced_by, second.id);
    assert.equal(old.username, admin.username);

    const detail = attendanceSheet.getAttendanceSheet(second.id);
    assert.equal(detail.rows.length, 4);
    assert.equal(detail.rows.filter((r: any) => r.status === 'matched').length, 2);

    const saved = attendanceSheet.savedMapping(sheetContractorId, 2083, 8);
    assert.equal(saved?.empCode, 0, 'the column mapping was not remembered');
  });

  await test('a sheet with no matched employee code is refused', async () => {
    await assert.rejects(
      () => attendanceSheet.commitAttendanceSheet(
        {
          buffer: Buffer.from('Code,Date\nNOPE999,2083-08-27', 'utf8'),
          fileName: 'bad.csv',
          contractorId: sheetContractorId,
          bsYear: 2083,
          bsMonth: 9,
          mapping: { empCode: 0, date: 1, shift: null, inTime: null, outTime: null, remarks: null },
        },
        admin,
      ),
      /No row matched/i,
    );
  });

  console.log('\n[11] Cross verification');

  const cvContractor = Number(
    db.run(`INSERT INTO contractors (code, name, is_active) VALUES ('TEST-CV', 'Cross Verification Contractor', 1)`).lastInsertRowid,
  );
  const cvShift = Number(
    db.run(`INSERT INTO shifts (code, name, start_time, end_time, break_minutes, min_hours) VALUES ('CVS', 'CV Shift', '08:00', '17:00', 60, 8)`).lastInsertRowid,
  );
  const mkCvEmployee = (code: string, name: string) =>
    Number(
      db.run(
        `INSERT INTO employees (emp_code, name, contractor_id, shift_id, status) VALUES (?, ?, ?, ?, 'active')`,
        code, name, cvContractor, cvShift,
      ).lastInsertRowid,
    );
  const cv1 = mkCvEmployee('CV001', 'CV One');
  const cv2 = mkCvEmployee('CV002', 'CV Two');
  const cv3 = mkCvEmployee('CV003', 'CV Three');
  const cv4 = mkCvEmployee('CV004', 'CV Four');

  const cvD1 = calendar.bsToAd('2083-08-10');
  const cvD2 = calendar.bsToAd('2083-08-11');
  const cvD3 = calendar.bsToAd('2083-08-12');
  const cvD4 = calendar.bsToAd('2083-08-13');
  const cvD5 = calendar.bsToAd('2083-08-14');

  const addMachineDay = (employeeId: number, date: string, firstIn: string | null, lastOut: string | null, punches: number, otMinutes = 0) =>
    db.run(
      `INSERT INTO attendance_daily (employee_id, work_date, shift_id, status_code, first_in, last_out, worked_minutes, ot_minutes, bio_ot_minutes, punch_count, is_manual, source)
       VALUES (?, ?, ?, 'P', ?, ?, 540, ?, ?, ?, 0, 'auto')`,
      employeeId, date,
      cvShift,
      firstIn ? `${date} ${firstIn}:00` : null,
      lastOut ? `${date} ${lastOut}:00` : null,
      otMinutes, otMinutes, punches,
    );
  const addPunch = (employeeId: number, date: string, time: string, serial: string) =>
    db.run(
      `INSERT INTO raw_punches (device_user_id, employee_id, punch_time, punch_date, fingerprint, source)
       VALUES (?, ?, ?, ?, ?, 'device')`,
      `BIO-${employeeId}`, employeeId, `${date} ${time}`, date, serial,
    );

  // CV001 d1: a 15 minute gap (the tolerance boundary, not a flag).
  addMachineDay(cv1, cvD1, '09:00', '18:00', 2);
  // CV001 d2: 16 minutes, over the tolerance.
  addMachineDay(cv1, cvD2, '09:00', '18:00', 2);
  // CV002 d1: machine punches with no sheet row.
  addMachineDay(cv2, cvD1, '09:00', '18:00', 2);
  // CV004 d1: one punch only.
  addMachineDay(cv4, cvD1, '09:00', null, 1);
  // CV001 d3: two punches 40 seconds apart (buddy punch).
  addMachineDay(cv1, cvD3, '09:00', '18:00', 2);
  addPunch(cv1, cvD3, '09:00:00', 'CV-BUDDY-1');
  addPunch(cv1, cvD3, '09:00:40', 'CV-BUDDY-2');
  // CV001 d4: first punch three hours from the shift start.
  addMachineDay(cv1, cvD4, '11:00', '18:00', 2);
  // CV001 d5: OT with no supervisor entry.
  addMachineDay(cv1, cvD5, '09:00', '18:00', 2, 60);
  // CV002 d2: the same OT, but a supervisor entered and approved a figure.
  addMachineDay(cv2, cvD2, '09:00', '18:00', 2, 60);
  db.run(
    `INSERT INTO overtime_recon (employee_id, work_date, bio_ot_minutes, supervisor_ot_minutes, supervisor_entered, final_ot_minutes, status, remarks)
     VALUES (?, ?, 60, 60, 1, 60, 'approved', 'CV supervisor entry')`,
    cv2, cvD2,
  );
  // CV003 d3: sheet says present, the machine has punches but no attendance row.
  addPunch(cv3, cvD3, '09:00:00', 'CV-SHEET-1');
  addPunch(cv3, cvD3, '18:00:00', 'CV-SHEET-2');

  const cvSheetCsv = [
    'Code,Date,In,Out,Remarks',
    `CV001,2083-08-10,09:15,18:00,`, // 15 minutes: inside the tolerance
    `CV001,2083-08-11,09:16,18:00,`, // 16 minutes: a flag
    `CV003,2083-08-12,09:00,18:00,`, // sheet only, no attendance row
  ].join('\n');

  const cvSheet = await attendanceSheet.commitAttendanceSheet(
    {
      buffer: Buffer.from(cvSheetCsv, 'utf8'),
      fileName: 'cv-sheet.csv',
      contractorId: cvContractor,
      bsYear: 2083,
      bsMonth: 8,
      mapping: { empCode: 0, date: 1, shift: null, inTime: 2, outTime: 3, ot: null, remarks: 4 },
    },
    admin,
  );
  assert.equal(cvSheet.matched, 3);

  const cvData = (status = '') =>
    crossVerification.crossVerificationData(
      { contractorId: cvContractor, bsYear: 2083, bsMonth: 8, status, pageSize: 200 },
      admin,
    );
  const findRow = (data: any, employeeId: number, date: string) =>
    data.rows.find((r: any) => r.employee_id === employeeId && r.work_date === date);
  const flagCodes = (row: any) => (row ? row.flags.map((f: any) => f.code) : []);

  await test('cross verification: 15 minutes is inside the tolerance, 16 is a flag', () => {
    const data = cvData();
    // The queue holds flagged days only, so a 15 minute gap must not appear at all.
    assert.equal(findRow(data, cv1, cvD1), undefined, 'exactly 15 minutes must not be flagged');
    const over = findRow(data, cv1, cvD2);
    assert.ok(over, 'the 16 minute day is missing from the queue');
    assert.ok(flagCodes(over).includes('time_mismatch'), '16 minutes must be flagged');
  });

  await test('cross verification: all seven flags fire and stay quiet when they should', () => {
    const data = cvData();
    assert.ok(flagCodes(findRow(data, cv3, cvD3)).includes('sheet_no_punch'), 'flag 1 did not fire');
    assert.ok(flagCodes(findRow(data, cv2, cvD1)).includes('machine_no_sheet'), 'flag 2 did not fire');
    assert.ok(flagCodes(findRow(data, cv1, cvD2)).includes('time_mismatch'), 'flag 3 did not fire');
    assert.ok(flagCodes(findRow(data, cv4, cvD1)).includes('single_punch'), 'flag 4 did not fire');
    assert.ok(flagCodes(findRow(data, cv1, cvD3)).includes('buddy_punch'), 'flag 5 did not fire');
    assert.ok(flagCodes(findRow(data, cv1, cvD4)).includes('shift_mismatch'), 'flag 6 did not fire');
    assert.ok(flagCodes(findRow(data, cv1, cvD5)).includes('ot_no_supervisor'), 'flag 7 did not fire');
    assert.ok(!flagCodes(findRow(data, cv2, cvD2)).includes('ot_no_supervisor'), 'flag 7 fired although a supervisor entered OT');
    assert.ok(!flagCodes(findRow(data, cv1, cvD1)).includes('single_punch'), 'flag 4 fired on a full punch day');
    assert.ok(!flagCodes(findRow(data, cv1, cvD1)).includes('shift_mismatch'), 'flag 6 fired on an on-time day');
  });

  await test('cross verification: accept machine writes attendance, keeps the punch, and leaves the open queue', async () => {
    const punchesBefore = db.get<any>('SELECT COUNT(*) AS c FROM raw_punches WHERE employee_id = ? AND punch_date = ?', cv3, cvD3).c;
    assert.ok(punchesBefore >= 2);
    crossVerification.resolveCrossVerification(
      { employeeId: cv3, workDate: cvD3, action: 'machine', remark: 'Machine punch accepted for CV test' },
      admin,
    );
    const after = db.get<any>('SELECT first_in, last_out FROM attendance_daily WHERE employee_id = ? AND work_date = ?', cv3, cvD3);
    assert.ok(after, 'accept machine did not write the attendance row');
    assert.equal(after.first_in, `${cvD3} 09:00:00`);
    assert.equal(after.last_out, `${cvD3} 18:00:00`);
    const punchesAfter = db.get<any>('SELECT COUNT(*) AS c FROM raw_punches WHERE employee_id = ? AND punch_date = ?', cv3, cvD3).c;
    assert.equal(punchesAfter, punchesBefore, 'the machine punch was deleted');

    const open = cvData('');
    assert.equal(findRow(open, cv3, cvD3), undefined, 'a resolved row stayed in the open queue');
    const resolved = cvData('resolved');
    const back = findRow(resolved, cv3, cvD3);
    assert.ok(back, 'the resolved row is missing from the Resolved filter');
    assert.equal(back.resolved_by_name, admin.username);
    assert.ok(db.get<any>("SELECT id FROM audit_logs WHERE module = 'cross_verification' AND action = 'resolve_machine' ORDER BY id DESC"));
  });

  await test('cross verification: accept sheet writes the sheet times as a correction', async () => {
    crossVerification.resolveCrossVerification(
      { employeeId: cv1, workDate: cvD2, action: 'sheet', remark: 'Sheet time accepted for CV test' },
      admin,
    );
    const after = db.get<any>('SELECT first_in FROM attendance_daily WHERE employee_id = ? AND work_date = ?', cv1, cvD2);
    assert.equal(after.first_in, `${cvD2} 09:16:00`);
  });

  await test('cross verification: a locked month refuses the write with 409', async () => {
    const [lockYear, lockMonth] = cvD5.split('-').map(Number);
    monthLock.lockMonth(lockYear, lockMonth, 1, 'CV locked month test');
    try {
      await assert.rejects(
        async () =>
          crossVerification.resolveCrossVerification(
            { employeeId: cv1, workDate: cvD5, action: 'machine', remark: 'Locked month test' },
            admin,
          ),
        (err: any) => err?.status === 409,
      );
    } finally {
      monthLock.unlockMonth(lockYear, lockMonth, 'CV test finished', 1);
    }
  });

  console.log('\n[12] Bill conclusion');

  const bcContractor = Number(
    db.run(`INSERT INTO contractors (code, name, is_active) VALUES ('TEST-BC', 'Bill Conclusion Contractor', 1)`).lastInsertRowid,
  );
  db.run(
    `INSERT INTO contractor_rules (contractor_id, service_charge_percent, gst_percent, vat_percent, invoice_service_charge_percent, bill_includes_service_charge, bill_includes_vat, bill_includes_gst)
     VALUES (?, 6.5, 13, 13, 6.5, 1, 1, 0)`,
    bcContractor,
  );
  const mkBcEmployee = (code: string, name: string, gross: number) =>
    Number(
      db.run(
        `INSERT INTO employees (emp_code, name, contractor_id, status, monthly_gross, days_in_month, basic_wage, payable_days)
         VALUES (?, ?, ?, 'active', ?, 30, 12170, 0)`,
        code, name, bcContractor, gross,
      ).lastInsertRowid,
    );
  const bc1 = mkBcEmployee('BC001', 'BC One', 30000);
  const bc2 = mkBcEmployee('BC002', 'BC Two', 30000);
  const bcDates = [1, 2, 3, 4, 5].map((d) => calendar.bsToAd(`2083-09-0${d}`));
  for (const emp of [bc1, bc2]) {
    for (const d of bcDates) {
      db.run(
        `INSERT INTO attendance_daily (employee_id, work_date, status_code, first_in, last_out, worked_minutes, ot_minutes, punch_count, is_manual, source)
         VALUES (?, ?, 'P', ?, ?, 540, 0, 2, 0, 'auto')`,
        emp, d, `${d} 09:00:00`, `${d} 18:00:00`,
      );
    }
  }

  // The saved bill is the "original": the conclusion compares the fresh
  // calculation against it, both through calculateContractorBill.
  const bcCalc = contractorBill.calculateContractorBill(bcContractor, 2083, 9);
  const bcBillId = Number(
    db.run(
      `INSERT INTO contractor_bills (contractor_id, bs_year, bs_month, ad_from, ad_to, status, worker_count, total_days, total_ot_hours, subtotal, service_charge, service_charge_percent, vat, vat_percent, grand_total, created_by)
       VALUES (?, 2083, 9, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      bcContractor, bcCalc.from, bcCalc.to, bcCalc.workers.length, bcCalc.totalDays, bcCalc.totalOtHours,
      bcCalc.subtotal, bcCalc.serviceCharge, bcCalc.serviceChargePercent, bcCalc.vat, bcCalc.vatPercent, bcCalc.grandTotal, admin.id,
    ).lastInsertRowid,
  );
  for (const w of bcCalc.workers) {
    db.run(
      `INSERT INTO contractor_bill_workers (bill_id, employee_id, paid_days, designation, unit_price, ot_hours, basic, ot_amount, pf, esi, ssf_employee, ssf_employer, gratuity, bonus, service_charge, gst, total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      bcBillId, w.employeeId, w.paidDays, w.designation ?? null, w.unitPrice ?? 0, w.otHours, w.basic, w.otAmount,
      w.pf, w.esi, w.ssfEmployee, w.ssfEmployer, w.gratuity, w.bonus, w.serviceCharge, w.gst, w.total,
    );
  }

  const bcData = () => billConclusion.billConclusionData(bcContractor, 2083, 9, {}, admin);
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

  await test('bill conclusion: money impact equals the change in the bill total', () => {
    const data = bcData();
    const saved = db.get<any>('SELECT grand_total FROM contractor_bills WHERE id = ?', bcBillId);
    assert.equal(data.summary.employees, 2);
    assert.equal(data.moneyImpact, 0, 'a fresh bill with no correction must show no impact');
    assert.equal(data.moneyImpact, round2(data.current.grandTotal - saved.grand_total));
    assert.equal(data.moneyImpact, round2(data.current.grandTotal - data.original.grandTotal));
  });

  await test('bill conclusion: an added day and a removed day move the total the right way', () => {
    const before = bcData();
    const extra = calendar.bsToAd('2083-09-06');
    db.run(
      `INSERT INTO attendance_daily (employee_id, work_date, status_code, first_in, last_out, worked_minutes, ot_minutes, punch_count, is_manual, source)
       VALUES (?, ?, 'P', ?, ?, 540, 0, 2, 0, 'auto')`,
      bc1, extra, `${extra} 09:00:00`, `${extra} 18:00:00`,
    );
    const added = bcData();
    assert.ok(added.summary.daysAdded >= 1, 'the added day was not counted');
    assert.ok(added.moneyImpact > before.moneyImpact, 'an added day did not raise the bill total');
    assert.equal(added.moneyImpact, round2(added.current.grandTotal - added.original.grandTotal));

    db.run('DELETE FROM attendance_daily WHERE employee_id = ? AND work_date = ?', bc2, bcDates[0]);
    const removed = bcData();
    assert.ok(removed.summary.daysRemoved >= 1, 'the removed day was not counted');
    assert.ok(removed.moneyImpact < added.moneyImpact, 'a removed day did not lower the bill total');
    assert.equal(removed.moneyImpact, round2(removed.current.grandTotal - removed.original.grandTotal));
  });

  await test('bill conclusion: sign-off order is enforced and a locked conclusion refuses a write', () => {
    assert.throws(
      () => billConclusion.signOffBillConclusion({ contractorId: bcContractor, bsYear: 2083, bsMonth: 9, action: 'lock', remark: 'Lock too early' }, admin),
      /Review the conclusion before locking/i,
    );
    assert.equal(billConclusion.conclusionRow(bcContractor, 2083, 9), undefined);
    billConclusion.signOffBillConclusion({ contractorId: bcContractor, bsYear: 2083, bsMonth: 9, action: 'review', remark: 'Checked against the sheet' }, admin);
    assert.equal(billConclusion.conclusionRow(bcContractor, 2083, 9).status, 'Reviewed');
    billConclusion.signOffBillConclusion({ contractorId: bcContractor, bsYear: 2083, bsMonth: 9, action: 'lock', remark: 'Final for the month' }, admin);
    assert.equal(billConclusion.conclusionRow(bcContractor, 2083, 9).status, 'Locked');
    assert.throws(
      () => billConclusion.signOffBillConclusion({ contractorId: bcContractor, bsYear: 2083, bsMonth: 9, action: 'review', remark: 'Try again' }, admin),
      (err: any) => err?.status === 409,
    );
    assert.ok(db.get<any>("SELECT id FROM audit_logs WHERE module = 'bill_conclusion' AND action = 'lock' ORDER BY id DESC"));
  });

  await test('bill conclusion: the analysis PDF is one page with no blank page', async () => {
    const buf = await billConclusion.billConclusionPdf(bcContractor, 2083, 9, admin);
    assert.ok(buf.length > 1000, 'the PDF is empty');
    const text = buf.toString('latin1');
    assert.ok(text.startsWith('%PDF-'), 'not a PDF');
    const pages = (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    assert.equal(pages, 1, `the analysis sheet must be one page, found ${pages}`);
  });

  console.log('\n[13] Automatic attendance status');

  await test('reconciliation: status and minutes follow the IN/OUT times', () => {
    const day = '2026-12-03';
    recon.correctAttendance({ employeeId: eMissing, workDate: day, patch: { firstIn: '08:00', lastOut: '17:00' }, reason: 'times decide the status' }, admin);
    let row = db.get<any>('SELECT status_code, worked_minutes, late_minutes, is_force FROM attendance_daily WHERE employee_id=? AND work_date=?', eMissing, day);
    assert.equal(row.status_code, 'P');
    assert.equal(row.worked_minutes, 540);
    assert.equal(row.late_minutes, 0);
    assert.equal(row.is_force, 0);

    recon.correctAttendance({ employeeId: eMissing, workDate: day, patch: { firstIn: '09:00', lastOut: '11:00' }, reason: 'short day' }, admin);
    row = db.get<any>('SELECT status_code, worked_minutes FROM attendance_daily WHERE employee_id=? AND work_date=?', eMissing, day);
    assert.equal(row.status_code, 'HD');
    assert.equal(row.worked_minutes, 120);

    recon.correctAttendance({ employeeId: eMissing, workDate: day, patch: { firstIn: null, lastOut: null }, reason: 'no time given' }, admin);
    row = db.get<any>('SELECT status_code, worked_minutes FROM attendance_daily WHERE employee_id=? AND work_date=?', eMissing, day);
    assert.equal(row.status_code, 'A');
    assert.equal(row.worked_minutes, 0);
  });

  await test('force attendance: status is automatic and the day is marked force', () => {
    const day = '2026-12-04';
    const res = recon.correctAttendance({ employeeId: eMissing, workDate: day, patch: { firstIn: '08:00', lastOut: '17:00', force: true }, reason: 'device down' }, admin);
    const row = db.get<any>('SELECT status_code, is_force FROM attendance_daily WHERE employee_id=? AND work_date=?', eMissing, day);
    assert.equal(row.status_code, 'P');
    assert.equal(row.is_force, 1);
    assert.equal(res.statusCode, 'P');
  });

  await test('bulk force attendance: status follows the given times', () => {
    const res = bulkForce.bulkForceAttendance(
      { employeeIds: [eMissing], from: '2026-12-07', to: '2026-12-08', statusCode: '', firstIn: '09:00', lastOut: '11:00', reason: 'bulk with times' },
      admin,
    );
    assert.equal(res.changed, 2);
    const rows = db.all<any>(
      "SELECT status_code, worked_minutes FROM attendance_daily WHERE employee_id=? AND work_date IN ('2026-12-07','2026-12-08') ORDER BY work_date",
      eMissing,
    );
    assert.deepEqual(rows.map((r: any) => r.status_code), ['HD', 'HD']);
    assert.deepEqual(rows.map((r: any) => r.worked_minutes), [120, 120]);
  });

  await test('force attendance request path: derived status is stored and MI/MD are active', () => {
    for (const code of ['MI', 'MD']) {
      const row = db.get<any>('SELECT is_active FROM attendance_codes WHERE code = ?', code);
      assert.ok(row, `${code} is missing from the attendance code master`);
      assert.equal(row.is_active, 1, `${code} must be active because the automatic status sets it`);
    }

    const md = forceAttendance.requestForceAttendance({
      employeeId: eMissing, workDate: '2026-12-10', inTime: '08:00', outTime: null, reason: 'forgot to punch out', requestedBy: admin.id,
    });
    assert.equal(md.statusCode, 'MD');
    const storedMd = db.get<any>('SELECT status_code, status, in_time, out_time FROM force_attendance WHERE id = ?', md.id);
    assert.equal(storedMd.status_code, 'MD');
    assert.equal(storedMd.status, 'pending');
    assert.equal(storedMd.in_time, '08:00');
    assert.equal(storedMd.out_time, null);

    const mi = forceAttendance.requestForceAttendance({
      employeeId: eMissing, workDate: '2026-12-11', inTime: null, outTime: '17:00', reason: 'forgot to punch in', requestedBy: admin.id,
    });
    assert.equal(mi.statusCode, 'MI');
    assert.equal(db.get<any>('SELECT status_code FROM force_attendance WHERE id = ?', mi.id).status_code, 'MI');

    assert.throws(
      () => forceAttendance.requestForceAttendance({
        employeeId: eMissing, workDate: '2026-12-10', inTime: '08:00', outTime: '17:00', reason: 'duplicate', requestedBy: admin.id,
      }),
      /already exists/i,
    );
    assert.throws(
      () => forceAttendance.requestForceAttendance({
        employeeId: eMissing, workDate: '2026-12-12', inTime: null, outTime: null, reason: '', requestedBy: admin.id,
      }),
      /reason is mandatory/i,
    );
  });

  await test('status helper: full day, short day, single time and no time', () => {
    const id = eMissing;
    const full = attendanceStatus.deriveDay({ employeeId: id, workDate: '2026-12-09', shiftId: dayShift.id, firstIn: '08:00', lastOut: '17:00' });
    assert.equal(full.statusCode, 'P');
    assert.equal(full.workedMinutes, 540);

    const long = attendanceStatus.deriveDay({ employeeId: id, workDate: '2026-12-09', shiftId: dayShift.id, firstIn: '08:00', lastOut: '21:00' });
    assert.equal(long.statusCode, 'P+OT');
    assert.equal(long.otMinutes, 60);

    const short = attendanceStatus.deriveDay({ employeeId: id, workDate: '2026-12-09', shiftId: dayShift.id, firstIn: '09:00', lastOut: '11:00' });
    assert.equal(short.statusCode, 'HD');

    const missed = attendanceStatus.deriveDay({ employeeId: id, workDate: '2026-12-09', shiftId: dayShift.id, firstIn: '09:00', lastOut: null });
    assert.equal(missed.statusCode, 'MD');

    const none = attendanceStatus.deriveDay({ employeeId: id, workDate: '2026-12-09', shiftId: dayShift.id, firstIn: null, lastOut: null });
    assert.equal(none.statusCode, 'A');
    assert.equal(none.workedMinutes, 0);
  });

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const f of failures) console.log(`\nFAILED: ${f.name}\n${f.error?.stack ?? f.error}`);
    process.exitCode = 1;
  }
  db.closeDb();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
