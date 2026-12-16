import { all, get, run, tx } from '../db';
import { settingsMap } from '../db/seed';
import { audit } from '../lib/audit';
import { badRequest, forbidden, HttpError, notFound } from '../lib/http';
import { employeeScope } from '../lib/scope';
import { broadcast } from '../realtime';
import { assertDateUnlocked } from './monthLock';
import { deriveDay, type DerivedDay } from './attendanceStatus';
import type { AuthUser } from '../types';

export type Stage = 'draft' | 'supervisor' | 'hod' | 'hr' | 'finalized';

interface Filters {
  from?: string;
  to?: string;
  date?: string;
  branchId?: number;
  departmentId?: number;
  employeeId?: number;
  shiftId?: number;
  status?: string;
  stage?: string;
  search?: string;
  lateOnly?: boolean;
  earlyOnly?: boolean;
  missingOnly?: boolean;
  absentOnly?: boolean;
  forceOnly?: boolean;
  limit?: number;
  offset?: number;
}

function buildWhere(filters: Filters, user?: AuthUser) {
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (filters.date) {
    where.push('a.work_date = ?');
    params.push(filters.date);
  } else {
    if (filters.from) {
      where.push('a.work_date >= ?');
      params.push(filters.from);
    }
    if (filters.to) {
      where.push('a.work_date <= ?');
      params.push(filters.to);
    }
  }
  if (!filters.from && !filters.to && !filters.date) {
    where.push('a.work_date = ?');
    params.push(new Date().toISOString().slice(0, 10));
  }
  if (filters.branchId) {
    where.push('e.branch_id = ?');
    params.push(filters.branchId);
  }
  if (filters.departmentId) {
    where.push('e.department_id = ?');
    params.push(filters.departmentId);
  }
  if (filters.employeeId) {
    where.push('a.employee_id = ?');
    params.push(filters.employeeId);
  }
  if (filters.shiftId) {
    where.push('a.shift_id = ?');
    params.push(filters.shiftId);
  }
  if (filters.status) {
    where.push('a.status_code = ?');
    params.push(filters.status);
  }
  if (filters.stage) {
    where.push('r.stage = ?');
    params.push(filters.stage);
  }
  if (filters.search) {
    where.push('(e.emp_code LIKE ? OR e.name LIKE ? OR e.designation LIKE ?)');
    const q = `%${filters.search}%`;
    params.push(q, q, q);
  }
  if (filters.lateOnly) where.push('a.late_minutes > 0');
  if (filters.earlyOnly) where.push('a.early_minutes > 0');
  if (filters.missingOnly) where.push(`a.status_code = 'MP'`);
  if (filters.absentOnly) where.push(`a.status_code = 'A'`);
  if (filters.forceOnly) where.push('a.is_force = 1');
  const scope = employeeScope(user, 'e');
  if (scope.sql) {
    where.push(scope.sql.replace(/^\s*AND\s*/, ''));
    params.push(...scope.params);
  }
  return { sql: where.join(' AND '), params };
}

const BASE_SELECT = `
  SELECT a.id, a.employee_id, a.work_date, a.status_code, a.first_in, a.last_out,
         a.worked_minutes, a.ot_minutes, a.bio_ot_minutes, a.late_minutes, a.early_minutes, a.punch_count, a.shift_id,
         a.is_manual, a.is_force, a.is_locked, a.remarks, a.source,
         e.emp_code, e.name AS employee_name, e.designation, e.section,
         d.name AS department, b.name AS branch, ct.name AS contractor, s.name AS shift, s.code AS shift_code,
         r.stage, r.remarks AS recon_remarks, r.reopen_reason,
         r.supervisor_at, r.hod_at, r.hr_at, r.finalized_at,
         us.full_name AS supervisor_name, uh.full_name AS hod_name,
         uhr.full_name AS hr_name, uf.full_name AS finalized_name
    FROM attendance_daily a
    JOIN employees e ON e.id = a.employee_id
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN contractors ct ON ct.id = e.contractor_id
    LEFT JOIN shifts s ON s.id = a.shift_id
    LEFT JOIN recon_daily r ON r.employee_id = a.employee_id AND r.work_date = a.work_date
    LEFT JOIN users us ON us.id = r.supervisor_by
    LEFT JOIN users uh ON uh.id = r.hod_by
    LEFT JOIN users uhr ON uhr.id = r.hr_by
    LEFT JOIN users uf ON uf.id = r.finalized_by
`;

