import { Router } from 'express';
import { all, get, run } from '../db';
import { requireAuth, requireMonthControl, requirePermission } from '../auth';
import { ah, badRequest, notFound, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { attendanceCodes, processAttendance } from '../services/attendance';
import { attendanceCalendar } from '../services/attendanceCalendar';
import { adjustmentsFor, approveAttendance, correctAttendance, listRecon, reopenAttendance } from '../services/recon';
import { employeeScope } from '../lib/scope';
import { remapPunches, unmatchedDeviceUsers } from '../services/punches';
import { monthGrid } from '../services/monthlyGrid';
import { bulkForceAttendance } from '../services/bulkForce';
import { getMonthLock, listMonthLocks, lockMonth, unlockMonth } from '../services/monthLock';
import { addDays, isDateString, todayNepalISO } from '../lib/dates';
import { lastBackup } from '../services/backup';
import { broadcast, realtimeStatus } from '../realtime';
import {
  bulkPatchDaily,
  getDailyRules,
  listDaily,
  patchDailyRow,
  saveDailyRules,
} from '../services/dailyRecon';

const router = Router();

// ------------------------------------------------------------------ daily reconciliation module
router.get('/attendance/daily', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const date = isDateString(req.query.date) ? String(req.query.date) : todayNepalISO();
  res.json(listDaily(date, req.user!));
}));

router.get('/attendance/daily/rules', requirePermission('reconciliation', 'view'), ah((_req, res) => {
  res.json(getDailyRules());
}));

router.put('/attendance/daily/rules', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const body = req.body ?? {};
  res.json(
    saveDailyRules(
      {
        graceMinutes: body.graceMinutes !== undefined ? Number(body.graceMinutes) : undefined,
        fullShiftHours: body.fullShiftHours !== undefined ? Number(body.fullShiftHours) : undefined,
        halfDayHours: body.halfDayHours !== undefined ? Number(body.halfDayHours) : undefined,
        shifts: Array.isArray(body.shifts) ? body.shifts : undefined,
      },
      { user: req.user, ip: req.ip },
    ),
  );
}));

// Defined before /:id so "bulk" is never read as a row id.
router.patch('/attendance/bulk', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const employeeIds = Array.isArray(req.body?.employeeIds) ? req.body.employeeIds.map(Number) : [];
  const date = typeof req.body?.date === 'string' ? req.body.date : '';
  const patch = req.body?.patch ?? {};
  res.json(
    bulkPatchDaily(
      employeeIds,
      date,
      {
        status: patch.status !== undefined ? String(patch.status) : undefined,
        actionState: patch.actionState !== undefined ? String(patch.actionState) : undefined,
        reasonCode: patch.reasonCode !== undefined ? (patch.reasonCode === null ? null : String(patch.reasonCode)) : undefined,
        hrNote: patch.hrNote !== undefined ? (patch.hrNote === null ? null : String(patch.hrNote)) : undefined,
      },
      { user: req.user, ip: req.ip },
    ),
  );
}));

