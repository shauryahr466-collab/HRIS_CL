import { all, get, run, tx } from '../db';
import { audit } from '../lib/audit';
import { badRequest } from '../lib/http';
import { addDays } from '../lib/dates';
import { employeeScope } from '../lib/scope';
import { broadcast } from '../realtime';
import type { AuthUser } from '../types';
import { assertDateUnlocked } from './monthLock';
import { deriveContext, deriveDay } from './attendanceStatus';

export interface BulkForceInput {
  employeeIds: number[];
  from: string;
  to: string;
  /** Used only when no IN/OUT times are given (for example, mark absent). */
  statusCode: string;
  firstIn?: string | null;
  lastOut?: string | null;
  reason: string;
}

function combine(date: string, time: string | null | undefined): string | null {
  if (!time) return null;
  const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time.trim());
  if (!hm) throw badRequest(`Invalid time value: ${time}`);
  return `${date} ${hm[1].padStart(2, '0')}:${hm[2]}:${hm[3] ?? '00'}`;
}

/**
 * Bulk Force Attendance writes one manual day per selected employee and date.
 * It never touches raw punches, never edits a locked day, and refuses a whole
 * range when any month in it is locked.
 */
export function bulkForceAttendance(input: BulkForceInput, user: AuthUser, ip?: string) {
  if (!input.reason?.trim()) throw badRequest('One reason is mandatory for a bulk force attendance action');
  const fallbackCode = input.statusCode?.trim() || 'A';
  const code = get<{ code: string; is_present: number }>(
    'SELECT code, is_present FROM attendance_codes WHERE code = ? AND is_active = 1',
    fallbackCode,
  );
  if (!code) throw badRequest(`Unknown attendance status code: ${fallbackCode}`);
  if (!input.employeeIds?.length) throw badRequest('Select at least one employee');
  if (!input.from || !input.to || input.from > input.to) throw badRequest('Select a valid date range');

  const scope = employeeScope(user, 'e');
  const employees = all<{ id: number; shift_id: number | null; emp_code: string }>(
    `SELECT e.id, e.shift_id, e.emp_code FROM employees e
      WHERE e.status = 'active' AND e.id IN (${input.employeeIds.map(() => '?').join(',')})
        ${scope.sql}`,
    ...input.employeeIds,
    ...scope.params,
  );
  if (!employees.length) throw badRequest('No active employees match this selection');

  const dates: string[] = [];
  for (let d = input.from; d <= input.to; d = addDays(d, 1)) dates.push(d);
  if (dates.length > 62) throw badRequest('A bulk action can cover at most 62 days');
  for (const date of dates) assertDateUnlocked(date);

  const deriveCtx = deriveContext();

  const result = { requested: employees.length * dates.length, changed: 0, created: 0, updated: 0, skippedLocked: 0 };
  tx(() => {
    for (const emp of employees) {
      for (const date of dates) {
        const prev = get<any>('SELECT * FROM attendance_daily WHERE employee_id = ? AND work_date = ?', emp.id, date);
        if (prev?.is_locked) {
          result.skippedLocked++;
          continue;
        }
        const inAt = input.firstIn ? combine(date, input.firstIn) : null;
        const outAt = input.lastOut ? combine(date, input.lastOut) : null;
        // IN/OUT times decide the status. Without times the chosen code is
        // used, and "A" clears the minutes.
        let statusCode = fallbackCode;
        let worked = prev?.worked_minutes ?? 0;
        let ot = prev?.ot_minutes ?? 0;
        let late = prev?.late_minutes ?? 0;
        let early = prev?.early_minutes ?? 0;
        if (inAt || outAt) {
          const derived = deriveDay(
            { employeeId: emp.id, workDate: date, shiftId: prev?.shift_id ?? emp.shift_id, firstIn: inAt, lastOut: outAt },
            deriveCtx,
          );
          statusCode = derived.statusCode;
          worked = derived.workedMinutes;
          ot = derived.otMinutes;
          late = derived.lateMinutes;
          early = derived.earlyMinutes;
        } else if (statusCode === 'A') {
          worked = 0;
          ot = 0;
          late = 0;
          early = 0;
        }
        const isForce = 1;
        run(
          `INSERT INTO attendance_daily
             (employee_id, work_date, shift_id, status_code, first_in, last_out, worked_minutes, ot_minutes,
              late_minutes, early_minutes, punch_count, is_manual, is_force, remarks, source, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'bulk', datetime('now'))
           ON CONFLICT(employee_id, work_date) DO UPDATE SET
             status_code = excluded.status_code, first_in = excluded.first_in, last_out = excluded.last_out,
             worked_minutes = excluded.worked_minutes, ot_minutes = excluded.ot_minutes,
             late_minutes = excluded.late_minutes, early_minutes = excluded.early_minutes,
             is_manual = 1, is_force = excluded.is_force, remarks = excluded.remarks,
             source = 'bulk', updated_at = datetime('now')`,
          emp.id,
          date,
          prev?.shift_id ?? emp.shift_id,
          statusCode,
          inAt,
          outAt,
          worked,
          ot,
          late,
          early,
          prev?.punch_count ?? 0,
          isForce,
          input.reason.trim(),
        );
        if (prev) result.updated++;
        else result.created++;
        result.changed++;
        if (!prev || prev.status_code !== statusCode) {
          run(
            `INSERT INTO attendance_adjustments (employee_id, work_date, field, old_value, new_value, reason, user_id, username)
             VALUES (?, ?, 'status', ?, ?, ?, ?, ?)`,
            emp.id,
            date,
            prev?.status_code ?? null,
            statusCode,
            input.reason.trim(),
            user.id,
            user.username,
          );
        }
        run(
          `INSERT INTO recon_daily (employee_id, work_date, stage, remarks, updated_at)
           VALUES (?, ?, 'draft', ?, datetime('now'))
           ON CONFLICT(employee_id, work_date) DO UPDATE SET stage = 'draft', remarks = excluded.remarks,
             supervisor_by = NULL, supervisor_at = NULL, hod_by = NULL, hod_at = NULL,
             hr_by = NULL, hr_at = NULL, finalized_by = NULL, finalized_at = NULL, updated_at = datetime('now')`,
          emp.id,
          date,
          input.reason.trim(),
        );
      }
    }
  });

  audit({ user, ip } as any, {
    module: 'reconciliation',
    action: 'bulk_force',
    recordType: 'attendance_daily',
    recordId: `${result.changed} record(s)`,
    remarks: input.reason.trim(),
    after: {
      employeeIds: employees.map((e) => e.id),
      from: input.from,
      to: input.to,
      statusCode: fallbackCode,
      firstIn: input.firstIn ?? null,
      lastOut: input.lastOut ?? null,
      ...result,
    },
  });
  broadcast('attendance.corrected', { bulk: true });
  return { ...result, employees: employees.length, dates: dates.length };
}
