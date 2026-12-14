import { all, get, run, tx } from '../db';
import { badRequest, forbidden } from '../lib/http';
import { hmToMinutes, isDateString, todayNepalISO } from '../lib/dates';
import { employeeScope } from '../lib/scope';
import { assertDateUnlocked } from './monthLock';
import type { AuthUser } from '../types';

/**
 * Overtime reconciliation rule:
 *   compared = min(biometric OT, supervisor OT)
 *   final    = max(0, compared - gate pass minutes)
 *   HR saving = max(0, biometric OT - supervisor OT)
 *
 * HR saving is specifically the part of biometric OT the supervisor did not claim.
 * Gate pass is a separate deduction from final eligibility and is not counted as
 * HR saving.
 */
export const MAX_OT_MINUTES = 24 * 60;

/** Round OT minutes down to the contractor rule's step (15 or 30). */
export function roundOtMinutes(minutes: number, rounding: number): number {
  const step = rounding === 30 ? 30 : rounding === 15 ? 15 : 1;
  return Math.floor(Math.max(0, minutes) / step) * step;
}

/** Apply the minimum and daily cap. Returns { ot, capped, warning }. */
export function applyDailyOtLimits(rawMinutes: number, minMinutes: number, dailyLimitMinutes: number, rounding: number) {
  let ot = Math.max(0, Math.round(rawMinutes || 0));
  if (ot > 0 && ot < minMinutes) ot = 0;
  ot = roundOtMinutes(ot, rounding);
  let capped = false;
  let warning: string | null = null;
  if (dailyLimitMinutes > 0 && ot > dailyLimitMinutes) {
    ot = dailyLimitMinutes;
    capped = true;
    warning = `OT capped at daily limit of ${dailyLimitMinutes} minutes`;
  }
  return { ot, capped, warning };
}

export interface OvertimeCalculation {
  bioOtMinutes: number;
  supervisorOtMinutes: number;
  hasBioOt: boolean;
  hasSupervisorOt: boolean;
  gatePassMinutes: number;
  comparedMinutes: number;
  gatePassDeductionMinutes: number;
  finalOtMinutes: number;
  supervisorCutMinutes: number;
  hrSavingMinutes: number;
}

export interface OvertimeFilters {
  from?: string;
  to?: string;
  departmentId?: number;
  employeeId?: number;
  status?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface OvertimeTarget {
  employeeId: number;
  workDate: string;
}

export interface OvertimeDecisionInput extends OvertimeFilters {
  action: 'approve' | 'reject' | 'reopen';
  items?: OvertimeTarget[];
  remarks?: string;
  user?: AuthUser;
}

/**
 * Minutes from an h:mm entry. OT is entered and shown as hours ("2:30"), so the
 * API takes the same form instead of raw minutes.
 */
function minutes(value: unknown, fallback: number, label: string): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = hmToMinutes(String(value));
  if (parsed === null) throw badRequest(`${label} must be in h:mm form, for example 2:30`);
  if (parsed > MAX_OT_MINUTES) throw badRequest(`${label} cannot be more than 24:00`);
  return parsed;
}

/**
 * The lower of the two OT figures, then the gate pass deduction.
 * A missing figure is not zero: with only bio, or only supervisor, the one that
 * exists is used as it is. null means "no figure on that side".
 */
export function calculateOvertime(
  bioOtMinutes: number | null | undefined,
  supervisorOtMinutes: number | null | undefined,
  gatePassMinutes: number | null | undefined,
): OvertimeCalculation {
  const bioValue = bioOtMinutes === null || bioOtMinutes === undefined ? null : Math.max(0, Math.round(Number(bioOtMinutes) || 0));
  const supervisorValue =
    supervisorOtMinutes === null || supervisorOtMinutes === undefined ? null : Math.max(0, Math.round(Number(supervisorOtMinutes) || 0));
  const bio = bioValue ?? 0;
  const supervisor = supervisorValue ?? 0;
  const gatePass = Math.max(0, Math.round(Number(gatePassMinutes) || 0));
  const compared = bioValue === null ? supervisor : supervisorValue === null ? bioValue : Math.min(bioValue, supervisorValue);
  const gatePassDeduction = Math.min(gatePass, compared);
  const finalOt = Math.max(0, compared - gatePassDeduction);
  const supervisorCut = supervisorValue === null ? 0 : Math.max(0, bio - supervisorValue);
  return {
    bioOtMinutes: bio,
    supervisorOtMinutes: supervisor,
    hasBioOt: bioValue !== null,
    hasSupervisorOt: supervisorValue !== null,
    gatePassMinutes: gatePass,
    comparedMinutes: compared,
    gatePassDeductionMinutes: gatePassDeduction,
    finalOtMinutes: finalOt,
    supervisorCutMinutes: supervisorCut,
    hrSavingMinutes: supervisorCut,
  };
}

