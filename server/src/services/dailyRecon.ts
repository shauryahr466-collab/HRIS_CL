import { all, get, run, tx } from '../db';
import { audit } from '../lib/audit';
import { badRequest, HttpError, notFound } from '../lib/http';
import { employeeScope } from '../lib/scope';
import { broadcast } from '../realtime';
import { assertDateUnlocked } from './monthLock';
import { addDays, isDateString } from '../lib/dates';
import type { AuthUser } from '../types';

/** Shift presets offered by the daily reconciliation grid. */
export const SHIFT_PRESETS: Record<string, { label: string; start: string | null; end: string | null }> = {
  MORNING: { label: 'Morning (09:00–18:00)', start: '09:00', end: '18:00' },
  GENERAL: { label: 'General (10:00–19:00)', start: '10:00', end: '19:00' },
  EARLY: { label: 'Early (07:00–16:00)', start: '07:00', end: '16:00' },
  NIGHT: { label: 'Night (22:00–07:00)', start: '22:00', end: '07:00' },
  FLEXIBLE: { label: 'Flexible (9h)', start: null, end: null },
};

export const REASONS = [
  'None',
  'Biometric Miss',
  'Forgot Punch',
  'Approved Late',
  'Client Visit',
  'Medical Leave',
  'Personal Leave',
  'OT Approved',
  'System Glitch',
] as const;

export const ACTIONS = ['Pending', 'Verified', 'Needs Review', 'Flagged', 'Locked'] as const;

const STATUS_TO_CODE: Record<string, string> = {
  Present: 'P',
  Late: 'LATE',
  'Half Day': 'H',
  Absent: 'A',
  WFH: 'WFH',
  'On Leave': 'L',
  Holiday: 'PH',
  'Comp Off': 'CO',
};

const CODE_TO_STATUS: Record<string, string> = {
  P: 'Present',
  'P+OT': 'Present',
  PWO: 'Present',
  OD: 'Present',
  R: 'Present',
  FD: 'Present',
  FP: 'Present',
  LATE: 'Late',
  H: 'Half Day',
  HD: 'Half Day',
  A: 'Absent',
  MI: 'Absent',
  MD: 'Absent',
  MP: 'Absent',
  SPF: 'Absent',
  REVIEW: 'Absent',
  WFH: 'WFH',
  L: 'On Leave',
  PL: 'On Leave',
  UL: 'On Leave',
  WO: 'On Leave',
  'G.WO': 'On Leave',
  FW: 'On Leave',
  WH: 'On Leave',
  PH: 'Holiday',
  PPH: 'Holiday',
  CO: 'Comp Off',
};

export function statusLabel(code: unknown): string {
  const c = String(code ?? '').trim().toUpperCase();
  return CODE_TO_STATUS[c] ?? 'Absent';
}

export interface DailyShiftRule {
  id: number;
  code: string;
  name: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  min_hours: number;
  half_day_hours: number;
  grace_late_min: number;
  is_active: number;
}

export interface DailyRules {
  graceMinutes: number;
  fullShiftHours: number;
  halfDayHours: number;
  shifts: DailyShiftRule[];
}

function settingNumber(key: string, fallback: number): number {
  const row = get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  const n = Number(row?.value);
  return Number.isFinite(n) ? n : fallback;
}

export function getDailyRules(): DailyRules {
  const shifts = all<DailyShiftRule>(
    `SELECT id, code, name, start_time, end_time, break_minutes, min_hours, half_day_hours,
            COALESCE(grace_late_min, -1) AS grace_late_min, is_active
       FROM shifts ORDER BY name`,
  );
  return {
    graceMinutes: settingNumber('recon_grace_minutes', 15),
    fullShiftHours: settingNumber('recon_full_shift_hours', 9),
    halfDayHours: settingNumber('recon_half_day_hours', 4.5),
    shifts,
  };
}

function toMinutes(time: string | null | undefined): number | null {
  if (!time) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time).trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

/** Normalise "H:MM" / "HH:MM" and return null for an empty value. */
function normaliseTime(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (!m) throw badRequest('Punch time must be in HH:MM format');
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) throw badRequest('Punch time must be in HH:MM format');
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

function timeOnly(stored: string | null | undefined): string | null {
  return stored ? String(stored).slice(11, 16) : null;
}

export interface MetricsInput {
  shiftCode: string;
  punchIn: string | null;
  punchOut: string | null;
}

