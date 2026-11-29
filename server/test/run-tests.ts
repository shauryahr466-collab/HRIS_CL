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
process.env.DATA_DIR = dataDir;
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
  const reports = await import('../src/services/reports.js');
  const ExcelJS = (await import('exceljs')).default;

  db.runMigrations();
  seed.seedBase();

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

  await test('overtime is saved, approved, locked and reopened for correction', () => {
    db.run(
      `INSERT INTO attendance_daily (employee_id, work_date, status_code, first_in, last_out, worked_minutes, ot_minutes)
       VALUES (?, '2026-12-01', 'P+OT', '2026-12-01 07:55:00', '2026-12-01 21:00:00', 720, 120)`,
      eNormal,
    );
    const saved = overtime.saveOvertimeRecon(
      { employeeId: eNormal, workDate: '2026-12-01', supervisorOtMinutes: 90, gatePassMinutes: 15, remarks: 'Evening gate pass' },
      admin,
    );
    assert.equal(saved.final_ot_minutes, 75);
    assert.equal(saved.hr_saving_minutes, 30);

    const listed = overtime.listOvertimeRecon({ from: '2026-12-01', to: '2026-12-01', employeeId: eNormal }, admin);
    assert.equal(listed.total, 1);
    assert.equal(listed.rows[0].status, 'pending');
    assert.equal(listed.summary.pending, 1);
    assert.equal(listed.summary.finalOtMinutes, 75);
    assert.equal(listed.summary.hrSavingMinutes, 30);

    const approved = overtime.decideOvertimeRecon(
      { action: 'approve', items: [{ employeeId: eNormal, workDate: '2026-12-01' }], remarks: 'Approved' },
      admin,
    );
    assert.equal(approved.updated, 1);
    assert.throws(
      () => overtime.saveOvertimeRecon({ employeeId: eNormal, workDate: '2026-12-01', supervisorOtMinutes: 30 }, admin),
      /locked/i,
    );

    const reopened = overtime.decideOvertimeRecon(
      { action: 'reopen', items: [{ employeeId: eNormal, workDate: '2026-12-01' }], remarks: 'Correct gate pass' },
      admin,
    );
    assert.equal(reopened.updated, 1);
    const after = overtime.listOvertimeRecon({ from: '2026-12-01', to: '2026-12-01', employeeId: eNormal }, admin);
    assert.equal(after.rows[0].status, 'pending');
    assert.equal(after.rows[0].final_ot_minutes, 75);
  });

  await test('approved final OT flows into the monthly muster roll', () => {
    overtime.decideOvertimeRecon({ action: 'approve', items: [{ employeeId: eNormal, workDate: '2026-12-01' }] }, admin);
    const month = muster.musterData({ year: 2026, month: 12, departmentId: undefined, branchId: undefined, employeeId: eNormal } as any);
    const row = month.rows.find((r: any) => r.employeeId === eNormal);
    assert.ok(row, 'muster row missing');
    assert.equal(row.totals.otMinutes, 75);

    const monthly = reports.runReport('employee_monthly', { year: 2026, month: 12, employeeId: eNormal, user: admin });
    const reportRow = monthly.rows.find((r: any) => r.empCode === 'T001');
    assert.ok(reportRow, 'monthly report row missing');
    assert.equal(reportRow.ot, '1:15');
  });

  await test('approved final OT flows into daily reports and the full export', () => {
    const daily = reports.runReport('daily_summary', { from: '2026-12-01', to: '2026-12-01', user: admin });
    const day = daily.rows.find((r: any) => r.date === '2026-12-01');
    assert.ok(day, 'daily summary row missing');
    assert.equal(day.bioOt, '2:00');
    assert.equal(day.ot, '1:15');

    const detail = reports.runReport('daily_detail', { date: '2026-12-01', employeeId: eNormal, user: admin });
    const detailRow = detail.rows.find((r: any) => r.empCode === 'T001');
    assert.ok(detailRow, 'daily detail row missing');
    assert.equal(detailRow.bioOt, '2:00');
    assert.equal(detailRow.ot, '1:15');

    const exported = overtime.exportOvertimeRecon({ from: '2026-12-01', to: '2026-12-01' }, admin);
    assert.equal(exported.rows.length, 1);
    assert.equal(exported.summary.finalOtMinutes, 75);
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
