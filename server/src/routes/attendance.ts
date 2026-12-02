import { Router } from 'express';
import { all, get, run } from '../db';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest, notFound, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { attendanceCodes, processAttendance } from '../services/attendance';
import { attendanceCalendar } from '../services/attendanceCalendar';
import { adjustmentsFor, approveAttendance, correctAttendance, listRecon, reopenAttendance } from '../services/recon';
import { employeeScope } from '../lib/scope';
import { remapPunches, unmatchedDeviceUsers } from '../services/punches';
import { addDays, isDateString, todayNepalISO } from '../lib/dates';
import { lastBackup } from '../services/backup';
import { realtimeStatus } from '../realtime';

const router = Router();

router.get('/attendance/codes', ah((_req, res) => {
  res.json({ rows: attendanceCodes() });
}));

// Employee attendance calendar: BS month by default with AD dates alongside.
router.get('/attendance/calendar', requirePermission('muster', 'view'), ah((req, res) => {
  const calendar = String(req.query.calendar ?? 'bs').toLowerCase() === 'ad' ? 'ad' : 'bs';
  res.json(
    attendanceCalendar(
      {
        employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
        employeeIds: req.query.employeeIds
          ? String(req.query.employeeIds)
              .split(',')
              .map((id) => Number(id.trim()))
              .filter((id) => Number.isInteger(id) && id > 0)
          : undefined,
        calendar,
        year: req.query.year ? Number(req.query.year) : undefined,
        month: req.query.month ? Number(req.query.month) : undefined,
        bsYear: req.query.bsYear ? Number(req.query.bsYear) : undefined,
        bsMonth: req.query.bsMonth ? Number(req.query.bsMonth) : undefined,
      },
      req.user,
    ),
  );
}));

