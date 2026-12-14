import { all, get, run } from '../db';
import { settingsMap } from '../db/seed';
import { audit } from '../lib/audit';
import { badRequest, forbidden } from '../lib/http';
import { employeeScope } from '../lib/scope';
import { adToBs, bsMonthRange, formatNepalDateTime } from '../lib/dates';
import { assertDateUnlocked } from './monthLock';
import { correctAttendance } from './recon';
import type { AuthUser } from '../types';

/**
 * Three-way compare for one BS month and one contractor:
 *   machine punches  vs  saved attendance sheet  vs  the bill row that uses it.
 *
 * Every mismatch becomes one row in the exception queue. Nothing is fixed
 * automatically: a person accepts the machine, accepts the sheet, or ignores it.
 */

export const FLAGS: Array<{ code: string; label: string }> = [
  { code: 'sheet_no_punch', label: 'Sheet says present, machine has no punch' },
  { code: 'machine_no_sheet', label: 'Machine has punches, sheet has no entry' },
  { code: 'time_mismatch', label: 'In or out time differs by more than the tolerance' },
  { code: 'single_punch', label: 'Only one punch in the day' },
  { code: 'buddy_punch', label: 'Buddy punch or duplicate punch' },
  { code: 'shift_mismatch', label: 'First punch is more than 2 hours from shift start' },
  { code: 'ot_no_supervisor', label: 'OT past shift end with no supervisor OT entry' },
];

const FLAG_LABEL = new Map(FLAGS.map((f) => [f.code, f.label]));

export interface CrossVerificationFilters {
  contractorId?: number;
  bsYear?: number;
  bsMonth?: number;
  search?: string;
  flag?: string;
  status?: string;
  page?: number;
  pageSize?: number;
}

function clock(value?: string | null): string {
  const text = String(value ?? '');
  if (!text || text.startsWith('0000')) return '';
  // Machine times are full timestamps; sheet times are stored as HH:MM:SS.
  const part = text.length > 10 ? text.slice(10) : text;
  const m = /(\d{1,2}):(\d{2})/.exec(part);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}

