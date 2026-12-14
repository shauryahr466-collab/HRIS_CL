import { all } from '../db';
import { employeeScope } from '../lib/scope';
import {
  adToBs,
  bsMonthRange,
  eachDate,
  hoursLabel,
  monthRange,
  todayNepalISO,
  weekday,
} from '../lib/dates';
import { badRequest, forbidden, notFound } from '../lib/http';
import { uniqueCodeLegend } from '../lib/attendanceCodes';
import type { AuthUser } from '../types';

export interface AttendanceCalendarFilters {
  employeeId?: number;
  /** Multiple selection from the calendar filter (employees to include). */
  employeeIds?: number[];
  calendar?: 'ad' | 'bs';
  year?: number;
  month?: number;
  bsYear?: number;
  bsMonth?: number;
}

const hhmm = (value?: string | null) => (value ? String(value).slice(11, 16) : null);

export interface CalendarStatus {
  code: string;
  name: string;
  category: string;
  color: string;
  isPresent: boolean;
}

export interface CalendarRequest {
  kind: 'leave' | 'ot' | 'attendance' | 'adjustment';
  id: number;
  employeeId: number;
  empCode: string;
  employeeName: string;
  department: string;
  /** First date of the request inside the shown month (used to jump to the day). */
  date: string;
  from: string;
  to: string;
  status: string;
  title: string;
  detail: string;
  time: string;
  minutes: number;
}

export interface CalendarEntry {
  employeeId: number;
  empCode: string;
  name: string;
  department: string;
  marked: boolean;
  status: CalendarStatus | null;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  otMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  remarks: string;
  shiftCode: string;
  holiday: string | null;
  leave: string | null;
  requests: CalendarRequest[];
  changedBy: string | null;
  changedAt: string | null;
  changeReason: string | null;
}

export interface CalendarDay {
  date: string;
  bs: string;
  bsYear: number;
  bsMonth: number;
  bsDay: number;
  adDay: number;
  weekday: number;
  isToday: boolean;
  isFuture: boolean;
  marked: boolean;
  attendance: number;
  status: CalendarStatus | null;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  otMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  remarks: string;
  shiftCode: string;
  holiday: string | null;
  leave: string | null;
  entries: CalendarEntry[];
  counts: {
    present: number;
    absent: number;
    leave: number;
    off: number;
    holiday: number;
    late: number;
    early: number;
    unmarked: number;
  };
  requests: CalendarRequest[];
  changed: boolean;
}

/**
 * Live calendar for one employee or a multi-selected group of employees.
 *
 * The requested month is a Bikram Sambat month by default (the calendar the
 * plant works in), and every returned day carries both the BS and AD date so the
 * screen can show Nepali as primary and English as secondary. Attendance is read
 * from attendance_daily, so corrections, approvals, overtime reconciliation and
 * leaves are reflected without a separate copy.
 *
 * Pending and approved leave requests, overtime requests and attendance
 * (force-attendance) requests that fall inside the month are returned per day and
 * as a flat searchable list, so the calendar shows what is still waiting for a
 * decision next to the calculated attendance.
 */
