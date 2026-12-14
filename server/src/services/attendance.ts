import { all, get, run, tx } from '../db';
import { settingsMap } from '../db/seed';
import { addDays, todayISO } from '../lib/dates';
import { broadcast } from '../realtime';
import { loadRuleMap, resolveRule, ruleSnapshot } from './ruleResolver';
import { lockedMonthKeys } from './monthLock';

/**
 * Minutes to charge for a deviation beyond the grace window. Compared in
 * seconds: a punch exactly at the boundary is on time, one second beyond it
 * charges one minute.
 */
function chargeableMinutes(deviationMs: number, graceMin: number) {
  return Math.max(0, Math.ceil((deviationMs / 1000 - graceMin * 60) / 60));
}

export interface ShiftRow {
  id: number;
  code: string;
  name: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  min_hours: number;
  half_day_hours: number;
  grace_late_min: number;
  grace_early_min: number;
  is_overnight: number;
  ot_after_minutes: number;
  ot_eligible: number;
  weekly_offs: string;
  in_buffer_minutes: number;
  out_buffer_minutes: number;
}

export interface ProcessOptions {
  from: string;
  to: string;
  employeeIds?: number[];
  /** Recompute even rows that were manually corrected (Super Admin / admin tooling only). */
  includeManual?: boolean;
}

export interface ProcessSummary {
  dates: string[];
  employees: number;
  created: number;
  updated: number;
  skippedLocked: number;
  skippedManual: number;
  skippedMonthLocked: number;
}

interface PunchRow {
  id: number;
  employee_id: number;
  punch_time: string;
  punch_date: string;
}

