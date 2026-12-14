import { Router } from 'express';
import { requirePermission } from '../auth';
import { ah, badRequest, str } from '../lib/http';
import { adToBs, formatNepalDateTime, hoursLabel, isDateString } from '../lib/dates';
import { settingsMap } from '../db/seed';
import { audit } from '../lib/audit';
import { get, run } from '../db';
import { assertDateUnlocked } from '../services/monthLock';
import { broadcast } from '../realtime';
import { sendPdf, sendWorkbook, type ExportColumn } from '../services/export';
import {
  decideOvertimeRecon,
  exportOvertimeRecon,
  listOvertimeRecon,
  saveOvertimeRecon,
  type OvertimeDecisionInput,
  type OvertimeFilters,
} from '../services/overtime';

const router = Router();

function filtersFrom(req: any): OvertimeFilters {
  return {
    from: isDateString(req.query.from) ? String(req.query.from) : undefined,
    to: isDateString(req.query.to) ? String(req.query.to) : undefined,
    departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
    employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
    status: req.query.status ? String(req.query.status) : undefined,
    search: req.query.search ? String(req.query.search) : undefined,
    page: req.query.page ? Number(req.query.page) : undefined,
    pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
  };
}

/** HH:MM from a stored punch time; empty when the punch is missing. */
function clockTime(value?: string | null): string {
  const text = String(value ?? '');
  if (!text || text.startsWith('0000')) return '';
  const m = /(\d{2}):(\d{2})/.exec(text.slice(10));
  return m ? `${m[1]}:${m[2]}` : '';
}

function statusLabel(status: string) {
  return status === 'approved' ? 'Approved' : status === 'rejected' ? 'Rejected' : 'Pending';
}

router.get('/overtime/recon', requirePermission('ot_reconciliation', 'view'), ah((req, res) => {
  res.json(listOvertimeRecon(filtersFrom(req), req.user));
}));

router.put('/overtime/recon', requirePermission('ot_reconciliation', 'edit'), ah((req, res) => {
  const body = req.body ?? {};
  const result = saveOvertimeRecon(
    {
      employeeId: Number(body.employeeId),
      workDate: String(body.workDate ?? ''),
      supervisorOtMinutes: body.supervisorOtMinutes,
      gatePassMinutes: body.gatePassMinutes,
      remarks: body.remarks,
    },
    req.user!,
  );
  audit(req, {
    module: 'ot_reconciliation',
    action: 'edit',
    recordType: 'overtime_recon',
    recordId: `${result.employee_id}:${result.work_date}`,
    after: {
      bioOtMinutes: result.bio_ot_minutes,
      supervisorOtMinutes: result.supervisor_ot_minutes,
      gatePassMinutes: result.gate_pass_minutes,
      finalOtMinutes: result.final_ot_minutes,
      hrSavingMinutes: result.hr_saving_minutes,
    },
    remarks: result.remarks,
  });
  broadcast('overtime.updated', { employeeId: result.employee_id, workDate: result.work_date });
  res.json(result);
}));

function decide(req: any, action: OvertimeDecisionInput['action']) {
  const body = req.body ?? {};
  const items = Array.isArray(body.items)
    ? body.items.map((item: any) => ({ employeeId: Number(item?.employeeId), workDate: String(item?.workDate ?? '') }))
    : undefined;
  const result = decideOvertimeRecon(
    {
      ...filtersFrom(req),
      ...(body.from ? { from: String(body.from) } : {}),
      ...(body.to ? { to: String(body.to) } : {}),
      ...(body.departmentId ? { departmentId: Number(body.departmentId) } : {}),
      ...(body.employeeId ? { employeeId: Number(body.employeeId) } : {}),
      ...(body.search ? { search: String(body.search) } : {}),
      action,
      items,
      remarks: body.remarks,
    },
    req.user!,
  );
  audit(req, {
    module: 'ot_reconciliation',
    action,
    recordType: 'overtime_recon',
    recordId: action,
    after: result,
    remarks: body.remarks,
  });
  broadcast('overtime.updated', { action, updated: result.updated });
  return result;
}

router.post('/overtime/recon/approve', requirePermission('ot_reconciliation', 'approve'), ah((req, res) => {
  res.json(decide(req, 'approve'));
}));