// ------------------------------------------------------------------ dashboard
router.get('/dashboard', requirePermission('dashboard', 'view'), ah((req, res) => {
  const date = isDateString(req.query.date) ? String(req.query.date) : todayNepalISO();
  const scope = employeeScope(req.user, 'e');
  const scopeSql = scope.sql;
  const scopeParams = scope.params;
  const active = get<{ c: number }>(`SELECT COUNT(*) AS c FROM employees e WHERE e.status = 'active' ${scopeSql}`, ...scopeParams)?.c ?? 0;
  const today = get<any>(
    `SELECT
       SUM(CASE WHEN c.is_present = 1 THEN 1 ELSE 0 END) AS present,
       SUM(CASE WHEN a.status_code = 'A' THEN 1 ELSE 0 END) AS absent,
       SUM(CASE WHEN a.status_code = 'WO' THEN 1 ELSE 0 END) AS weekly_off,
       SUM(CASE WHEN a.status_code = 'PH' THEN 1 ELSE 0 END) AS holiday,
       SUM(CASE WHEN a.status_code = 'PL' THEN 1 ELSE 0 END) AS paid_leave,
       SUM(CASE WHEN a.status_code = 'UL' THEN 1 ELSE 0 END) AS unpaid_leave,
       SUM(CASE WHEN a.late_minutes > 0 THEN 1 ELSE 0 END) AS late,
       SUM(CASE WHEN a.early_minutes > 0 THEN 1 ELSE 0 END) AS early,
       SUM(CASE WHEN a.status_code = 'MP' THEN 1 ELSE 0 END) AS missing,
       SUM(CASE WHEN a.status_code = 'FA' THEN 1 ELSE 0 END) AS force_attendance,
       SUM(CASE WHEN r.stage = 'draft' THEN 1 ELSE 0 END) AS pending_supervisor,
       SUM(CASE WHEN r.stage = 'supervisor' THEN 1 ELSE 0 END) AS pending_hod,
       SUM(CASE WHEN r.stage = 'hod' THEN 1 ELSE 0 END) AS pending_hr,
       SUM(CASE WHEN r.stage = 'finalized' THEN 1 ELSE 0 END) AS finalized,
       COALESCE(SUM(a.ot_minutes),0) AS bio_ot_minutes,
       COALESCE(SUM(COALESCE(otr.final_ot_minutes, a.ot_minutes)),0) AS ot_minutes,
       SUM(CASE WHEN otr.id IS NOT NULL THEN 1 ELSE 0 END) AS ot_reconciled,
       COUNT(*) AS marked
     FROM attendance_daily a
     JOIN employees e ON e.id = a.employee_id
     JOIN attendance_codes c ON c.code = a.status_code
     LEFT JOIN recon_daily r ON r.employee_id = a.employee_id AND r.work_date = a.work_date
     LEFT JOIN overtime_recon otr ON otr.employee_id = a.employee_id AND otr.work_date = a.work_date AND otr.status = 'approved'
     WHERE a.work_date = ? ${scopeSql}`,
    date, ...scopeParams,
  );
  const raw = get<{ c: number; today: number }>(
    `SELECT COUNT(*) AS c, SUM(CASE WHEN punch_date = ? THEN 1 ELSE 0 END) AS today FROM raw_punches`,
    date,
  );
  const lastSync = get<any>(
    `SELECT d.name, d.last_sync_at, d.connection_status, d.protocol FROM devices d ORDER BY COALESCE(d.last_sync_at,'') DESC LIMIT 1`,
  );
  const devices = all<any>(
    `SELECT id, name, protocol, connection_status, last_sync_at, last_error, location FROM devices ORDER BY name`,
  );
  const trend = all<any>(
    `SELECT a.work_date AS date,
            SUM(CASE WHEN c.is_present = 1 THEN 1 ELSE 0 END) AS present,
            SUM(CASE WHEN a.status_code = 'A' THEN 1 ELSE 0 END) AS absent
       FROM attendance_daily a JOIN employees e ON e.id=a.employee_id JOIN attendance_codes c ON c.code=a.status_code
      WHERE a.work_date >= ? AND a.work_date <= ? ${scopeSql}
      GROUP BY a.work_date ORDER BY a.work_date`,
    addDays(date, -6), date, ...scopeParams,
  );
  const departments = all<any>(
    `SELECT COALESCE(d.name,'Unassigned') AS department,
            SUM(CASE WHEN c.is_present = 1 THEN 1 ELSE 0 END) AS present,
            SUM(CASE WHEN a.status_code='A' THEN 1 ELSE 0 END) AS absent,
            COUNT(*) AS marked
       FROM attendance_daily a JOIN employees e ON e.id=a.employee_id
       JOIN attendance_codes c ON c.code=a.status_code LEFT JOIN departments d ON d.id=e.department_id
      WHERE a.work_date = ? ${scopeSql} GROUP BY e.department_id ORDER BY department`,
    date, ...scopeParams,
  );
  const workflow = {
    supervisor: get<{ v: string }>(`SELECT value AS v FROM settings WHERE key='workflow_supervisor'`)?.v === '1',
    hod: get<{ v: string }>(`SELECT value AS v FROM settings WHERE key='workflow_hod'`)?.v === '1',
    hr: get<{ v: string }>(`SELECT value AS v FROM settings WHERE key='workflow_hr'`)?.v === '1',
  };
  res.json({
    date,
    cards: {
      activeEmployees: active,
      present: today?.present ?? 0,
      absent: today?.absent ?? 0,
      weeklyOff: today?.weekly_off ?? 0,
      holiday: today?.holiday ?? 0,
      paidLeave: today?.paid_leave ?? 0,
      unpaidLeave: today?.unpaid_leave ?? 0,
      late: today?.late ?? 0,
      early: today?.early ?? 0,
      missing: today?.missing ?? 0,
      forceAttendance: today?.force_attendance ?? 0,
      pendingSupervisor: today?.pending_supervisor ?? 0,
      pendingHod: today?.pending_hod ?? 0,
      pendingHr: today?.pending_hr ?? 0,
      finalized: today?.finalized ?? 0,
      otMinutes: today?.ot_minutes ?? 0,
      bioOtMinutes: today?.bio_ot_minutes ?? 0,
      otReconciled: today?.ot_reconciled ?? 0,
      totalBiometricRecords: raw?.c ?? 0,
      biometricToday: raw?.today ?? 0,
      marked: today?.marked ?? 0,
    },
    lastSync,
    devices,
    trend,
    departments,
    workflow,
    system: {
      lastBackup: lastBackup(),
      realtime: realtimeStatus(),
      today: todayNepalISO(),
    },
  });
}));

