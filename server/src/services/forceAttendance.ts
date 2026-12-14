import { get, run } from '../db';
import { badRequest } from '../lib/http';
import { isDateString } from '../lib/dates';
import { deriveDay } from './attendanceStatus';
import { assertDateUnlocked } from './monthLock';

/**
 * Create a force attendance request.
 *
 * The status is not chosen by the user: it follows the IN/OUT times through the
 * same rules as the attendance engine, so a request with one time stores MD or
 * MI and a request with no time stores A.
 */
export interface ForceRequestInput {
  employeeId: number;
  workDate: string;
  inTime: string | null;
  outTime: string | null;
  reason: string;
  requestedBy: number;
}

export interface ForceRequestResult {
  id: number;
  statusCode: string;
}

export function requestForceAttendance(input: ForceRequestInput): ForceRequestResult {
  const { employeeId, workDate, inTime, outTime, reason } = input;
  const employee = employeeId
    ? get<{ shift_id: number | null }>('SELECT shift_id FROM employees WHERE id = ?', employeeId)
    : undefined;
  if (!employee) throw badRequest('Select a valid employee');
  if (!isDateString(workDate)) throw badRequest('A valid date is required');
  assertDateUnlocked(workDate);
  if (!reason) throw badRequest('A reason is mandatory for a force attendance request');

  const derived = deriveDay({ employeeId, workDate, shiftId: employee.shift_id ?? null, firstIn: inTime, lastOut: outTime });
  const existing = get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM force_attendance WHERE employee_id = ? AND work_date = ? AND status <> 'rejected'`,
    employeeId,
    workDate,
  )?.c ?? 0;
  if (existing) throw badRequest('A force attendance request already exists for this employee and date');

  const result = run(
    `INSERT INTO force_attendance (employee_id, work_date, in_time, out_time, status_code, reason, status, requested_by)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    employeeId, workDate, inTime, outTime, derived.statusCode, reason, input.requestedBy,
  );
  return { id: Number(result.lastInsertRowid), statusCode: derived.statusCode };
}
