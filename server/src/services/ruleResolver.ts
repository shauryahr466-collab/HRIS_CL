import { all } from '../db';
import type { ShiftRow } from './attendance';

/**
 * Fallback order for a worker's attendance calculation:
 *   1. contractor + exact work location (Factory or Mines)
 *   2. contractor + "All" location row
 *   3. plant/shift defaults used before contractor rules existed
 *
 * The same order is written in docs/PROJECT_RULES.md. Change it in both places.
 */
export interface ResolvedRule {
  ruleId: number | null;
  source: string;
  workLocation: string | null;
  presentMinHours: number;
  halfDayMinHours: number;
  graceMinutes: number;
  weeklyOffPay: number | null;
  holidayPay: number | null;
  sandwichWeeklyOff: boolean;
  allowedShiftIds: number[];
  otAllowed: boolean;
  otMinMinutes: number;
  otRounding: number;
  otRate: number;
  monthlyOtLimitHours: number;
}

interface RuleRow {
  id: number;
  contractor_id: number;
  work_location: string;
  present_min_hours: number;
  half_day_min_hours: number;
  grace_minutes: number;
  weekly_off_pay: number;
  holiday_pay: number;
  sandwich_weekly_off: number;
  allowed_shift_ids: string;
  ot_allowed: number;
  ot_min_minutes: number;
  ot_rounding: number;
  ot_rate: number;
  monthly_ot_limit_hours: number;
}

export type RuleMap = Map<string, RuleRow>;

const key = (contractorId: number | null | undefined, location: string | null | undefined) =>
  `${contractorId ?? 0}|${location ?? ''}`;

export function loadRuleMap(): RuleMap {
  const map: RuleMap = new Map();
  for (const row of all<RuleRow>('SELECT * FROM contractor_rules')) {
    map.set(key(row.contractor_id, row.work_location), row);
  }
  return map;
}

export function resolveRule(
  contractorId: number | null | undefined,
  workLocation: string | null | undefined,
  shift: ShiftRow,
  lateGrace: number,
  rules: RuleMap,
): ResolvedRule {
  const exact = contractorId && workLocation ? rules.get(key(contractorId, workLocation)) : undefined;
  const fallback = contractorId ? rules.get(key(contractorId, 'All')) : undefined;
  const row = exact ?? fallback;

  if (!row) {
    // Step 3: exactly the values the engine used before contractor rules.
    return {
      ruleId: null,
      source: 'Plant/shift defaults',
      workLocation: workLocation ?? null,
      presentMinHours: Number(shift.min_hours),
      halfDayMinHours: Number(shift.min_hours) / 2,
      graceMinutes: lateGrace,
      weeklyOffPay: null,
      holidayPay: null,
      sandwichWeeklyOff: false,
      allowedShiftIds: [],
      otAllowed: Number(shift.ot_eligible) === 1,
      otMinMinutes: Number(shift.ot_after_minutes ?? 0),
      otRounding: 0,
      otRate: 1,
      monthlyOtLimitHours: 0,
    };
  }

  let allowedShiftIds: number[] = [];
  try {
    const parsed = JSON.parse(row.allowed_shift_ids || '[]');
    if (Array.isArray(parsed)) allowedShiftIds = parsed.map(Number).filter(Boolean);
  } catch {
    allowedShiftIds = [];
  }

  return {
    ruleId: row.id,
    source: exact ? `${row.work_location} rule` : 'All-location rule',
    workLocation: row.work_location,
    presentMinHours: Number(row.present_min_hours),
    halfDayMinHours: Number(row.present_min_hours) / 2,
    graceMinutes: Number(row.grace_minutes),
    weeklyOffPay: Number(row.weekly_off_pay),
    holidayPay: Number(row.holiday_pay),
    sandwichWeeklyOff: row.sandwich_weekly_off !== 0,
    allowedShiftIds,
    otAllowed: Number(row.ot_allowed) === 1,
    otMinMinutes: Number(row.ot_min_minutes),
    otRounding: [15, 30].includes(Number(row.ot_rounding)) ? Number(row.ot_rounding) : 0,
    otRate: Number(row.ot_rate),
    monthlyOtLimitHours: Number(row.monthly_ot_limit_hours),
  };
}

/** Values shown on the attendance screen so a user can see how the day was made. */
export function ruleSnapshot(rule: ResolvedRule, shift: ShiftRow, shiftNotAllowed: boolean) {
  return {
    ruleId: rule.ruleId,
    source: rule.source,
    workLocation: rule.workLocation,
    presentMinHours: rule.presentMinHours,
    halfDayMinHours: rule.halfDayMinHours,
    graceMinutes: rule.graceMinutes,
    weeklyOffPay: rule.weeklyOffPay,
    holidayPay: rule.holidayPay,
    otAllowed: rule.otAllowed,
    otMinMinutes: rule.otMinMinutes,
    otRounding: rule.otRounding,
    otRate: rule.otRate,
    monthlyOtLimitHours: rule.monthlyOtLimitHours,
    shiftId: shift.id,
    shiftCode: shift.code,
    shiftNotAllowed,
  };
}