router.post('/overtime/recon/reject', requirePermission('ot_reconciliation', 'reject'), ah((req, res) => {
  res.json(decide(req, 'reject'));
}));

router.post('/overtime/recon/reopen', requirePermission('ot_reconciliation', 'approve'), ah((req, res) => {
  res.json(decide(req, 'reopen'));
}));

router.get('/overtime/recon/export', requirePermission('ot_reconciliation', 'export'), ah(async (req, res) => {
  const format = String(req.query.format ?? 'xlsx').toLowerCase();
  if (!['xlsx', 'pdf'].includes(format)) throw badRequest('Format must be xlsx or pdf');
  const result = exportOvertimeRecon(filtersFrom(req), req.user);
  const columns: ExportColumn[] = [
    { key: 'workDate', header: 'Date (AD)' },
    { key: 'bsDate', header: 'Date (BS)' },
    { key: 'empCode', header: 'Employee Code' },
    { key: 'employeeName', header: 'Employee Name', width: 24 },
    { key: 'department', header: 'Department' },
    { key: 'designation', header: 'Designation' },
    { key: 'shift', header: 'Shift' },
    { key: 'reqWh', header: 'Req WH' },
    { key: 'inTime', header: 'In Time' },
    { key: 'outTime', header: 'Out Time' },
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
  ];
  const rows = result.rows.map((r) => ({
    ...r,
    workDate: r.work_date,
    bsDate: adToBs(r.work_date),
    empCode: r.emp_code,
    employeeName: r.employee_name,
    reqWh: r.req_wh_minutes === null || r.req_wh_minutes === undefined ? '' : hoursLabel(r.req_wh_minutes),
    inTime: clockTime(r.in_time),
    outTime: clockTime(r.out_time),
    bioOt: hoursLabel(r.bio_ot_minutes),
    supervisorOt: r.has_supervisor_ot ? hoursLabel(r.supervisor_ot_minutes) : '',
    gatePass: hoursLabel(r.gate_pass_minutes),
    compared: hoursLabel(r.compared_minutes),
    gateDeduction: hoursLabel(r.gate_pass_deduction_minutes),
    finalOt: hoursLabel(r.final_ot_minutes),
    supervisorCut: hoursLabel(r.supervisor_cut_minutes),
    hrSaving: hoursLabel(r.hr_saving_minutes),
    status: statusLabel(r.status),
    approvedBy: r.approved_by_name ?? '',
    approvedAt: r.approved_at ? formatNepalDateTime(r.approved_at) : '',
    remarks: [r.remarks, r.approval_remarks, r.reopen_reason].filter(Boolean).join(' · '),
  }));
  const company = settingsMap().company_name || 'Attendance Management System';
  const title = 'Overtime Reconciliation';
  const meta = [
    `Company: ${company}   |   Period (AD): ${result.from} to ${result.to}`,
    `Final OT rule: min(Bio OT, Supervisor OT) − Gate Pass   |   Rows: ${result.rows.length}   |   Generated: ${formatNepalDateTime(new Date().toISOString())}`,
    `Bio OT: ${hoursLabel(result.summary.bioOtMinutes)}   |   Final OT: ${hoursLabel(result.summary.finalOtMinutes)}   |   HR Saving: ${hoursLabel(result.summary.hrSavingMinutes)}`,
  ];
  const base = `overtime-recon-${result.from}-to-${result.to}`;
  const totals = {
    employeeName: `${result.summary.employees} employee(s)`,
    bioOt: hoursLabel(result.summary.bioOtMinutes),
    supervisorOt: hoursLabel(result.summary.supervisorOtMinutes),
    gatePass: hoursLabel(result.summary.gatePassMinutes),
    compared: hoursLabel(result.summary.comparedMinutes),
    gateDeduction: hoursLabel(result.summary.gatePassDeductionMinutes),
    finalOt: hoursLabel(result.summary.finalOtMinutes),
    supervisorCut: hoursLabel(result.summary.supervisorCutMinutes),
    hrSaving: hoursLabel(result.summary.hrSavingMinutes),
  };
  if (format === 'pdf') {
    await sendPdf(res, `${base}.pdf`, {
      title,
      subtitle: 'Biometric OT vs supervisor OT vs gate pass',
      meta,
      columns,
      rows,
      totals,
      orientation: 'landscape',
      company,
    });
  } else {
    await sendWorkbook(res, `${base}.xlsx`, {
      sheetName: 'OT Reconciliation',
      title,
      subtitle: 'Biometric OT vs supervisor OT vs gate pass',
      meta,
      columns,
      rows,
      totals,
      orientation: 'landscape',
      company,
    });
  }
  audit(req, {
    module: 'ot_reconciliation',
    action: 'export',
    recordType: 'overtime_recon',
    after: { format, rows: rows.length, from: result.from, to: result.to },
  });
}));