// A negative id (-employeeId) creates the missing day row on first edit.
router.patch('/attendance/:id', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id === 0) throw badRequest('A valid attendance row id is required');
  const body = req.body ?? {};
  res.json(
    patchDailyRow(
      id,
      {
        shiftCode: body.shiftCode !== undefined ? String(body.shiftCode) : undefined,
        punchIn: body.punchIn !== undefined ? (body.punchIn === null ? null : String(body.punchIn)) : undefined,
        punchOut: body.punchOut !== undefined ? (body.punchOut === null ? null : String(body.punchOut)) : undefined,
        status: body.status !== undefined ? String(body.status) : undefined,
        reasonCode: body.reasonCode !== undefined ? (body.reasonCode === null ? null : String(body.reasonCode)) : undefined,
        actionState: body.actionState !== undefined ? String(body.actionState) : undefined,
        hrNote: body.hrNote !== undefined ? (body.hrNote === null ? null : String(body.hrNote)) : undefined,
      },
      { user: req.user, ip: req.ip },
      body.workDate !== undefined ? String(body.workDate) : undefined,
    ),
  );
}));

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
  let date = isDateString(req.query.date) ? String(req.query.date) : todayNepalISO();
  // Early in the Nepal day nothing is marked yet. Show the latest marked day
  // instead of a wall of zeros, and say so on the page.
  let dateFallback = false;
  if (!req.query.date) {
    const marked = get<{ c: number }>('SELECT COUNT(*) AS c FROM attendance_daily WHERE work_date = ?', date)?.c ?? 0;
    if (!marked) {
      const latest = get<{ m: string | null }>('SELECT MAX(work_date) AS m FROM attendance_daily')?.m;
      if (latest && latest !== date) {
        date = latest;
        dateFallback = true;
      }
    }
  }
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

  // Month figures for the "This month" cards. The month follows the shown date.
  const monthStart = `${date.slice(0, 7)}-01`;
  const monthRow = get<any>(
    `SELECT SUM(CASE WHEN c.is_present = 1 THEN 1 ELSE 0 END) AS days_worked,
            COALESCE(SUM(a.ot_minutes),0) AS ot_minutes
       FROM attendance_daily a
       JOIN employees e ON e.id = a.employee_id
       JOIN attendance_codes c ON c.code = a.status_code
      WHERE a.work_date >= ? AND a.work_date <= ? ${scopeSql}`,
    monthStart, date, ...scopeParams,
  );
  const contractors = get<{ c: number }>('SELECT COUNT(*) AS c FROM contractors WHERE is_active = 1')?.c ?? 0;
  const openMonths = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_month_locks WHERE status = 'unlocked'`)?.c ?? 0;
  const billsByStatus = all<any>('SELECT status, COUNT(*) AS c FROM contractor_bills GROUP BY status ORDER BY status');
  const billsTotal = billsByStatus.reduce((sum, b) => sum + Number(b.c), 0);
  const billsPending = billsByStatus
    .filter((b) => ['Draft', 'Under Verification'].includes(String(b.status)))
    .reduce((sum, b) => sum + Number(b.c), 0);
  const attention = {
    pendingSupervisor: get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily WHERE stage = 'draft'`)?.c ?? 0,
    pendingHod: get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily WHERE stage = 'supervisor'`)?.c ?? 0,
    pendingHr: get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily WHERE stage = 'hod'`)?.c ?? 0,
    finalized: get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily WHERE stage = 'finalized'`)?.c ?? 0,
    pendingChanges: get<{ c: number }>(`SELECT COUNT(*) AS c FROM employee_change_requests WHERE status = 'pending'`)?.c ?? 0,
    pendingOt: get<{ c: number }>(`SELECT COUNT(*) AS c FROM overtime_recon WHERE status = 'pending'`)?.c ?? 0,
    lockedAccounts: get<{ c: number }>(`SELECT COUNT(*) AS c FROM users WHERE locked_until IS NOT NULL`)?.c ?? 0,
    failedPunches: get<{ c: number }>(`SELECT COUNT(*) AS c FROM raw_punches WHERE employee_id IS NULL`)?.c ?? 0,
  };

  res.json({
    date,
    dateFallback,
    month: {
      activeWorkers: active,
      contractors,
      daysWorked: monthRow?.days_worked ?? 0,
      otHours: Math.round(((monthRow?.ot_minutes ?? 0) / 60) * 100) / 100,
      openMonths,
    },
    bills: {
      byStatus: billsByStatus.map((b) => ({ status: String(b.status), count: Number(b.c) })),
      total: billsTotal,
      pending: billsPending,
    },
    attention,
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
  const sc = req.user?.scopeContractors ?? [];
  const sl = req.user?.scopeLocations ?? [];
  const sd = req.user?.scopeDepartments ?? [];
  if (sc.length || sl.length || sd.length) {
    where.push('r.employee_id IN (SELECT id FROM employees WHERE 1=1' +
      (sc.length ? ' AND contractor_id IN (' + sc.map(() => '?').join(',') + ')' : '') +
      (sl.length && !sl.includes('All') ? ' AND work_location IN (' + sl.map(() => '?').join(',') + ')' : '') +
      (sd.length ? ' AND department_id IN (' + sd.map(() => '?').join(',') + ')' : '') +
      ')');
    if (sc.length) params.push(...sc);
    if (sl.length && !sl.includes('All')) params.push(...sl);
    if (sd.length) params.push(...sd);
  }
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

// ------------------------------------------------------------------ monthly grid & month lock
router.get('/attendance/month-grid', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const calendar = req.query.calendar === 'bs' ? 'bs' : 'ad';
  let year = Number(req.query.year) || new Date().getFullYear();
  let month = Number(req.query.month) || new Date().getMonth() + 1;
  let bsYear: number | undefined;
  let bsMonth: number | undefined;
  const bsFrom = req.query.bsFrom ? str(req.query.bsFrom, 10) : undefined;
  const bsTo = req.query.bsTo ? str(req.query.bsTo, 10) : undefined;
  if (calendar === 'bs' && !bsFrom && !bsTo) {
    bsYear = Number(req.query.bsYear);
    bsMonth = Number(req.query.bsMonth);
    if (!bsYear || !bsMonth) throw badRequest('Choose a BS year and month');
  } else {
    if (month < 1 || month > 12) throw badRequest('Invalid month');
  }
  res.json(
    monthGrid(
      {
        year,
        month,
        calendar,
        bsYear,
        bsMonth,
        bsFrom,
        bsTo,
        contractorId: req.query.contractorId ? Number(req.query.contractorId) : undefined,
        workLocation: req.query.workLocation ? str(req.query.workLocation, 20) : undefined,
        departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
        search: req.query.search ? str(req.query.search, 100) : undefined,
      },
      req.user,
    ),
  );
}));

router.get('/attendance/monthly-strip', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const calendar = req.query.calendar === 'bs' ? 'bs' : 'ad';
  let year = Number(req.query.year) || new Date().getFullYear();
  let month = Number(req.query.month) || new Date().getMonth() + 1;
  let bsYear: number | undefined;
  let bsMonth: number | undefined;
  let from: string;
  let to: string;
  if (calendar === 'bs') {
    bsYear = Number(req.query.bsYear);
    bsMonth = Number(req.query.bsMonth);
    const r = (require('../lib/dates') as any).bsMonthRange(bsYear, bsMonth);
    year = 0; month = 0;
    from = r.from; to = r.to;
  } else {
    const fromD = `${year}-${String(month).padStart(2, '0')}-01`;
    const last = new Date(year, month, 0).getDate();
    const toD = `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
    from = fromD; to = toD;
  }
  // corrections count
  const sc = req.user?.scopeContractors ?? [];
  const sl = req.user?.scopeLocations ?? [];
  const sd = req.user?.scopeDepartments ?? [];
  const empFilter = 'e.id IN (SELECT id FROM employees WHERE 1=1' +
    (sc.length ? ' AND contractor_id IN (' + sc.join(',') + ')' : '') +
    (sl.length && !sl.includes('All') ? ' AND work_location IN (' + sl.map((x: string) => `'${x}'`).join(',') + ')' : '') +
    (sd.length ? ' AND department_id IN (' + sd.join(',') + ')' : '') + ')';
  // ensure from/to defined
  const corrections = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_adjustments a JOIN employees e ON e.id=a.employee_id WHERE a.work_date >= ? AND a.work_date <= ? AND ${empFilter}`, from, to)?.c ?? 0;
  const noPunch = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date >= ? AND a.work_date <= ? AND a.first_in IS NULL AND ${empFilter.replace('e.id', 'a.employee_id')}`, from, to)?.c ?? 0;
  const y = Number(from.slice(0, 4));
  const m = Number(from.slice(5, 7));
  const lock = get<any>('SELECT status, locked_at FROM attendance_month_locks WHERE year = ? AND month = ?', y, m);
  res.json({ corrections, noPunch, lockState: lock ? (lock.status === 'locked' ? 'Locked ' + (lock.locked_at ?? '') : 'Open') : 'Open' });
}));