export function overtimeRange(filters: OvertimeFilters): { from: string; to: string } {
  const to = isDateString(filters.to) ? String(filters.to) : todayNepalISO();
  const from = isDateString(filters.from) ? String(filters.from) : `${to.slice(0, 7)}-01`;
  if (from > to) throw badRequest('From date cannot be after To date');
  return { from, to };
}

function requiredMinutes(row: any): number | null {
  let fromRule: number | null = null;
  try {
    const snap = row.rule_snapshot_json ? JSON.parse(row.rule_snapshot_json) : null;
    if (snap && Number.isFinite(Number(snap.presentMinHours))) fromRule = Math.round(Number(snap.presentMinHours) * 60);
  } catch {
    fromRule = null;
  }
  if (fromRule !== null) return fromRule;
  if (Number.isFinite(Number(row.shift_min_hours)) && row.shift_min_hours !== null) return Math.round(Number(row.shift_min_hours) * 60);
  if (Number.isFinite(Number(row.required_hours_per_day)) && row.required_hours_per_day !== null) return Math.round(Number(row.required_hours_per_day) * 60);
  return null;
}

function rowValues(row: any): any {
  const status = String(row.status ?? 'pending');
  const calc = calculateOvertime(row.bio_ot_minutes, row.supervisor_ot_minutes, row.gate_pass_minutes);
  const finalOt = status === 'rejected' ? 0 : calc.finalOtMinutes;
  const hrSaving = calc.hrSavingMinutes;
  return {
    employee_id: row.employee_id,
    work_date: row.work_date,
    emp_code: row.emp_code,
    employee_name: row.employee_name,
    department: row.department ?? '',
    designation: row.designation ?? '',
    shift: row.shift ?? '',
    recon_id: row.recon_id ?? 0,
    is_saved: Number(row.recon_id ?? 0) > 0,
    current_bio_ot_minutes: row.current_bio_ot_minutes ?? calc.bioOtMinutes,
    bio_ot_minutes: calc.bioOtMinutes,
    supervisor_ot_minutes: calc.hasSupervisorOt ? calc.supervisorOtMinutes : null,
    has_bio_ot: calc.hasBioOt,
    has_supervisor_ot: calc.hasSupervisorOt,
    req_wh_minutes: requiredMinutes(row),
    in_time: row.first_in ?? null,
    out_time: row.last_out ?? null,
    gate_pass_minutes: calc.gatePassMinutes,
    compared_minutes: calc.comparedMinutes,
    gate_pass_deduction_minutes: calc.gatePassDeductionMinutes,
    final_ot_minutes: finalOt,
    supervisor_cut_minutes: calc.supervisorCutMinutes,
    hr_saving_minutes: hrSaving,
    status,
    remarks: row.remarks ?? '',
    approval_remarks: row.approval_remarks ?? '',
    reopen_reason: row.reopen_reason ?? '',
    approved_by_name: row.approved_by_name ?? '',
    approved_at: row.approved_at ?? null,
    updated_at: row.updated_at ?? null,
    bio_changed: Number(row.recon_id ?? 0) > 0 && Number(row.bio_ot_minutes) !== Number(row.current_bio_ot_minutes),
  };
}

