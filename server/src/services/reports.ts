import { all } from '../db';
import { adToBs, bsMonthRange, formatBsDate, formatNepalDateTime, hoursLabel, monthRange, nepalDateISO, todayISO } from '../lib/dates';
import { employeeScope } from '../lib/scope';
import type { AuthUser } from '../types';
import type { ExportColumn } from './export';

export interface ReportContext {
  from?: string;
  to?: string;
  date?: string;
  year?: number;
  month?: number;
  /** Bikram Sambat month selection; takes precedence over year/month. */
  bsYear?: number;
  bsMonth?: number;
  departmentId?: number;
  branchId?: number;
  employeeId?: number;
  departmentIds?: number[];
  branchIds?: number[];
  employeeIds?: number[];
  status?: string;
  user?: AuthUser;
  limit?: number;
}

export interface ReportDefinition {
  id: string;
  name: string;
  group: string;
  description: string;
  needsMonth?: boolean;
  run: (ctx: ReportContext) => { columns: ExportColumn[]; rows: Array<Record<string, any>>; totals?: Record<string, any>; subtitle?: string };
}

function dateRange(ctx: ReportContext): { from: string; to: string } {
  if (ctx.bsYear && ctx.bsMonth) {
    const r = bsMonthRange(ctx.bsYear, ctx.bsMonth);
    return { from: r.from, to: r.to };
  }
  if (ctx.date) return { from: ctx.date, to: ctx.date };
  if (ctx.year && ctx.month) {
    const r = monthRange(ctx.year, ctx.month);
    return { from: r.from, to: r.to };
  }
  return { from: ctx.from || todayISO(), to: ctx.to || ctx.from || todayISO() };
}

function attWhere(ctx: ReportContext, alias = 'a', empAlias = 'e'): { sql: string; params: Array<string | number> } {
  const { from, to } = dateRange(ctx);
  const where = [`${alias}.work_date >= ?`, `${alias}.work_date <= ?`];
  const params: Array<string | number> = [from, to];
  const deptIds = ctx.departmentIds && ctx.departmentIds.length ? ctx.departmentIds : (ctx.departmentId ? [ctx.departmentId] : []);
  if (deptIds.length) {
    where.push(`${empAlias}.department_id IN (${deptIds.map(() => '?').join(',')})`);
    params.push(...deptIds);
  }
  const branchIds = ctx.branchIds && ctx.branchIds.length ? ctx.branchIds : (ctx.branchId ? [ctx.branchId] : []);
  if (branchIds.length) {
    where.push(`${empAlias}.branch_id IN (${branchIds.map(() => '?').join(',')})`);
    params.push(...branchIds);
  }
  const empIds = ctx.employeeIds && ctx.employeeIds.length ? ctx.employeeIds : (ctx.employeeId ? [ctx.employeeId] : []);
  if (empIds.length) {
    where.push(`${alias}.employee_id IN (${empIds.map(() => '?').join(',')})`);
    params.push(...empIds);
  }
  if (ctx.status) {
    where.push(`${alias}.status_code = ?`);
    params.push(ctx.status);
  }
  const scope = employeeScope(ctx.user, empAlias);
  if (scope.sql) {
    where.push(scope.sql.replace(/^\s*AND\s*/, ''));
    params.push(...scope.params);
  }
  return { sql: where.join(' AND '), params };
}

const hhmm = (v: string | null) => (v ? v.slice(11, 16) : '');
const otHours = (m: number) => hoursLabel(m || 0);

const detailColumns: ExportColumn[] = [
  { key: 'empCode', header: 'Employee Code' },
  { key: 'employeeName', header: 'Employee Name', width: 24 },
  { key: 'branch', header: 'Branch' },
  { key: 'department', header: 'Department' },
  { key: 'designation', header: 'Designation' },
  { key: 'shift', header: 'Shift' },
  { key: 'workDate', header: 'Date' },
  { key: 'bsDate', header: 'BS Date' },
  { key: 'firstIn', header: 'First IN' },
  { key: 'lastOut', header: 'Last OUT' },
  { key: 'worked', header: 'Worked' },
  { key: 'late', header: 'Late (min)' },
  { key: 'early', header: 'Early (min)' },
  { key: 'bioOt', header: 'Bio OT' },
  { key: 'ot', header: 'Final OT' },
  { key: 'status', header: 'Status' },
  { key: 'stage', header: 'Approval' },
  { key: 'remarks', header: 'Remarks', width: 26 },
];

