import { all, get } from '../db';
import { codeInfo, displayCode, uniqueCodeLegend } from '../lib/attendanceCodes';
import { employeeScope } from '../lib/scope';
import { diffDays, monthRange } from '../lib/dates';
import type { AuthUser } from '../types';

export interface MusterCell {
  code: string;
  firstIn: string | null;
  lastOut: string | null;
  late: boolean;
  early: boolean;
  ot: number;
  name: string;
  color: string;
  paidFactor: number;
  isPresent: number;
}

export interface MusterRow {
  employeeId: number;
  empCode: string;
  name: string;
  department: string;
  designation: string;
  section: string;
  branch: string;
  shift: string;
  category: string;
  status: string;
  days: Record<string, MusterCell>;
  totals: {
    present: number;
    absent: number;
    weeklyOff: number;
    holiday: number;
    paidLeave: number;
    unpaidLeave: number;
    missingPunch: number;
    corrected: number;
    halfDay: number;
    forceAttendance: number;
    otMinutes: number;
    workedMinutes: number;
    lateDays: number;
    earlyDays: number;
    paidDays: number;
    markedDays: number;
    counts: Record<string, number>;
  };
  remarks: string;
}

export interface MusterFilters {
  year: number;
  month: number;
  /** Explicit AD window, used when the month was selected in Bikram Sambat. */
  from?: string;
  to?: string;
  branchId?: number;
  departmentId?: number;
  employeeId?: number;
  shiftId?: number;
  contractorId?: number;
}

