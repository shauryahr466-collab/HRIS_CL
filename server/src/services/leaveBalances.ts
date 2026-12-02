import { all, get, run } from '../db';
import { adToBs, bsMonthRange, currentBsYearMonth, isDateString } from '../lib/dates';
import { badRequest } from '../lib/http';
import { employeeScope } from '../lib/scope';
import type { AuthUser } from '../types';

/**
 * Leave entitlement and balance ledger.
 *
 * A leave type carries an annual entitlement in days. Zero means the type is not
 * balance-tracked (for example leave without pay), so applications are not
 * limited by a balance.
 *
 * `leave_balances` holds the per-employee, per-BS-year overrides: the entitlement
 * applied to that employee for that year plus any carry forward and manual
 * adjustment. Taken and pending days are always derived from `leaves`, so the
 * ledger can never drift from the leave requests themselves.
 *
 * A leave is attributed to the Bikram Sambat year in which it starts, which
 * matches how the annual entitlement is granted and keeps AD/BS handling in one
 * place (`bsYearFor`).
 */

export interface LeaveBalanceRow {
  bs_year: number;
  employee_id: number;
  emp_code: string;
  employee_name: string;
  department: string | null;
  leave_type_id: number;
  leave_code: string;
  leave_type_name: string;
  entitlement: number;
  carryForward: number;
  adjustment: number;
  accrued: number;
  taken: number;
  pending: number;
  available: number;
  tracked: boolean;
  remarks: string;
}

export interface LeaveBalanceFilters {
  bsYear: number;
  employeeId?: number;
  departmentId?: number;
  leaveTypeId?: number;
  includeUntracked?: boolean;
  excludeLeaveId?: number;
  user?: AuthUser;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const dayLabel = (n: number) => {
  const v = round2(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
};

/** Bikram Sambat leave year (Baishakh 1 – Chaitra end) containing an AD date. */
export function bsYearFor(dateISO: string): number {
  if (isDateString(dateISO)) {
    const bs = adToBs(dateISO);
    if (bs) return Number(bs.slice(0, 4));
  }
  return currentBsYearMonth().year;
}

/** AD window of a BS leave year, for attributing leaves and for display. */
export function leaveYearRange(bsYear: number): { from: string; to: string } {
  return { from: bsMonthRange(bsYear, 1).from, to: bsMonthRange(bsYear, 12).to };
}

/** BS years offered in the leave balance picker (last two and next one). */
export function bsYearChoices(): number[] {
  const current = currentBsYearMonth().year;
  return [current + 1, current, current - 1, current - 2];
}

export function leaveBalances(filters: LeaveBalanceFilters): LeaveBalanceRow[] {
  const range = leaveYearRange(filters.bsYear);
  const params: Array<string | number> = [filters.bsYear, range.from, range.to];
  let leaveJoin = `LEFT JOIN leaves l ON l.employee_id = e.id AND l.leave_type_id = lt.id
       AND l.status IN ('approved','pending') AND l.from_date >= ? AND l.from_date <= ?`;
  if (filters.excludeLeaveId) {
    leaveJoin += ' AND l.id <> ?';
    params.push(filters.excludeLeaveId);
  }

  const where: string[] = ['1=1'];
  if (filters.leaveTypeId) {
    where.push('lt.id = ?');
    params.push(filters.leaveTypeId);
  }
  if (filters.employeeId) {
    where.push('e.id = ?');
    params.push(filters.employeeId);
  }
  if (filters.departmentId) {
    where.push('e.department_id = ?');
    params.push(filters.departmentId);
  }
  if (!filters.includeUntracked) {
    where.push('(lt.entitlement_days > 0 OR b.id IS NOT NULL)');
  }
  const scope = employeeScope(filters.user, 'e');
  if (scope.sql) {
    where.push(scope.sql.replace(/^\s*AND\s*/, ''));
    params.push(...scope.params);
  }

  const rows = all<any>(
    `SELECT e.id AS employee_id, e.emp_code, e.name AS employee_name, d.name AS department,
            lt.id AS leave_type_id, lt.code AS leave_code, lt.name AS leave_type_name,
            lt.entitlement_days AS default_entitlement,
            b.id AS balance_id, b.entitlement_days AS ledger_entitlement,
            b.carry_forward_days, b.adjustment_days, b.remarks,
            COALESCE(SUM(CASE WHEN l.status = 'approved' THEN l.days ELSE 0 END), 0) AS taken_days,
            COALESCE(SUM(CASE WHEN l.status = 'pending' THEN l.days ELSE 0 END), 0) AS pending_days
       FROM employees e
       JOIN leave_types lt ON lt.is_active = 1
       LEFT JOIN leave_balances b ON b.employee_id = e.id AND b.leave_type_id = lt.id AND b.bs_year = ?
       ${leaveJoin}
       LEFT JOIN departments d ON d.id = e.department_id
      WHERE ${where.join(' AND ')}
      GROUP BY e.id, lt.id, b.id
      ORDER BY e.name, lt.name`,
    ...params,
  );

  return rows.map((r) => {
    const entitlement = Number(r.ledger_entitlement ?? r.default_entitlement ?? 0);
    const carryForward = Number(r.carry_forward_days ?? 0);
    const adjustment = Number(r.adjustment_days ?? 0);
    const accrued = entitlement + carryForward + adjustment;
    const taken = Number(r.taken_days ?? 0);
    const pending = Number(r.pending_days ?? 0);
    return {
      bs_year: filters.bsYear,
      employee_id: r.employee_id,
      emp_code: r.emp_code,
      employee_name: r.employee_name,
      department: r.department ?? null,
      leave_type_id: r.leave_type_id,
      leave_code: r.leave_code,
      leave_type_name: r.leave_type_name,
      entitlement: round2(entitlement),
      carryForward: round2(carryForward),
      adjustment: round2(adjustment),
      accrued: round2(accrued),
      taken: round2(taken),
      pending: round2(pending),
      available: round2(accrued - taken - pending),
      tracked: r.balance_id != null || Number(r.default_entitlement ?? 0) > 0,
      remarks: r.remarks ?? '',
    };
  });
}

/**
 * Validate a leave request against the employee's balance for the BS year the
 * leave starts in. Untracked types (no entitlement and no ledger row) are not
 * limited. `excludeLeaveId` lets an approval exclude the request being approved,
 * which is already counted as pending.
 */
export function checkLeaveBalance(opts: {
  employeeId: number;
  leaveTypeId: number;
  fromDate: string;
  days: number;
  excludeLeaveId?: number;
}): LeaveBalanceRow | null {
  const bsYear = bsYearFor(opts.fromDate);
  const row = leaveBalances({
    bsYear,
    employeeId: opts.employeeId,
    leaveTypeId: opts.leaveTypeId,
    includeUntracked: true,
    excludeLeaveId: opts.excludeLeaveId,
  })[0];
  if (!row || !row.tracked) return null;
  if (opts.days > row.available + 1e-9) {
    throw badRequest(
      `Insufficient ${row.leave_type_name} balance: ${dayLabel(row.available)} of ${dayLabel(row.accrued)} day(s) available in BS ${bsYear}, but ${dayLabel(opts.days)} requested. Adjust the entitlement or use leave without pay.`,
    );
  }
  return row;
}

function dayNumber(value: unknown, label: string): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n < 0 || n > 1000) throw badRequest(`${label} must be a number of days between 0 and 1000`);
  return round2(n);
}

