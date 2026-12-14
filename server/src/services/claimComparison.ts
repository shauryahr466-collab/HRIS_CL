import { all } from '../db';
import { displayCode } from '../lib/attendanceCodes';
import { bsMonthRange, monthRange } from '../lib/dates';
import { employeeScope } from '../lib/scope';
import type { AuthUser } from '../types';
import { getMonthLock } from './monthLock';

export interface ClaimComparisonFilters {
  year?: number;
  month?: number;
  bsYear?: number;
  bsMonth?: number;
  from?: string;
  to?: string;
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
  ot_minutes: number;
  is_manual: number;
}

interface ClaimRow {
  employee_id: number;
  work_date: string;
  status_code: string;
  first_in: string | null;
  last_out: string | null;
  ot_minutes: number | null;
}

const PRESENT_CODES = new Set(['P', 'H', 'FP']);

const timeOf = (value?: string | null) => {
  if (!value) return null;
  const m = /(\d{1,2}):(\d{2})/.exec(String(value));
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};
const hhmm = (value?: string | null) => {
  if (!value) return null;
  const m = /(\d{1,2}):(\d{2})/.exec(String(value));
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};

/**
 * Compare three sources for each worker and day:
 * - biometric result (the value before the first manual status change),
 * - manual change (the stored attendance row when HR changed it),
 * - the contractor's uploaded claim.
 * Only days with a difference are returned, each with a plain reason.
 */