function detailRows(ctx: ReportContext, extraWhere = '', extraParams: Array<string | number> = [], includeStage = true) {
  const w = attWhere(ctx);
  const where = [w.sql, extraWhere].filter(Boolean).join(' AND ');
  const rows = all<any>(
    `SELECT a.work_date, a.first_in, a.last_out, a.worked_minutes, a.ot_minutes,
            COALESCE(otr.final_ot_minutes, a.ot_minutes) AS final_ot_minutes,
            a.late_minutes, a.early_minutes,
            a.status_code, a.remarks, COALESCE(r.stage,'draft') AS stage,
            e.emp_code, e.name, e.designation, d.name AS department, b.name AS branch, s.name AS shift,
            c.name AS status_name
       FROM attendance_daily a
       JOIN employees e ON e.id = a.employee_id
       JOIN attendance_codes c ON c.code = a.status_code
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN branches b ON b.id = e.branch_id
       LEFT JOIN shifts s ON s.id = a.shift_id
       LEFT JOIN recon_daily r ON r.employee_id = a.employee_id AND r.work_date = a.work_date
       LEFT JOIN overtime_recon otr ON otr.employee_id = a.employee_id AND otr.work_date = a.work_date AND otr.status = 'approved'
      WHERE ${where}
      ORDER BY a.work_date DESC, e.emp_code
      LIMIT ?`,
    ...w.params,
    ...extraParams,
    Math.min(20000, ctx.limit ?? 5000),
  );
  return rows.map((r) => ({
    empCode: r.emp_code,
    employeeName: r.name,
    branch: r.branch ?? '',
    department: r.department ?? '',
    designation: r.designation ?? '',
    shift: r.shift ?? '',
    workDate: r.work_date,
    bsDate: adToBs(r.work_date),
    firstIn: hhmm(r.first_in),
    lastOut: hhmm(r.last_out),
    worked: hoursLabel(r.worked_minutes),
    late: r.late_minutes || 0,
    early: r.early_minutes || 0,
    bioOt: otHours(r.ot_minutes),
    ot: otHours(r.final_ot_minutes),
    status: r.status_code,
    statusName: r.status_name,
    stage: includeStage ? r.stage : '',
    remarks: r.remarks ?? '',
  }));
}

function sumBy(rows: Array<Record<string, any>>, key: string) {
  return rows.reduce((acc, r) => acc + Number(r[key] ?? 0), 0);
}