router.get('/reconciliation/strip', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const date = String(req.query.date || new Date().toISOString().slice(0,10));
  const sc = req.user?.scopeContractors ?? [];
  const sl = req.user?.scopeLocations ?? [];
  const sd = req.user?.scopeDepartments ?? [];
  const empFilter = 'e.id IN (SELECT id FROM employees WHERE 1=1' +
    (sc.length ? ' AND contractor_id IN (' + sc.join(',') + ')' : '') +
    (sl.length && !sl.includes('All') ? ' AND work_location IN (' + sl.map((x: string) => `'${x}'`).join(',') + ')' : '') +
    (sd.length ? ' AND department_id IN (' + sd.join(',') + ')' : '') + ')';
  const pending = get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily r JOIN employees e ON e.id=r.employee_id WHERE r.work_date=? AND r.stage='draft' AND ${empFilter.replace('e.id','r.employee_id')}`, date)?.c ?? 0;
  const corrected = get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily r JOIN employees e ON e.id=r.employee_id WHERE r.work_date=? AND r.stage IN ('supervisor','hod','hr') AND ${empFilter.replace('e.id','r.employee_id')}`, date)?.c ?? 0;
  const approved = get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily r JOIN employees e ON e.id=r.employee_id WHERE r.work_date=? AND r.stage='finalized' AND ${empFilter.replace('e.id','r.employee_id')}`, date)?.c ?? 0;
  res.json({ pending, corrected, approved });
}));

router.get('/late-early/strip', requirePermission('late_early', 'view'), ah((req, res) => {
  const from = String(req.query.from || new Date().toISOString().slice(0,10));
  const to = String(req.query.to || from);
  const sc = req.user?.scopeContractors ?? [];
  const sl = req.user?.scopeLocations ?? [];
  const sd = req.user?.scopeDepartments ?? [];
  const empFilter = 'e.id IN (SELECT id FROM employees WHERE 1=1' +
    (sc.length ? ' AND contractor_id IN (' + sc.join(',') + ')' : '') +
    (sl.length && !sl.includes('All') ? ' AND work_location IN (' + sl.map((x: string) => `'${x}'`).join(',') + ')' : '') +
    (sd.length ? ' AND department_id IN (' + sd.join(',') + ')' : '') + ')';
  const late = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date >= ? AND a.work_date <= ? AND a.late_minutes > 0 AND ${empFilter.replace('e.id','a.employee_id')}`, from, to)?.c ?? 0;
  const early = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date >= ? AND a.work_date <= ? AND a.early_minutes > 0 AND ${empFilter.replace('e.id','a.employee_id')}`, from, to)?.c ?? 0;
  const both = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date >= ? AND a.work_date <= ? AND a.late_minutes > 0 AND a.early_minutes > 0 AND ${empFilter.replace('e.id','a.employee_id')}`, from, to)?.c ?? 0;
  res.json({ late, early, both });
}));

