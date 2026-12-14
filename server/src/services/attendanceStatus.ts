import { all, get } from '../db';
import { settingsMap } from '../db/seed';
import { loadRuleMap, resolveRule, type RuleMap } from './ruleResolver';
import type { ShiftRow } from './attendance';

/**
 * Derive the day status from the IN/OUT times and the worker's rule.
 *
 * Reconciliation corrections and force attendance must not ask the user to
 * pick a status: the same rules that the attendance engine uses do it. The
 * status is therefore always P, P+OT, HD, MD, MI or A here.
 */
export interface DeriveInput {
  employeeId: number;
  workDate: string;
  shiftId: number | null;
  firstIn: string | null;
  lastOut: string | null;
}

export interface DerivedDay {
  statusCode: string;
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  otMinutes: number;
  note: string;
}

export interface DeriveContext {
  shifts: Map<number, ShiftRow>;
  rules: RuleMap;
  settings: Record<string, string>;
}

/** Load shifts, rules and settings once, for a bulk action with many days. */
export function deriveContext(): DeriveContext {
  const shifts = new Map<number, ShiftRow>();
  for (const s of all<ShiftRow>('SELECT * FROM shifts WHERE is_active = 1')) shifts.set(s.id, s);
  return { shifts, rules: loadRuleMap(), settings: settingsMap() };
}

function toDateTime(value: string | null, date: string): Date | null {
  if (!value) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const d = new Date(text.replace(' ', 'T'));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = /^(\d{1,2}):(\d{2})/.exec(text);
  if (!m) return null;
  return new Date(`${date}T${m[1].padStart(2, '0')}:${m[2]}:00`);
}

function shiftWindow(shift: ShiftRow, date: string): { start: Date; end: Date } {
  const [sh, sm] = shift.start_time.split(':').map(Number);
  const [eh, em] = shift.end_time.split(':').map(Number);
  const [y, m, d] = date.split('-').map(Number);
  const start = new Date(y, m - 1, d, sh, sm, 0, 0);
  const end = new Date(y, m - 1, d, eh, em, 0, 0);
  if (end <= start) end.setDate(end.getDate() + 1);
  return { start, end };
}

function spanMinutes(shift: ShiftRow): number {
  const a = shift.start_time.split(':').map(Number);
  const b = shift.end_time.split(':').map(Number);
  let mins = b[0] * 60 + b[1] - (a[0] * 60 + a[1]);
  if (mins <= 0) mins += 24 * 60;
  return mins;
}

/** Same rule as the attendance engine: one second past grace charges a minute. */
function chargeable(deviationMs: number, graceMin: number) {
  return Math.max(0, Math.ceil((deviationMs / 1000 - graceMin * 60) / 60));
}

function pickShift(input: DeriveInput, ctx: DeriveContext): ShiftRow | undefined {
  const emp = get<{ shift_id: number | null; contractor_id: number | null; work_location: string | null; ot_eligible: number | null }>(
    'SELECT shift_id, contractor_id, work_location, ot_eligible FROM employees WHERE id = ?',
    input.employeeId,
  );
  const byRow = input.shiftId ? ctx.shifts.get(input.shiftId) : undefined;
  const byEmp = emp?.shift_id ? ctx.shifts.get(emp.shift_id) : undefined;
  const fallback = [...ctx.shifts.values()].find((s) => s.code === 'GENERAL' || s.code === 'GN') ?? ctx.shifts.values().next().value;
  return byRow ?? byEmp ?? (fallback as ShiftRow | undefined);
}

export function deriveDay(input: DeriveInput, context?: DeriveContext): DerivedDay {
  const ctx = context ?? deriveContext();
  const shift = pickShift(input, ctx);
  const inAt = toDateTime(input.firstIn, input.workDate);
  const outAtRaw = toDateTime(input.lastOut, input.workDate);
  const empty = { workedMinutes: 0, lateMinutes: 0, earlyMinutes: 0, otMinutes: 0 };

  if (!inAt && !outAtRaw) {
    return { ...empty, statusCode: 'A', note: 'No IN or OUT time' };
  }

  let lateMinutes = 0;
  let earlyMinutes = 0;
  if (shift && inAt) {
    const { start } = shiftWindow(shift, input.workDate);
    const graceLate = shift.grace_late_min === null || shift.grace_late_min === undefined || Number(shift.grace_late_min) < 0
      ? Number(ctx.settings.default_grace_late ?? 15)
      : Number(shift.grace_late_min);
    lateMinutes = chargeable(inAt.getTime() - start.getTime(), graceLate);
  }

  if (inAt && !outAtRaw) {
    return { ...empty, lateMinutes, statusCode: 'MD', note: 'Only IN time — missed OUT' };
  }
  if (!inAt && outAtRaw) {
    return { ...empty, statusCode: 'MI', note: 'Only OUT time — missed IN' };
  }

  // Both times are present. An OUT time that is not after IN belongs to the
  // next day (night shift).
  let outAt = outAtRaw as Date;
  if (outAt <= (inAt as Date)) outAt = new Date(outAt.getTime() + 86400000);

  const breakMinutes = shift ? Number(shift.break_minutes ?? 0) : 0;
  const workedMinutes = Math.max(0, Math.round((outAt.getTime() - (inAt as Date).getTime()) / 60000) - breakMinutes);

  if (shift) {
    const { end } = shiftWindow(shift, input.workDate);
    const graceEarly = shift.grace_early_min === null || shift.grace_early_min === undefined || Number(shift.grace_early_min) < 0
      ? Number(ctx.settings.default_grace_early ?? 0)
      : Number(shift.grace_early_min);
    const shiftEnded = new Date().getTime() >= end.getTime();
    earlyMinutes = shiftEnded ? chargeable(end.getTime() - outAt.getTime(), graceEarly) : 0;
  }

  const emp = get<{ contractor_id: number | null; work_location: string | null; ot_eligible: number | null }>(
    'SELECT contractor_id, work_location, ot_eligible FROM employees WHERE id = ?',
    input.employeeId,
  );
  if (!shift) {
    return { statusCode: workedMinutes >= 480 ? 'P' : 'HD', workedMinutes, lateMinutes, earlyMinutes, otMinutes: 0, note: 'No active shift; plant defaults used' };
  }
  const graceLate = shift.grace_late_min === null || shift.grace_late_min === undefined || Number(shift.grace_late_min) < 0
    ? Number(ctx.settings.default_grace_late ?? 15)
    : Number(shift.grace_late_min);
  const rule = resolveRule(emp?.contractor_id, emp?.work_location, shift, graceLate, ctx.rules);

  const expected = Math.max(0, spanMinutes(shift) - breakMinutes);
  const extra = workedMinutes - expected;
  let otMinutes = 0;
  if (rule.otAllowed && emp?.ot_eligible !== 0 && extra > 0 && extra >= rule.otMinMinutes) {
    otMinutes = extra;
    if (rule.ruleId && rule.otRounding > 0) otMinutes = Math.round(otMinutes / rule.otRounding) * rule.otRounding;
  }

  const presentMinutes = Math.round(rule.presentMinHours * 60);
  const halfDayMinutes = Math.round(rule.halfDayMinHours * 60);
  let statusCode: string;
  if (workedMinutes < halfDayMinutes) statusCode = 'HD';
  else if (workedMinutes < presentMinutes) statusCode = 'HD';
  else statusCode = otMinutes > 0 ? 'P+OT' : 'P';

  return {
    statusCode,
    workedMinutes,
    lateMinutes,
    earlyMinutes,
    otMinutes,
    note: `${statusCode} set from ${input.firstIn} to ${input.lastOut}`,
  };
}