interface Instance {
  date: string;
  shift: ShiftRow;
  start: Date;
  end: Date;
  punches: PunchRow[];
  chosenGapMinutes?: number;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function localDateTime(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function shiftInstance(shift: ShiftRow, date: string): { start: Date; end: Date } {
  const [sh, sm] = shift.start_time.split(':').map(Number);
  const [eh, em] = shift.end_time.split(':').map(Number);
  const [y, m, d] = date.split('-').map(Number);
  const start = new Date(y, m - 1, d, sh, sm, 0, 0);
  const end = new Date(y, m - 1, d, eh, em, 0, 0);
  if (end <= start) end.setDate(end.getDate() + 1);
  return { start, end };
}

function instanceSpanMinutes(shift: ShiftRow): number {
  const a = shift.start_time.split(':').map(Number);
  const b = shift.end_time.split(':').map(Number);
  let mins = b[0] * 60 + b[1] - (a[0] * 60 + a[1]);
  if (mins <= 0) mins += 24 * 60;
  return mins;
}

function getEmployeePunches(from: string, to: string, employeeIds?: number[]): Map<number, PunchRow[]> {
  const params: Array<string | number> = [addDays(from, -1), addDays(to, 2)];
  let sql = `SELECT id, employee_id, punch_time, punch_date FROM raw_punches
             WHERE employee_id IS NOT NULL AND punch_date >= ? AND punch_date <= ?`;
  if (employeeIds && employeeIds.length) {
    sql += ` AND employee_id IN (${employeeIds.map(() => '?').join(',')})`;
    params.push(...employeeIds);
  }
  sql += ' ORDER BY employee_id, punch_time';
  const map = new Map<number, PunchRow[]>();
  for (const row of all<PunchRow>(sql, ...params)) {
    const list = map.get(row.employee_id);
    if (list) list.push(row);
    else map.set(row.employee_id, [row]);
  }
  return map;
}

interface LeaveRange {
  employee_id: number;
  from_date: string;
  to_date: string;
  is_paid: number;
}

/**
 * Core attendance engine: raw punches + shift/roster + leave + force attendance
 * => one immutable-until-corrected daily attendance row per employee per date.
 */
export function processAttendance(opts: ProcessOptions): ProcessSummary {
  const settings = settingsMap();
  const shifts = new Map<number, ShiftRow>();
  for (const s of all<ShiftRow>('SELECT * FROM shifts WHERE is_active = 1')) shifts.set(s.id, s);
  const defaultShift = ([...shifts.values()].find((s: any) => s.code === 'GENERAL' || s.code === 'GN') ?? shifts.values().next().value) as ShiftRow | undefined;
  if (!defaultShift) throw new Error('No active shift is configured. Create a shift in Shift Master first.');

  const params: Array<string | number> = [opts.to, opts.from];
  let empSql = `SELECT id, shift_id, doj, dol, status, ot_eligible, contractor_id, work_location, weekly_off_days
                  FROM employees WHERE status = 'active' AND (doj IS NULL OR doj <= ?) AND (dol IS NULL OR dol >= ?)`;
  if (opts.employeeIds && opts.employeeIds.length) {
    empSql += ` AND id IN (${opts.employeeIds.map(() => '?').join(',')})`;
    params.push(...opts.employeeIds);
  }
  const employees = all<{
    id: number; shift_id: number | null; doj: string | null; dol: string | null;
    ot_eligible: number | null; contractor_id: number | null; work_location: string | null;
    weekly_off_days: string | null;
  }>(empSql, ...params);
  const ruleMap = loadRuleMap();
  const monthlyLimit = new Map<number, { limit: number; source: string }>();
  const employeeIds = employees.map((e) => e.id);

  const punchesByEmp = getEmployeePunches(opts.from, opts.to, employeeIds);

  const holidays = new Map<string, { name: string }>();
  for (const h of all<{ date: string; name: string }>(
    'SELECT date, name FROM holidays WHERE date >= ? AND date <= ?',
    opts.from,
    opts.to,
  )) holidays.set(h.date, h);

  const roster = new Map<string, { shift_id: number | null; is_week_off: number }>();
  for (const r of all<{ employee_id: number; date: string; shift_id: number | null; is_week_off: number }>(
    'SELECT employee_id, date, shift_id, is_week_off FROM roster WHERE date >= ? AND date <= ?',
    opts.from,
    opts.to,
  )) roster.set(`${r.employee_id}|${r.date}`, { shift_id: r.shift_id, is_week_off: r.is_week_off });

  const leaves: LeaveRange[] = all(
    `SELECT l.employee_id, l.from_date, l.to_date, lt.is_paid
       FROM leaves l JOIN leave_types lt ON lt.id = l.leave_type_id
      WHERE l.status = 'approved' AND l.to_date >= ? AND l.from_date <= ?`,
    opts.from,
    opts.to,
  );
  const leaveKey = new Map<string, LeaveRange>();
  for (const lv of leaves) {
    for (let d = lv.from_date < opts.from ? opts.from : lv.from_date; d <= (lv.to_date > opts.to ? opts.to : lv.to_date); d = addDays(d, 1)) {
      leaveKey.set(`${lv.employee_id}|${d}`, lv);
    }
  }

  const force = new Map<string, { in_time: string | null; out_time: string | null; status_code: string }>();
  for (const f of all<{ employee_id: number; work_date: string; in_time: string | null; out_time: string | null; status_code: string }>(
    `SELECT employee_id, work_date, in_time, out_time, status_code FROM force_attendance
      WHERE status = 'approved' AND work_date >= ? AND work_date <= ?`,
    opts.from,
    opts.to,
  )) force.set(`${f.employee_id}|${f.work_date}`, { in_time: f.in_time, out_time: f.out_time, status_code: f.status_code });

  const existing = new Map<string, { is_manual: number; is_locked: number }>();
  for (const row of all<{ employee_id: number; work_date: string; is_manual: number; is_locked: number }>(
    `SELECT employee_id, work_date, is_manual, is_locked FROM attendance_daily WHERE work_date >= ? AND work_date <= ?`,
    opts.from,
    opts.to,
  )) existing.set(`${row.employee_id}|${row.work_date}`, { is_manual: row.is_manual, is_locked: row.is_locked });

  const dates: string[] = [];
  for (let d = opts.from; d <= opts.to; d = addDays(d, 1)) dates.push(d);
  const lockedMonths = lockedMonthKeys(opts.from, opts.to);
  const now = new Date();
  const summary: ProcessSummary = {
    dates,
    employees: employees.length,
    created: 0,
    updated: 0,
    skippedLocked: 0,
    skippedManual: 0,
    skippedMonthLocked: 0,
  };

  tx(() => {
    for (const emp of employees) {
      const punches = punchesByEmp.get(emp.id) ?? [];
      const instances: Instance[] = [];
      for (const date of [addDays(opts.from, -1), ...dates, addDays(opts.to, 1)]) {
        const r = roster.get(`${emp.id}|${date}`);
        const shift = (r?.shift_id && shifts.get(r.shift_id)) || (emp.shift_id && shifts.get(emp.shift_id)) || defaultShift;
        if (!shift) continue;
        const { start, end } = shiftInstance(shift, date);
        instances.push({ date, shift, start, end, punches: [] });
      }
      // Assign each punch to the shift instance that starts closest to it (avoids double counting).
      for (const p of punches) {
        const t = new Date(p.punch_time.replace(' ', 'T')).getTime();
        let best: Instance | null = null;
        let bestScore = Infinity;
        for (const inst of instances) {
          // Buffers come from the shift master (e.g. Day 120/240, GN 60/60, C 120/420).
          const winStart = inst.start.getTime() - (inst.shift.in_buffer_minutes ?? 360) * 60_000;
          const winEnd = inst.end.getTime() + (inst.shift.out_buffer_minutes ?? 240) * 60_000;
          if (t < winStart || t > winEnd) continue;
          const score = Math.abs(t - inst.start.getTime());
          if (score < bestScore) {
            best = inst;
            bestScore = score;
          }
        }
        if (best) {
          best.punches.push(p);
          if (best.chosenGapMinutes === undefined) best.chosenGapMinutes = Math.round(bestScore / 60000);
        }
      }

      for (const inst of instances) {
        if (inst.date < opts.from || inst.date > opts.to) continue;
        if (emp.doj && inst.date < emp.doj) continue;
        if (emp.dol && inst.date > emp.dol) continue;
        const key = `${emp.id}|${inst.date}`;
        if (lockedMonths.has(inst.date.slice(0, 7))) {
          summary.skippedMonthLocked++;
          continue;
        }
        const prev = existing.get(key);
        if (prev?.is_locked) {
          summary.skippedLocked++;
          continue;
        }
        if (prev?.is_manual && !opts.includeManual) {
          summary.skippedManual++;
          continue;
        }

        const r = roster.get(key);
        const shift = inst.shift;
        const weekday = inst.start.getDay();
        const offDays = String(shift.weekly_offs || '')
          .split(',')
          .filter((x) => x !== '')
          .map(Number);
        let empOffDays: number[] = [];
        try { empOffDays = JSON.parse(emp.weekly_off_days || '[]'); } catch {}
        const isWeekOff = r?.is_week_off === 1 || offDays.includes(weekday) || (Array.isArray(empOffDays) && empOffDays.includes(weekday));
        const holiday = holidays.get(inst.date);
        const leave = leaveKey.get(key);
        const frc = force.get(key);

        const ps = inst.punches.slice().sort((a, b) => a.punch_time.localeCompare(b.punch_time));
        const firstIn = ps.length ? ps[0].punch_time : null;
        const lastOut = ps.length > 1 ? ps[ps.length - 1].punch_time : null;
        const inDate = firstIn ? new Date(firstIn.replace(' ', 'T')) : null;
        const outDate = lastOut ? new Date(lastOut.replace(' ', 'T')) : null;
        const fullSpan = instanceSpanMinutes(shift);
        const expectedWork = Math.max(0, fullSpan - shift.break_minutes);
        // A shift stores -1 (or NULL) for "inherit the plant policy" and a
        // non-negative value for an explicit override.
        const shiftLate = shift.grace_late_min === null || shift.grace_late_min === undefined ? -1 : Number(shift.grace_late_min);
        const shiftEarly = shift.grace_early_min === null || shift.grace_early_min === undefined ? -1 : Number(shift.grace_early_min);
        const graceLate = shiftLate < 0 ? Number(settings.default_grace_late ?? 15) : shiftLate;
        const graceEarly = shiftEarly < 0 ? Number(settings.default_grace_early ?? 0) : shiftEarly;
        // Rule fallback: contractor + exact location, then contractor "All",
        // then the plant/shift values that were used before rules existed.
        const rule = resolveRule(emp.contractor_id, emp.work_location, shift, graceLate, ruleMap);
        const graceLateUsed = rule.ruleId ? rule.graceMinutes : graceLate;
        if (rule.ruleId && rule.monthlyOtLimitHours > 0) {
          monthlyLimit.set(emp.id, { limit: rule.monthlyOtLimitHours, source: rule.source });
        }

        let worked = 0;
        if (inDate && outDate) {
          worked = Math.round((outDate.getTime() - inDate.getTime()) / 60000) - shift.break_minutes;
        } else if (inDate && frc?.out_time) {
          const o = new Date(`${inst.date}T${frc.out_time.length > 5 ? frc.out_time : `${frc.out_time}:00`}`);
          if (o > inDate) worked = Math.round((o.getTime() - inDate.getTime()) / 60000) - shift.break_minutes;
        }
        worked = Math.max(0, worked);

        const late = inDate ? chargeableMinutes(inDate.getTime() - inst.start.getTime(), graceLateUsed) : 0;
        const shiftEnded = now >= inst.end;
        const early = outDate && shiftEnded ? chargeableMinutes(inst.end.getTime() - outDate.getTime(), graceEarly) : 0;

        const otThreshold = rule.otMinMinutes;
        let ot = 0;
        const otAllowed = rule.otAllowed && emp.ot_eligible !== 0;
        if (otAllowed && worked > expectedWork) {
          const extra = worked - expectedWork;
          if (extra >= otThreshold) ot = extra;
        }

        const minMinutes = Math.round(rule.presentMinHours * 60);
        const halfMinutes = Math.round(rule.halfDayMinHours * 60);
        const shiftNotAllowed = rule.allowedShiftIds.length > 0 && !rule.allowedShiftIds.includes(shift.id);
        const warnings: string[] = [];
        if (shiftNotAllowed) {
          warnings.push(`Shift ${shift.code} is not in the contractor's allowed shifts`);
        }

        let status: string;
        let remarks: string | null = null;

        if (holiday) {
          if (worked >= halfMinutes) {
            status = settings.holiday_work_status || 'PPH';
            ot = Math.max(ot, worked);
            remarks = `Worked on public holiday (${holiday.name})`;
          } else {
            status = 'PH';
            ot = 0;
            remarks = holiday.name;
          }
        } else if (isWeekOff) {
          // Sandwiched weekly off: absent both adjacent days makes this weekly
          // off count as absent (paid 0).
          let sandwiched = false;
          if (rule.ruleId && rule.sandwichWeeklyOff) {
            const prevDate = addDays(inst.date, -1);
            const nextDate = addDays(inst.date, 1);
            const prevHasPunch = get<{ c: number }>('SELECT COUNT(*) AS c FROM raw_punches WHERE employee_id = ? AND punch_date = ?', emp.id, prevDate)?.c ?? 0;
            const nextHasPunch = get<{ c: number }>('SELECT COUNT(*) AS c FROM raw_punches WHERE employee_id = ? AND punch_date = ?', emp.id, nextDate)?.c ?? 0;
            const prevForce = get<{ c: number }>('SELECT COUNT(*) AS c FROM force_attendance WHERE employee_id = ? AND work_date = ? AND status = ?', emp.id, prevDate, 'approved')?.c ?? 0;
            const nextForce = get<{ c: number }>('SELECT COUNT(*) AS c FROM force_attendance WHERE employee_id = ? AND work_date = ? AND status = ?', emp.id, nextDate, 'approved')?.c ?? 0;
            const prevRow = get<{ status_code: string }>('SELECT status_code FROM attendance_daily WHERE employee_id = ? AND work_date = ?', emp.id, prevDate);
            const nextRow = get<{ status_code: string }>('SELECT status_code FROM attendance_daily WHERE employee_id = ? AND work_date = ?', emp.id, nextDate);
            const prevAbsent = prevRow ? prevRow.status_code === 'A' : (prevHasPunch === 0 && prevForce === 0);
            const nextAbsent = nextRow ? nextRow.status_code === 'A' : (nextHasPunch === 0 && nextForce === 0);
            if (prevAbsent && nextAbsent) sandwiched = true;
          }
          if (sandwiched) {
            status = 'A';
            ot = 0;
            remarks = 'Sandwiched weekly off';
          } else if (ps.length <= 1) {
            // A single night punch on the weekly off must not create a present
            // day; it stays a weekly off only.
            status = 'WO';
            ot = 0;
          } else if (worked >= halfMinutes) {
            status = settings.work_on_weekly_off_status || 'PWO';
            ot = Math.max(ot, worked);
            remarks = 'Worked on weekly off';
          } else {
            status = 'WO';
            ot = 0;
          }
        } else if (ps.length === 0 && frc) {
          status = frc.status_code || 'FA';
          remarks = 'Approved force attendance';
          if (frc.in_time && frc.out_time) {
            const a = new Date(`${inst.date}T${frc.in_time}:00`);
            const b = new Date(`${inst.date}T${frc.out_time}:00`);
            if (b > a) worked = Math.round((b.getTime() - a.getTime()) / 60000);
          }
        } else if (leave && ps.length === 0) {
          status = leave.is_paid ? 'L' : 'UL';
          remarks = 'Approved leave';
        } else if (ps.length === 0) {
          if (inst.date > todayISO()) continue;
          if (!shiftEnded && inst.date === todayISO()) continue;
          status = 'A';
        } else if (ps.length === 1) {
          // Company codes: MD = missed OUT (arrived, never punched out),
          // MI = missed IN (only an exit punch), SPF = single ambiguous punch.
          const punchTime = new Date(ps[0].punch_time.replace(' ', 'T')).getTime();
          const fromStart = punchTime - inst.start.getTime();
          const fromEnd = inst.end.getTime() - punchTime;
          if (fromStart <= (inst.end.getTime() - inst.start.getTime()) * 0.35) {
            status = 'MD';
            remarks = 'Only IN punch recorded — missed OUT';
          } else if (fromEnd <= (inst.end.getTime() - inst.start.getTime()) * 0.35) {
            status = 'MI';
            remarks = 'Only OUT punch recorded — missed IN';
          } else {
            status = 'SPF';
            remarks = 'Single punch recorded — requires HR verification';
          }
        } else if (worked < halfMinutes) {
          status = 'HD';
          remarks = `Worked ${worked} minutes`;
        } else if (worked < minMinutes) {
          status = 'HD';
          remarks = `Worked ${worked} minutes (less than full shift)`;
        } else {
          status = ot > 0 ? 'P+OT' : 'P';
        }

        // OT is rounded only when a contractor rule exists. With no rule the
        // engine keeps the old value exactly, including zero rounding.
        if (rule.ruleId && ot > 0 && rule.otRounding > 0) {
          ot = Math.round(ot / rule.otRounding) * rule.otRounding;
        }

        // Weekly-off and holiday pay come from the rule when one exists. Every
        // other code keeps the pay factor from the code master.
        let paidFactor: number | null = null;
        if (rule.ruleId && status === 'WO' && rule.weeklyOffPay !== null) paidFactor = rule.weeklyOffPay;
        if (rule.ruleId && status === 'PH' && rule.holidayPay !== null) paidFactor = rule.holidayPay;

        if (ps.length > 0 && inst.chosenGapMinutes !== undefined) remarks = `${remarks ? remarks + '; ' : ''}Shift ${shift.code} chosen, gap ${inst.chosenGapMinutes} min`;
        if (leave && ps.length > 0) remarks = remarks ?? 'Present on approved leave day';
        if (late > 0) remarks = `${remarks ? remarks + '; ' : ''}Late by ${late} min`;
        if (early > 0) remarks = `${remarks ? remarks + '; ' : ''}Early out ${early} min`;
        if (warnings.length) remarks = `${remarks ? remarks + '; ' : ''}${warnings.join('; ')}`;

        const res = run(
          `INSERT INTO attendance_daily
            (employee_id, work_date, shift_id, status_code, first_in, last_out, worked_minutes, ot_minutes, bio_ot_minutes, late_minutes, early_minutes, punch_count, is_manual, is_force, remarks, source, updated_at,
             rule_id, rule_source, rule_snapshot_json, paid_factor, rule_warning)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'auto', datetime('now'), ?, ?, ?, ?, ?)
           ON CONFLICT(employee_id, work_date) DO UPDATE SET
             shift_id = excluded.shift_id,
             status_code = excluded.status_code,
             first_in = excluded.first_in,
             last_out = excluded.last_out,
             worked_minutes = excluded.worked_minutes,
             ot_minutes = excluded.ot_minutes,
             bio_ot_minutes = excluded.bio_ot_minutes,
             late_minutes = excluded.late_minutes,
             early_minutes = excluded.early_minutes,
             punch_count = excluded.punch_count,
             remarks = excluded.remarks,
             source = 'auto',
             rule_id = excluded.rule_id,
             rule_source = excluded.rule_source,
             rule_snapshot_json = excluded.rule_snapshot_json,
             paid_factor = excluded.paid_factor,
             rule_warning = excluded.rule_warning,
             updated_at = datetime('now')
           WHERE attendance_daily.is_manual = 0 AND attendance_daily.is_locked = 0`,
          emp.id,
          inst.date,
          shift.id,
          status,
          firstIn,
          lastOut,
          worked,
          ot,
          ot,
          late,
          early,
          ps.length,
          frc ? 1 : 0,
          remarks,
          rule.ruleId,
          rule.source,
          JSON.stringify(ruleSnapshot(rule, shift, shiftNotAllowed)),
          paidFactor,
          warnings.length ? warnings.join('; ') : null,
        );

        run(
          `INSERT OR IGNORE INTO recon_daily (employee_id, work_date, stage) VALUES (?, ?, 'draft')`,
          emp.id,
          inst.date,
        );
        if (prev) summary.updated++;
        else summary.created++;
        void res;
      }
    }

    // Monthly OT limit is a warning only. It never blocks a day or changes OT.
    // The check reads the stored month total, so earlier days are included.
    for (const [employeeId, info] of monthlyLimit) {
      const months = [...new Set(dates.map((d) => d.slice(0, 7)))];
      for (const month of months) {
        const total = get<{ m: number }>(
          `SELECT COALESCE(SUM(ot_minutes), 0) AS m FROM attendance_daily
            WHERE employee_id = ? AND work_date LIKE ? AND is_manual = 0`,
          employeeId,
          `${month}-%`,
        )?.m ?? 0;
        if (total > info.limit * 60) {
          const msg = `Monthly OT ${(total / 60).toFixed(2)} h is over the ${info.limit} h limit`;
          run(
            `UPDATE attendance_daily
                SET rule_warning = CASE WHEN rule_warning IS NULL OR rule_warning = '' THEN ? ELSE rule_warning || '; ' || ? END
              WHERE employee_id = ? AND work_date >= ? AND work_date <= ? AND is_manual = 0`,
            msg,
            msg,
            employeeId,
            opts.from,
            opts.to,
          );
        }
      }
    }
  });

  broadcast('attendance.processed', { from: opts.from, to: opts.to, created: summary.created, updated: summary.updated });
  return summary;
}

export function attendanceCodes() {
  return all('SELECT * FROM attendance_codes WHERE is_active = 1 ORDER BY sort_order, code');
}