router.get('/force-attendance/strip', requirePermission('force_attendance', 'view'), ah((req, res) => {
  const from = String(req.query.from || new Date().toISOString().slice(0,10));
  const to = String(req.query.to || from);
  const forcedDays = get<{ c: number }>(`SELECT COUNT(*) AS c FROM force_attendance WHERE work_date >= ? AND work_date <= ?`, from, to)?.c ?? 0;
  const workers = get<{ c: number }>(`SELECT COUNT(DISTINCT employee_id) AS c FROM force_attendance WHERE work_date >= ? AND work_date <= ?`, from, to)?.c ?? 0;
  const last = get<{ t: string }>(`SELECT MAX(requested_at) AS t FROM force_attendance WHERE work_date >= ? AND work_date <= ?`, from, to)?.t ?? null;
  res.json({ forcedDays, workers, last });
}));

router.get('/biometric/strip', requirePermission('biometric', 'view'), ah((req, res) => {
  const today = new Date().toISOString().slice(0,10);
  const punchesToday = get<{ c: number }>(`SELECT COUNT(*) AS c FROM raw_punches WHERE date(punch_time) = ?`, today)?.c ?? 0;
  const noPunch = get<{ c: number }>(`SELECT COUNT(*) AS c FROM employees e WHERE e.status='active' AND NOT EXISTS (SELECT 1 FROM raw_punches r WHERE r.employee_id=e.id AND date(r.punch_time)=?)`, today)?.c ?? 0;
  res.json({ punchesToday, noPunch });
}));