export function attendanceCalendar(filters: AttendanceCalendarFilters, user?: AuthUser) {
  const scope = employeeScope(user, 'e');
  const employees = all<any>(
    `SELECT e.id, e.emp_code, e.name, e.designation, e.status,
            d.name AS department, b.name AS branch, s.name AS shift, s.code AS shift_code
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN branches b ON b.id = e.branch_id
       LEFT JOIN shifts s ON s.id = e.shift_id
      WHERE 1=1 ${scope.sql}
      ORDER BY d.name, e.emp_code`,
    ...scope.params,
  );
  if (!employees.length) throw notFound('No employees are available in your data scope');

  const employeeById = new Map<number, any>(employees.map((e) => [Number(e.id), e]));

  // Selection: explicit list (multi-select) → single employee → first in scope.
  const requested: number[] = Array.isArray(filters.employeeIds) && filters.employeeIds.length
    ? filters.employeeIds.map(Number).filter((id) => Number.isInteger(id))
    : filters.employeeId
      ? [Number(filters.employeeId)]
      : [];
  const unique = [...new Set(requested)].filter((id) => employeeById.has(id));
  const selected = unique.length ? unique.map((id) => employeeById.get(id)) : [employees[0]];
  if (filters.employeeId && !employeeById.has(Number(filters.employeeId)) && !filters.employeeIds?.length) {
    throw forbidden('Employee not found or outside your data scope');
  }
  if (requested.length && !unique.length) throw forbidden('Employee not found or outside your data scope');
  const ids = selected.map((e) => Number(e.id));
  const mode: 'single' | 'multi' = ids.length === 1 ? 'single' : 'multi';

  const calendar = filters.calendar === 'ad' ? 'ad' : 'bs';
  let from: string;
  let to: string;
  let days: number;
  let bsYear: number;
  let bsMonth: number;

  if (calendar === 'bs') {
    bsYear = Number(filters.bsYear);
    bsMonth = Number(filters.bsMonth);
    if (!Number.isInteger(bsYear) || bsYear < 1970 || bsYear > 2100) {
      throw badRequest('Bikram Sambat year must be between 1970 and 2100');
    }
    if (!Number.isInteger(bsMonth) || bsMonth < 1 || bsMonth > 12) throw badRequest('Invalid Bikram Sambat month');
    ({ from, to, days } = bsMonthRange(bsYear, bsMonth));
  } else {
    const year = Number(filters.year);
    const month = Number(filters.month);
    if (!Number.isInteger(year) || year < 1943 || year > 2100) throw badRequest('Invalid year');
    if (!Number.isInteger(month) || month < 1 || month > 12) throw badRequest('Invalid month');
    ({ from, to, days } = monthRange(year, month));
    const bs = adToBs(from);
    bsYear = Number(bs.slice(0, 4));
    bsMonth = Number(bs.slice(5, 7));
  }

  const placeholders = ids.map(() => '?').join(',');
  const rows = all<any>(
    `SELECT a.employee_id, a.work_date, a.status_code, a.first_in, a.last_out, a.worked_minutes, a.ot_minutes,
            a.late_minutes, a.early_minutes, a.remarks, s.code AS shift_code,
            COALESCE(otr.final_ot_minutes, a.ot_minutes) AS final_ot_minutes,
            c.name AS status_name, c.category, c.color, c.is_present
       FROM attendance_daily a
       LEFT JOIN attendance_codes c ON c.code = a.status_code
       LEFT JOIN shifts s ON s.id = a.shift_id
       LEFT JOIN overtime_recon otr
              ON otr.employee_id = a.employee_id AND otr.work_date = a.work_date AND otr.status = 'approved'
      WHERE a.employee_id IN (${placeholders}) AND a.work_date >= ? AND a.work_date <= ?
      ORDER BY a.work_date, a.employee_id`,
    ...ids,
    from,
    to,
  );
  const byEmployeeDate = new Map<string, any>(rows.map((r) => [`${r.employee_id}:${r.work_date}`, r]));

  const holidays = all<any>('SELECT date, name FROM holidays WHERE date >= ? AND date <= ?', from, to);
  const holidayByDate = new Map<string, string>(holidays.map((h) => [h.date, h.name]));

  const leaves = all<any>(
    `SELECT l.id, l.employee_id, l.from_date, l.to_date, l.days, l.reason, l.status, t.name AS leave_type
       FROM leaves l
       JOIN leave_types t ON t.id = l.leave_type_id
      WHERE l.employee_id IN (${placeholders}) AND l.status IN ('pending', 'approved')
        AND l.from_date <= ? AND l.to_date >= ?
      ORDER BY l.from_date`,
    ...ids,
    to,
    from,
  );

  const overtime = all<any>(
    `SELECT id, employee_id, work_date, bio_ot_minutes, supervisor_ot_minutes, gate_pass_minutes,
            final_ot_minutes, status, remarks
       FROM overtime_recon
      WHERE employee_id IN (${placeholders}) AND work_date >= ? AND work_date <= ?
      ORDER BY work_date`,
    ...ids,
    from,
    to,
  );

  const force = all<any>(
    `SELECT id, employee_id, work_date, in_time, out_time, status, reason, status_code
       FROM force_attendance
      WHERE employee_id IN (${placeholders}) AND work_date >= ? AND work_date <= ? AND status <> 'rejected'
      ORDER BY work_date`,
    ...ids,
    from,
    to,
  );

  const adjustments = all<any>(
    `SELECT id, employee_id, work_date, field, old_value, new_value, reason, username, created_at
       FROM attendance_adjustments
      WHERE employee_id IN (${placeholders}) AND work_date >= ? AND work_date <= ?
      ORDER BY work_date, id`,
    ...ids,
    from,
    to,
  );
  const lastAdjMap = new Map<string, any>();
  for (const adj of adjustments) {
    lastAdjMap.set(`${adj.employee_id}:${adj.work_date}`, adj);
  }

  const requests: CalendarRequest[] = [];
  const pushRequest = (req: CalendarRequest) => requests.push(req);
  const person = (employeeId: number) => employeeById.get(Number(employeeId)) ?? {};

  for (const leave of leaves) {
    const p = person(leave.employee_id);
    pushRequest({
      kind: 'leave',
      id: leave.id,
      employeeId: Number(leave.employee_id),
      empCode: p.emp_code ?? '',
      employeeName: p.name ?? '',
      department: p.department ?? '',
      date: leave.from_date < from ? from : leave.from_date,
      from: leave.from_date,
      to: leave.to_date,
      status: leave.status,
      title: /leave/i.test(leave.leave_type) ? leave.leave_type : `${leave.leave_type} leave`,
      detail: leave.reason ?? '',
      time: `${leave.days} day${Number(leave.days) === 1 ? '' : 's'}`,
      minutes: 0,
    });
  }
  for (const ot of overtime) {
    const p = person(ot.employee_id);
    pushRequest({
      kind: 'ot',
      id: ot.id,
      employeeId: Number(ot.employee_id),
      empCode: p.emp_code ?? '',
      employeeName: p.name ?? '',
      department: p.department ?? '',
      date: ot.work_date,
      from: ot.work_date,
      to: ot.work_date,
      status: ot.status,
      title: 'Overtime request',
      detail: ot.remarks ?? '',
      time: hoursLabel(Number(ot.final_ot_minutes || 0)),
      minutes: Number(ot.final_ot_minutes || 0),
    });
  }
  for (const fa of force) {
    const p = person(fa.employee_id);
    pushRequest({
      kind: 'attendance',
      id: fa.id,
      employeeId: Number(fa.employee_id),
      empCode: p.emp_code ?? '',
      employeeName: p.name ?? '',
      department: p.department ?? '',
      date: fa.work_date,
      from: fa.work_date,
      to: fa.work_date,
      status: fa.status,
      title: `Attendance request (${fa.status_code})`,
      detail: fa.reason ?? '',
      time: `${fa.in_time ?? '—'} – ${fa.out_time ?? '—'}`,
      minutes: 0,
    });
  }
  for (const adj of adjustments) {
    const p = person(adj.employee_id);
    pushRequest({
      kind: 'adjustment',
      id: adj.id,
      employeeId: Number(adj.employee_id),
      empCode: p.emp_code ?? '',
      employeeName: p.name ?? '',
      department: p.department ?? '',
      date: adj.work_date,
      from: adj.work_date,
      to: adj.work_date,
      status: 'corrected',
      title: `Attendance correction · ${adj.field}`,
      detail: adj.reason ?? '',
      time: `${adj.old_value ?? '—'} → ${adj.new_value ?? '—'}`,
      minutes: 0,
    });
  }

  const requestsOn = (employeeId: number, date: string) =>
    requests.filter((r) => r.employeeId === employeeId && r.from <= date && r.to >= date);

  const today = todayNepalISO();
  const cells: CalendarDay[] = eachDate(from, to).map((date) => {
    const holiday = holidayByDate.get(date) ?? null;
    const entries: CalendarEntry[] = ids.map((id) => {
      const employeeId = Number(id);
      const emp = employeeById.get(employeeId)!;
      const row = byEmployeeDate.get(`${employeeId}:${date}`);
      const leave = leaves.find((l) => Number(l.employee_id) === employeeId && l.from_date <= date && l.to_date >= date);
      return {
        employeeId,
        empCode: emp.emp_code,
        name: emp.name,
        department: emp.department ?? '',
        marked: Boolean(row),
        status: row
          ? {
              code: row.status_code,
              name: row.status_name ?? row.status_code,
              category: row.category ?? 'other',
              color: row.color ?? '#64748b',
              isPresent: Boolean(row.is_present),
            }
          : null,
        firstIn: hhmm(row?.first_in),
        lastOut: hhmm(row?.last_out),
        workedMinutes: Number(row?.worked_minutes ?? 0),
        otMinutes: Number(row?.final_ot_minutes ?? 0),
        lateMinutes: Number(row?.late_minutes ?? 0),
        earlyMinutes: Number(row?.early_minutes ?? 0),
        remarks: row?.remarks ?? '',
        shiftCode: row?.shift_code || emp.shift_code || '',
        holiday,
        leave: leave?.leave_type ?? null,
        requests: requestsOn(employeeId, date),
        changedBy: lastAdjMap.get(`${employeeId}:${date}`)?.username ?? null,
        changedAt: lastAdjMap.get(`${employeeId}:${date}`)?.created_at ?? null,
        changeReason: lastAdjMap.get(`${employeeId}:${date}`)?.reason ?? null,
      };
    });

    const counts = { present: 0, absent: 0, leave: 0, off: 0, holiday: 0, late: 0, early: 0, unmarked: 0 };
    for (const entry of entries) {
      if (!entry.marked) {
        if (holiday) counts.holiday++;
        else if (entry.leave) counts.leave++;
        else counts.unmarked++;
      }
      if (entry.status) {
        if (entry.status.code === 'A') counts.absent++;
        if (entry.status.isPresent) counts.present++;
        if (entry.status.category === 'leave') counts.leave++;
        if (entry.status.category === 'off') counts.off++;
        if (entry.status.category === 'holiday') counts.holiday++;
      }
      if (entry.lateMinutes > 0) counts.late++;
      if (entry.earlyMinutes > 0) counts.early++;
    }

    const first = entries.length === 1 ? entries[0] : null;
    const bs = adToBs(date);
    return {
      date,
      bs,
      bsYear: Number(bs.slice(0, 4)),
      bsMonth: Number(bs.slice(5, 7)),
      bsDay: Number(bs.slice(8, 10)) || Number(date.slice(8, 10)),
      adDay: Number(date.slice(8, 10)),
      weekday: weekday(date),
      isToday: date === today,
      isFuture: date > today,
      marked: entries.some((e) => e.marked),
      attendance: entries.filter((e) => e.marked).length,
      status: first?.status ?? null,
      firstIn: first?.firstIn ?? null,
      lastOut: first?.lastOut ?? null,
      workedMinutes: first ? first.workedMinutes : entries.reduce((sum, e) => sum + e.workedMinutes, 0),
      otMinutes: first ? first.otMinutes : entries.reduce((sum, e) => sum + e.otMinutes, 0),
      lateMinutes: first ? first.lateMinutes : 0,
      earlyMinutes: first ? first.earlyMinutes : 0,
      remarks: first?.remarks ?? '',
      shiftCode: first?.shiftCode ?? '',
      holiday,
      leave: first?.leave ?? null,
      entries,
      counts: mode === 'single' ? counts : counts,
      requests: requests.filter((r) => r.from <= date && r.to >= date && ids.includes(r.employeeId)),
      changed: entries.some((e: any) => Boolean(e.changedBy)),
    };
  });

  const summary = {
    totalDays: days * (mode === 'single' ? 1 : ids.length),
    marked: 0,
    present: 0,
    absent: 0,
    leave: 0,
    off: 0,
    holiday: 0,
    fieldwork: 0,
    lateBy: 0,
    earlyBy: 0,
    unmarked: 0,
    otMinutes: 0,
    workedMinutes: 0,
    requestsPending: requests.filter((r) => r.status === 'pending').length,
    requestsTotal: requests.length,
  };
  for (const cell of cells) {
    for (const entry of cell.entries) {
      if (entry.marked) summary.marked++;
      if (entry.status) {
        if (entry.status.code === 'A') summary.absent++;
        if (entry.status.isPresent) summary.present++;
        if (entry.status.category === 'leave') summary.leave++;
        if (entry.status.category === 'off') summary.off++;
        if (entry.status.category === 'holiday') summary.holiday++;
        if (entry.status.code === 'OD' || entry.status.code === 'FD') summary.fieldwork++;
      } else if (cell.holiday) {
        summary.holiday++;
      }
      if (entry.lateMinutes > 0) summary.lateBy++;
      if (entry.earlyMinutes > 0) summary.earlyBy++;
      summary.otMinutes += entry.otMinutes;
      summary.workedMinutes += entry.workedMinutes;
    }
  }
  summary.otMinutes = Math.round(summary.otMinutes);
  summary.workedMinutes = Math.round(summary.workedMinutes);

  const employeeSummaries = selected.map((emp) => {
    const own = cells.flatMap((c) => c.entries.filter((e) => e.employeeId === Number(emp.id)));
    return {
      id: Number(emp.id),
      empCode: emp.emp_code,
      name: emp.name,
      department: emp.department ?? '',
      shift: emp.shift ?? emp.shift_code ?? '',
      present: own.filter((e) => e.status?.isPresent).length,
      absent: own.filter((e) => e.status?.code === 'A').length,
      leave: own.filter((e) => e.status?.category === 'leave' || (!e.marked && e.leave)).length,
      late: own.filter((e) => e.lateMinutes > 0).length,
      early: own.filter((e) => e.earlyMinutes > 0).length,
      workedMinutes: own.reduce((sum, e) => sum + e.workedMinutes, 0),
      otMinutes: own.reduce((sum, e) => sum + e.otMinutes, 0),
    };
  });

  return {
    employee: selected[0]
      ? {
          id: selected[0].id,
          empCode: selected[0].emp_code,
          name: selected[0].name,
          department: selected[0].department ?? '',
          designation: selected[0].designation ?? '',
          branch: selected[0].branch ?? '',
          shift: selected[0].shift ?? selected[0].shift_code ?? '',
          status: selected[0].status,
        }
      : null,
    employees: employees.map((e) => ({
      id: Number(e.id),
      empCode: e.emp_code,
      name: e.name,
      department: e.department ?? '',
      shift: e.shift ?? e.shift_code ?? '',
    })),
    selected: ids,
    mode,
    employeeSummaries,
    calendar,
    from,
    to,
    days,
    bs: { year: bsYear, month: bsMonth, label: `${bsMonth}/${bsYear}` },
    cells,
    summary,
    requests,
    codes: uniqueCodeLegend(
      all<any>(
        'SELECT code, name, category, color, is_present FROM attendance_codes WHERE is_active = 1 ORDER BY sort_order',
      ).map((c) => ({ ...c, isPresent: Boolean(c.is_present) })),
    ),
  };
}