export const REPORTS: ReportDefinition[] = [
  {
    id: 'daily_summary',
    name: 'Daily Attendance Summary',
    group: 'Daily',
    description: 'Day-wise counts of present, absent, off, leave, late, early and overtime.',
    run(ctx) {
      const w = attWhere(ctx);
      const rows = all<any>(
        `SELECT a.work_date AS date,
                COUNT(*) AS marked,
                SUM(CASE WHEN c.is_present = 1 THEN 1 ELSE 0 END) AS present,
                SUM(CASE WHEN a.status_code = 'A' THEN 1 ELSE 0 END) AS absent,
                SUM(CASE WHEN a.status_code = 'WO' THEN 1 ELSE 0 END) AS weekly_off,
                SUM(CASE WHEN a.status_code = 'PH' THEN 1 ELSE 0 END) AS holiday,
                SUM(CASE WHEN a.status_code = 'PL' THEN 1 ELSE 0 END) AS paid_leave,
                SUM(CASE WHEN a.status_code = 'UL' THEN 1 ELSE 0 END) AS unpaid_leave,
                SUM(CASE WHEN a.status_code = 'MP' THEN 1 ELSE 0 END) AS missing,
                SUM(CASE WHEN a.late_minutes > 0 THEN 1 ELSE 0 END) AS late,
                SUM(CASE WHEN a.early_minutes > 0 THEN 1 ELSE 0 END) AS early,
                COALESCE(SUM(a.ot_minutes),0) AS bio_ot_minutes,
                COALESCE(SUM(COALESCE(otr.final_ot_minutes, a.ot_minutes)),0) AS ot_minutes
           FROM attendance_daily a
           JOIN employees e ON e.id = a.employee_id
           JOIN attendance_codes c ON c.code = a.status_code
           LEFT JOIN overtime_recon otr ON otr.employee_id = a.employee_id AND otr.work_date = a.work_date AND otr.status = 'approved'
          WHERE ${w.sql}
          GROUP BY a.work_date ORDER BY a.work_date`,
        ...w.params,
      );
      const out = rows.map((r) => ({
        date: r.date,
        bsDate: adToBs(r.date),
        marked: r.marked,
        present: r.present,
        absent: r.absent,
        weeklyOff: r.weekly_off,
        holiday: r.holiday,
        paidLeave: r.paid_leave,
        unpaidLeave: r.unpaid_leave,
        missing: r.missing,
        late: r.late,
        early: r.early,
        bioOt: hoursLabel(r.bio_ot_minutes),
        ot: hoursLabel(r.ot_minutes),
      }));
      return {
        columns: [
          { key: 'date', header: 'Date' },
          { key: 'bsDate', header: 'BS Date' },
          { key: 'marked', header: 'Marked' },
          { key: 'present', header: 'Present' },
          { key: 'absent', header: 'Absent' },
          { key: 'weeklyOff', header: 'Weekly Off' },
          { key: 'holiday', header: 'Holiday' },
          { key: 'paidLeave', header: 'Paid Leave' },
          { key: 'unpaidLeave', header: 'Unpaid Leave' },
          { key: 'missing', header: 'Missing Punch' },
          { key: 'late', header: 'Late-In' },
          { key: 'early', header: 'Early-Out' },
          { key: 'bioOt', header: 'Bio OT' },
          { key: 'ot', header: 'Final OT' },
        ],
        rows: out,
        totals: {
          marked: out.reduce((a, b) => a + b.marked, 0),
          present: out.reduce((a, b) => a + b.present, 0),
          absent: out.reduce((a, b) => a + b.absent, 0),
          late: out.reduce((a, b) => a + b.late, 0),
          early: out.reduce((a, b) => a + b.early, 0),
        },
      };
    },
  },
  {
    id: 'daily_detail',
    name: 'Daily Employee Attendance Detail',
    group: 'Daily',
    description: 'Employee-level attendance detail for the selected date or period.',
    run(ctx) {
      const rows = detailRows(ctx);
      return { columns: detailColumns, rows, totals: { empCode: `${rows.length} record(s)` } };
    },
  },
  {
    id: 'leaves',
    name: 'Leave Requests & Approvals',
    group: 'Workflow',
    description: 'Leave requests with request date, requester, approver and approval date.',
    run(ctx) {
      const { from, to } = dateRange(ctx);
      const rows = all<any>(
        `SELECT l.id, l.from_date, l.to_date, l.days, l.status, l.reason, l.created_at, l.approved_at,
                e.emp_code, e.name, e.designation, d.name AS department, lt.name AS leave_type,
                ru.full_name AS requested_by, au.full_name AS approved_by
           FROM leaves l
           JOIN employees e ON e.id = l.employee_id
           LEFT JOIN departments d ON d.id = e.department_id
           LEFT JOIN leave_types lt ON lt.id = l.leave_type_id
           LEFT JOIN users ru ON ru.id = l.applied_by
           LEFT JOIN users au ON au.id = l.approved_by
          WHERE l.from_date <= ? AND l.to_date >= ?
          ORDER BY l.created_at DESC`,
        to,
        from,
      );
      return {
        columns: [
          { key: 'empCode', header: 'Employee Code' },
          { key: 'employeeName', header: 'Employee Name', width: 24 },
          { key: 'designation', header: 'Designation' },
          { key: 'department', header: 'Department' },
          { key: 'leaveType', header: 'Leave Type' },
          { key: 'fromDate', header: 'From (AD)' },
          { key: 'fromBs', header: 'From (BS)' },
          { key: 'toDate', header: 'To (AD)' },
          { key: 'toBs', header: 'To (BS)' },
          { key: 'days', header: 'Days', align: 'right' },
          { key: 'requestDate', header: 'Request Date' },
          { key: 'requestDateBs', header: 'Request Date (BS)' },
          { key: 'requestedBy', header: 'Requested By' },
          { key: 'status', header: 'Status' },
          { key: 'approvedBy', header: 'Approved By' },
          { key: 'approvedAt', header: 'Approved On' },
          { key: 'reason', header: 'Reason', width: 28 },
        ],
        rows: rows.map((r) => ({
          empCode: r.emp_code,
          employeeName: r.name,
          designation: r.designation ?? '',
          department: r.department ?? '',
          leaveType: r.leave_type ?? '',
          fromDate: r.from_date,
          fromBs: adToBs(r.from_date),
          toDate: r.to_date,
          toBs: adToBs(r.to_date),
          days: r.days,
          requestDate: formatNepalDateTime(r.created_at),
          requestDateBs: adToBs(nepalDateISO(r.created_at)),
          requestedBy: r.requested_by ?? '',
          status: r.status,
          approvedBy: r.approved_by ?? '',
          approvedAt: formatNepalDateTime(r.approved_at),
          reason: r.reason ?? '',
        })),
        totals: { empCode: `${rows.length} request(s)` },
        subtitle: `Period ${formatBsDate(from)} to ${formatBsDate(to)} (Bikram Sambat)`,
      };
    },
  },
  {
    id: 'department_attendance',
    name: 'Department-wise Attendance',
    group: 'Daily',
    description: 'Attendance totals grouped by department.',
    run(ctx) {
      const w = attWhere(ctx);
      const rows = all<any>(
        `SELECT COALESCE(d.name,'(Unassigned)') AS department,
                COUNT(DISTINCT e.id) AS employees, COUNT(*) AS marked,
                SUM(CASE WHEN c.is_present = 1 THEN 1 ELSE 0 END) AS present,
                SUM(CASE WHEN a.status_code='A' THEN 1 ELSE 0 END) AS absent,
                SUM(CASE WHEN a.status_code='WO' THEN 1 ELSE 0 END) AS weekly_off,
                SUM(CASE WHEN a.status_code='PH' THEN 1 ELSE 0 END) AS holiday,
                SUM(CASE WHEN a.late_minutes>0 THEN 1 ELSE 0 END) AS late,
                SUM(CASE WHEN a.early_minutes>0 THEN 1 ELSE 0 END) AS early,
                COALESCE(SUM(a.ot_minutes),0) AS bio_ot_minutes,
                COALESCE(SUM(COALESCE(otr.final_ot_minutes, a.ot_minutes)),0) AS ot_minutes
           FROM attendance_daily a
           JOIN employees e ON e.id=a.employee_id
           JOIN attendance_codes c ON c.code=a.status_code
           LEFT JOIN departments d ON d.id=e.department_id
           LEFT JOIN overtime_recon otr ON otr.employee_id=a.employee_id AND otr.work_date=a.work_date AND otr.status='approved'
          WHERE ${w.sql}
          GROUP BY d.id ORDER BY department`,
        ...w.params,
      );
      return {
        columns: [
          { key: 'department', header: 'Department' },
          { key: 'employees', header: 'Employees' },
          { key: 'marked', header: 'Marked Days' },
          { key: 'present', header: 'Present' },
          { key: 'absent', header: 'Absent' },
          { key: 'weeklyOff', header: 'Weekly Off' },
          { key: 'holiday', header: 'Holiday' },
          { key: 'late', header: 'Late-In' },
          { key: 'early', header: 'Early-Out' },
          { key: 'bioOt', header: 'Bio OT' },
          { key: 'ot', header: 'Final OT' },
        ],
        rows: rows.map((r) => ({
          department: r.department,
          employees: r.employees,
          marked: r.marked,
          present: r.present,
          absent: r.absent,
          weeklyOff: r.weekly_off,
          holiday: r.holiday,
          late: r.late,
          early: r.early,
          bioOt: hoursLabel(r.bio_ot_minutes),
          ot: hoursLabel(r.ot_minutes),
        })),
      };
    },
  },
  {
    id: 'branch_attendance',
    name: 'Branch-wise Attendance',
    group: 'Daily',
    description: 'Attendance totals grouped by branch/location.',
    run(ctx) {
      const w = attWhere(ctx);
      const rows = all<any>(
        `SELECT COALESCE(b.name,'(Unassigned)') AS branch, COUNT(DISTINCT e.id) AS employees, COUNT(*) AS marked,
                SUM(CASE WHEN c.is_present=1 THEN 1 ELSE 0 END) AS present,
                SUM(CASE WHEN a.status_code='A' THEN 1 ELSE 0 END) AS absent,
                COALESCE(SUM(a.ot_minutes),0) AS bio_ot_minutes,
                COALESCE(SUM(COALESCE(otr.final_ot_minutes, a.ot_minutes)),0) AS ot_minutes
           FROM attendance_daily a JOIN employees e ON e.id=a.employee_id
           JOIN attendance_codes c ON c.code=a.status_code
           LEFT JOIN branches b ON b.id=e.branch_id
           LEFT JOIN overtime_recon otr ON otr.employee_id=a.employee_id AND otr.work_date=a.work_date AND otr.status='approved'
          WHERE ${w.sql} GROUP BY b.id ORDER BY branch`,
        ...w.params,
      );
      return {
        columns: [
          { key: 'branch', header: 'Branch' },
          { key: 'employees', header: 'Employees' },
          { key: 'marked', header: 'Marked Days' },
          { key: 'present', header: 'Present' },
          { key: 'absent', header: 'Absent' },
          { key: 'bioOt', header: 'Bio OT' },
          { key: 'ot', header: 'Final OT' },
        ],
        rows: rows.map((r) => ({
          branch: r.branch,
          employees: r.employees,
          marked: r.marked,
          present: r.present,
          absent: r.absent,
          bioOt: hoursLabel(r.bio_ot_minutes),
          ot: hoursLabel(r.ot_minutes),
        })),
      };
    },
  },
  {
    id: 'late_in',
    name: 'Late-In Analysis',
    group: 'Exceptions',
    description: 'Employees who arrived after the shift grace period.',
    run(ctx) {
      const rows = detailRows(ctx, 'a.late_minutes > 0');
      return { columns: detailColumns, rows, totals: { empCode: `${rows.length} late record(s)` } };
    },
  },
  {
    id: 'early_out',
    name: 'Early-Out Analysis',
    group: 'Exceptions',
    description: 'Employees who left before the end of shift.',
    run(ctx) {
      const rows = detailRows(ctx, 'a.early_minutes > 0');
      return { columns: detailColumns, rows };
    },
  },
  {
    id: 'missing_punch',
    name: 'Missing Punch Report',
    group: 'Exceptions',
    description: 'Days with only one biometric punch recorded.',
    run(ctx) {
      const rows = detailRows(ctx, `a.status_code = 'MP'`);
      return { columns: detailColumns, rows };
    },
  },
  {
    id: 'absent',
    name: 'Absent Employee Report',
    group: 'Exceptions',
    description: 'Absent employees without leave or force attendance.',
    run(ctx) {
      const rows = detailRows(ctx, `a.status_code = 'A'`);
      return { columns: detailColumns, rows };
    },
  },
  {
    id: 'force_attendance',
    name: 'Force Attendance Report',
    group: 'Exceptions',
    description: 'Attendance granted through force attendance requests.',
    run(ctx) {
      const { from, to } = dateRange(ctx);
      const rows = all<any>(
        `SELECT f.work_date, e.emp_code, e.name, e.designation, d.name AS department, f.in_time, f.out_time, f.status, f.reason,
                f.requested_at, f.decided_at, ru.full_name AS requested_by, du.full_name AS decided_by
           FROM force_attendance f
           JOIN employees e ON e.id=f.employee_id
           LEFT JOIN departments d ON d.id=e.department_id
           LEFT JOIN users ru ON ru.id=f.requested_by
           LEFT JOIN users du ON du.id=f.decided_by
          WHERE f.work_date >= ? AND f.work_date <= ?
          ORDER BY f.work_date DESC, e.emp_code`,
        from,
        to,
      );
      return {
        columns: [
          { key: 'workDate', header: 'Date (AD)' },
          { key: 'workDateBs', header: 'Date (BS)' },
          { key: 'empCode', header: 'Employee Code' },
          { key: 'employeeName', header: 'Employee Name' },
          { key: 'designation', header: 'Designation' },
          { key: 'department', header: 'Department' },
          { key: 'inTime', header: 'IN' },
          { key: 'outTime', header: 'OUT' },
          { key: 'status', header: 'Status' },
          { key: 'reason', header: 'Reason', width: 28 },
          { key: 'requestedBy', header: 'Requested By' },
          { key: 'requestedAt', header: 'Requested On' },
          { key: 'decidedBy', header: 'Decided By' },
          { key: 'decidedAt', header: 'Decided On' },
        ],
        rows: rows.map((r) => ({
          workDate: r.work_date,
          workDateBs: adToBs(r.work_date),
          empCode: r.emp_code,
          employeeName: r.name,
          designation: r.designation ?? '',
          department: r.department ?? '',
          inTime: r.in_time ?? '',
          outTime: r.out_time ?? '',
          status: r.status,
          reason: r.reason,
          requestedBy: r.requested_by ?? '',
          requestedAt: formatNepalDateTime(r.requested_at),
          decidedBy: r.decided_by ?? '',
          decidedAt: formatNepalDateTime(r.decided_at),
        })),
      };
    },
  },
  {
    id: 'supervisor_pending',
    name: 'Supervisor Pending Approval',
    group: 'Workflow',
    description: 'Draft days awaiting supervisor review.',
    run(ctx) {
      const rows = detailRows(ctx, `COALESCE(r.stage,'draft') = 'draft'`);
      return { columns: detailColumns, rows };
    },
  },
  {
    id: 'hod_pending',
    name: 'HOD Pending Approval',
    group: 'Workflow',
    description: 'Days approved by supervisor and awaiting HOD.',
    run(ctx) {
      const rows = detailRows(ctx, `r.stage = 'supervisor'`);
      return { columns: detailColumns, rows };
    },
  },
  {
    id: 'employee_monthly',
    name: 'Employee-wise Monthly Attendance',
    group: 'Monthly',
    description: 'Monthly attendance totals for every employee.',
    needsMonth: true,
    run(ctx) {
      const { from, to } = dateRange(ctx);
      const w = attWhere(ctx);
      const rows = all<any>(
        `SELECT e.emp_code, e.name, e.designation, d.name AS department, s.name AS shift,
                SUM(CASE WHEN c.is_present=1 THEN 1 ELSE 0 END) AS present,
                SUM(CASE WHEN a.status_code='A' THEN 1 ELSE 0 END) AS absent,
                SUM(CASE WHEN a.status_code='WO' THEN 1 ELSE 0 END) AS weekly_off,
                SUM(CASE WHEN a.status_code='PH' THEN 1 ELSE 0 END) AS holiday,
                SUM(CASE WHEN a.status_code='PL' THEN 1 ELSE 0 END) AS paid_leave,
                SUM(CASE WHEN a.status_code='UL' THEN 1 ELSE 0 END) AS unpaid_leave,
                SUM(CASE WHEN a.status_code='MP' THEN 1 ELSE 0 END) AS missing,
                SUM(CASE WHEN a.late_minutes>0 THEN 1 ELSE 0 END) AS late,
                SUM(CASE WHEN a.early_minutes>0 THEN 1 ELSE 0 END) AS early,
                COALESCE(SUM(COALESCE(otr.final_ot_minutes, a.ot_minutes)),0) AS ot_minutes,
                COALESCE(SUM(c.paid_factor),0) AS paid_days
           FROM attendance_daily a
           JOIN employees e ON e.id=a.employee_id
           JOIN attendance_codes c ON c.code=a.status_code
           LEFT JOIN departments d ON d.id=e.department_id
           LEFT JOIN shifts s ON s.id=e.shift_id
           LEFT JOIN overtime_recon otr ON otr.employee_id=a.employee_id AND otr.work_date=a.work_date AND otr.status='approved'
          WHERE ${w.sql}
          GROUP BY e.id ORDER BY d.name, e.emp_code`,
        ...w.params,
      );
      void from;
      void to;
      return {
        columns: [
          { key: 'empCode', header: 'Employee Code' },
          { key: 'employeeName', header: 'Employee Name' },
          { key: 'designation', header: 'Designation' },
          { key: 'department', header: 'Department' },
          { key: 'shift', header: 'Shift' },
          { key: 'present', header: 'Present' },
          { key: 'absent', header: 'Absent' },
          { key: 'weeklyOff', header: 'Weekly Off' },
          { key: 'holiday', header: 'Holiday' },
          { key: 'paidLeave', header: 'Paid Leave' },
          { key: 'unpaidLeave', header: 'Unpaid Leave' },
          { key: 'missing', header: 'Missing Punch' },
          { key: 'late', header: 'Late-In' },
          { key: 'early', header: 'Early-Out' },
          { key: 'ot', header: 'Final OT Hours' },
          { key: 'paidDays', header: 'Paid Days' },
        ],
        rows: rows.map((r) => ({
          empCode: r.emp_code,
          employeeName: r.name,
          designation: r.designation ?? '',
          department: r.department ?? '',
          shift: r.shift ?? '',
          present: r.present,
          absent: r.absent,
          weeklyOff: r.weekly_off,
          holiday: r.holiday,
          paidLeave: r.paid_leave,
          unpaidLeave: r.unpaid_leave,
          missing: r.missing,
          late: r.late,
          early: r.early,
          ot: hoursLabel(r.ot_minutes),
          paidDays: Math.round(r.paid_days * 100) / 100,
        })),
      };
    },
  },
  {
    id: 'department_muster',
    name: 'Department-wise Monthly Muster',
    group: 'Monthly',
    description: 'Monthly muster totals per department.',
    needsMonth: true,
    run(ctx) {
      const w = attWhere(ctx);
      const rows = all<any>(
        `SELECT COALESCE(d.name,'(Unassigned)') AS department, COUNT(DISTINCT e.id) AS employees,
                SUM(CASE WHEN c.is_present=1 THEN 1 ELSE 0 END) AS present,
                SUM(CASE WHEN a.status_code='A' THEN 1 ELSE 0 END) AS absent,
                SUM(CASE WHEN a.status_code='WO' THEN 1 ELSE 0 END) AS weekly_off,
                SUM(CASE WHEN a.status_code='PH' THEN 1 ELSE 0 END) AS holiday,
                COALESCE(SUM(a.ot_minutes),0) AS bio_ot_minutes,
                COALESCE(SUM(COALESCE(otr.final_ot_minutes, a.ot_minutes)),0) AS ot_minutes,
                COALESCE(SUM(c.paid_factor),0) AS paid_days
           FROM attendance_daily a JOIN employees e ON e.id=a.employee_id
           JOIN attendance_codes c ON c.code=a.status_code
           LEFT JOIN departments d ON d.id=e.department_id
           LEFT JOIN overtime_recon otr ON otr.employee_id=a.employee_id AND otr.work_date=a.work_date AND otr.status='approved'
          WHERE ${w.sql} GROUP BY d.id ORDER BY department`,
        ...w.params,
      );
      return {
        columns: [
          { key: 'department', header: 'Department' },
          { key: 'employees', header: 'Employees' },
          { key: 'present', header: 'Present' },
          { key: 'absent', header: 'Absent' },
          { key: 'weeklyOff', header: 'Weekly Off' },
          { key: 'holiday', header: 'Holiday' },
          { key: 'bioOt', header: 'Bio OT' },
          { key: 'ot', header: 'Final OT' },
          { key: 'paidDays', header: 'Paid Days' },
        ],
        rows: rows.map((r) => ({
          department: r.department,
          employees: r.employees,
          present: r.present,
          absent: r.absent,
          weeklyOff: r.weekly_off,
          holiday: r.holiday,
          bioOt: hoursLabel(r.bio_ot_minutes),
          ot: hoursLabel(r.ot_minutes),
          paidDays: Math.round(r.paid_days * 100) / 100,
        })),
      };
    },
  },
  {
    id: 'overtime',
    name: 'Monthly Overtime Summary',
    group: 'Monthly',
    description: 'Overtime hours and amount of overtime days per employee.',
    needsMonth: true,
    run(ctx) {
      const w = attWhere(ctx);
      const rows = all<any>(
        `SELECT e.emp_code, e.name, e.designation, d.name AS department, s.name AS shift,
                COUNT(*) AS ot_days, COALESCE(SUM(COALESCE(otr.final_ot_minutes, a.ot_minutes)),0) AS ot_minutes
           FROM attendance_daily a JOIN employees e ON e.id=a.employee_id
           LEFT JOIN departments d ON d.id=e.department_id
           LEFT JOIN shifts s ON s.id=e.shift_id
           LEFT JOIN overtime_recon otr ON otr.employee_id=a.employee_id AND otr.work_date=a.work_date AND otr.status='approved'
          WHERE ${w.sql} AND COALESCE(otr.final_ot_minutes, a.ot_minutes) > 0
          GROUP BY e.id ORDER BY ot_minutes DESC`,
        ...w.params,
      );
      return {
        columns: [
          { key: 'empCode', header: 'Employee Code' },
          { key: 'employeeName', header: 'Employee Name' },
          { key: 'designation', header: 'Designation' },
          { key: 'department', header: 'Department' },
          { key: 'shift', header: 'Shift' },
          { key: 'otDays', header: 'OT Days' },
          { key: 'ot', header: 'Total Final OT Hours' },
        ],
        rows: rows.map((r) => ({
          empCode: r.emp_code,
          employeeName: r.name,
          designation: r.designation ?? '',
          department: r.department ?? '',
          shift: r.shift ?? '',
          otDays: r.ot_days,
          ot: hoursLabel(r.ot_minutes),
        })),
        totals: { empCode: `${rows.length} employee(s)`, otDays: sumBy(rows, 'ot_days'), ot: hoursLabel(sumBy(rows, 'ot_minutes')) },
      };
    },
  },
  {
    id: 'overtime_recon',
    name: 'Overtime Reconciliation (Final Eligibility)',
    group: 'Monthly',
    description: 'Bio OT compared with supervisor OT and gate pass; final payable OT and HR saving.',
    run(ctx) {
      const { from, to } = dateRange(ctx);
      const where = ['o.work_date >= ?', 'o.work_date <= ?'];
      const params: Array<string | number> = [from, to];
      const deptIds2 = ctx.departmentIds && ctx.departmentIds.length ? ctx.departmentIds : (ctx.departmentId ? [ctx.departmentId] : []);
      if (deptIds2.length) {
        where.push(`e.department_id IN (${deptIds2.map(() => '?').join(',')})`);
        params.push(...deptIds2);
      }
      const branchIds2 = ctx.branchIds && ctx.branchIds.length ? ctx.branchIds : (ctx.branchId ? [ctx.branchId] : []);
      if (branchIds2.length) {
        where.push(`e.branch_id IN (${branchIds2.map(() => '?').join(',')})`);
        params.push(...branchIds2);
      }
      const empIds2 = ctx.employeeIds && ctx.employeeIds.length ? ctx.employeeIds : (ctx.employeeId ? [ctx.employeeId] : []);
      if (empIds2.length) {
        where.push(`o.employee_id IN (${empIds2.map(() => '?').join(',')})`);
        params.push(...empIds2);
      }
      const scope = employeeScope(ctx.user, 'e');
      if (scope.sql) {
        where.push(scope.sql.replace(/^\s*AND\s*/, ''));
        params.push(...scope.params);
      }
      const dbRows = all<any>(
        `SELECT o.work_date, o.bio_ot_minutes, o.supervisor_ot_minutes, o.gate_pass_minutes,
                o.final_ot_minutes, o.saving_minutes, o.status, o.remarks, o.approval_remarks,
                o.approved_at, e.emp_code, e.name, e.designation, d.name AS department, s.name AS shift,
                ua.full_name AS approved_by
           FROM overtime_recon o
           JOIN employees e ON e.id = o.employee_id
           JOIN attendance_daily a ON a.employee_id = o.employee_id AND a.work_date = o.work_date
           LEFT JOIN departments d ON d.id = e.department_id
           LEFT JOIN shifts s ON s.id = a.shift_id
           LEFT JOIN users ua ON ua.id = o.approved_by
          WHERE ${where.join(' AND ')}
          ORDER BY o.work_date DESC, e.emp_code
          LIMIT 20000`,
        ...params,
      );
      const rows = dbRows.map((r) => {
        const bio = Number(r.bio_ot_minutes) || 0;
        const supervisor = Number(r.supervisor_ot_minutes) || 0;
        const gatePass = Number(r.gate_pass_minutes) || 0;
        const compared = Math.min(bio, supervisor);
        const gateDeduction = Math.min(gatePass, compared);
        const finalOt = Number(r.final_ot_minutes) || 0;
        return {
          workDate: r.work_date,
          bsDate: adToBs(r.work_date),
          empCode: r.emp_code,
          employeeName: r.name,
          designation: r.designation ?? '',
          department: r.department ?? '',
          shift: r.shift ?? '',
          bioOtMinutes: bio,
          supervisorOtMinutes: supervisor,
          gatePassMinutes: gatePass,
          comparedMinutes: compared,
          gateDeductionMinutes: gateDeduction,
          finalOtMinutes: finalOt,
          supervisorCutMinutes: Math.max(0, bio - supervisor),
          hrSavingMinutes: Math.max(0, bio - supervisor),
          status: r.status === 'approved' ? 'Approved' : r.status === 'rejected' ? 'Rejected' : 'Pending',
          approvedBy: r.approved_by ?? '',
          approvedAt: r.approved_at ? formatNepalDateTime(r.approved_at) : '',
          remarks: [r.remarks, r.approval_remarks].filter(Boolean).join(' · '),
        };
      });
      const total = (key: string) => rows.reduce((acc, r: any) => acc + Number(r[key] ?? 0), 0);
      return {
        columns: [
          { key: 'workDate', header: 'Date (AD)' },
          { key: 'bsDate', header: 'Date (BS)' },
          { key: 'empCode', header: 'Employee Code' },
          { key: 'employeeName', header: 'Employee Name', width: 24 },
          { key: 'designation', header: 'Designation' },
          { key: 'department', header: 'Department' },
          { key: 'shift', header: 'Shift' },
          { key: 'bioOt', header: 'Bio OT' },
          { key: 'supervisorOt', header: 'Supervisor OT' },
          { key: 'gatePass', header: 'Gate Pass' },
          { key: 'compared', header: 'Compared OT' },
          { key: 'gateDeduction', header: 'Gate Pass Deduction' },
          { key: 'finalOt', header: 'Final OT' },
          { key: 'supervisorCut', header: 'Supervisor Cut' },
          { key: 'hrSaving', header: 'HR Saving' },
          { key: 'status', header: 'Status' },
          { key: 'approvedBy', header: 'Approved By' },
          { key: 'approvedAt', header: 'Approved On' },
          { key: 'remarks', header: 'Remarks', width: 26 },
        ],
        rows: rows.map((r) => ({
          ...r,
          bioOt: hoursLabel(r.bioOtMinutes),
          supervisorOt: hoursLabel(r.supervisorOtMinutes),
          gatePass: hoursLabel(r.gatePassMinutes),
          compared: hoursLabel(r.comparedMinutes),
          gateDeduction: hoursLabel(r.gateDeductionMinutes),
          finalOt: hoursLabel(r.finalOtMinutes),
          supervisorCut: hoursLabel(r.supervisorCutMinutes),
          hrSaving: hoursLabel(r.hrSavingMinutes),
        })),
        totals: {
          employeeName: `${rows.length} row(s)`,
          bioOt: hoursLabel(total('bioOtMinutes')),
          supervisorOt: hoursLabel(total('supervisorOtMinutes')),
          gatePass: hoursLabel(total('gatePassMinutes')),
          compared: hoursLabel(total('comparedMinutes')),
          gateDeduction: hoursLabel(total('gateDeductionMinutes')),
          finalOt: hoursLabel(total('finalOtMinutes')),
          supervisorCut: hoursLabel(total('supervisorCutMinutes')),
          hrSaving: hoursLabel(total('hrSavingMinutes')),
        },
      };
    },
  },
  {
    id: 'device_sync',
    name: 'Biometric Device Synchronization Report',
    group: 'System',
    description: 'Synchronisation history with fetched, inserted and duplicate counts.',
    run(ctx) {
      const { from, to } = dateRange(ctx);
      const rows = all<any>(
        `SELECT l.started_at, l.finished_at, l.status, l.trigger_type, l.fetched, l.inserted, l.duplicates, l.failed, l.unmatched,
                l.message, d.name AS device, d.serial_number, d.location, d.protocol
           FROM device_sync_logs l JOIN devices d ON d.id=l.device_id
          WHERE date(l.started_at) >= ? AND date(l.started_at) <= ?
          ORDER BY l.id DESC LIMIT 5000`,
        from,
        to,
      );
      return {
        columns: [
          { key: 'startedAt', header: 'Started' },
          { key: 'startedBs', header: 'Started (BS)' },
          { key: 'device', header: 'Device' },
          { key: 'serial', header: 'Serial' },
          { key: 'protocol', header: 'Mode' },
          { key: 'trigger', header: 'Trigger' },
          { key: 'status', header: 'Status' },
          { key: 'fetched', header: 'Fetched' },
          { key: 'inserted', header: 'New' },
          { key: 'duplicates', header: 'Duplicates' },
          { key: 'failed', header: 'Failed' },
          { key: 'message', header: 'Message', width: 34 },
        ],
        rows: rows.map((r) => ({
          startedAt: formatNepalDateTime(r.started_at),
          startedBs: adToBs(nepalDateISO(r.started_at)),
          device: r.device,
          serial: r.serial_number,
          protocol: r.protocol,
          trigger: r.trigger_type,
          status: r.status,
          fetched: r.fetched,
          inserted: r.inserted,
          duplicates: r.duplicates,
          failed: r.failed,
          message: r.message ?? '',
        })),
      };
    },
  },
  {
    id: 'imports',
    name: 'Import & Duplicate Skipped Report',
    group: 'System',
    description: 'Excel/CSV import batches with inserted, skipped and rejected counts.',
    run(ctx) {
      const { from, to } = dateRange(ctx);
      const rows = all<any>(
        `SELECT * FROM import_batches WHERE date(created_at) >= ? AND date(created_at) <= ? ORDER BY id DESC`,
        from,
        to,
      );
      return {
        columns: [
          { key: 'createdAt', header: 'Date' },
          { key: 'createdBs', header: 'Date (BS)' },
          { key: 'kind', header: 'Type' },
          { key: 'fileName', header: 'File', width: 26 },
          { key: 'rows', header: 'Rows' },
          { key: 'inserted', header: 'Inserted' },
          { key: 'updated', header: 'Updated' },
          { key: 'skipped', header: 'Duplicate/Skipped' },
          { key: 'rejected', header: 'Rejected' },
          { key: 'status', header: 'Status' },
          { key: 'username', header: 'User' },
        ],
        rows: rows.map((r) => ({
          createdAt: formatNepalDateTime(r.created_at),
          createdBs: adToBs(nepalDateISO(r.created_at)),
          kind: r.kind,
          fileName: r.file_name,
          rows: r.total_rows,
          inserted: r.inserted,
          updated: r.updated,
          skipped: r.skipped,
          rejected: r.rejected,
          status: r.status,
          username: r.username ?? '',
        })),
      };
    },
  },
  {
    id: 'corrections',
    name: 'Attendance Correction History',
    group: 'System',
    description: 'Every manual attendance correction with reason and user.',
    run(ctx) {
      const { from, to } = dateRange(ctx);
      const rows = all<any>(
        `SELECT adj.created_at, adj.work_date, e.emp_code, e.name, e.designation, adj.field, adj.old_value, adj.new_value, adj.reason, adj.username
           FROM attendance_adjustments adj JOIN employees e ON e.id=adj.employee_id
          WHERE adj.work_date >= ? AND adj.work_date <= ?
          ORDER BY adj.id DESC LIMIT 5000`,
        from,
        to,
      );
      return {
        columns: [
          { key: 'createdAt', header: 'Changed At' },
          { key: 'workDate', header: 'Attendance Date (AD)' },
          { key: 'workDateBs', header: 'Attendance Date (BS)' },
          { key: 'empCode', header: 'Employee Code' },
          { key: 'employeeName', header: 'Employee Name' },
          { key: 'designation', header: 'Designation' },
          { key: 'field', header: 'Field' },
          { key: 'oldValue', header: 'Old Value' },
          { key: 'newValue', header: 'New Value' },
          { key: 'reason', header: 'Reason', width: 30 },
          { key: 'username', header: 'User' },
        ],
        rows: rows.map((r) => ({
          createdAt: formatNepalDateTime(r.created_at),
          workDate: r.work_date,
          workDateBs: adToBs(r.work_date),
          empCode: r.emp_code,
          employeeName: r.name,
          designation: r.designation ?? '',
          field: r.field,
          oldValue: r.old_value ?? '',
          newValue: r.new_value ?? '',
          reason: r.reason,
          username: r.username ?? '',
        })),
      };
    },
  },
  {
    id: 'user_activity',
    name: 'User Activity & Audit Report',
    group: 'System',
    description: 'Audit trail of user actions across all modules.',
    run(ctx) {
      const { from, to } = dateRange(ctx);
      const rows = all<any>(
        `SELECT created_at, username, module, action, record_type, record_id, remarks, ip
           FROM audit_logs WHERE date(created_at) >= ? AND date(created_at) <= ?
          ORDER BY id DESC LIMIT 5000`,
        from,
        to,
      );
      return {
        columns: [
          { key: 'createdAt', header: 'Date/Time' },
          { key: 'createdBs', header: 'Date (BS)' },
          { key: 'username', header: 'User' },
          { key: 'module', header: 'Module' },
          { key: 'action', header: 'Action' },
          { key: 'recordType', header: 'Record Type' },
          { key: 'recordId', header: 'Record' },
          { key: 'remarks', header: 'Remarks', width: 34 },
          { key: 'ip', header: 'IP' },
        ],
        rows: rows.map((r) => ({
          createdAt: formatNepalDateTime(r.created_at),
          createdBs: adToBs(nepalDateISO(r.created_at)),
          username: r.username ?? '',
          module: r.module,
          action: r.action,
          recordType: r.record_type ?? '',
          recordId: r.record_id ?? '',
          remarks: r.remarks ?? '',
          ip: r.ip ?? '',
        })),
      };
    },
  },
];

export function reportCatalog() {
  return REPORTS.map((r) => ({ id: r.id, name: r.name, group: r.group, description: r.description, needsMonth: !!r.needsMonth }));
}

export function runReport(id: string, ctx: ReportContext) {
  const def = REPORTS.find((r) => r.id === id);
  if (!def) throw new Error(`Unknown report: ${id}`);
  const result = def.run(ctx);
  return { ...result, report: { id: def.id, name: def.name, group: def.group } };
}