export interface MetricsResult {
  workedMins: number;
  lateMins: number;
  otMins: number;
  requiredMins: number;
  halfMins: number;
}

/**
 * Same calculation the screen shows: minutes worked, late beyond grace and OT
 * beyond the full shift. An OUT time that is not after IN belongs to the next
 * day, so night shifts wrap around correctly.
 */
export function computeDailyMetrics(input: MetricsInput, rules: DailyRules): MetricsResult {
  const code = String(input.shiftCode || 'GENERAL').trim().toUpperCase();
  const preset = SHIFT_PRESETS[code];
  const dbShift = rules.shifts.find((s) => String(s.code).toUpperCase() === code);

  let startMins: number | null = null;
  let breakMins = 0;
  let requiredMins = Math.round(rules.fullShiftHours * 60);
  let halfMins = Math.round(rules.halfDayHours * 60);
  let grace = rules.graceMinutes;
  const flexible = code === 'FLEXIBLE';

  if (preset) {
    startMins = toMinutes(preset.start);
  } else if (dbShift) {
    startMins = toMinutes(dbShift.start_time);
    breakMins = Math.max(0, Number(dbShift.break_minutes) || 0);
    requiredMins = Math.round(Number(dbShift.min_hours) * 60);
    halfMins = Math.round(Number(dbShift.min_hours) * 30);
    if (Number(dbShift.grace_late_min) >= 0) grace = Number(dbShift.grace_late_min);
  }

  const inMins = toMinutes(input.punchIn);
  const outMins = toMinutes(input.punchOut);
  let workedMins = 0;
  if (inMins !== null && outMins !== null) {
    // An OUT time not after IN belongs to the next day (night shift wrap).
    const end = outMins <= inMins ? outMins + 24 * 60 : outMins;
    workedMins = Math.max(0, end - inMins - breakMins);
  }

  let lateMins = 0;
  if (!flexible && inMins !== null && startMins !== null) {
    lateMins = Math.max(0, inMins - startMins - grace);
  }

  let otMins = 0;
  const extra = workedMins - requiredMins;
  if (extra >= 30) otMins = extra;

  return { workedMins, lateMins, otMins, requiredMins, halfMins };
}

export interface DailyRow {
  id: number;
  employeeId: number;
  workDate: string;
  empCode: string;
  name: string;
  role: string | null;
  deptId: number | null;
  department: string | null;
  shiftId: number | null;
  shiftCode: string;
  shiftName: string;
  punchIn: string | null;
  punchOut: string | null;
  workedMins: number;
  lateMins: number;
  otMins: number;
  punchCount: number;
  status: string;
  statusCode: string;
  reasonCode: string | null;
  actionState: string;
  hrNote: string | null;
  isLocked: boolean;
  remarks: string | null;
  updatedAt: string | null;
}

const ROW_SELECT = `
  SELECT a.id, a.employee_id, a.work_date, a.shift_id,
         COALESCE(NULLIF(a.shift_code, ''), s.code, 'GENERAL') AS resolved_shift_code,
         s.name AS db_shift_name,
         a.first_in, a.last_out, a.worked_minutes, a.late_minutes, a.ot_minutes, a.punch_count,
         a.status_code, a.reason_code, COALESCE(a.action_state, 'Pending') AS action_state,
         a.hr_note, a.is_locked, a.remarks, a.updated_at,
         e.emp_code, e.name AS employee_name, e.designation AS role,
         d.id AS dept_id, d.name AS department
    FROM attendance_daily a
    JOIN employees e ON e.id = a.employee_id
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN shifts s ON s.id = a.shift_id
`;

function serializeRow(r: any): DailyRow {
  const shiftCode = String(r.resolved_shift_code || 'GENERAL').toUpperCase();
  const preset = SHIFT_PRESETS[shiftCode];
  return {
    id: Number(r.id),
    employeeId: Number(r.employee_id),
    workDate: String(r.work_date),
    empCode: String(r.emp_code ?? ''),
    name: String(r.employee_name ?? ''),
    role: r.role ?? null,
    deptId: r.dept_id ?? null,
    department: r.department ?? null,
    shiftId: r.shift_id ?? null,
    shiftCode,
    shiftName: preset ? preset.label : String(r.db_shift_name ?? shiftCode),
    punchIn: timeOnly(r.first_in),
    punchOut: timeOnly(r.last_out),
    workedMins: Number(r.worked_minutes ?? 0),
    lateMins: Number(r.late_minutes ?? 0),
    otMins: Number(r.ot_minutes ?? 0),
    punchCount: Number(r.punch_count ?? 0),
    status: statusLabel(r.status_code),
    statusCode: String(r.status_code ?? 'A'),
    reasonCode: r.reason_code || null,
    actionState: String(r.action_state ?? 'Pending'),
    hrNote: r.hr_note || null,
    isLocked: !!r.is_locked,
    remarks: r.remarks || null,
    updatedAt: r.updated_at || null,
  };
}

