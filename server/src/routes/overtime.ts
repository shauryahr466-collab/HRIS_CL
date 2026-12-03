import { Router } from 'express';
import { requirePermission } from '../auth';
import { ah, badRequest } from '../lib/http';
import { adToBs, formatNepalDateTime, hoursLabel, isDateString } from '../lib/dates';
import { settingsMap } from '../db/seed';
import { audit } from '../lib/audit';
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
    bioOt: hoursLabel(r.bio_ot_minutes),
    supervisorOt: hoursLabel(r.supervisor_ot_minutes),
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

export default router;
