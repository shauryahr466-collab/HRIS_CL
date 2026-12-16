import { all } from '../db';
import { OFFICIAL_CODES, codeInfo, displayCode, uniqueCodeLegend } from '../lib/attendanceCodes';
import { addDays, bsMonthRange, bsToAd, eachDate, monthRange } from '../lib/dates';
import { employeeScope } from '../lib/scope';
import type { AuthUser } from '../types';
import { getMonthLock } from './monthLock';

export interface MonthGridFilters {
  year: number;
  month: number;
  calendar?: 'ad' | 'bs';
  bsYear?: number;
  bsMonth?: number;
  bsFrom?: string;
  bsTo?: string;
  contractorId?: number;
  workLocation?: string;
  departmentId?: number;
  search?: string;
}

interface AttendanceRow {
  employee_id: number;
  work_date: string;
  status_code: string;
  first_in: string | null;
  last_out: string | null;
  worked_minutes: number;
  ot_minutes: number;
  bio_ot_minutes: number | null;
  late_minutes: number;
  early_minutes: number;
  is_manual: number;
  is_locked: number;
  rule_source: string | null;
  rule_snapshot_json: string | null;
  rule_warning: string | null;
  paid_factor: number | null;
}

export function monthGrid(filters: MonthGridFilters, user?: AuthUser) {
  const calendar = filters.calendar === 'bs' && filters.bsYear && filters.bsMonth ? 'bs' : 'ad';
  let from = '';
  let to = '';
  let days = 0;
  let year = filters.year;
  let month = filters.month;
  let bsYear: number | null = null;
  let bsMonth: number | null = null;
  if (filters.bsFrom && filters.bsTo) {
    from = bsToAd(String(filters.bsFrom));
    to = bsToAd(String(filters.bsTo));
    days = eachDate(from, to).length;
    year = Number(from.slice(0, 4));
    month = Number(from.slice(5, 7));
    const bs = String(filters.bsFrom);
    bsYear = Number(bs.slice(0, 4));
    bsMonth = Number(bs.slice(5, 7));
  } else if (calendar === 'bs') {
    const r = bsMonthRange(Number(filters.bsYear), Number(filters.bsMonth));
    from = r.from;
    to = r.to;
    days = r.days;
    year = Number(from.slice(0, 4));
    month = Number(from.slice(5, 7));
    bsYear = Number(filters.bsYear);
    bsMonth = Number(filters.bsMonth);
  } else {
    const r = monthRange(filters.year, filters.month);
    from = r.from;
    to = r.to;
    days = r.days;
  }
  const where: string[] = [`e.status = 'active'`];
  const params: Array<string | number> = [];
  const sc = user?.scopeContractors ?? [];
  const sl = user?.scopeLocations ?? [];
  const sd = user?.scopeDepartments ?? [];
  if (sc.length) { where.push('e.contractor_id IN (' + sc.map(() => '?').join(',') + ')'); params.push(...sc); }
  if (sl.length && !sl.includes('All')) { where.push('e.work_location IN (' + sl.map(() => '?').join(',') + ')'); params.push(...sl); }
  if (sd.length) { where.push('e.department_id IN (' + sd.map(() => '?').join(',') + ')'); params.push(...sd); }
  if (filters.contractorId) {
    where.push('e.contractor_id = ?');
    params.push(filters.contractorId);
  }
  if (filters.workLocation) {
    where.push('e.work_location = ?');
    params.push(filters.workLocation);
  }
  if (filters.departmentId) {
    where.push('e.department_id = ?');
    params.push(filters.departmentId);
  }
  if (filters.search) {
    where.push('(e.name LIKE ? OR e.emp_code LIKE ?)');
    params.push(`%${filters.search}%`, `%${filters.search}%`);
  }
  const scope = employeeScope(user, 'e');
  if (scope.sql) {
    where.push(scope.sql.replace(/^\s*AND\s*/, ''));
    params.push(...scope.params);
  }

  const employees = all<any>(
    `SELECT e.id, e.emp_code, e.name, e.work_location, e.contractor_id, e.weekly_off_days, e.required_hours_per_day,
            c.name AS contractor_name, d.name AS department, s.name AS shift
       FROM employees e
       LEFT JOIN contractors c ON c.id = e.contractor_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN shifts s ON s.id = e.shift_id
      WHERE ${where.join(' AND ')}
      ORDER BY c.name COLLATE NOCASE, e.emp_code`,
    ...params,
  );

  const ids = employees.map((e) => e.id);
  const attendance = ids.length
    ? all<AttendanceRow>(
        `SELECT a.employee_id, a.work_date, a.status_code, a.first_in, a.last_out,
                a.worked_minutes, a.ot_minutes, a.bio_ot_minutes, a.late_minutes, a.early_minutes,
                a.is_manual, a.is_locked, a.rule_source, a.rule_snapshot_json,
                a.rule_warning, a.paid_factor
           FROM attendance_daily a
          WHERE a.work_date >= ? AND a.work_date <= ?
            AND a.employee_id IN (${ids.map(() => '?').join(',')})`,
        from,
        to,
        ...ids,
      )
    : [];

  const codeRows = new Map<string, any>(
    all<any>('SELECT code, name, color, paid_factor, is_active FROM attendance_codes').map((r) => [r.code, r]),
  );
  const paidFactors = new Map<string, number>(
    [...codeRows.values()].map((r) => [r.code, Number(r.paid_factor)]),
  );
  const rosterMap = new Map<string, { shift_id: number | null; is_week_off: number }>();
  if (ids.length) {
    for (const r of all<{ employee_id: number; work_date: string; shift_id: number | null; is_week_off: number }>(
      `SELECT employee_id, date AS work_date, shift_id, is_week_off FROM roster WHERE date >= ? AND date <= ? AND employee_id IN (${ids.map(() => '?').join(',')})`,
      from, to, ...ids,
    )) rosterMap.set(`${r.employee_id}|${r.work_date}`, { shift_id: r.shift_id, is_week_off: r.is_week_off });
  }
  const holidays = new Map<string, { name: string; is_paid: number }>();
  for (const h of all<{ date: string; name: string; is_paid: number }>('SELECT date, name, is_paid FROM holidays WHERE date >= ? AND date <= ?', from, to)) {
    holidays.set(h.date, h);
  }

  const byEmp = new Map<number, Record<string, any>>();
  for (const a of attendance) {
    const map = byEmp.get(a.employee_id) ?? {};
    const stored = codeRows.get(a.status_code);
    const official = displayCode(a.status_code);
    const active = Number(stored?.is_active ?? 0) === 1;
    const cellBase = active && a.status_code !== 'HD' ? a.status_code : official;
    const shown = cellBase === 'P' && Number(a.ot_minutes ?? 0) > 0 ? 'P+OT' : cellBase;
    const info = codeRows.get(shown) ?? codeInfo(a.status_code);
    map[a.work_date] = {
      date: a.work_date,
      code: shown,
      storedCode: a.status_code,
      summaryCode: official,
      name: info.name,
      color: info.color,
      paidFactor: a.paid_factor ?? paidFactors.get(a.status_code) ?? 0,
      late: a.late_minutes > 0,
      early: a.early_minutes > 0,
      otMinutes: a.ot_minutes,
      bioOtMinutes: a.bio_ot_minutes ?? a.ot_minutes,
      workedMinutes: a.worked_minutes,
      firstIn: a.first_in,
      lastOut: a.last_out,
      isManual: !!a.is_manual,
      isLocked: !!a.is_locked,
      ruleSource: a.rule_source,
      ruleSnapshot: (() => {
        try {
          return a.rule_snapshot_json ? JSON.parse(a.rule_snapshot_json) : null;
        } catch {
          return null;
        }
      })(),
      ruleWarning: a.rule_warning,
      rosterShiftId: rosterMap.get(`${a.employee_id}|${a.work_date}`)?.shift_id ?? null,
      rosterWeekOff: rosterMap.get(`${a.employee_id}|${a.work_date}`)?.is_week_off === 1,
    };
    byEmp.set(a.employee_id, map);
  }

  // Overlay holidays so a holiday day shows H/PH even without a processed row.
  const allDates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) allDates.push(d);
  for (const e of employees) {
    const map = byEmp.get(e.id) ?? {};
    for (const d of allDates) {
      if (map[d]) continue;
      const h = holidays.get(d);
      if (h) {
        map[d] = {
          date: d,
          code: h.is_paid ? 'PH' : 'H',
          storedCode: h.is_paid ? 'PH' : 'H',
          summaryCode: h.is_paid ? 'PH' : 'H',
          name: h.name,
          color: '#7c3aed',
          paidFactor: h.is_paid ? 1 : 0,
          late: false,
          early: false,
          otMinutes: 0,
          bioOtMinutes: 0,
          workedMinutes: 0,
          firstIn: null,
          lastOut: null,
          isManual: false,
          isLocked: false,
          ruleSource: 'holiday',
          ruleSnapshot: null,
          ruleWarning: null,
          rosterShiftId: rosterMap.get(`${e.id}|${d}`)?.shift_id ?? null,
          rosterWeekOff: rosterMap.get(`${e.id}|${d}`)?.is_week_off === 1,
        };
        continue;
      }
      let isWo = false;
      try {
        const wd = JSON.parse(e.weekly_off_days || '[]');
        if (Array.isArray(wd) && wd.includes(new Date(d + 'T00:00:00').getDay())) isWo = true;
      } catch {}
      const r = rosterMap.get(`${e.id}|${d}`);
      if (r?.is_week_off === 1) isWo = true;
      if (isWo) {
        map[d] = {
          date: d,
          code: 'WO',
          storedCode: 'WO',
          summaryCode: 'WO',
          name: 'Weekly off',
          color: '#64748b',
          paidFactor: 0,
          late: false,
          early: false,
          otMinutes: 0,
          bioOtMinutes: 0,
          workedMinutes: 0,
          firstIn: null,
          lastOut: null,
          isManual: false,
          isLocked: false,
          ruleSource: 'weekly_off',
          ruleSnapshot: null,
          ruleWarning: null,
          rosterShiftId: rosterMap.get(`${e.id}|${d}`)?.shift_id ?? null,
          rosterWeekOff: true,
        };
      }
    }
    byEmp.set(e.id, map);
  }

  const bioByEmp = new Map<number, number>();
  const approvedByEmp = new Map<number, { name: string | null; at: string | null }>();
  if (ids.length) {
    for (const a of attendance) {
      bioByEmp.set(a.employee_id, (bioByEmp.get(a.employee_id) ?? 0) + Number(a.bio_ot_minutes ?? a.ot_minutes ?? 0));
    }
    const reconRows = all<any>(
      `SELECT employee_id, approved_by, approved_at, status FROM overtime_recon WHERE work_date >= ? AND work_date <= ? AND employee_id IN (${ids.map(() => '?').join(',')})`,
      from, to, ...ids,
    );
    const userNames = new Map<number, string>();
    for (const u of all<{ id: number; full_name: string }>('SELECT id, full_name FROM users')) userNames.set(u.id, u.full_name);
    for (const r of reconRows) {
      if (r.status !== 'approved') continue;
      const prev = approvedByEmp.get(r.employee_id);
      if (!prev || !prev.at || (r.approved_at && r.approved_at > prev.at)) {
        approvedByEmp.set(r.employee_id, { name: r.approved_by ? (userNames.get(r.approved_by) ?? null) : null, at: r.approved_at ?? null });
      }
    }
  }

  const rows = employees.map((e) => ({
    employeeId: e.id,
    empCode: e.emp_code,
    name: e.name,
    workLocation: e.work_location,
    contractorId: e.contractor_id,
    contractorName: e.contractor_name,
    department: e.department,
    shift: e.shift,
    requiredHours: Number(e.required_hours_per_day ?? 8) || 8,
    bioOtMinutes: bioByEmp.get(e.id) ?? 0,
    approverName: approvedByEmp.get(e.id)?.name ?? null,
    approvedAt: approvedByEmp.get(e.id)?.at ?? null,
    days: byEmp.get(e.id) ?? {},
  }));

  const summary = rows.map((row) => {
    const counts: Record<string, number> = Object.fromEntries(OFFICIAL_CODES.map((c) => [c.code, 0]));
    let otMinutes = 0;
    let paidDays = 0;
    for (const cell of Object.values(row.days) as any[]) {
      const code = cell.summaryCode ?? cell.code;
      counts[code] = (counts[code] ?? 0) + 1;
      otMinutes += Number(cell.otMinutes ?? 0);
      paidDays += Number(cell.paidFactor ?? 0);
    }
    return {
      employeeId: row.employeeId,
      empCode: row.empCode,
      name: row.name,
      contractorName: row.contractorName,
      workLocation: row.workLocation,
      department: row.department,
      counts,
      otMinutes,
      paidDays: Math.round(paidDays * 100) / 100,
    };
  });
  const totals = summary.reduce(
    (acc, row) => {
      for (const code of OFFICIAL_CODES) acc.counts[code.code] = (acc.counts[code.code] ?? 0) + (row.counts[code.code] ?? 0);
      acc.otMinutes += row.otMinutes;
      acc.paidDays = Math.round((acc.paidDays + row.paidDays) * 100) / 100;
      return acc;
    },
    { counts: Object.fromEntries(OFFICIAL_CODES.map((c) => [c.code, 0])) as Record<string, number>, otMinutes: 0, paidDays: 0 },
  );

  const dates = eachDate(from, to);
  return {
    year,
    month,
    calendar,
    bs: bsYear && bsMonth ? { year: bsYear, month: bsMonth } : null,
    from,
    to,
    days,
    dates,
    rows,
    summary,
    totals,
    codes: uniqueCodeLegend(
      all<{ code: string; name: string; color: string }>(
        'SELECT code, name, color FROM attendance_codes WHERE is_active = 1 ORDER BY sort_order',
      ),
    ),
    lock: getMonthLock(filters.year, filters.month) ?? null,
  };
}