/** Create or update the per-employee ledger row for one leave year. */
export function saveLeaveBalance(opts: {
  employeeId: number;
  leaveTypeId: number;
  bsYear: number;
  entitlementDays: unknown;
  carryForwardDays: unknown;
  adjustmentDays: unknown;
  remarks?: unknown;
  userId: number;
}): LeaveBalanceRow {
  if (!opts.employeeId || !get('SELECT id FROM employees WHERE id = ?', opts.employeeId)) {
    throw badRequest('Select a valid employee');
  }
  if (!opts.leaveTypeId || !get('SELECT id FROM leave_types WHERE id = ?', opts.leaveTypeId)) {
    throw badRequest('Select a valid leave type');
  }
  const bsYear = Math.trunc(Number(opts.bsYear));
  if (!Number.isFinite(bsYear) || bsYear < 2000 || bsYear > 2200) throw badRequest('Select a valid BS year');

  const entitlement = dayNumber(opts.entitlementDays, 'Entitlement');
  const carryForward = dayNumber(opts.carryForwardDays, 'Carry forward');
  const adjustment = Number(opts.adjustmentDays ?? 0);
  if (!Number.isFinite(adjustment) || Math.abs(adjustment) > 1000) {
    throw badRequest('Adjustment must be between -1000 and 1000 days');
  }
  const remarks = String(opts.remarks ?? '').trim().slice(0, 400) || null;

  run(
    `INSERT INTO leave_balances
       (employee_id, leave_type_id, bs_year, entitlement_days, carry_forward_days, adjustment_days, remarks, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (employee_id, leave_type_id, bs_year) DO UPDATE SET
       entitlement_days = excluded.entitlement_days,
       carry_forward_days = excluded.carry_forward_days,
       adjustment_days = excluded.adjustment_days,
       remarks = excluded.remarks,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`,
    opts.employeeId,
    opts.leaveTypeId,
    bsYear,
    entitlement,
    carryForward,
    round2(adjustment),
    remarks,
    opts.userId,
  );

  const saved = leaveBalances({
    bsYear,
    employeeId: opts.employeeId,
    leaveTypeId: opts.leaveTypeId,
    includeUntracked: true,
  })[0];
  if (!saved) throw badRequest('Could not save the leave balance');
  return saved;
}
