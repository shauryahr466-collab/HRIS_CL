import { Router } from 'express';
import { all, get, run, tx } from '../db';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest, notFound, optStr, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { addDays, adToBs, eachDate, isDateString, todayISO } from '../lib/dates';
import { broadcast } from '../realtime';
import { assertDateUnlocked } from '../services/monthLock';
import { assertEmployeeInScope } from '../lib/scope';
import { processAttendance } from '../services/attendance';
import ExcelJS from 'exceljs';

const router = Router();

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// ------------------------------------------------------------------ shift master
// A stored -1 means "inherit the plant grace policy" (Settings). The API exposes
// that as null so the screens show an empty field instead of a magic number.
function graceForApi(value: number | null | undefined): number | null {
  return value === null || value === undefined || Number(value) < 0 ? null : Number(value);
}

function graceFromBody(value: unknown): number {
  if (value === null || value === undefined || value === '') return -1;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : -1;
}

router.get('/shifts', requirePermission('shifts', 'view'), ah((_req, res) => {
  const rows = all<any>(
    `SELECT s.*, (SELECT COUNT(*) FROM employees e WHERE e.shift_id = s.id) AS employee_count
       FROM shifts s ORDER BY s.name`,
  ).map((row) => ({ ...row, grace_late_min: graceForApi(row.grace_late_min), grace_early_min: graceForApi(row.grace_early_min) }));
  res.json({ rows });
}));

function validateShift(body: any) {
  const code = str(body?.code, 20).toUpperCase();
  const name = str(body?.name, 80);
  const startTime = str(body?.startTime, 5);
  const endTime = str(body?.endTime, 5);
  if (!code || !name) throw badRequest('Shift code and name are required');
  if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) throw badRequest('Start and end time must be in HH:MM 24-hour format');
  const minHours = Number(body?.minHours ?? 8);
  // Half day is always half of the required (full day) hours.
  const halfDay = minHours / 2;
  if (!(minHours > 0) || !Number.isFinite(minHours)) throw badRequest('Working hours configuration is invalid');
  const weeklyOffs = Array.isArray(body?.weeklyOffs)
    ? body.weeklyOffs.map(Number).filter((n: number) => n >= 0 && n <= 6).join(',')
    : str(body?.weeklyOffs, 20);
  return {
    code, name, startTime, endTime,
    breakMinutes: Math.max(0, Number(body?.breakMinutes ?? 0)),
    minHours, halfDay,
    graceLate: graceFromBody(body?.graceLate),
    graceEarly: graceFromBody(body?.graceEarly),
    isOvernight: body?.isOvernight ? 1 : endTime <= startTime ? 1 : 0,
    otAfter: Math.max(0, Number(body?.otAfter ?? 30)),
    otEligible: body?.otEligible === false ? 0 : 1,
    weeklyOffs: weeklyOffs || '6',
    inBuffer: Math.max(0, Math.min(720, Number(body?.inBuffer ?? 360))),
    outBuffer: Math.max(0, Math.min(720, Number(body?.outBuffer ?? 240))),
    isActive: body?.isActive === false ? 0 : 1,
  };
}