function assertEmployeeInUserScope(user: AuthUser | undefined, employeeId: number) {
  if (!user) return;
  const scope = employeeScope(user, 'e');
  const ok = get(`SELECT 1 AS ok FROM employees e WHERE e.id = ? ${scope.sql}`, employeeId, ...scope.params);
  if (!ok) throw new HttpError(403, 'This employee is outside your scope');
}

/**
 * Read-only day list: stored attendance rows plus a virtual row (negative id,
 * -employeeId) for every active employee who has no row yet. Nothing is written
 * here. A row is created only when the user saves the first edit on it.
 */
export function listDaily(date: string, user: AuthUser) {
  const scope = employeeScope(user, 'e');
  const rows = all<any>(
    `SELECT COALESCE(a.id, -e.id) AS id,
            e.id AS employee_id,
            ? AS work_date,
            COALESCE(a.shift_id, e.shift_id) AS shift_id,
            COALESCE(NULLIF(a.shift_code, ''), s.code, 'GENERAL') AS resolved_shift_code,
            s.name AS db_shift_name,
            a.first_in, a.last_out,
            COALESCE(a.worked_minutes, 0) AS worked_minutes,
            COALESCE(a.late_minutes, 0) AS late_minutes,
            COALESCE(a.ot_minutes, 0) AS ot_minutes,
            COALESCE(a.punch_count, 0) AS punch_count,
            COALESCE(a.status_code, 'A') AS status_code,
            a.reason_code,
            COALESCE(a.action_state, 'Pending') AS action_state,
            a.hr_note,
            COALESCE(a.is_locked, 0) AS is_locked,
            a.remarks, a.updated_at,
            e.emp_code, e.name AS employee_name, e.designation AS role,
            d.id AS dept_id, d.name AS department
       FROM employees e
       LEFT JOIN attendance_daily a ON a.employee_id = e.id AND a.work_date = ?
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN shifts s ON s.id = COALESCE(a.shift_id, e.shift_id)
      WHERE (a.id IS NOT NULL
             OR (e.status = 'active' AND (e.doj IS NULL OR e.doj <= ?) AND (e.dol IS NULL OR e.dol >= ?)))
            ${scope.sql}
      ORDER BY e.emp_code ASC`,
    date,
    date,
    date,
    date,
    ...scope.params,
  );
  const departments: Array<{ id: number; name: string }> = [];
  const seen = new Set<number>();
  for (const r of rows) {
    if (r.dept_id != null && !seen.has(r.dept_id)) {
      seen.add(r.dept_id);
      departments.push({ id: Number(r.dept_id), name: String(r.department) });
    }
  }
  departments.sort((a, b) => a.name.localeCompare(b.name));
  return { date, rows: rows.map(serializeRow), rules: getDailyRules(), departments };
}

function rowById(id: number): any {
  return get<any>(`${ROW_SELECT} WHERE a.id = ?`, id);
}

/** Create the missing day row for one employee. Caller must be inside a transaction. */
function ensureRow(employeeId: number, workDate: string): number {
  const existing = get<{ id: number }>(
    'SELECT id FROM attendance_daily WHERE employee_id = ? AND work_date = ?',
    employeeId,
    workDate,
  );
  if (existing) return existing.id;
  const emp = get<{ id: number; shift_id: number | null }>('SELECT id, shift_id FROM employees WHERE id = ?', employeeId);
  if (!emp) throw notFound('Employee not found');
  const res = run(
    `INSERT INTO attendance_daily (employee_id, work_date, shift_id, status_code, punch_count, is_manual, source, updated_at)
     VALUES (?, ?, ?, 'A', 0, 1, 'manual', datetime('now'))`,
    employeeId,
    workDate,
    emp.shift_id,
  );
  return Number(res.lastInsertRowid);
}