router.post('/overtime/manual', requirePermission('ot_reconciliation', 'edit'), ah((req, res) => {
  const employeeId = Number(req.body?.employeeId);
  const date = str(req.body?.date, 10);
  const minutes = Number(req.body?.minutes);
  const reason = str(req.body?.reason, 300);
  if (!employeeId || !isDateString(date)) throw badRequest('Employee and date are required');
  if (!reason) throw badRequest('Reason is required');
  assertDateUnlocked(date);
  const before = get<any>('SELECT ot_minutes FROM attendance_daily WHERE employee_id = ? AND work_date = ?', employeeId, date);
  const oldVal = before?.ot_minutes ?? 0;
  run(`INSERT INTO attendance_daily (employee_id, work_date, status_code, ot_minutes, is_manual, rule_source)
      VALUES (?, ?, 'P', ?, 1, 'manual_ot')
      ON CONFLICT(employee_id, work_date) DO UPDATE SET ot_minutes = excluded.ot_minutes, is_manual = 1`, employeeId, date, minutes);
  audit(req, { module: 'overtime', action: 'manual_ot', recordType: 'attendance_daily', recordId: 0, before: { ot_minutes: oldVal }, after: { ot_minutes: minutes, reason } });
  res.json({ ok: true, old: oldVal, new: minutes });
}));

router.get('/ot-reconciliation/strip', requirePermission('ot_reconciliation', 'view'), ah((req, res) => {
  let from = String(req.query.from || '');
  let to = String(req.query.to || '');
  if (req.query.bsYear && req.query.bsMonth) {
    const r = (require('../lib/dates') as any).bsMonthRange(Number(req.query.bsYear), Number(req.query.bsMonth));
    from = r.from; to = r.to;
  }
  if (!from || !to) {
    const y = Number(req.query.year) || new Date().getFullYear();
    const m = Number(req.query.month) || new Date().getMonth() + 1;
    from = `${y}-${String(m).padStart(2,'0')}-01`;
    const last = new Date(y, m, 0).getDate();
    to = `${y}-${String(m).padStart(2,'0')}-${String(last).padStart(2,'0')}`;
  }
  const sc = req.user?.scopeContractors ?? [];
  const sl = req.user?.scopeLocations ?? [];
  const sd = req.user?.scopeDepartments ?? [];
  const empFilter = 'e.id IN (SELECT id FROM employees WHERE 1=1' +
    (sc.length ? ' AND contractor_id IN (' + sc.join(',') + ')' : '') +
    (sl.length && !sl.includes('All') ? ' AND work_location IN (' + sl.map((x: string) => `'${x}'`).join(',') + ')' : '') +
    (sd.length ? ' AND department_id IN (' + sd.join(',') + ')' : '') + ')';
  const otHours = (get<{ c: number }>(`SELECT COALESCE(SUM(o.final_ot_minutes),0)/60.0 AS c FROM overtime_recon o JOIN employees e ON e.id=o.employee_id WHERE o.work_date >= ? AND o.work_date <= ? AND o.status='approved' AND ${empFilter.replace('e.id','o.employee_id')}`, from, to)?.c) ?? 0;
  const waiting = get<{ c: number }>(`SELECT COUNT(*) AS c FROM overtime_recon o JOIN employees e ON e.id=o.employee_id WHERE o.work_date >= ? AND o.work_date <= ? AND o.status='pending' AND ${empFilter.replace('e.id','o.employee_id')}`, from, to)?.c ?? 0;
  res.json({ otHours: Math.round(otHours * 100) / 100, waiting });
}));

export default router;
