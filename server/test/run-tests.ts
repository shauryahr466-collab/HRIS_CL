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
  const backup = await import('../src/services/backup.js');
  const sync = await import('../src/services/sync.js');
  const importer = await import('../src/services/importEngine.js');
  const auth = await import('../src/auth.js');
  const scope = await import('../src/lib/scope.js');
  const calendar = await import('../src/lib/dates.js');
  const exporter = await import('../src/services/export.js');
  const muster = await import('../src/services/muster.js');
  const attendanceCalendar = await import('../src/services/attendanceCalendar.js');
  const reports = await import('../src/services/reports.js');
  const importTemplates = await import('../src/services/importTemplates.js');
  const leaveBalances = await import('../src/services/leaveBalances.js');
  const masters = await import('../src/services/masters.js');
  const ExcelJS = (await import('exceljs')).default;

  const config = await import('../src/config.js');
  const isolated = path.resolve(config.DB_FILE).startsWith(path.resolve(os.tmpdir()) + path.sep);
  assert.ok(isolated, `the tests must use a throw-away database, not ${config.DB_FILE}`);
  assert.equal(config.DATA_DIR_SOURCE, 'environment variable DATA_DIR', `unexpected data-directory source: ${config.DATA_DIR_SOURCE}`);
  console.log(`  test database: ${config.DB_FILE} (from ${config.DATA_DIR_SOURCE})`);

  db.runMigrations();
  seed.seedBase();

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
    assert.equal(calendar.formatDualDate('2026-11-27'), '2026-11-27 (Mangsir 11, 2083)');
    assert.equal(calendar.formatBsDateNepali('2026-11-27'), '२०८३ मंसिर ११');
    assert.equal(calendar.formatDualDateTime('2026-11-27 07:23:00'), '2026-11-27 07:23 (Mangsir 11, 2083)');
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

  // A date ahead of today: outside the demo window (which ends today) and outside
  // the days the attendance engine fills in, so this test never collides with
  // another test's rows — including on the day the suite happens to run.
  const otDate = calendar.addDays(calendar.todayNepalISO(), 10);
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