export interface DailyPatch {
  shiftCode?: string;
  punchIn?: string | null;
  punchOut?: string | null;
  status?: string;
  reasonCode?: string | null;
  actionState?: string;
  hrNote?: string | null;
}

function validatePatch(patch: DailyPatch): void {
  if (!patch || typeof patch !== 'object' || Object.keys(patch).length === 0) {
    throw badRequest('No fields to update');
  }
  const allowed = ['shiftCode', 'punchIn', 'punchOut', 'status', 'reasonCode', 'actionState', 'hrNote'];
  const extra = Object.keys(patch).filter((k) => !allowed.includes(k));
  if (extra.length) throw badRequest(`Unknown field(s): ${extra.join(', ')}`);
  if (patch.status !== undefined && !STATUS_TO_CODE[patch.status]) {
    throw badRequest(`Unknown status: ${patch.status}`);
  }
  if (patch.actionState !== undefined && !(ACTIONS as readonly string[]).includes(patch.actionState)) {
    throw badRequest(`Unknown action state: ${patch.actionState}`);
  }
  if (patch.reasonCode !== undefined && patch.reasonCode !== null && patch.reasonCode !== '' && !(REASONS as readonly string[]).includes(patch.reasonCode)) {
    throw badRequest(`Unknown reason: ${patch.reasonCode}`);
  }
}

/** Build the column changes for status/action/reason/note. Shared by single and bulk edits. */
function fieldSets(row: any, patch: DailyPatch): Record<string, string | number | null> {
  const sets: Record<string, string | number | null> = {};
  if (patch.status !== undefined) {
    const code = STATUS_TO_CODE[patch.status];
    if (code !== row.status_code) sets.status_code = code;
  }
  if (patch.actionState !== undefined && patch.actionState !== (row.action_state ?? 'Pending')) {
    sets.action_state = patch.actionState;
  }
  if (patch.reasonCode !== undefined) {
    const next = patch.reasonCode && patch.reasonCode !== 'None' ? patch.reasonCode : null;
    if (next !== (row.reason_code ?? null)) sets.reason_code = next;
  }
  if (patch.hrNote !== undefined) {
    const next = patch.hrNote === null ? null : String(patch.hrNote).trim().slice(0, 500) || null;
    if (next !== (row.hr_note ?? null)) sets.hr_note = next;
  }
  return sets;
}

/**
 * Update only the changed fields of one daily row, recompute minutes when a
 * punch or shift changed, write one audit row. Never touches other rows.
 * A negative id (-employeeId) creates the missing day row inside the same
 * transaction, using workDate.
 */