function summarize(rows: any[]) {
  const summary = {
    rows: rows.length,
    employees: new Set<number>(),
    bioOtMinutes: 0,
    supervisorOtMinutes: 0,
    gatePassMinutes: 0,
    comparedMinutes: 0,
    gatePassDeductionMinutes: 0,
    finalOtMinutes: 0,
    supervisorCutMinutes: 0,
    hrSavingMinutes: 0,
    pending: 0,
    approved: 0,
    rejected: 0,
  };
  for (const row of rows) {
    summary.employees.add(row.employee_id);
    summary.bioOtMinutes += row.bio_ot_minutes;
    summary.supervisorOtMinutes += row.supervisor_ot_minutes ?? 0;
    summary.gatePassMinutes += row.gate_pass_minutes;
    summary.comparedMinutes += row.compared_minutes;
    summary.gatePassDeductionMinutes += row.gate_pass_deduction_minutes;
    summary.finalOtMinutes += row.final_ot_minutes;
    summary.supervisorCutMinutes += row.supervisor_cut_minutes;
    summary.hrSavingMinutes += row.hr_saving_minutes;
    if (row.status === 'approved') summary.approved++;
    else if (row.status === 'rejected') summary.rejected++;
    else summary.pending++;
  }
  return { ...summary, employees: summary.employees.size };
}