export function musterData(filters: MusterFilters, user?: AuthUser) {
  const range =
    filters.from && filters.to
      ? { from: filters.from, to: filters.to, days: diffDays(filters.from, filters.to) + 1 }
      : monthRange(filters.year, filters.month);
  const { from, to, days } = range;
  const codes = new Map<string, any>();
  for (const c of all<any>('SELECT * FROM attendance_codes')) codes.set(c.code, c);

  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (filters.branchId) {
    where.push('e.branch_id = ?');
    params.push(filters.branchId);
  }
  if (filters.departmentId) {
    where.push('e.department_id = ?');
    params.push(filters.departmentId);
  }
  if (filters.employeeId) {
    where.push('e.id = ?');
    params.push(filters.employeeId);
  }
  if (filters.shiftId) {
    where.push('e.shift_id = ?');
    params.push(filters.shiftId);
  }
  if (filters.contractorId) {
    where.push('e.contractor_id = ?');
    params.push(filters.contractorId);
  }
  const scope = employeeScope(user, 'e');
  if (scope.sql) {
    where.push(scope.sql.replace(/^\s*AND\s*/, ''));
    params.push(...scope.params);
  }
  const sc = user?.scopeContractors ?? [];
  const sl = user?.scopeLocations ?? [];
  const sd = user?.scopeDepartments ?? [];
  if (sc.length) { where.push('e.contractor_id IN (' + sc.map(() => '?').join(',') + ')'); params.push(...sc); }
  if (sl.length && !sl.includes('All')) { where.push('e.work_location IN (' + sl.map(() => '?').join(',') + ')'); params.push(...sl); }
  if (sd.length) { where.push('e.department_id IN (' + sd.map(() => '?').join(',') + ')'); params.push(...sd); }

  const employees = all<any>(
    `SELECT e.id, e.emp_code, e.name, e.designation, e.section, e.category, e.status,
            d.name AS department, b.name AS branch, s.name AS shift, s.code AS shift_code
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN branches b ON b.id = e.branch_id
       LEFT JOIN shifts s ON s.id = e.shift_id
      WHERE ${where.join(' AND ')}
      ORDER BY d.name, e.emp_code`,
    ...params,
  );

  const empIds = employees.map((e) => e.id);
        const attendance = empIds.length
    ? all<any>(
        `SELECT a.employee_id, a.work_date, a.status_code, a.first_in, a.last_out, a.late_minutes, a.early_minutes,
                COALESCE(o.final_ot_minutes, a.ot_minutes) AS ot_minutes, a.worked_minutes, a.paid_factor, a.is_manual
           FROM attendance_daily a
           LEFT JOIN overtime_recon o ON o.employee_id = a.employee_id AND o.work_date = a.work_date AND o.status = 'approved'
          WHERE a.work_date >= ? AND a.work_date <= ?
            AND a.employee_id IN (${empIds.map(() => '?').join(',')})`,
        from,
        to,
        ...empIds,
      )
    : [];
  const byEmp = new Map<number, any[]>();
  for (const a of attendance) {
    const list = byEmp.get(a.employee_id);
    if (list) list.push(a);
    else byEmp.set(a.employee_id, [a]);
  }

  const rows: MusterRow[] = employees.map((e) => {
    const row: MusterRow = {
      employeeId: e.id,
      empCode: e.emp_code,
      name: e.name,
      department: e.department ?? '',
      designation: e.designation ?? '',
      section: e.section ?? '',
      branch: e.branch ?? '',
      shift: e.shift ?? e.shift_code ?? '',
      category: e.category ?? '',
      status: e.status,
      days: {},
      totals: {
        present: 0,
        absent: 0,
        weeklyOff: 0,
        holiday: 0,
        paidLeave: 0,
        unpaidLeave: 0,
        missingPunch: 0,
        corrected: 0,
        halfDay: 0,
        forceAttendance: 0,
        otMinutes: 0,
        workedMinutes: 0,
        lateDays: 0,
        earlyDays: 0,
        paidDays: 0,
        markedDays: 0,
        counts: {},
      },
      remarks: '',
    };
    for (const a of byEmp.get(e.id) ?? []) {
      const stored = codes.get(a.status_code);
      // Totals keep the official display code so the summary columns stay the
      // same. The cell shows the real active code so it agrees with the legend
      // and the dropdown. HD folds into H because both are "Half Day" and the
      // legend lists Half Day once. Inactive codes keep the official code.
      const official = displayCode(a.status_code);
      const shown = official === 'P' && Number(a.ot_minutes ?? 0) > 0 ? 'P+OT' : official;
      const active = Number(stored?.is_active ?? 0) === 1;
      const cellBase = active && a.status_code !== 'HD' ? a.status_code : official;
      const cellCode = cellBase === 'P' && Number(a.ot_minutes ?? 0) > 0 ? 'P+OT' : cellBase;
      const info = codes.get(cellCode) ?? codeInfo(a.status_code);
      row.days[a.work_date] = {
        code: cellCode,
        firstIn: a.first_in ?? null,
        lastOut: a.last_out ?? null,
        name: info.name,
        color: info.color,
        paidFactor: Number(stored?.paid_factor ?? 1),
        isPresent: Number(stored?.is_present ?? 0),
        late: a.late_minutes > 0,
        early: a.early_minutes > 0,
        ot: a.ot_minutes,
      };
      row.totals.markedDays++;
      row.totals.counts[shown] = (row.totals.counts[shown] ?? 0) + 1;
      row.totals.paidDays += Number(a.paid_factor ?? stored?.paid_factor ?? 0);
      row.totals.otMinutes += a.ot_minutes;
      row.totals.workedMinutes += a.worked_minutes;
      if (a.late_minutes > 0) row.totals.lateDays++;
      if (a.early_minutes > 0) row.totals.earlyDays++;
      if (shown === 'H') row.totals.halfDay++;
      else if (stored?.is_present) row.totals.present++;
      if (shown === 'A') row.totals.absent++;
      if (shown === 'WO') row.totals.weeklyOff++;
      if (shown === 'PH') row.totals.holiday++;
      if (shown === 'L') row.totals.paidLeave++;
      if (a.status_code === 'UL') row.totals.unpaidLeave++;
      if (a.status_code === 'MP') row.totals.missingPunch++;
      if (a.is_manual) row.totals.corrected++;
      if (shown === 'FP') row.totals.forceAttendance++;
    }
    row.totals.paidDays = Math.round(row.totals.paidDays * 100) / 100;
    return row;
  });

  const totals = rows.reduce(
    (acc, r) => {
      acc.present += r.totals.present;
      acc.absent += r.totals.absent;
      acc.otMinutes += r.totals.otMinutes;
      acc.paidDays += r.totals.paidDays;
      return acc;
    },
    { present: 0, absent: 0, otMinutes: 0, paidDays: 0 },
  );

  return {
    from,
    to,
    days,
    rows,
    totals,
    codes: uniqueCodeLegend(
      all<{ code: string; name: string; color: string }>(
        'SELECT code, name, color FROM attendance_codes WHERE is_active = 1 ORDER BY sort_order',
      ),
    ),
    signatories: (() => {
      const s = get<{ value: string }>("SELECT value FROM settings WHERE key = 'muster_signatories'");
      try {
        return JSON.parse(s?.value ?? '{}');
      } catch {
        return {};
      }
    })(),
  };
}