export function patchDailyRow(
  id: number,
  patch: DailyPatch,
  actor: { user?: AuthUser; ip?: string },
  workDate?: string,
) {
  validatePatch(patch);
  if (!Number.isInteger(id) || id === 0) throw badRequest('A valid attendance row id is required');
  const rules = getDailyRules();
  return tx(() => {
    let rowId = id;
    if (id < 0) {
      if (!workDate || !isDateString(workDate)) throw badRequest('A valid work date is required');
      assertEmployeeInUserScope(actor.user, -id);
      assertDateUnlocked(workDate);
      rowId = ensureRow(-id, workDate);
    }
    const row = rowById(rowId);
    if (!row) throw notFound('Attendance row not found');
    assertEmployeeInUserScope(actor.user, row.employee_id);
    assertDateUnlocked(row.work_date);

    if (row.is_locked) {
      throw new HttpError(409, 'This day is finalized and locked. Reopen it before editing.');
    }
    const touchesOther = Object.keys(patch).some((k) => k !== 'actionState');
    if (row.action_state === 'Locked' && touchesOther) {
      throw new HttpError(409, 'This row is locked. Change its Action to Pending or Needs Review before editing.');
    }

    const sets = fieldSets(row, patch);

    let nextShiftCode = String(row.resolved_shift_code || 'GENERAL').toUpperCase();
    if (patch.shiftCode !== undefined) {
      const code = String(patch.shiftCode || '').trim().toUpperCase();
      const isPreset = !!SHIFT_PRESETS[code];
      const dbShift = rules.shifts.find((s) => String(s.code).toUpperCase() === code);
      if (!isPreset && !dbShift) throw badRequest(`Unknown shift: ${patch.shiftCode}`);
      nextShiftCode = code;
      if (code !== String(row.resolved_shift_code || '').toUpperCase()) {
        sets.shift_code = code;
        if (dbShift) sets.shift_id = dbShift.id;
      }
    }

    const metricsTouched = patch.shiftCode !== undefined || patch.punchIn !== undefined || patch.punchOut !== undefined;
    const nextIn = patch.punchIn !== undefined ? normaliseTime(patch.punchIn) : timeOnly(row.first_in);
    const nextOut = patch.punchOut !== undefined ? normaliseTime(patch.punchOut) : timeOnly(row.last_out);
    if (patch.punchIn !== undefined) {
      const stored = nextIn ? `${row.work_date} ${nextIn}:00` : null;
      if (stored !== (row.first_in ?? null)) sets.first_in = stored;
    }
    if (patch.punchOut !== undefined) {
      // An OUT time not after IN belongs to the next day (night shift).
      const outDate = nextOut && nextIn && nextOut <= nextIn ? addDays(row.work_date, 1) : row.work_date;
      const stored = nextOut ? `${outDate} ${nextOut}:00` : null;
      if (stored !== (row.last_out ?? null)) sets.last_out = stored;
    }

    if (metricsTouched) {
      const metrics = computeDailyMetrics({ shiftCode: nextShiftCode, punchIn: nextIn, punchOut: nextOut }, rules);
      if (metrics.workedMins !== Number(row.worked_minutes ?? 0)) sets.worked_minutes = metrics.workedMins;
      if (metrics.lateMins !== Number(row.late_minutes ?? 0)) sets.late_minutes = metrics.lateMins;
      if (metrics.otMins !== Number(row.ot_minutes ?? 0)) sets.ot_minutes = metrics.otMins;
      const count = (nextIn ? 1 : 0) + (nextOut ? 1 : 0);
      if (count !== Number(row.punch_count ?? 0)) sets.punch_count = count;
      if (sets.first_in !== undefined || sets.last_out !== undefined) sets.is_manual = 1;
    }

    const columns = Object.keys(sets);
    if (columns.length === 0) return serializeRow(row);
    const sql = `UPDATE attendance_daily SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`;
    run(sql, ...columns.map((c) => sets[c]), rowId);
    const after = serializeRow(rowById(rowId));
    const before = serializeRow(row);
    audit(actor, {
      module: 'reconciliation',
      action: 'daily_edit',
      recordType: 'attendance_daily',
      recordId: rowId,
      before,
      after,
      remarks: `Daily reconciliation edited (${columns.join(', ')})`,
    });
    broadcast('attendance.corrected', { date: row.work_date, id: rowId });
    return after;
  });
}

export interface BulkDailyPatch {
  status?: string;
  actionState?: string;
  reasonCode?: string | null;
  hrNote?: string | null;
}

/**
 * Update Status/Action/Reason/Note across many employees for one date in one
 * transaction. Missing day rows are created only when the change applies.
 */