// ------------------------------------------------------------------ raw punches
router.get('/biometric', requirePermission('biometric', 'view'), ah((req, res) => {
  const pg = paging(req, 50, 500);
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  const from = isDateString(req.query.from) ? String(req.query.from) : '';
  const to = isDateString(req.query.to) ? String(req.query.to) : '';
  if (from) { where.push('r.punch_date >= ?'); params.push(from); }
  if (to) { where.push('r.punch_date <= ?'); params.push(to); }
  if (req.query.deviceId) { where.push('r.device_id = ?'); params.push(Number(req.query.deviceId)); }
  if (req.query.source) { where.push('r.source = ?'); params.push(str(req.query.source, 20)); }
  if (req.query.matched === 'no') where.push('r.employee_id IS NULL');
  if (req.query.matched === 'yes') where.push('r.employee_id IS NOT NULL');
  const search = str(req.query.search, 100);
  if (search) {
    where.push('(e.emp_code LIKE ? OR e.name LIKE ? OR r.device_user_id LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  const sql = where.join(' AND ');
  const rows = all(
    `SELECT r.id, r.device_user_id, r.punch_time, r.punch_date, r.punch_type, r.verify_type, r.source, r.created_at,
            r.employee_id, e.emp_code, e.name AS employee_name, d.name AS device_name
       FROM raw_punches r
       LEFT JOIN employees e ON e.id = r.employee_id
       LEFT JOIN devices d ON d.id = r.device_id
      WHERE ${sql} ORDER BY r.punch_time DESC LIMIT ? OFFSET ?`,
    ...params, pg.limit, pg.offset,
  );
  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM raw_punches r LEFT JOIN employees e ON e.id=r.employee_id WHERE ${sql}`, ...params)?.c ?? 0;
  const summary = get<any>(
    `SELECT COUNT(*) AS records, COUNT(DISTINCT r.device_user_id) AS device_users,
            SUM(CASE WHEN r.employee_id IS NULL THEN 1 ELSE 0 END) AS unmatched
       FROM raw_punches r LEFT JOIN employees e ON e.id=r.employee_id WHERE ${sql}`,
    ...params,
  );
  res.json({ rows, total, page: pg.page, pageSize: pg.pageSize, summary });
}));

router.get('/biometric/unmatched', requirePermission('biometric', 'view'), ah((_req, res) => {
  res.json({ rows: unmatchedDeviceUsers() });
}));

router.post('/biometric/remap', requirePermission('biometric', 'edit'), ah((req, res) => {
  const biometricId = req.body?.biometricId ? str(req.body.biometricId, 60) : undefined;
  const updated = remapPunches(biometricId);
  audit(req, { module: 'biometric', action: 'remap', remarks: `Re-linked ${updated} raw punch(es)`, after: { biometricId, updated } });
  res.json({ ok: true, updated });
}));

// ------------------------------------------------------------------ processing
router.post('/processing/run', requirePermission('processing', 'edit'), ah((req, res) => {
  const from = isDateString(req.body?.from) ? String(req.body.from) : addDays(todayNepalISO(), -7);
  const to = isDateString(req.body?.to) ? String(req.body.to) : todayNepalISO();
  if (from > to) throw badRequest('From date cannot be after To date');
  const employeeIds = Array.isArray(req.body?.employeeIds) ? req.body.employeeIds.map(Number) : undefined;
  const summary = processAttendance({ from, to, employeeIds, includeManual: !!req.body?.includeManual });
  audit(req, { module: 'processing', action: 'run', after: summary, remarks: `Processed ${from} to ${to}` });
  res.json(summary);
}));

// ------------------------------------------------------------------ reconciliation
router.get('/attendance/recon', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const pg = paging(req, 100, 1000);
  const result = listRecon(
    {
      from: isDateString(req.query.from) ? String(req.query.from) : undefined,
      to: isDateString(req.query.to) ? String(req.query.to) : undefined,
      date: isDateString(req.query.date) ? String(req.query.date) : undefined,
      branchId: req.query.branchId ? Number(req.query.branchId) : undefined,
      departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
      shiftId: req.query.shiftId ? Number(req.query.shiftId) : undefined,
      status: req.query.status ? str(req.query.status, 4) : undefined,
      stage: req.query.stage ? str(req.query.stage, 20) : undefined,
      search: req.query.search ? str(req.query.search, 100) : undefined,
      lateOnly: req.query.lateOnly === '1',
      earlyOnly: req.query.earlyOnly === '1',
      missingOnly: req.query.missingOnly === '1',
      absentOnly: req.query.absentOnly === '1',
      forceOnly: req.query.forceOnly === '1',
      limit: pg.limit,
      offset: pg.offset,
    },
    req.user,
  );
  res.json({ ...result, page: pg.page, pageSize: pg.pageSize });
}));

router.post('/attendance/recon/correct', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const employeeId = Number(req.body?.employeeId);
  const workDate = str(req.body?.workDate, 10);
  if (!employeeId || !isDateString(workDate)) throw badRequest('Employee and date are required');
  const result = correctAttendance(
    {
      employeeId,
      workDate,
      reason: str(req.body?.reason, 500),
      patch: {
        statusCode: req.body?.statusCode ? str(req.body.statusCode, 4) : undefined,
        firstIn: req.body?.firstIn,
        lastOut: req.body?.lastOut,
        otMinutes: req.body?.otMinutes !== undefined ? Number(req.body.otMinutes) : undefined,
        lateMinutes: req.body?.lateMinutes !== undefined ? Number(req.body.lateMinutes) : undefined,
        earlyMinutes: req.body?.earlyMinutes !== undefined ? Number(req.body.earlyMinutes) : undefined,
        remarks: req.body?.remarks !== undefined ? str(req.body.remarks, 500) : undefined,
        shiftId: req.body?.shiftId ? Number(req.body.shiftId) : undefined,
      },
    },
    req.user!,
    req.ip,
  );
  res.json(result);
}));

router.get('/attendance/recon/adjustments', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const employeeId = Number(req.query.employeeId);
  const workDate = str(req.query.workDate, 10);
  if (!employeeId || !isDateString(workDate)) throw badRequest('Employee and date are required');
  res.json({ rows: adjustmentsFor(employeeId, workDate) });
}));

router.post('/attendance/recon/approve', requirePermission('reconciliation', 'approve'), ah((req, res) => {
  const target = str(req.body?.target, 20) as 'supervisor' | 'hod' | 'hr' | 'finalize';
  if (!['supervisor', 'hod', 'hr', 'finalize'].includes(target)) throw badRequest('Invalid approval stage');
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : undefined;
  const result = approveAttendance(
    {
      target,
      ids,
      from: isDateString(req.body?.from) ? String(req.body.from) : undefined,
      to: isDateString(req.body?.to) ? String(req.body.to) : undefined,
      departmentId: req.body?.departmentId ? Number(req.body.departmentId) : undefined,
      remarks: req.body?.remarks ? str(req.body.remarks, 500) : undefined,
    },
    req.user!,
    req.ip,
  );
  res.json(result);
}));

router.post('/attendance/recon/reopen', requirePermission('reconciliation', 'reopen'), ah((req, res) => {
  const employeeId = Number(req.body?.employeeId);
  const workDate = str(req.body?.workDate, 10);
  if (!employeeId || !isDateString(workDate)) throw badRequest('Employee and date are required');
  const result = reopenAttendance({ employeeId, workDate, reason: str(req.body?.reason, 500) }, req.user!, req.ip);
  res.json(result);
}));

router.get('/attendance/recon/:employeeId/:workDate', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const employeeId = Number(req.params.employeeId);
  const workDate = str(req.params.workDate, 10);
  const row = get<any>(
    `SELECT a.*, e.emp_code, e.name, e.designation, d.name AS department, s.name AS shift, r.stage, r.is_locked,
            r.supervisor_at, r.hod_at, r.hr_at, r.finalized_at,
            us.full_name AS supervisor_name, uh.full_name AS hod_name, uhr.full_name AS hr_name, uf.full_name AS finalized_name
       FROM attendance_daily a JOIN employees e ON e.id=a.employee_id
       LEFT JOIN departments d ON d.id=e.department_id LEFT JOIN shifts s ON s.id=a.shift_id
       LEFT JOIN recon_daily r ON r.employee_id=a.employee_id AND r.work_date=a.work_date
       LEFT JOIN users us ON us.id=r.supervisor_by
       LEFT JOIN users uh ON uh.id=r.hod_by
       LEFT JOIN users uhr ON uhr.id=r.hr_by
       LEFT JOIN users uf ON uf.id=r.finalized_by
      WHERE a.employee_id = ? AND a.work_date = ?`,
    employeeId, workDate,
  );
  if (!row) throw notFound('Attendance record not found');
  const punches = all(
    `SELECT punch_time, punch_type, verify_type, source FROM raw_punches
      WHERE employee_id = ? AND punch_date BETWEEN ? AND ? ORDER BY punch_time`,
    employeeId, addDays(workDate, -1), addDays(workDate, 1),
  );
  res.json({ row, punches, adjustments: adjustmentsFor(employeeId, workDate) });
}));

// ------------------------------------------------------------------ late / early analysis
router.get('/analysis/late-early', requirePermission('late_early', 'view'), ah((req, res) => {
  const pg = paging(req, 100, 1000);
  const result = listRecon(
    {
      from: isDateString(req.query.from) ? String(req.query.from) : addDays(todayNepalISO(), -7),
      to: isDateString(req.query.to) ? String(req.query.to) : todayNepalISO(),
      departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
      branchId: req.query.branchId ? Number(req.query.branchId) : undefined,
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
      lateOnly: req.query.mode !== 'early',
      earlyOnly: req.query.mode === 'early',
      limit: pg.limit,
      offset: pg.offset,
    },
    req.user,
  );
  const mode = req.query.mode === 'early' ? 'early' : 'late';
  const summary = {
    employees: new Set(result.rows.map((r: any) => r.employee_id)).size,
    occurrences: result.total,
    totalMinutes: get<{ m: number }>(
      `SELECT COALESCE(SUM(${mode === 'early' ? 'early_minutes' : 'late_minutes'}),0) AS m FROM attendance_daily a
        JOIN employees e ON e.id=a.employee_id
        WHERE a.work_date >= ? AND a.work_date <= ? AND ${mode === 'early' ? 'a.early_minutes' : 'a.late_minutes'} > 0`,
      isDateString(req.query.from) ? String(req.query.from) : addDays(todayNepalISO(), -7),
      isDateString(req.query.to) ? String(req.query.to) : todayNepalISO(),
    )?.m ?? 0,
  };
  res.json({ ...result, summary, page: pg.page, pageSize: pg.pageSize });
}));

export default router;