function minutesOf(value?: string | null): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(value ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Clock difference, so 23:55 and 00:05 are 10 minutes apart. */
function clockGap(a: number, b: number): number {
  const d = Math.abs(a - b);
  return Math.min(d, 1440 - d);
}

function toleranceMinutes(): number {
  const value = Number(settingsMap().time_tolerance_minutes ?? 15);
  return Number.isFinite(value) && value >= 0 ? value : 15;
}

export interface CrossRow {
  employee_id: number;
  emp_code: string;
  employee_name: string;
  department: string;
  work_date: string;
  bs_date: string;
  shift: string;
  machine_in: string;
  machine_out: string;
  sheet_in: string;
  sheet_out: string;
  machine_ot_minutes: number;
  sheet_ot_minutes: number | null;
  sheet_status: string;
  bill_paid_days: number | null;
  bill_ot_hours: number | null;
  flags: Array<{ code: string; label: string; detail: string }>;
  status: 'new' | 'under_review' | 'resolved' | 'ignored';
  resolved_by_name: string;
  resolved_at: string | null;
  remark: string;
}

/** Every compared employee-day, without paging. Used by the bill conclusion. */
export function collectCrossVerification(filters: CrossVerificationFilters, user?: AuthUser) {
  const contractorId = Number(filters.contractorId);
  const bsYear = Number(filters.bsYear);
  const bsMonth = Number(filters.bsMonth);
  if (!contractorId) throw badRequest('Select a contractor');
  if (!Number.isInteger(bsYear) || !Number.isInteger(bsMonth) || bsMonth < 1 || bsMonth > 12) {
    throw badRequest('Select a BS month');
  }
  const range = bsMonthRange(bsYear, bsMonth);
  const tolerance = toleranceMinutes();
  const scope = employeeScope(user, 'e');
  const scopeSql = scope.sql ?? '';
  const scopeParams = scope.params ?? [];

  const employees = all<any>(
    `SELECT e.id, e.emp_code, e.name, e.department_id, e.shift_id, d.name AS department
       FROM employees e LEFT JOIN departments d ON d.id = e.department_id
      WHERE e.contractor_id = ? ${scopeSql}
      ORDER BY e.emp_code`,
    contractorId, ...scopeParams,
  );
  const employeeById = new Map<number, any>(employees.map((e) => [Number(e.id), e]));
  const ids = employees.map((e) => Number(e.id));

  const attendance = ids.length
    ? all<any>(
        `SELECT a.*, s.name AS shift_name, s.start_time
           FROM attendance_daily a LEFT JOIN shifts s ON s.id = a.shift_id
          WHERE a.work_date >= ? AND a.work_date <= ?
            AND a.employee_id IN (${ids.map(() => '?').join(',')})`,
        range.from, range.to, ...ids,
      )
    : [];
  const machineByKey = new Map<string, any>();
  for (const a of attendance) machineByKey.set(`${a.employee_id}|${a.work_date}`, a);

  const sheetRows = all<any>(
    `SELECT r.* FROM attendance_sheet_rows r
       JOIN attendance_sheets s ON s.id = r.sheet_id
      WHERE s.contractor_id = ? AND s.bs_year = ? AND s.bs_month = ? AND s.is_current = 1`,
    contractorId, bsYear, bsMonth,
  );
  const sheetByKey = new Map<string, any>();
  let unmatchedSheetRows = 0;
  for (const r of sheetRows) {
    if (r.status === 'unmatched' || !r.employee_id) {
      unmatchedSheetRows++;
      continue;
    }
    if (!employeeById.has(Number(r.employee_id))) continue;
    sheetByKey.set(`${r.employee_id}|${r.work_date}`, r);
  }

  const punches = ids.length
    ? all<any>(
        `SELECT employee_id, punch_date, punch_time, device_id, device_user_id
           FROM raw_punches
          WHERE punch_date >= ? AND punch_date <= ?
            AND employee_id IN (${ids.map(() => '?').join(',')})
          ORDER BY punch_time`,
        range.from, range.to, ...ids,
      )
    : [];
  const punchesByKey = new Map<string, any[]>();
  for (const p of punches) {
    const key = `${p.employee_id}|${p.punch_date}`;
    const list = punchesByKey.get(key) ?? [];
    list.push(p);
    punchesByKey.set(key, list);
  }

  const overtime = all<any>(
    `SELECT employee_id, work_date, supervisor_ot_minutes, supervisor_entered
       FROM overtime_recon WHERE work_date >= ? AND work_date <= ?`,
    range.from, range.to,
  );
  const overtimeByKey = new Map<string, any>();
  for (const o of overtime) overtimeByKey.set(`${o.employee_id}|${o.work_date}`, o);

  const bill = get<any>(
    `SELECT id FROM contractor_bills WHERE contractor_id = ? AND bs_year = ? AND bs_month = ? ORDER BY id DESC LIMIT 1`,
    contractorId, bsYear, bsMonth,
  );
  const billWorkers = bill
    ? all<any>('SELECT employee_id, paid_days, ot_hours FROM contractor_bill_workers WHERE bill_id = ?', bill.id)
    : [];
  const billByEmployee = new Map<number, any>(billWorkers.map((w) => [Number(w.employee_id), w]));

  const reviews = all<any>(
    `SELECT * FROM cross_verification_reviews WHERE contractor_id = ? AND work_date >= ? AND work_date <= ?`,
    contractorId, range.from, range.to,
  );
  const reviewByKey = new Map<string, any>();
  for (const r of reviews) reviewByKey.set(`${r.employee_id}|${r.work_date}`, r);

  const keys = new Set<string>();
  for (const key of machineByKey.keys()) keys.add(key);
  for (const key of sheetByKey.keys()) keys.add(key);

  const rows: CrossRow[] = [];
  for (const key of keys) {
    const [employeeIdText, workDate] = key.split('|');
    const employeeId = Number(employeeIdText);
    const employee = employeeById.get(employeeId);
    if (!employee) continue;
    const machine = machineByKey.get(key);
    const sheet = sheetByKey.get(key);
    const review = reviewByKey.get(key);
    const dayPunches = punchesByKey.get(key) ?? [];

    const machineIn = clock(machine?.first_in);
    const machineOut = clock(machine?.last_out);
    const sheetIn = clock(sheet?.in_time);
    const sheetOut = clock(sheet?.out_time);
    const machineOt = Number(machine?.ot_minutes ?? 0);
    const flags: CrossRow['flags'] = [];

    if (sheet && (sheetIn || sheetOut) && !machineIn && !machineOut) {
      flags.push({ code: 'sheet_no_punch', label: FLAG_LABEL.get('sheet_no_punch')!, detail: `Sheet ${sheetIn || '—'}–${sheetOut || '—'}, no machine punch` });
    }
    if ((machineIn || machineOut) && !sheet) {
      flags.push({ code: 'machine_no_sheet', label: FLAG_LABEL.get('machine_no_sheet')!, detail: `Machine ${machineIn || '—'}–${machineOut || '—'}, no sheet row` });
    }
    if (machineIn && sheetIn) {
      const inGap = clockGap(minutesOf(machineIn)!, minutesOf(sheetIn)!);
      const outGap = machineOut && sheetOut ? clockGap(minutesOf(machineOut)!, minutesOf(sheetOut)!) : 0;
      if (inGap > tolerance || outGap > tolerance) {
        flags.push({
          code: 'time_mismatch',
          label: FLAG_LABEL.get('time_mismatch')!,
          detail: `In ${inGap} min, out ${outGap} min apart (tolerance ${tolerance})`,
        });
      }
    }
    if (machine && (!machineIn || !machineOut || Number(machine.punch_count ?? 0) < 2)) {
      flags.push({ code: 'single_punch', label: FLAG_LABEL.get('single_punch')!, detail: `${machine.punch_count ?? 0} punch(es)` });
    }
    if (dayPunches.length >= 2) {
      let close = false;
      for (let i = 1; i < dayPunches.length; i++) {
        const a = new Date(String(dayPunches[i - 1].punch_time).replace(' ', 'T')).getTime();
        const b = new Date(String(dayPunches[i].punch_time).replace(' ', 'T')).getTime();
        if (Math.abs(b - a) < 2 * 60000) close = true;
      }
      const devices = new Set(dayPunches.map((p) => p.device_id));
      let twoDevices = false;
      if (devices.size > 1) {
        for (let i = 0; i < dayPunches.length && !twoDevices; i++) {
          for (let j = i + 1; j < dayPunches.length; j++) {
            if (dayPunches[i].device_id === dayPunches[j].device_id) continue;
            const a = new Date(String(dayPunches[i].punch_time).replace(' ', 'T')).getTime();
            const b = new Date(String(dayPunches[j].punch_time).replace(' ', 'T')).getTime();
            if (Math.abs(b - a) <= 5 * 60000) { twoDevices = true; break; }
          }
        }
      }
      if (close || twoDevices) {
        flags.push({
          code: 'buddy_punch',
          label: FLAG_LABEL.get('buddy_punch')!,
          detail: close ? 'Two punches less than 2 minutes apart' : 'Same code on two devices within 5 minutes',
        });
      }
    }
    if (machineIn) {
      const start = minutesOf(machine?.start_time) ?? minutesOf(get<{ start_time: string }>('SELECT start_time FROM shifts WHERE id = ?', employee.shift_id)?.start_time);
      if (start !== null) {
        const gap = clockGap(minutesOf(machineIn)!, start);
        if (gap > 120) {
          flags.push({ code: 'shift_mismatch', label: FLAG_LABEL.get('shift_mismatch')!, detail: `${Math.round(gap / 60)} h from shift start` });
        }
      }
    }
    if (machineOt > 0) {
      const ot = overtimeByKey.get(key);
      const entered = Number(ot?.supervisor_entered ?? 0) === 1;
      if (!entered) {
        flags.push({ code: 'ot_no_supervisor', label: FLAG_LABEL.get('ot_no_supervisor')!, detail: `${machineOt} min OT, no supervisor entry` });
      }
    }

    const billRow = billByEmployee.get(employeeId);
    rows.push({
      employee_id: employeeId,
      emp_code: employee.emp_code,
      employee_name: employee.name,
      department: employee.department ?? '',
      work_date: workDate,
      bs_date: adToBs(workDate),
      shift: machine?.shift_name ?? '',
      machine_in: machineIn,
      machine_out: machineOut,
      sheet_in: sheetIn,
      sheet_out: sheetOut,
      machine_ot_minutes: machineOt,
      sheet_ot_minutes: sheet?.ot_minutes ?? null,
      sheet_status: sheet?.status ?? '',
      bill_paid_days: billRow ? Number(billRow.paid_days) : null,
      bill_ot_hours: billRow ? Number(billRow.ot_hours) : null,
      flags,
      status: (review?.status ?? 'new') as CrossRow['status'],
      resolved_by_name: review?.resolved_by_name ?? '',
      resolved_at: review?.resolved_at ?? null,
      remark: review?.remark ?? '',
    });
  }

  rows.sort((a, b) => (a.work_date === b.work_date ? a.emp_code.localeCompare(b.emp_code) : b.work_date.localeCompare(a.work_date)));

  const flaggedRows = rows.filter((r) => r.flags.length > 0);
  const summary = {
    daysChecked: rows.length,
    agreed: rows.length - flaggedRows.length,
    flagged: flaggedRows.length,
    open: flaggedRows.filter((r) => r.status === 'new' || r.status === 'under_review').length,
    resolved: flaggedRows.filter((r) => r.status === 'resolved').length,
    ignored: flaggedRows.filter((r) => r.status === 'ignored').length,
    unmatchedSheetRows,
    employeesNoPunches: employees.filter((e) => !attendance.some((a) => Number(a.employee_id) === Number(e.id) && (a.first_in || a.last_out))).length,
    toleranceMinutes: tolerance,
  };

  const search = String(filters.search ?? '').trim().toLowerCase();
  const flag = String(filters.flag ?? '').trim();
  const status = String(filters.status ?? '').trim();
  // The queue holds the open work. A resolved or ignored row leaves it and
  // comes back only when the status filter asks for it.
  let queue = status
    ? flaggedRows.filter((r) => r.status === status)
    : flaggedRows.filter((r) => r.status === 'new' || r.status === 'under_review');
  if (search) queue = queue.filter((r) => r.emp_code.toLowerCase().includes(search) || r.employee_name.toLowerCase().includes(search));
  if (flag) queue = queue.filter((r) => r.flags.some((f) => f.code === flag));

  return {
    from: range.from,
    to: range.to,
    bsYear,
    bsMonth,
    contractorId,
    summary,
    flags: FLAGS,
    rows: queue,
    allRows: rows,
  };
}

export function crossVerificationData(filters: CrossVerificationFilters, user?: AuthUser) {
  const collected = collectCrossVerification(filters, user);
  const pageSize = Math.max(1, Math.min(500, Number(filters.pageSize) || 50));
  const page = Math.max(1, Number(filters.page) || 1);
  return {
    ...collected,
    rows: collected.rows.slice((page - 1) * pageSize, page * pageSize),
    total: collected.rows.length,
    page,
    pageSize,
  };
}

export function crossVerificationExport(filters: CrossVerificationFilters, user?: AuthUser) {
  return crossVerificationData({ ...filters, page: 1, pageSize: 500 }, user);
}

export type ResolveAction = 'machine' | 'sheet' | 'ignore' | 'review';

export function resolveCrossVerification(
  input: { employeeId: number; workDate: string; action: ResolveAction; remark?: string },
  user: AuthUser,
  ip?: string,
) {
  const employeeId = Number(input.employeeId);
  const workDate = String(input.workDate ?? '');
  const action = input.action;
  if (!Number.isInteger(employeeId) || employeeId <= 0) throw badRequest('Select a valid employee');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) throw badRequest('A valid work date is required');
  if (!['machine', 'sheet', 'ignore', 'review'].includes(action)) throw badRequest('Unknown action');
  const remark = String(input.remark ?? '').trim().slice(0, 400);
  if (action !== 'review' && !remark) throw badRequest('A reason is required');

  const scope = employeeScope(user, 'e');
  const scopeParams: any[] = [employeeId];
  let scopeSql = 'SELECT e.id, e.contractor_id, e.department_id, e.work_location FROM employees e WHERE e.id = ?';
  if (scope.sql) {
    scopeSql += ' AND ' + scope.sql.replace(/^\s*AND\s*/, '');
    scopeParams.push(...scope.params);
  }
  const employee = get<any>(scopeSql, ...scopeParams);
  if (!employee) throw forbidden('You do not have scope for this worker');

  const before = get<any>('SELECT * FROM cross_verification_reviews WHERE employee_id = ? AND work_date = ?', employeeId, workDate);
  let correction: any = null;

  if (action === 'machine') {
    assertDateUnlocked(workDate);
    const punches = all<any>(
      'SELECT punch_time FROM raw_punches WHERE employee_id = ? AND punch_date = ? ORDER BY punch_time',
      employeeId, workDate,
    );
    if (!punches.length) throw badRequest('There is no machine punch to accept for this day');
    const attendance = get<any>('SELECT * FROM attendance_daily WHERE employee_id = ? AND work_date = ?', employeeId, workDate);
    const first = clock(punches[0].punch_time);
    const last = clock(punches[punches.length - 1].punch_time);
    correction = correctAttendance(
      {
        employeeId,
        workDate,
        patch: {
          firstIn: first,
          lastOut: last,
          otMinutes: Number(attendance?.bio_ot_minutes ?? attendance?.ot_minutes ?? 0),
        },
        reason: remark,
      },
      user,
      ip,
    );
  } else if (action === 'sheet') {
    assertDateUnlocked(workDate);
    const sheetRow = get<any>(
      `SELECT r.* FROM attendance_sheet_rows r
         JOIN attendance_sheets s ON s.id = r.sheet_id
        WHERE s.contractor_id = ? AND s.is_current = 1 AND r.employee_id = ? AND r.work_date = ?
        ORDER BY s.id DESC LIMIT 1`,
      employee.contractor_id, employeeId, workDate,
    );
    if (!sheetRow) throw badRequest('There is no sheet row to accept for this day');
    if (!sheetRow.in_time && !sheetRow.out_time) throw badRequest('The sheet row has no in or out time');
    correction = correctAttendance(
      {
        employeeId,
        workDate,
        patch: {
          firstIn: sheetRow.in_time ? String(sheetRow.in_time).slice(0, 5) : null,
          lastOut: sheetRow.out_time ? String(sheetRow.out_time).slice(0, 5) : null,
          ...(sheetRow.ot_minutes === null || sheetRow.ot_minutes === undefined ? {} : { otMinutes: Number(sheetRow.ot_minutes) }),
        },
        reason: remark,
      },
      user,
      ip,
    );
  }

  const status = action === 'ignore' ? 'ignored' : action === 'review' ? 'under_review' : 'resolved';
  run(
    `INSERT INTO cross_verification_reviews
       (contractor_id, employee_id, work_date, status, resolution, remark, resolved_by, resolved_by_name, resolved_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(employee_id, work_date) DO UPDATE SET
       status = excluded.status,
       resolution = excluded.resolution,
       remark = excluded.remark,
       resolved_by = excluded.resolved_by,
       resolved_by_name = excluded.resolved_by_name,
       resolved_at = excluded.resolved_at,
       updated_at = datetime('now')`,
    employee.contractor_id, employeeId, workDate, status,
    action === 'review' ? null : action,
    remark || null,
    action === 'review' ? null : user.id,
    action === 'review' ? null : user.username,
    action === 'review' ? null : new Date().toISOString(),
  );

  audit({ user, ip } as any, {
    module: 'cross_verification',
    action: `resolve_${action}`,
    recordType: 'cross_verification',
    recordId: `${employeeId}:${workDate}`,
    before: before ? { status: before.status, resolution: before.resolution, remark: before.remark } : null,
    after: { status, resolution: action, remark, correction: correction ? { first_in: correction.first_in, last_out: correction.last_out } : null },
    remarks: remark,
  });

  return { ok: true, status, action };
}

export function crossVerificationReviewLabel(status: string): string {
  return status === 'resolved' ? 'Resolved' : status === 'ignored' ? 'Ignored' : status === 'under_review' ? 'Under review' : 'New';
}

export function crossVerificationStamp(value?: string | null): string {
  return value ? formatNepalDateTime(value) : '';
}