function overtimeDataset(filters: OvertimeFilters, user?: AuthUser) {
  const { from, to } = overtimeRange(filters);
  const where: string[] = [
    'a.work_date >= ?',
    'a.work_date <= ?',
    '(COALESCE(a.bio_ot_minutes, a.ot_minutes) > 0 OR o.id IS NOT NULL)',
  ];
  const params: Array<string | number> = [from, to];
  if (filters.departmentId) {
    where.push('e.department_id = ?');
    params.push(filters.departmentId);
  }
  if (filters.employeeId) {
    where.push('a.employee_id = ?');
    params.push(filters.employeeId);
  }
  if (filters.status && ['pending', 'approved', 'rejected'].includes(filters.status)) {
    where.push(`COALESCE(o.status, 'pending') = ?`);
    params.push(filters.status);
  }
  const search = String(filters.search ?? '').trim();
  if (search) {
    where.push('(e.emp_code LIKE ? OR e.name LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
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

  const rows = all<any>(
    `SELECT a.employee_id, a.work_date,
            COALESCE(a.bio_ot_minutes, a.ot_minutes) AS current_bio_ot_minutes,
            o.id AS recon_id,
            COALESCE(o.bio_ot_minutes, a.bio_ot_minutes, a.ot_minutes) AS bio_ot_minutes,
            CASE
              WHEN o.id IS NOT NULL AND o.supervisor_entered = 1 THEN o.supervisor_ot_minutes
              WHEN o.id IS NULL AND a.bio_ot_minutes IS NOT NULL AND a.ot_minutes <> a.bio_ot_minutes THEN a.ot_minutes
              ELSE NULL
            END AS supervisor_ot_minutes,
            COALESCE(o.gate_pass_minutes, 0) AS gate_pass_minutes,
            COALESCE(o.status, 'pending') AS status,
            o.remarks, o.approval_remarks, o.reopen_reason, o.approved_at, o.updated_at,
            ua.full_name AS approved_by_name,
            a.first_in, a.last_out, a.rule_snapshot_json,
            e.emp_code, e.name AS employee_name, e.designation, e.required_hours_per_day,
            d.name AS department, s.name AS shift, s.min_hours AS shift_min_hours
       FROM attendance_daily a
       JOIN employees e ON e.id = a.employee_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN shifts s ON s.id = a.shift_id
       LEFT JOIN overtime_recon o ON o.employee_id = a.employee_id AND o.work_date = a.work_date
       LEFT JOIN users ua ON ua.id = o.approved_by
      WHERE ${where.join(' AND ')}
      ORDER BY a.work_date DESC, e.emp_code
      LIMIT 20000`,
    ...params,
  ).map(rowValues);

  return { rows, summary: summarize(rows), from, to };
}

/** Paginated view for the reconciliation table. */
export function listOvertimeRecon(filters: OvertimeFilters, user?: AuthUser) {
  const dataset = overtimeDataset(filters, user);
  const pageSize = Math.max(1, Math.min(500, Number(filters.pageSize) || 100));
  const page = Math.max(1, Number(filters.page) || 1);
  const total = dataset.rows.length;
  return {
    ...dataset,
    rows: dataset.rows.slice((page - 1) * pageSize, page * pageSize),
    total,
    page,
    pageSize,
  };
}

/** Every matching row, so Excel/PDF exports agree with their own totals. */
export function exportOvertimeRecon(filters: OvertimeFilters, user?: AuthUser) {
  return overtimeDataset(filters, user);
}

export function saveOvertimeRecon(
  input: { employeeId: number; workDate: string; supervisorOtMinutes?: string; gatePassMinutes?: string; remarks?: string },
  user: AuthUser,
) {
  const employeeId = Number(input.employeeId);
  const workDate = String(input.workDate ?? '');
  if (!Number.isInteger(employeeId) || employeeId <= 0) throw badRequest('Select a valid employee');
  if (!isDateString(workDate)) throw badRequest('A valid work date is required');
  assertDateUnlocked(workDate);
  const remarks = String(input.remarks ?? '').trim().slice(0, 400);
  if (!remarks) throw badRequest('Remarks are required to save an overtime reconciliation');

  const attendance = get<{ ot_minutes: number; bio_ot_minutes: number | null }>(
    'SELECT ot_minutes, bio_ot_minutes FROM attendance_daily WHERE employee_id = ? AND work_date = ?',
    employeeId,
    workDate,
  );
  if (!attendance) throw badRequest('No processed attendance exists for this employee and date');

  const existing = get<any>('SELECT * FROM overtime_recon WHERE employee_id = ? AND work_date = ?', employeeId, workDate);
  if (existing?.status === 'approved') {
    throw badRequest('Approved overtime is locked. Reopen it before editing.');
  }

  // The biometric figure is the machine value. A supervisor override changes
  // ot_minutes only, so bio_ot_minutes keeps what the machine gave.
  const bio = Number(attendance.bio_ot_minutes ?? attendance.ot_minutes) || 0;
  const supervisor = minutes(input.supervisorOtMinutes, bio, 'Supervisor OT');
  const gatePass = minutes(input.gatePassMinutes, 0, 'Gate pass');
  const calc = calculateOvertime(bio, supervisor, gatePass);

  tx(() => {
    run(
      `INSERT INTO overtime_recon
         (employee_id, work_date, bio_ot_minutes, supervisor_ot_minutes, supervisor_entered, gate_pass_minutes,
          final_ot_minutes, saving_minutes, status, remarks, approval_remarks, reopen_reason,
          approved_by, approved_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, 'pending', ?, NULL, NULL, NULL, NULL, ?, datetime('now'))
       ON CONFLICT(employee_id, work_date) DO UPDATE SET
         bio_ot_minutes = excluded.bio_ot_minutes,
         supervisor_ot_minutes = excluded.supervisor_ot_minutes,
         supervisor_entered = 1,
         gate_pass_minutes = excluded.gate_pass_minutes,
         final_ot_minutes = excluded.final_ot_minutes,
         saving_minutes = excluded.saving_minutes,
         status = 'pending',
         remarks = excluded.remarks,
         approval_remarks = NULL,
         reopen_reason = NULL,
         approved_by = NULL,
         approved_at = NULL,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`,
      employeeId,
      workDate,
      calc.bioOtMinutes,
      calc.supervisorOtMinutes,
      calc.gatePassMinutes,
      calc.finalOtMinutes,
      calc.hrSavingMinutes,
      remarks,
      user.id,
    );
  });

  const saved = get<any>(
    `SELECT o.*, e.emp_code, e.name AS employee_name, e.designation, d.name AS department, s.name AS shift,
            a.ot_minutes AS current_bio_ot_minutes
       FROM overtime_recon o
       JOIN employees e ON e.id = o.employee_id
       JOIN attendance_daily a ON a.employee_id = o.employee_id AND a.work_date = o.work_date
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN shifts s ON s.id = e.shift_id
      WHERE o.employee_id = ? AND o.work_date = ?`,
    employeeId,
    workDate,
  );
  return rowValues({
    ...saved,
    recon_id: saved.id,
    bio_ot_minutes: saved.bio_ot_minutes,
    supervisor_ot_minutes: saved.supervisor_ot_minutes,
    gate_pass_minutes: saved.gate_pass_minutes,
    status: saved.status,
  });
}

function resolveTargets(input: OvertimeDecisionInput, user?: AuthUser): OvertimeTarget[] {
  const where: string[] = ['(COALESCE(a.bio_ot_minutes, a.ot_minutes) > 0 OR o.id IS NOT NULL)'];
  const params: Array<string | number> = [];
  if (input.items?.length) {
    if (input.items.length > 1000) throw badRequest('Select at most 1000 overtime rows at once');
    const clauses: string[] = [];
    for (const item of input.items) {
      const employeeId = Number(item.employeeId);
      const workDate = String(item.workDate ?? '');
      if (!Number.isInteger(employeeId) || !isDateString(workDate)) throw badRequest('Invalid overtime row selected');
      clauses.push('(a.employee_id = ? AND a.work_date = ?)');
      params.push(employeeId, workDate);
    }
    where.push(`(${clauses.join(' OR ')})`);
  } else {
    const { from, to } = overtimeRange(input);
    where.push('a.work_date >= ?', 'a.work_date <= ?');
    params.push(from, to);
    if (input.departmentId) {
      where.push('e.department_id = ?');
      params.push(input.departmentId);
    }
    if (input.employeeId) {
      where.push('a.employee_id = ?');
      params.push(input.employeeId);
    }
    const search = String(input.search ?? '').trim();
    if (search) {
      where.push('(e.emp_code LIKE ? OR e.name LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }
    if (input.action === 'reopen') where.push(`o.status = 'approved'`);
    else where.push(`COALESCE(o.status, 'pending') = 'pending'`);
  }
  if (input.items?.length) {
    if (input.action === 'reopen') where.push(`o.status = 'approved'`);
    else where.push(`COALESCE(o.status, 'pending') <> 'approved'`);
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
  return all<OvertimeTarget>(
    `SELECT a.employee_id AS employeeId, a.work_date AS workDate
       FROM attendance_daily a
       JOIN employees e ON e.id = a.employee_id
       LEFT JOIN overtime_recon o ON o.employee_id = a.employee_id AND o.work_date = a.work_date
      WHERE ${where.join(' AND ')}
      ORDER BY a.work_date, a.employee_id
      LIMIT 20000`,
    ...params,
  );
}

export function decideOvertimeRecon(input: OvertimeDecisionInput, user: AuthUser) {
  if (!['approve', 'reject', 'reopen'].includes(input.action)) throw badRequest('Unknown overtime action');
  const remarks = String(input.remarks ?? '').trim().slice(0, 400);
  if (!remarks) throw badRequest('Remarks are required for an overtime decision');
  if (input.items?.length) {
    for (const item of input.items) {
      const emp = get<any>('SELECT contractor_id, department_id, work_location FROM employees WHERE id = ?', Number(item.employeeId));
      const sc = user?.scopeContractors ?? [];
      const sl = user?.scopeLocations ?? [];
      const sd = user?.scopeDepartments ?? [];
      if (sc.length && !sc.includes(emp?.contractor_id)) throw forbidden('Outside your scope');
      if (sl.length && !sl.includes('All') && !sl.includes(emp?.work_location)) throw forbidden('Outside your scope');
      if (sd.length && !sd.includes(emp?.department_id)) throw forbidden('Outside your scope');
    }
  }
  const targets = resolveTargets(input, user);
  if (!targets.length) throw badRequest('No overtime rows matched this action');

  let updated = 0;
  let finalOtMinutes = 0;
  let hrSavingMinutes = 0;

  tx(() => {
    for (const target of targets) {
      const employeeId = Number(target.employeeId);
      const workDate = String(target.workDate);
      const attendance = get<{ ot_minutes: number; bio_ot_minutes: number | null }>(
        'SELECT ot_minutes, bio_ot_minutes FROM attendance_daily WHERE employee_id = ? AND work_date = ?',
        employeeId,
        workDate,
      );
      if (!attendance) continue;
      const existing = get<any>('SELECT * FROM overtime_recon WHERE employee_id = ? AND work_date = ?', employeeId, workDate);
      if (input.action === 'reopen' && existing?.status !== 'approved') continue;
      if (input.action !== 'reopen' && existing?.status === 'approved') continue;
      if (input.action === 'approve' && existing?.updated_by === user.id && user.roleName !== 'Super Admin') throw badRequest('You cannot approve your own overtime entry');
      const emp = get<any>('SELECT contractor_id, department_id, work_location FROM employees WHERE id = ?', employeeId);
      const sc = user.scopeContractors ?? [];
      const sl = user.scopeLocations ?? [];
      const sd = user.scopeDepartments ?? [];
      if (sc.length && !sc.includes(emp?.contractor_id)) throw forbidden('Outside your scope');
      if (sl.length && !sl.includes('All') && !sl.includes(emp?.work_location)) throw forbidden('Outside your scope');
      if (sd.length && !sd.includes(emp?.department_id)) throw forbidden('Outside your scope');
      if (emp?.contractor_id) {
        const rule = get<any>('SELECT ot_approver_level FROM contractor_rules WHERE contractor_id = ? ORDER BY id LIMIT 1', emp.contractor_id);
        const level = rule?.ot_approver_level ?? 'HR Administrator';
        if (level && user.roleName !== 'Super Admin' && user.roleName !== level) throw badRequest(`Only ${level} may approve overtime for this contractor`);
      }

      const bio = Number(existing?.bio_ot_minutes ?? attendance.bio_ot_minutes ?? attendance.ot_minutes) || 0;
      // A supervisor figure comes from the reconciliation entry, or from an OT
      // override on the daily grid (ot_minutes differs from the machine value).
      const dailyOverride =
        attendance.bio_ot_minutes !== null &&
        attendance.bio_ot_minutes !== undefined &&
        Number(attendance.ot_minutes) !== Number(attendance.bio_ot_minutes);
      const supervisorEntered = Number(existing?.supervisor_entered ?? 0) === 1;
      const supervisor = supervisorEntered
        ? Number(existing.supervisor_ot_minutes) || 0
        : dailyOverride
          ? Number(attendance.ot_minutes) || 0
          : null;
      const hasSupervisor = supervisorEntered || dailyOverride;
      const gatePass = Number(existing?.gate_pass_minutes ?? 0) || 0;
      const calc = calculateOvertime(bio, supervisor, gatePass);
      const status = input.action === 'approve' ? 'approved' : input.action === 'reject' ? 'rejected' : 'pending';
      const finalOt = status === 'rejected' ? 0 : calc.finalOtMinutes;
      const saving = calc.hrSavingMinutes;
      const approved = status === 'approved';

      run(
        `INSERT INTO overtime_recon
           (employee_id, work_date, bio_ot_minutes, supervisor_ot_minutes, supervisor_entered, gate_pass_minutes,
            final_ot_minutes, saving_minutes, status, remarks, approval_remarks, reopen_reason,
            approved_by, approved_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${approved ? "datetime('now')" : 'NULL'}, ?, datetime('now'))
         ON CONFLICT(employee_id, work_date) DO UPDATE SET
           bio_ot_minutes = excluded.bio_ot_minutes,
           supervisor_ot_minutes = excluded.supervisor_ot_minutes,
           supervisor_entered = excluded.supervisor_entered,
           gate_pass_minutes = excluded.gate_pass_minutes,
           final_ot_minutes = excluded.final_ot_minutes,
           saving_minutes = excluded.saving_minutes,
           status = excluded.status,
           approval_remarks = excluded.approval_remarks,
           reopen_reason = excluded.reopen_reason,
           approved_by = excluded.approved_by,
           approved_at = excluded.approved_at,
           updated_by = excluded.updated_by,
           updated_at = datetime('now')`,
        employeeId,
        workDate,
        calc.bioOtMinutes,
        calc.supervisorOtMinutes,
        hasSupervisor ? 1 : 0,
        calc.gatePassMinutes,
        finalOt,
        saving,
        status,
        existing?.remarks ?? null,
        input.action === 'reject' ? remarks : input.action === 'approve' ? remarks : null,
        input.action === 'reopen' ? remarks : null,
        approved ? user.id : null,
        user.id,
      );
      updated++;
      finalOtMinutes += finalOt;
      hrSavingMinutes += saving;
    }
  });

  return { updated, finalOtMinutes, hrSavingMinutes, action: input.action };
}