export function listRecon(filters: Filters, user?: AuthUser) {
  const { sql, params } = buildWhere(filters, user);
  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id = a.employee_id LEFT JOIN recon_daily r ON r.employee_id = a.employee_id AND r.work_date = a.work_date WHERE ${sql}`, ...params)?.c ?? 0;
  const limit = Math.min(1000, Math.max(1, filters.limit ?? 100));
  const offset = Math.max(0, filters.offset ?? 0);
  const rows = all<any>(
    `${BASE_SELECT} WHERE ${sql} ORDER BY a.work_date DESC, e.emp_code ASC LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );
  const summary = get<any>(
    `SELECT
       SUM(CASE WHEN a.status_code IN ('P','OT') THEN 1 ELSE 0 END) AS present,
       SUM(CASE WHEN a.status_code = 'A' THEN 1 ELSE 0 END) AS absent,
       SUM(CASE WHEN a.status_code = 'WO' THEN 1 ELSE 0 END) AS weekly_off,
       SUM(CASE WHEN a.status_code = 'PH' THEN 1 ELSE 0 END) AS holiday,
       SUM(CASE WHEN a.status_code = 'PL' THEN 1 ELSE 0 END) AS paid_leave,
       SUM(CASE WHEN a.status_code = 'UL' THEN 1 ELSE 0 END) AS unpaid_leave,
       SUM(CASE WHEN a.status_code = 'MP' THEN 1 ELSE 0 END) AS missing_punch,
       SUM(CASE WHEN a.status_code = 'FA' THEN 1 ELSE 0 END) AS force_attendance,
       SUM(CASE WHEN a.late_minutes > 0 THEN 1 ELSE 0 END) AS late,
       SUM(CASE WHEN a.early_minutes > 0 THEN 1 ELSE 0 END) AS early,
       COALESCE(SUM(a.ot_minutes), 0) AS ot_minutes,
       SUM(CASE WHEN r.stage = 'supervisor' THEN 1 ELSE 0 END) AS pending_hod,
       SUM(CASE WHEN r.stage = 'hod' THEN 1 ELSE 0 END) AS pending_hr,
       SUM(CASE WHEN r.stage = 'draft' THEN 1 ELSE 0 END) AS pending_supervisor,
       SUM(CASE WHEN r.stage = 'finalized' THEN 1 ELSE 0 END) AS finalized
     FROM attendance_daily a
     JOIN employees e ON e.id = a.employee_id
     LEFT JOIN recon_daily r ON r.employee_id = a.employee_id AND r.work_date = a.work_date
     WHERE ${sql}`,
    ...params,
  );
  return { rows, total, summary };
}

export interface CorrectionPatch {
  statusCode?: string;
  firstIn?: string | null;
  lastOut?: string | null;
  otMinutes?: number;
  lateMinutes?: number;
  earlyMinutes?: number;
  remarks?: string;
  shiftId?: number;
  /** Mark the row as force attendance, e.g. when HR supplies the IN/OUT times. */
  force?: boolean;
}

function combine(date: string, time: string | null | undefined): string | null {
  if (!time) return null;
  const t = time.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.length === 16 ? `${t}:00` : t;
  const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!hm) throw badRequest(`Invalid time value: ${time}`);
  return `${date} ${hm[1].padStart(2, '0')}:${hm[2]}:${hm[3] ?? '00'}`;
}