export function bulkPatchDaily(
  employeeIds: number[],
  workDate: string,
  patch: BulkDailyPatch,
  actor: { user?: AuthUser; ip?: string },
) {
  if (!isDateString(workDate)) throw badRequest('A valid work date is required');
  const clean = [...new Set((employeeIds ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (clean.length === 0) throw badRequest('Select at least one row');
  if (clean.length > 2000) throw badRequest('Too many rows selected (maximum 2000)');
  const keys = Object.keys(patch ?? {});
  if (keys.length === 0) throw badRequest('Choose a Status or Action to apply');
  const allowed = ['status', 'actionState', 'reasonCode', 'hrNote'];
  const extra = keys.filter((k) => !allowed.includes(k));
  if (extra.length) throw badRequest(`Bulk update does not allow: ${extra.join(', ')}`);
  validatePatch(patch as DailyPatch);

  let updated = 0;
  const skippedIds: number[] = [];
  tx(() => {
    assertDateUnlocked(workDate);
    for (const employeeId of clean) {
      assertEmployeeInUserScope(actor.user, employeeId);
      const row = get<any>(
        'SELECT id, status_code, action_state, reason_code, hr_note, is_locked FROM attendance_daily WHERE employee_id = ? AND work_date = ?',
        employeeId,
        workDate,
      );
      const current = row ?? { status_code: 'A', action_state: 'Pending', reason_code: null, hr_note: null };
      const sets = fieldSets(current, patch);
      const cols = Object.keys(sets);
      if (cols.length === 0 || row?.is_locked) {
        skippedIds.push(employeeId);
        continue;
      }
      if (row?.action_state === 'Locked' && cols.some((c) => c !== 'action_state')) {
        skippedIds.push(employeeId);
        continue;
      }
      const rowId = row ? Number(row.id) : ensureRow(employeeId, workDate);
      run(
        `UPDATE attendance_daily SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`,
        ...cols.map((c) => sets[c]),
        rowId,
      );
      updated++;
    }
  });
  if (updated > 0) {
    audit(actor, {
      module: 'reconciliation',
      action: 'daily_bulk_edit',
      recordType: 'attendance_daily',
      recordId: clean.slice(0, 50).join(','),
      after: { date: workDate, employeeIds: clean.length, patch, updated, skipped: skippedIds.length },
      remarks: `Daily reconciliation bulk update on ${updated} row(s)`,
    });
    broadcast('attendance.corrected', { date: workDate, bulk: true });
  }
  return { updated, skipped: skippedIds.length, skippedIds };
}

export interface SaveRulesInput {
  graceMinutes?: number;
  fullShiftHours?: number;
  halfDayHours?: number;
  shifts?: Array<{ id: number; minHours?: number; graceLate?: number | null }>;
}

export function saveDailyRules(input: SaveRulesInput, actor: { user?: AuthUser; ip?: string }) {
  const before = getDailyRules();
  const updates: Array<[string, string]> = [];
  if (input.graceMinutes !== undefined) {
    const v = Number(input.graceMinutes);
    if (!Number.isFinite(v) || v < 0 || v > 180) throw badRequest('Grace minutes must be between 0 and 180');
    updates.push(['recon_grace_minutes', String(Math.round(v))]);
  }
  if (input.fullShiftHours !== undefined) {
    const v = Number(input.fullShiftHours);
    if (!Number.isFinite(v) || v < 1 || v > 24) throw badRequest('Full shift hours must be between 1 and 24');
    updates.push(['recon_full_shift_hours', String(v)]);
  }
  if (input.halfDayHours !== undefined) {
    const v = Number(input.halfDayHours);
    if (!Number.isFinite(v) || v <= 0 || v > 12) throw badRequest('Half day hours must be between 0 and 12');
    updates.push(['recon_half_day_hours', String(v)]);
  }
  const shifts = Array.isArray(input.shifts) ? input.shifts : [];
  for (const s of shifts) {
    if (!Number.isInteger(Number(s.id))) throw badRequest('Invalid shift id');
    if (s.minHours !== undefined) {
      const v = Number(s.minHours);
      if (!Number.isFinite(v) || v < 1 || v > 24) throw badRequest('Shift full hours must be between 1 and 24');
    }
    if (s.graceLate !== undefined && s.graceLate !== null) {
      const v = Number(s.graceLate);
      if (!Number.isFinite(v) || v < 0 || v > 180) throw badRequest('Shift grace minutes must be between 0 and 180');
    }
  }
  tx(() => {
    for (const [key, value] of updates) {
      run(
        `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, datetime('now'), ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by`,
        key,
        value,
        actor.user?.id ?? null,
      );
    }
    for (const s of shifts) {
      const id = Number(s.id);
      const row = get<any>('SELECT id, min_hours, grace_late_min FROM shifts WHERE id = ?', id);
      if (!row) continue;
      const minHours = s.minHours !== undefined ? Number(s.minHours) : Number(row.min_hours);
      const grace = s.graceLate !== undefined ? (s.graceLate === null ? -1 : Math.round(Number(s.graceLate))) : Number(row.grace_late_min ?? -1);
      run(
        'UPDATE shifts SET min_hours = ?, half_day_hours = ?, grace_late_min = ?, updated_at = datetime(\'now\') WHERE id = ?',
        minHours,
        minHours / 2,
        grace,
        id,
      );
    }
  });
  const after = getDailyRules();
  audit(actor, {
    module: 'reconciliation',
    action: 'daily_rules_save',
    recordType: 'settings',
    recordId: 'daily_recon_rules',
    before,
    after,
    remarks: 'Daily reconciliation shift and grace rules updated',
  });
  broadcast('attendance.corrected', { rules: true });
  return after;
}