export function claimComparison(filters: ClaimComparisonFilters, user?: AuthUser) {
  let from = filters.from;
  let to = filters.to;
  if ((!from || !to) && filters.bsYear && filters.bsMonth) {
    const r = bsMonthRange(filters.bsYear, filters.bsMonth);
    from = r.from;
    to = r.to;
  }
  if (!from || !to) {
    const r = monthRange(filters.year ?? new Date().getFullYear(), filters.month ?? (new Date().getMonth() + 1));
    from = r.from;
    to = r.to;
  }
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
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
    `SELECT e.id, e.emp_code, e.name, e.contractor_id, e.work_location,
            c.name AS contractor_name, d.name AS department
       FROM employees e
       LEFT JOIN contractors c ON c.id = e.contractor_id
       LEFT JOIN departments d ON d.id = e.department_id
      WHERE ${where.join(' AND ')}
      ORDER BY c.name COLLATE NOCASE, e.emp_code`,
    ...params,
  );
  const employeeById = new Map(employees.map((e) => [Number(e.id), e]));
  const ids = employees.map((e) => Number(e.id));

  const claimYear = Number(String(from).slice(0, 4));
  const claimMonthNum = Number(String(from).slice(5, 7));
  const claimWhere: string[] = ['c.year = ?', 'c.month = ?'];
  const claimParams: Array<string | number> = [claimYear, claimMonthNum];
  if (filters.contractorId) {
    claimWhere.push('c.contractor_id = ?');
    claimParams.push(filters.contractorId);
  }
  const claims = all<any>(
    `SELECT c.id, c.contractor_id, c.file_name, c.row_count, c.uploaded_at,
            co.name AS contractor_name, u.full_name AS uploaded_by_name
       FROM contractor_claims c
       JOIN contractors co ON co.id = c.contractor_id
       LEFT JOIN users u ON u.id = c.uploaded_by
      WHERE ${claimWhere.join(' AND ')}
      ORDER BY co.name`,
    ...claimParams,
  );

  const lock = getMonthLock(claimYear, claimMonthNum) ?? null;
  if (!claims.length || !ids.length) {
    return {
      from,
      to,
      rows: [],
      total: 0,
      comparedDays: 0,
      employeesWithDifference: 0,
      claims,
      lock,
      codes: null,
    };
  }

  const claimRows = all<ClaimRow>(
    `SELECT cr.employee_id, cr.work_date, cr.status_code, cr.first_in, cr.last_out, cr.ot_minutes
       FROM contractor_claim_rows cr
       JOIN contractor_claims c ON c.id = cr.claim_id
      WHERE c.year = ? AND c.month = ?
        AND cr.employee_id IN (${ids.map(() => '?').join(',')})`,
    claimYear,
    claimMonthNum,
    ...ids,
  );
  const attendance = all<AttendanceRow>(
    `SELECT a.employee_id, a.work_date, a.status_code, a.first_in, a.last_out,
            a.ot_minutes, a.is_manual
       FROM attendance_daily a
      WHERE a.work_date >= ? AND a.work_date <= ?
        AND a.employee_id IN (${ids.map(() => '?').join(',')})`,
    from,
    to,
    ...ids,
  );
  const firstStatusChange = all<{ employee_id: number; work_date: string; old_value: string | null }>(
    `SELECT a.employee_id, a.work_date, a.old_value
       FROM attendance_adjustments a
       JOIN (
         SELECT employee_id, work_date, MIN(id) AS id
           FROM attendance_adjustments
          WHERE field IN ('status', 'status_code')
            AND work_date >= ? AND work_date <= ?
          GROUP BY employee_id, work_date
       ) first ON first.id = a.id`,
    from,
    to,
  );

  const attByKey = new Map<string, AttendanceRow>();
  for (const row of attendance) attByKey.set(`${row.employee_id}:${row.work_date}`, row);
  const claimByKey = new Map<string, ClaimRow>();
  for (const row of claimRows) claimByKey.set(`${row.employee_id}:${row.work_date}`, row);
  const bioByKey = new Map<string, string | null>();
  for (const row of firstStatusChange) {
    bioByKey.set(`${row.employee_id}:${row.work_date}`, row.old_value ? displayCode(row.old_value) : null);
  }

  const keys = new Set<string>();
  for (const row of claimRows) keys.add(`${row.employee_id}:${row.work_date}`);
  for (const row of attendance) {
    // A manual day and a present day without a claim row are real differences.
    // Off days (WO, PH, A, L) are often left out of a contractor sheet, so they
    // are not listed unless HR changed them.
    if (row.is_manual || PRESENT_CODES.has(displayCode(row.status_code))) {
      keys.add(`${row.employee_id}:${row.work_date}`);
    }
  }

  const rows: any[] = [];
  for (const key of keys) {
    const [employeeIdText, workDate] = key.split(':');
    const employeeId = Number(employeeIdText);
    const employee = employeeById.get(employeeId);
    if (!employee) continue;
    const att = attByKey.get(key);
    const claim = claimByKey.get(key);
    const biometric = bioByKey.has(key)
      ? bioByKey.get(key)!
      : att && !att.is_manual
        ? displayCode(att.status_code)
        : null;
    const manual = att?.is_manual ? displayCode(att.status_code) : null;
    const claimCode = claim ? displayCode(claim.status_code) : null;
    const reasons: string[] = [];

    if (claim && !att) {
      reasons.push(`Contractor claim says ${claimCode}; there is no processed attendance row for this day`);
    }
    if (!claim) {
      const shown = manual ?? biometric;
      if (shown) reasons.push(`Attendance is ${shown}; the contractor claim has no row for this day`);
    }
    if (claim && att) {
      const base = manual ?? biometric;
      const label = manual ? 'manual' : 'biometric';
      if (base && claimCode !== base) reasons.push(`Claim ${claimCode} differs from ${label} ${base}`);
      if (biometric && manual && biometric !== manual) reasons.push(`Biometric ${biometric} was changed manually to ${manual}`);
      const claimIn = hhmm(claim.first_in);
      const attIn = timeOf(att.first_in);
      if (claimIn && attIn && claimIn !== attIn) reasons.push(`Claim IN ${claimIn} differs from attendance IN ${attIn}`);
      const claimOut = hhmm(claim.last_out);
      const attOut = timeOf(att.last_out);
      if (claimOut && attOut && claimOut !== attOut) reasons.push(`Claim OUT ${claimOut} differs from attendance OUT ${attOut}`);
      if (claim.ot_minutes !== null && Number(claim.ot_minutes) !== Number(att.ot_minutes)) {
        reasons.push(`Claim OT ${Math.round(Number(claim.ot_minutes))} min differs from attendance OT ${att.ot_minutes} min`);
      }
      if (!reasons.length) continue;
    }
    if (!reasons.length) continue;

    rows.push({
      employeeId,
      empCode: employee.emp_code,
      employeeName: employee.name,
      contractor: employee.contractor_name || 'Own staff',
      workLocation: employee.work_location || '',
      department: employee.department || '',
      workDate,
      biometric,
      manual,
      claim: claimCode,
      claimIn: hhmm(claim?.first_in),
      claimOut: hhmm(claim?.last_out),
      claimOtMinutes: claim?.ot_minutes ?? null,
      attendanceIn: timeOf(att?.first_in),
      attendanceOut: timeOf(att?.last_out),
      attendanceOtMinutes: att?.ot_minutes ?? null,
      reasons,
    });
  }

  rows.sort((a, b) => (a.workDate === b.workDate ? String(a.empCode).localeCompare(String(b.empCode)) : a.workDate.localeCompare(b.workDate)));
  const total = rows.length;
  return {
    from,
    to,
    rows: rows.slice(0, 1000),
    total,
    comparedDays: keys.size,
    employeesWithDifference: new Set(rows.map((r) => r.employeeId)).size,
    claims,
    lock,
  };
}
