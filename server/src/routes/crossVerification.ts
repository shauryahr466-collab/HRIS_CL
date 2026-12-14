import { Router } from 'express';
import { requirePermission } from '../auth';
import { ah, badRequest } from '../lib/http';
import { formatNepalDateTime, hoursLabel } from '../lib/dates';
import { sendPdf, sendWorkbook, type ExportColumn } from '../services/export';
import {
  crossVerificationData,
  crossVerificationExport,
  crossVerificationReviewLabel,
  resolveCrossVerification,
  type CrossVerificationFilters,
  type ResolveAction,
} from '../services/crossVerification';

const router = Router();

function filtersFrom(req: any): CrossVerificationFilters {
  return {
    contractorId: req.query.contractorId ? Number(req.query.contractorId) : undefined,
    bsYear: req.query.bsYear ? Number(req.query.bsYear) : undefined,
    bsMonth: req.query.bsMonth ? Number(req.query.bsMonth) : undefined,
    search: req.query.search ? String(req.query.search) : undefined,
    flag: req.query.flag ? String(req.query.flag) : undefined,
    status: req.query.status ? String(req.query.status) : undefined,
    page: req.query.page ? Number(req.query.page) : undefined,
    pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
  };
}

router.get('/cross-verification', requirePermission('reconciliation', 'view'), ah((req, res) => {
  res.json(crossVerificationData(filtersFrom(req), req.user));
}));

router.post('/cross-verification/resolve', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const body = req.body ?? {};
  const result = resolveCrossVerification(
    {
      employeeId: Number(body.employeeId),
      workDate: String(body.workDate ?? ''),
      action: String(body.action ?? '') as ResolveAction,
      remark: body.remark,
    },
    req.user!,
    req.ip,
  );
  res.json(result);
}));

router.get('/cross-verification/export', requirePermission('reconciliation', 'view'), ah(async (req, res) => {
  const format = String(req.query.format ?? 'xlsx').toLowerCase();
  if (!['xlsx', 'pdf'].includes(format)) throw badRequest('Format must be xlsx or pdf');
  const data = crossVerificationExport(filtersFrom(req), req.user);
  const columns: ExportColumn[] = [
    { key: 'bsDate', header: 'Date (BS)' },
    { key: 'workDate', header: 'Date (AD)' },
    { key: 'empCode', header: 'Employee Code' },
    { key: 'employeeName', header: 'Employee Name', width: 24 },
    { key: 'department', header: 'Department' },
    { key: 'shift', header: 'Shift' },
    { key: 'machineIn', header: 'Machine In' },
    { key: 'machineOut', header: 'Machine Out' },
    { key: 'sheetIn', header: 'Sheet In' },
    { key: 'sheetOut', header: 'Sheet Out' },
    { key: 'machineOt', header: 'Machine OT' },
    { key: 'sheetOt', header: 'Sheet OT' },
    { key: 'flags', header: 'Flags', width: 46 },
    { key: 'status', header: 'Status' },
    { key: 'resolvedBy', header: 'Resolved by' },
    { key: 'remark', header: 'Remark', width: 28 },
  ];
  const rows = data.rows.map((r) => ({
    bsDate: r.bs_date,
    workDate: r.work_date,
    empCode: r.emp_code,
    employeeName: r.employee_name,
    department: r.department,
    shift: r.shift,
    machineIn: r.machine_in,
    machineOut: r.machine_out,
    sheetIn: r.sheet_in,
    sheetOut: r.sheet_out,
    machineOt: hoursLabel(r.machine_ot_minutes),
    sheetOt: r.sheet_ot_minutes === null || r.sheet_ot_minutes === undefined ? '' : hoursLabel(r.sheet_ot_minutes),
    flags: r.flags.map((f) => f.label).join('; '),
    status: crossVerificationReviewLabel(r.status),
    resolvedBy: r.resolved_by_name,
    remark: r.remark,
  }));
  const title = 'Cross Verification';
  const meta = [
    `Period (BS): ${data.bsYear}-${String(data.bsMonth).padStart(2, '0')}   |   AD: ${data.from} to ${data.to}`,
    `Days checked: ${data.summary.daysChecked}   |   Agreed: ${data.summary.agreed}   |   Flagged: ${data.summary.flagged}   |   Open: ${data.summary.open}`,
    `Time tolerance: ${data.summary.toleranceMinutes} min   |   Rows in this export: ${rows.length}   |   Generated: ${formatNepalDateTime(new Date().toISOString())}`,
  ];
  const base = `cross-verification-${data.bsYear}-${String(data.bsMonth).padStart(2, '0')}`;
  if (format === 'pdf') {
    await sendPdf(res, `${base}.pdf`, { title, subtitle: 'Machine punches vs attendance sheet vs bill', meta, columns, rows, orientation: 'landscape' });
  } else {
    await sendWorkbook(res, `${base}.xlsx`, { sheetName: 'Cross Verification', title, subtitle: 'Machine punches vs attendance sheet vs bill', meta, columns, rows, orientation: 'landscape' });
  }
}));

export default router;