/** Authorised correction with mandatory reason, adjustment history and audit trail. */
export function correctAttendance(
  input: { employeeId: number; workDate: string; patch: CorrectionPatch; reason: string },
  user: AuthUser,
  ip?: string,
) {
  if (!input.reason || !input.reason.trim()) throw badRequest('A reason is mandatory for every attendance correction');
  const scope = employeeScope(user, 'e');
  const scopeParams: any[] = [input.employeeId];
  let scopeSql = 'SELECT 1 AS ok FROM employees e WHERE e.id = ?';
  if (scope.sql) { scopeSql += ' AND ' + scope.sql.replace(/^\s*AND\s*/, ''); scopeParams.push(...scope.params); }
  if (!get(scopeSql, ...scopeParams)) throw forbidden('You do not have scope for this worker');
  assertDateUnlocked(input.workDate);
  const selectDay = `SELECT a.*, r.is_locked AS recon_locked, r.stage
       FROM attendance_daily a LEFT JOIN recon_daily r ON r.employee_id = a.employee_id AND r.work_date = a.work_date
      WHERE a.employee_id = ? AND a.work_date = ?`;
  let row = get<any>(selectDay, input.employeeId, input.workDate);
  if (!row) {
    // A day with no stored attendance row can still be marked by an authorised
    // user from the monthly grid. The reason and audit trail are the same.
    const emp = get<{ id: number; shift_id: number | null }>('SELECT id, shift_id FROM employees WHERE id = ?', input.employeeId);
    if (!emp) throw notFound('Employee not found');
    run(
      `INSERT INTO attendance_daily (employee_id, work_date, shift_id, status_code, punch_count, is_manual, source, updated_at)
       VALUES (?, ?, ?, 'A', 0, 1, 'manual', datetime('now'))`,
      input.employeeId,
      input.workDate,
      emp.shift_id,
    );
    row = get<any>(selectDay, input.employeeId, input.workDate);
  }
  if (row.is_locked || row.recon_locked) {
    throw new HttpError(409, 'This day is finalized and locked. An authorised user must reopen it before correction.');
  }
  const p = input.patch;
  const next = {
    status_code: p.statusCode ?? row.status_code,
    first_in: p.firstIn !== undefined ? combine(input.workDate, p.firstIn) : row.first_in,
    last_out: p.lastOut !== undefined ? combine(input.workDate, p.lastOut) : row.last_out,
    ot_minutes: p.otMinutes !== undefined ? Math.max(0, Math.round(Number(p.otMinutes))) : row.ot_minutes,
    late_minutes: p.lateMinutes !== undefined ? Math.max(0, Math.round(Number(p.lateMinutes))) : row.late_minutes,
    early_minutes: p.earlyMinutes !== undefined ? Math.max(0, Math.round(Number(p.earlyMinutes))) : row.early_minutes,
    remarks: p.remarks !== undefined ? p.remarks : row.remarks,
    shift_id: p.shiftId ?? row.shift_id,
  };
  // A changed IN or OUT time decides the status, the worked minutes, late and
  // early minutes, and OT. The user does not pick a status for a corrected or
  // forced day; the same rule the attendance engine uses does it.
  const timesChanged =
    (p.firstIn !== undefined && next.first_in !== row.first_in) ||
    (p.lastOut !== undefined && next.last_out !== row.last_out);
  let derived: DerivedDay | null = null;
  if (timesChanged) {
    derived = deriveDay({
      employeeId: input.employeeId,
      workDate: input.workDate,
      shiftId: next.shift_id,
      firstIn: next.first_in,
      lastOut: next.last_out,
    });
    next.status_code = derived.statusCode;
    next.late_minutes = derived.lateMinutes;
    next.early_minutes = derived.earlyMinutes;
    if (p.otMinutes === undefined) next.ot_minutes = derived.otMinutes;
  }
  if (p.otMinutes !== undefined && (row.bio_ot_minutes === null || row.bio_ot_minutes === undefined)) {
    run(`UPDATE attendance_daily SET bio_ot_minutes = ? WHERE id = ?`, row.ot_minutes, row.id);
    row.bio_ot_minutes = row.ot_minutes;
  }
  if (next.status_code && !get('SELECT code FROM attendance_codes WHERE code = ?', next.status_code)) {
    throw badRequest(`Unknown attendance status code: ${next.status_code}`);
  }
  // A changed status takes the paid factor from the code master, so paid days
  // follow the new code.
  const statusChanged = String(next.status_code ?? '') !== String(row.status_code ?? '');
  let nextPaidFactor: number | null = row.paid_factor ?? null;
  if (statusChanged) {
    const codeRow = get<{ paid_factor: number }>('SELECT paid_factor FROM attendance_codes WHERE code = ?', next.status_code);
    nextPaidFactor = codeRow ? Number(codeRow.paid_factor) : null;
  }
  const nextForce = p.force || p.statusCode === 'FP' || row.is_force ? 1 : 0;
  let worked = derived ? derived.workedMinutes : row.worked_minutes;
  if (!derived && next.first_in && next.last_out) {
    const a = new Date(next.first_in.replace(' ', 'T')).getTime();
    let b = new Date(next.last_out.replace(' ', 'T')).getTime();
    if (b <= a) b += 86400000; // overnight shift
    const shift = next.shift_id ? get<{ break_minutes: number }>('SELECT break_minutes FROM shifts WHERE id = ?', next.shift_id) : undefined;
    worked = Math.max(0, Math.round((b - a) / 60000) - (shift?.break_minutes ?? 0));
  }

  const changes: Array<[string, unknown, unknown]> = [];
  const fields: Array<[keyof typeof next, string]> = [
    ['status_code', 'status'],
    ['first_in', 'first_in'],
    ['last_out', 'last_out'],
    ['ot_minutes', 'ot_minutes'],
    ['late_minutes', 'late_minutes'],
    ['early_minutes', 'early_minutes'],
    ['remarks', 'remarks'],
  ];
  for (const [field] of fields) {
    if (String(row[field] ?? '') !== String(next[field] ?? '')) changes.push([field as string, row[field], next[field]]);
  }
  if (worked !== row.worked_minutes) changes.push(['worked_minutes', row.worked_minutes, worked]);
  if (nextForce !== (row.is_force ?? 0)) changes.push(['is_force', row.is_force, nextForce]);
  if (String(row.paid_factor ?? '') !== String(nextPaidFactor ?? '')) changes.push(['paid_factor', row.paid_factor, nextPaidFactor]);

  tx(() => {
    run(
      `UPDATE attendance_daily SET status_code = ?, first_in = ?, last_out = ?, ot_minutes = ?, late_minutes = ?,
         early_minutes = ?, remarks = ?, worked_minutes = ?, is_force = ?, paid_factor = ?, is_manual = 1, source = 'manual', updated_at = datetime('now')
       WHERE id = ?`,
      next.status_code,
      next.first_in,
      next.last_out,
      next.ot_minutes,
      next.late_minutes,
      next.early_minutes,
      next.remarks,
      worked,
      nextForce,
      nextPaidFactor,
      row.id,
    );
    for (const [field, oldValue, newValue] of changes) {
      run(
        `INSERT INTO attendance_adjustments (employee_id, work_date, field, old_value, new_value, reason, user_id, username)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        input.employeeId,
        input.workDate,
        field,
        oldValue === null || oldValue === undefined ? null : String(oldValue),
        newValue === null || newValue === undefined ? null : String(newValue),
        input.reason.trim(),
        user.id,
        user.username,
      );
    }
    // Any correction sends the day back for approval.
    run(
      `INSERT INTO recon_daily (employee_id, work_date, stage, remarks, updated_at)
       VALUES (?, ?, 'draft', ?, datetime('now'))
       ON CONFLICT(employee_id, work_date) DO UPDATE SET stage = 'draft', remarks = excluded.remarks,
         supervisor_by = NULL, supervisor_at = NULL, hod_by = NULL, hod_at = NULL,
         hr_by = NULL, hr_at = NULL, finalized_by = NULL, finalized_at = NULL, updated_at = datetime('now')`,
      input.employeeId,
      input.workDate,
      input.reason.trim(),
    );
  });

  audit({ user, ip } as any, {
    module: 'reconciliation',
    action: 'correct',
    recordType: 'attendance_daily',
    recordId: `${input.employeeId}:${input.workDate}`,
    before: row,
    after: next,
    remarks: input.reason.trim(),
  });
  broadcast('attendance.corrected', { employeeId: input.employeeId, workDate: input.workDate });
  return { ok: true, changes: changes.length, statusCode: next.status_code, workedMinutes: worked };
}

const STAGE_PERMISSION: Record<string, string> = {
  supervisor: 'approve',
  hod: 'approve',
  hr: 'approve',
  finalize: 'finalize',
};

function enabledStages(): Stage[] {
  const s = settingsMap();
  const stages: Stage[] = ['draft'];
  if (s.workflow_supervisor === '1') stages.push('supervisor');
  if (s.workflow_hod === '1') stages.push('hod');
  if (s.workflow_hr === '1') stages.push('hr');
  stages.push('finalized');
  return stages;
}

export interface ApprovalRequest {
  target: 'supervisor' | 'hod' | 'hr' | 'finalize';
  /** Either employee ids (with from/to) or composite "employeeId:workDate" keys. */
  ids?: Array<number | string>;
  from?: string;
  to?: string;
  departmentId?: number;
  remarks?: string;
}

/** Sequential approval workflow: Draft -> Supervisor -> HOD -> HR -> Finalized (stages configurable). */
export function approveAttendance(req: ApprovalRequest, user: AuthUser, ip?: string) {
  const stage = req.target === 'finalize' ? 'finalize' : req.target;
  const needed = STAGE_PERMISSION[stage];
  const userHas = user.isSuperAdmin || user.permissions.has(`reconciliation:${needed}`);
  if (!userHas) throw forbidden('You do not have permission to perform this approval step');

  const stages = enabledStages();
  const stageInWorkflow: Stage = stage === 'finalize' ? 'finalized' : (stage as Stage);
  if (!stages.includes(stageInWorkflow)) {
    throw badRequest(`The ${stage} approval stage is disabled in System Configuration`);
  }
  if (!req.ids?.length && (!req.from || !req.to)) throw badRequest('Select at least one record or a date range');

  const prevStage: Stage =
    stage === 'supervisor' ? 'draft' : stage === 'hod' ? 'supervisor' : stage === 'hr' ? 'hod' : stages[stages.indexOf('finalized') - 1];

  const where: string[] = [`r.stage = ?`, `a.work_date >= ?`, `a.work_date <= ?`];
  const params: Array<string | number> = [prevStage, req.from ?? '0000-01-01', req.to ?? '9999-12-31'];
  if (req.departmentId) {
    where.push('e.department_id = ?');
    params.push(req.departmentId);
  }
  if (req.ids?.length) {
    const numeric = req.ids.every((v) => typeof v === 'number' || /^\d+$/.test(String(v)));
    if (numeric) {
      where.push(`a.employee_id IN (${req.ids.map(() => '?').join(',')})`);
      params.push(...req.ids.map(Number));
    } else {
      where.push(`(a.employee_id || ':' || a.work_date) IN (${req.ids.map(() => '?').join(',')})`);
      params.push(...req.ids.map(String));
    }
  }
  const scope = employeeScope(user, 'e');
  if (scope.sql) {
    where.push(scope.sql.replace(/^\s*AND\s*/, ''));
    params.push(...scope.params);
  }
  const rows = all<{ employee_id: number; work_date: string; id: number }>(
    `SELECT a.id, a.employee_id, a.work_date
       FROM attendance_daily a
       JOIN employees e ON e.id = a.employee_id
       JOIN recon_daily r ON r.employee_id = a.employee_id AND r.work_date = a.work_date
      WHERE ${where.join(' AND ')}`,
    ...params,
  );
  if (!rows.length) throw badRequest('No records are waiting at the previous approval stage');

  tx(() => {
    for (const row of rows) {
      if (stage === 'supervisor') {
        run(`UPDATE recon_daily SET stage = 'supervisor', supervisor_by = ?, supervisor_at = datetime('now'), remarks = COALESCE(?, remarks), updated_at = datetime('now') WHERE employee_id = ? AND work_date = ?`, user.id, req.remarks ?? null, row.employee_id, row.work_date);
      } else if (stage === 'hod') {
        run(`UPDATE recon_daily SET stage = 'hod', hod_by = ?, hod_at = datetime('now'), remarks = COALESCE(?, remarks), updated_at = datetime('now') WHERE employee_id = ? AND work_date = ?`, user.id, req.remarks ?? null, row.employee_id, row.work_date);
      } else if (stage === 'hr') {
        run(`UPDATE recon_daily SET stage = 'hr', hr_by = ?, hr_at = datetime('now'), remarks = COALESCE(?, remarks), updated_at = datetime('now') WHERE employee_id = ? AND work_date = ?`, user.id, req.remarks ?? null, row.employee_id, row.work_date);
      } else {
        run(`UPDATE recon_daily SET stage = 'finalized', finalized_by = ?, finalized_at = datetime('now'), is_locked = 1, remarks = COALESCE(?, remarks), updated_at = datetime('now') WHERE employee_id = ? AND work_date = ?`, user.id, req.remarks ?? null, row.employee_id, row.work_date);
        run(`UPDATE attendance_daily SET is_locked = 1, updated_at = datetime('now') WHERE employee_id = ? AND work_date = ?`, row.employee_id, row.work_date);
      }
    }
  });

  audit({ user, ip } as any, {
    module: 'reconciliation',
    action: stage === 'finalize' ? 'finalize' : `approve_${stage}`,
    recordType: 'recon_daily',
    recordId: `${rows.length} record(s)`,
    remarks: req.remarks,
    after: { stage, count: rows.length, from: req.from, to: req.to },
  });
  broadcast('attendance.approved', { stage, count: rows.length });
  return { ok: true, count: rows.length, stage: stage === 'finalize' ? 'finalized' : stage };
}

export function reopenAttendance(input: { employeeId: number; workDate: string; reason: string }, user: AuthUser, ip?: string) {
  if (!input.reason?.trim()) throw badRequest('A reason is mandatory when reopening a finalized day');
  assertDateUnlocked(input.workDate);
  const recon = get<any>('SELECT * FROM recon_daily WHERE employee_id = ? AND work_date = ?', input.employeeId, input.workDate);
  if (!recon) throw notFound('Reconciliation record not found');
  if (!recon.is_locked) throw badRequest('This day is not finalized/locked');
  tx(() => {
    run(`UPDATE recon_daily SET is_locked = 0, stage = 'hr', reopen_reason = ?, updated_at = datetime('now') WHERE id = ?`, input.reason.trim(), recon.id);
    run(`UPDATE attendance_daily SET is_locked = 0, updated_at = datetime('now') WHERE employee_id = ? AND work_date = ?`, input.employeeId, input.workDate);
  });
  audit({ user, ip } as any, {
    module: 'reconciliation',
    action: 'reopen',
    recordType: 'recon_daily',
    recordId: `${input.employeeId}:${input.workDate}`,
    before: { stage: recon.stage, is_locked: recon.is_locked },
    after: { stage: 'hr', is_locked: 0 },
    remarks: input.reason.trim(),
  });
  broadcast('attendance.reopened', { employeeId: input.employeeId, workDate: input.workDate });
  return { ok: true };
}

export function adjustmentsFor(employeeId: number, workDate: string) {
  return all('SELECT * FROM attendance_adjustments WHERE employee_id = ? AND work_date = ? ORDER BY created_at DESC', employeeId, workDate);
}