router.post('/shifts', requirePermission('shifts', 'create'), ah((req, res) => {
  const v = validateShift(req.body);
  if (get('SELECT id FROM shifts WHERE code = ? COLLATE NOCASE', v.code)) throw badRequest('Shift code already exists');
  const result = run(
    `INSERT INTO shifts (code, name, start_time, end_time, break_minutes, min_hours, half_day_hours, grace_late_min, grace_early_min, is_overnight, ot_after_minutes, ot_eligible, weekly_offs, in_buffer_minutes, out_buffer_minutes, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v.code, v.name, v.startTime, v.endTime, v.breakMinutes, v.minHours, v.halfDay, v.graceLate, v.graceEarly, v.isOvernight, v.otAfter, v.otEligible, v.weeklyOffs, v.inBuffer, v.outBuffer, v.isActive,
  );
  audit(req, { module: 'shifts', action: 'create', recordType: 'shift', recordId: result.lastInsertRowid, after: v });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/shifts/:id', requirePermission('shifts', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const before = get<any>('SELECT * FROM shifts WHERE id = ?', id);
  if (!before) throw notFound('Shift not found');
  const v = validateShift({
    ...before,
    code: req.body?.code ?? before.code,
    name: req.body?.name ?? before.name,
    startTime: req.body?.startTime ?? before.start_time,
    endTime: req.body?.endTime ?? before.end_time,
    breakMinutes: req.body?.breakMinutes ?? before.break_minutes,
    minHours: req.body?.minHours ?? before.min_hours,
    halfDayHours: req.body?.halfDayHours ?? before.half_day_hours,
    graceLate: req.body?.graceLate ?? before.grace_late_min,
    graceEarly: req.body?.graceEarly ?? before.grace_early_min,
    isOvernight: req.body?.isOvernight ?? before.is_overnight,
    otAfter: req.body?.otAfter ?? before.ot_after_minutes,
    otEligible: req.body?.otEligible ?? before.ot_eligible,
    weeklyOffs: req.body?.weeklyOffs ?? before.weekly_offs,
    inBuffer: req.body?.inBuffer ?? before.in_buffer_minutes,
    outBuffer: req.body?.outBuffer ?? before.out_buffer_minutes,
    isActive: req.body?.isActive ?? before.is_active,
  });
  run(
    `UPDATE shifts SET code=?, name=?, start_time=?, end_time=?, break_minutes=?, min_hours=?, half_day_hours=?, grace_late_min=?,
       grace_early_min=?, is_overnight=?, ot_after_minutes=?, ot_eligible=?, weekly_offs=?, in_buffer_minutes=?, out_buffer_minutes=?, is_active=?, updated_at=datetime('now') WHERE id=?`,
    v.code, v.name, v.startTime, v.endTime, v.breakMinutes, v.minHours, v.halfDay, v.graceLate, v.graceEarly, v.isOvernight, v.otAfter, v.otEligible, v.weeklyOffs, v.inBuffer, v.outBuffer, v.isActive, id,
  );
  audit(req, { module: 'shifts', action: 'edit', recordType: 'shift', recordId: id, before, after: v });
  res.json({ ok: true });
}));

router.delete('/shifts/:id', requirePermission('shifts', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  const shift = get<any>('SELECT * FROM shifts WHERE id = ?', id);
  if (!shift) throw notFound('Shift not found');
  const used = get<{ c: number }>('SELECT COUNT(*) AS c FROM employees WHERE shift_id = ?', id)?.c ?? 0;
  const roster = get<{ c: number }>('SELECT COUNT(*) AS c FROM roster WHERE shift_id = ?', id)?.c ?? 0;
  if (used || roster) throw badRequest('This shift is assigned to employees or roster days. Deactivate it instead of deleting.');
  run('DELETE FROM shifts WHERE id = ?', id);
  audit(req, { module: 'shifts', action: 'delete', recordType: 'shift', recordId: id, before: shift });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ roster
router.get('/roster', requirePermission('roster', 'view'), ah((req, res) => {
  const from = isDateString(req.query.from) ? String(req.query.from) : todayISO();
  const to = isDateString(req.query.to) ? String(req.query.to) : addDays(from, 6);
  if (from > to) throw badRequest('Invalid date range');
  const where = ['r.date >= ?', 'r.date <= ?'];
  const params: Array<string | number> = [from, to];
  if (req.query.departmentId) { where.push('e.department_id = ?'); params.push(Number(req.query.departmentId)); }
  if (req.query.branchId) { where.push('e.branch_id = ?'); params.push(Number(req.query.branchId)); }
  if (req.query.shiftId) { where.push('r.shift_id = ?'); params.push(Number(req.query.shiftId)); }
  if (req.query.employeeId) { where.push('r.employee_id = ?'); params.push(Number(req.query.employeeId)); }
  const sc = req.user?.scopeContractors ?? [];
  const sl = req.user?.scopeLocations ?? [];
  const sd = req.user?.scopeDepartments ?? [];
  if (sc.length) { where.push('e.contractor_id IN (' + sc.map(() => '?').join(',') + ')'); params.push(...sc); }
  if (sl.length && !sl.includes('All')) { where.push('e.work_location IN (' + sl.map(() => '?').join(',') + ')'); params.push(...sl); }
  if (sd.length) { where.push('e.department_id IN (' + sd.map(() => '?').join(',') + ')'); params.push(...sd); }
  const rows = all(
    `SELECT r.*, e.emp_code, e.name AS employee_name, d.name AS department, s.code AS shift_code, s.name AS shift_name,
            s.start_time, s.end_time
       FROM roster r JOIN employees e ON e.id = r.employee_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN shifts s ON s.id = r.shift_id
      WHERE ${where.join(' AND ')} ORDER BY r.date, e.emp_code LIMIT 5000`,
    ...params,
  );
  res.json({ rows, from, to });
}));

router.post('/roster', requirePermission('roster', 'create'), ah((req, res) => {
  const employeeId = Number(req.body?.employeeId);
  const date = str(req.body?.date, 10);
  const shiftId = req.body?.shiftId ? Number(req.body.shiftId) : null;
  if (!employeeId || !isDateString(date)) throw badRequest('Employee and date are required');
  assertDateUnlocked(date);
  const emp = get<any>('SELECT * FROM employees WHERE id = ?', employeeId);
  if (!emp) throw badRequest('Employee not found');
  assertEmployeeInScope(req.user, emp);
  if (shiftId && !get('SELECT id FROM shifts WHERE id = ?', shiftId)) throw badRequest('Shift not found');
  if (shiftId) {
    const e = emp;
          if (e?.contractor_id) {
      const rule = get<any>('SELECT allowed_shift_ids FROM contractor_rules WHERE contractor_id = ? AND (work_location = ? OR work_location = \'All\') ORDER BY CASE work_location WHEN ? THEN 0 ELSE 1 END LIMIT 1', e.contractor_id, e.work_location ?? 'All', e.work_location ?? 'All');
      if (rule) {
        const allowed = JSON.parse(rule.allowed_shift_ids || '[]');
        if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(shiftId)) throw badRequest('This shift is not allowed for this employee\'s contractor');
      }
    }
  }
  const isWeekOff = req.body?.isWeekOff ? 1 : 0;
  const existing = get<any>('SELECT * FROM roster WHERE employee_id = ? AND date = ?', employeeId, date);
  if (existing) {
    if (!req.body?.confirm) throw badRequest('A roster entry already exists for this employee and date. Confirm to replace it.');
    run('UPDATE roster SET shift_id = ?, is_week_off = ?, note = ?, updated_at = datetime(\'now\') WHERE id = ?', shiftId, isWeekOff, optStr(req.body?.note, 200), existing.id);
    audit(req, { module: 'roster', action: 'edit', recordType: 'roster', recordId: existing.id, before: existing, after: { shiftId, isWeekOff } });
  } else {
    const result = run('INSERT INTO roster (employee_id, date, shift_id, is_week_off, note, created_by) VALUES (?, ?, ?, ?, ?, ?)', employeeId, date, shiftId, isWeekOff, optStr(req.body?.note, 200), req.user!.id);
    audit(req, { module: 'roster', action: 'create', recordType: 'roster', recordId: result.lastInsertRowid, after: { employeeId, date, shiftId, isWeekOff } });
  }
  // Weekly-off warning: if the employee's weekly off days include this day,
  // the roster still wins, but we tell the caller.
  const empWo = get<any>('SELECT weekly_off_days FROM employees WHERE id = ?', employeeId);
  let warning: string | null = null;
  const offDays = JSON.parse(empWo?.weekly_off_days || '[]');
  if (Array.isArray(offDays) && offDays.includes(new Date(date + 'T00:00:00').getDay())) {
    warning = 'This day is a weekly off day for this employee. The roster entry still applies.';
  }
  // Feed the rule engine so the monthly grid shows the right code.
  try {
    processAttendance({ from: date, to: date, employeeIds: [employeeId], includeManual: true });
  } catch {
    /* processing failures must not undo the roster save */
  }
  broadcast('roster.updated', { date });
  res.json({ ok: true, warning });
}));

router.post('/roster/bulk', requirePermission('roster', 'create'), ah((req, res) => {
  const employeeIds: number[] = Array.isArray(req.body?.employeeIds) ? req.body.employeeIds.map(Number) : [];
  const from = str(req.body?.from, 10);
  const to = str(req.body?.to, 10);
  const shiftId = Number(req.body?.shiftId);
  if (!employeeIds.length) throw badRequest('Select at least one employee');
  if (!isDateString(from) || !isDateString(to) || from > to) throw badRequest('Invalid date range');
  if (!shiftId || !get('SELECT id FROM shifts WHERE id = ?', shiftId)) throw badRequest('Select a valid shift');
  const dates = eachDate(from, to).slice(0, 120);
  for (const d of dates) assertDateUnlocked(d);
  const skipWeekOffs = !!req.body?.skipExisting;
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  tx(() => {
    for (const employeeId of employeeIds) {
      if (!get('SELECT id FROM employees WHERE id = ?', employeeId)) continue;
      for (const date of dates) {
        const existing = get<any>('SELECT id FROM roster WHERE employee_id = ? AND date = ?', employeeId, date);
        if (existing) {
          if (skipWeekOffs) { skipped++; continue; }
          run('UPDATE roster SET shift_id = ?, is_week_off = 0, updated_at = datetime(\'now\') WHERE id = ?', shiftId, existing.id);
          updated++;
        } else {
          run('INSERT INTO roster (employee_id, date, shift_id, is_week_off, created_by) VALUES (?, ?, ?, 0, ?)', employeeId, date, shiftId, req.user!.id);
          inserted++;
        }
      }
    }
  });
  audit(req, { module: 'roster', action: 'bulk_assign', after: { employeeIds: employeeIds.length, from, to, shiftId, inserted, updated, skipped } });
  broadcast('roster.updated', { from, to });
  res.json({ ok: true, inserted, updated, skipped, days: dates.length });
}));

router.delete('/roster/:id', requirePermission('roster', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  const row = get<any>('SELECT * FROM roster WHERE id = ?', id);
  if (!row) throw notFound('Roster entry not found');
  run('DELETE FROM roster WHERE id = ?', id);
  audit(req, { module: 'roster', action: 'delete', recordType: 'roster', recordId: id, before: row });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ holidays
router.get('/holidays', requireAuth, ah((req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  res.json({ rows: all('SELECT * FROM holidays WHERE date >= ? AND date <= ? ORDER BY date', `${year}-01-01`, `${year}-12-31`) });
}));

router.post('/holidays', requirePermission('shifts', 'create'), ah((req, res) => {
  const date = str(req.body?.date, 10);
  const name = str(req.body?.name, 120);
  if (!isDateString(date)) throw badRequest('A valid holiday date is required');
  if (!name) throw badRequest('Holiday name is required');
  if (get('SELECT id FROM holidays WHERE date = ?', date)) throw badRequest('A holiday already exists on this date');
  const nameNp = optStr(req.body?.nameNp, 120);
  const nameEn = optStr(req.body?.nameEn, 120) ?? name;
  const locations = str(req.body?.locations, 200) || 'All';
  const result = run('INSERT INTO holidays (date, name, name_np, name_en, type, is_paid, locations) VALUES (?, ?, ?, ?, ?, ?, ?)', date, name, nameNp, nameEn, str(req.body?.type, 20) || 'public', req.body?.isPaid === false ? 0 : 1, locations);
  audit(req, { module: 'shifts', action: 'create_holiday', recordType: 'holiday', recordId: result.lastInsertRowid, after: { date, name } });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/holidays/:id', requirePermission('shifts', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const row = get<any>('SELECT * FROM holidays WHERE id = ?', id);
  if (!row) throw notFound('Holiday not found');
  const date = req.body?.date ? str(req.body.date, 10) : row.date;
  if (!isDateString(date)) throw badRequest('A valid holiday date is required');
  const name = req.body?.name ? str(req.body.name, 120) : row.name;
  if (!name) throw badRequest('Holiday name is required');
  const nameNp = req.body?.nameNp !== undefined ? optStr(req.body.nameNp, 120) : row.name_np;
  const nameEn = req.body?.nameEn !== undefined ? (optStr(req.body.nameEn, 120) ?? name) : (row.name_en ?? name);
  const locations = req.body?.locations !== undefined ? (str(req.body.locations, 200) || 'All') : row.locations;
  const type = req.body?.type ? str(req.body.type, 20) : row.type;
  const isPaid = req.body?.isPaid !== undefined ? (req.body.isPaid === false ? 0 : 1) : row.is_paid;
  run('UPDATE holidays SET date = ?, name = ?, name_np = ?, name_en = ?, type = ?, is_paid = ?, locations = ? WHERE id = ?', date, name, nameNp, nameEn, type, isPaid, locations, id);
  audit(req, { module: 'shifts', action: 'edit_holiday', recordType: 'holiday', recordId: id, before: row, after: { date, name, nameNp, nameEn, type, isPaid, locations } });
  res.json({ ok: true });
}));

router.delete('/holidays/:id', requirePermission('shifts', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  const row = get<any>('SELECT * FROM holidays WHERE id = ?', id);
  if (!row) throw notFound('Holiday not found');
  run('DELETE FROM holidays WHERE id = ?', id);
  audit(req, { module: 'shifts', action: 'delete_holiday', recordType: 'holiday', recordId: id, before: row });
  res.json({ ok: true });
}));

router.get('/roster/export', requirePermission('roster', 'export'), ah(async (req, res) => {
  const month = String(req.query.month || '').trim();
  if (!/^\d{4}-\d{2}$/.test(month)) throw badRequest('Month must be YYYY-MM');
  const [y, m] = month.split('-').map(Number);
  const from = `${month}-01`;
  const last = new Date(y, m, 0).getDate();
  const to = `${month}-${String(last).padStart(2, '0')}`;
  const days: string[] = [];
  for (let i = 1; i <= last; i++) days.push(`${month}-${String(i).padStart(2, '0')}`);
  const rows = all<any>(
    `SELECT r.employee_id, r.date, r.shift_id, r.is_week_off, s.code AS shift_code
       FROM roster r LEFT JOIN shifts s ON s.id = r.shift_id
      WHERE r.date >= ? AND r.date <= ?`,
    from, to,
  );
  const byEmpDay = new Map<string, any>();
  for (const r of rows) byEmpDay.set(`${r.employee_id}|${r.date}`, r);
  const employees = all<any>('SELECT id, emp_code, name FROM employees WHERE status = \'active\' ORDER BY emp_code');

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Roster');
  // Row 1: Nepali dates
  const header1 = ['Employee', 'Code', ...days.map((d) => {
    const bs = adToBs(d);
    return bs ? `${bs.split('-')[0]} ${['Baisakh','Jestha','Ashadh','Shrawan','Bhadra','Ashwin','Kartik','Mangsir','Poush','Magh','Falgun','Chaitra'][Number(bs.split('-')[1]) - 1]} ${Number(bs.split('-')[2])}` : d;
  })];
  // Row 2: English dates
  const header2 = ['', '', ...days.map((d) => d.slice(8))];
  ws.addRow(header1);
  ws.addRow(header2);
  for (const e of employees) {
    const row = [e.name, e.emp_code];
    for (const d of days) {
      const r = byEmpDay.get(`${e.id}|${d}`);
      row.push(r ? (r.is_week_off ? 'WO' : (r.shift_code ?? '')) : '');
    }
    ws.addRow(row);
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="roster-${month}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
}));

router.get('/roster/strip', requirePermission('roster', 'view'), ah((req, res) => {
  const date = String(req.query.date || new Date().toISOString().slice(0,10));
  const sc = req.user?.scopeContractors ?? [];
  const sl = req.user?.scopeLocations ?? [];
  const sd = req.user?.scopeDepartments ?? [];
  const empFilter = 'e.id IN (SELECT id FROM employees WHERE 1=1' +
    (sc.length ? ' AND contractor_id IN (' + sc.join(',') + ')' : '') +
    (sl.length && !sl.includes('All') ? ' AND work_location IN (' + sl.map((x: string) => `'${x}'`).join(',') + ')' : '') +
    (sd.length ? ' AND department_id IN (' + sd.join(',') + ')' : '') + ')';
  const withShift = get<{ c: number }>(`SELECT COUNT(*) AS c FROM roster r JOIN employees e ON e.id=r.employee_id WHERE r.date=? AND r.shift_id IS NOT NULL AND ${empFilter.replace('e.id','r.employee_id')}`, date)?.c ?? 0;
  const weekOff = get<{ c: number }>(`SELECT COUNT(*) AS c FROM roster r JOIN employees e ON e.id=r.employee_id WHERE r.date=? AND r.is_week_off=1 AND ${empFilter.replace('e.id','r.employee_id')}`, date)?.c ?? 0;
  const noRoster = get<{ c: number }>(`SELECT COUNT(*) AS c FROM employees e WHERE e.status='active' AND ${empFilter} AND NOT EXISTS (SELECT 1 FROM roster r WHERE r.employee_id=e.id AND r.date=?)`, date)?.c ?? 0;
  res.json({ withShift, weekOff, noRoster });
}));

export default router;