router.get('/attendance/day-punches/:employeeId/:workDate', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const employeeId = Number(req.params.employeeId);
  const workDate = str(req.params.workDate, 10);
  if (!employeeId || !isDateString(workDate)) throw badRequest('Employee and date are required');
  res.json({
    punches: all(
      `SELECT punch_time, punch_type, verify_type, source FROM raw_punches
        WHERE employee_id = ? AND punch_date BETWEEN ? AND ? ORDER BY punch_time`,
      employeeId,
      addDays(workDate, -1),
      addDays(workDate, 1),
    ),
    adjustments: adjustmentsFor(employeeId, workDate),
  });
}));

router.post('/attendance/bulk-force', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const result = bulkForceAttendance(
    {
      employeeIds: Array.isArray(req.body?.employeeIds) ? req.body.employeeIds.map(Number).filter(Boolean) : [],
      from: isDateString(req.body?.from) ? String(req.body.from) : '',
      to: isDateString(req.body?.to) ? String(req.body.to) : '',
      statusCode: str(req.body?.statusCode, 4),
      firstIn: req.body?.firstIn ? str(req.body.firstIn, 5) : null,
      lastOut: req.body?.lastOut ? str(req.body.lastOut, 5) : null,
      reason: str(req.body?.reason, 500),
    },
    req.user!,
    req.ip,
  );
  res.json(result);
}));

router.get('/attendance/month-locks', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  res.json({ rows: listMonthLocks(year) });
}));

router.post('/attendance/month-lock', requirePermission('reconciliation', 'edit'), requireMonthControl, ah((req, res) => {
  const year = Number(req.body?.year);
  const month = Number(req.body?.month);
  if (!year || !month || month < 1 || month > 12) throw badRequest('A valid year and month are required');
  const before = getMonthLock(year, month);
  const lock = lockMonth(year, month, req.user!.id);
  audit(req, { module: 'reconciliation', action: 'month_lock', recordType: 'attendance_month_locks', recordId: `${year}-${month}`, before, after: lock });
  broadcast('attendance.processed', { monthLock: `${year}-${month}` });
  res.json(lock);
}));

router.post('/attendance/month-unlock', requirePermission('reconciliation', 'edit'), requireMonthControl, ah((req, res) => {
  const year = Number(req.body?.year);
  const month = Number(req.body?.month);
  const reason = str(req.body?.reason, 500);
  if (!year || !month || month < 1 || month > 12) throw badRequest('A valid year and month are required');
  if (!reason) throw badRequest('A reason is mandatory when unlocking a month');
  const before = getMonthLock(year, month);
  const lock = unlockMonth(year, month, reason, req.user!.id);
  audit(req, {
    module: 'reconciliation',
    action: 'month_unlock',
    recordType: 'attendance_month_locks',
    recordId: `${year}-${month}`,
    before,
    after: lock,
    remarks: reason,
  });
  broadcast('attendance.processed', { monthUnlock: `${year}-${month}` });
  res.json(lock);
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
        force: req.body?.force === true,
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
