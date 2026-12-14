import { Router } from 'express';
import { requirePermission } from '../auth';
import { ah, badRequest } from '../lib/http';
import { formatNepalDateTime } from '../lib/dates';
import { sendPdf, sendWorkbook, type ExportColumn } from '../services/export';
import { billConclusionData, billConclusionPdf, signOffBillConclusion } from '../services/billConclusion';

const router = Router();

function filtersFrom(req: any) {
  return {
    contractorId: req.query.contractorId ? Number(req.query.contractorId) : undefined,
    bsYear: req.query.bsYear ? Number(req.query.bsYear) : undefined,
    bsMonth: req.query.bsMonth ? Number(req.query.bsMonth) : undefined,
    search: req.query.search ? String(req.query.search) : undefined,
    department: req.query.department ? String(req.query.department) : undefined,
    change: req.query.change ? String(req.query.change) : undefined,
  };
}

function requirePeriod(req: any) {
  const contractorId = Number(req.query.contractorId);
  const bsYear = Number(req.query.bsYear);
  const bsMonth = Number(req.query.bsMonth);
  if (!contractorId) throw badRequest('contractorId required');
  if (!bsYear || !bsMonth) throw badRequest('bsYear and bsMonth required');
  return { contractorId, bsYear, bsMonth };
}

router.get('/bill-conclusion', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const { contractorId, bsYear, bsMonth } = requirePeriod(req);
  res.json(billConclusionData(contractorId, bsYear, bsMonth, filtersFrom(req), req.user));
}));

router.post('/bill-conclusion/signoff', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const body = req.body ?? {};
  const result = signOffBillConclusion(
    {
      contractorId: Number(body.contractorId),
      bsYear: Number(body.bsYear),
      bsMonth: Number(body.bsMonth),
      action: String(body.action ?? '') as 'review' | 'lock' | 'dispute',
      remark: body.remark,
    },
    req.user!,
    req.ip,
  );
  res.json(result);
}));

const columns: ExportColumn[] = [
  { key: 'empCode', header: 'Employee Code' },
  { key: 'employeeName', header: 'Employee Name', width: 24 },
  { key: 'department', header: 'Department' },
  { key: 'originalDays', header: 'Original Paid Days', align: 'right' },
  { key: 'finalDays', header: 'Final Paid Days', align: 'right' },
  { key: 'daysAdded', header: 'Days Added', align: 'right' },
  { key: 'daysRemoved', header: 'Days Removed', align: 'right' },
  { key: 'originalAmount', header: 'Original Amount', money: true },
  { key: 'finalAmount', header: 'Final Amount', money: true },
  { key: 'difference', header: 'Difference', money: true },
  { key: 'exceptionsOpen', header: 'Exceptions Open', align: 'right' },
  { key: 'signOff', header: 'Sign-off' },
];

function exportRows(data: ReturnType<typeof billConclusionData>) {
  return data.rows.map((r) => ({
    empCode: r.emp_code,
    employeeName: r.employee_name,
    department: r.department,
    originalDays: r.original_days,
    finalDays: r.final_days,
    daysAdded: r.days_added,
    daysRemoved: r.days_removed,
    originalAmount: r.original_amount,
    finalAmount: r.final_amount,
    difference: r.difference,
    exceptionsOpen: r.exceptions_open,
    signOff: r.sign_off,
  }));
}

router.get('/bill-conclusion/export', requirePermission('reconciliation', 'view'), ah(async (req, res) => {
  const format = String(req.query.format ?? 'xlsx').toLowerCase();
  if (!['xlsx', 'pdf'].includes(format)) throw badRequest('Format must be xlsx or pdf');
  const { contractorId, bsYear, bsMonth } = requirePeriod(req);
  const data = billConclusionData(contractorId, bsYear, bsMonth, filtersFrom(req), req.user);
  const rows = exportRows(data);
  const title = 'Bill Conclusion';
  const meta = [
    `Contractor: ${data.contractor?.name ?? ''}   |   BS ${data.bsYear}-${String(data.bsMonth).padStart(2, '0')}   |   AD ${data.from} to ${data.to}`,
    `Employees: ${data.summary.employees}   |   Exceptions found: ${data.summary.exceptionsFound}   |   Resolved: ${data.summary.exceptionsResolved}   |   Open: ${data.summary.exceptionsOpen}`,
    `Days added: ${data.summary.daysAdded}   |   Days removed: ${data.summary.daysRemoved}   |   Net money impact: ${data.moneyImpactLabel}   |   Sign-off: ${data.signOff}`,
  ];
  const totals = {
    empCode: 'TOTAL',
    originalDays: data.totals.original_days,
    finalDays: data.totals.final_days,
    daysAdded: data.totals.days_added,
    daysRemoved: data.totals.days_removed,
    originalAmount: data.totals.original_amount,
    finalAmount: data.totals.final_amount,
    difference: data.totals.difference,
    exceptionsOpen: data.totals.exceptions_open,
  };
  const base = `bill-conclusion-${data.contractor?.code ?? contractorId}-${data.bsYear}-${String(data.bsMonth).padStart(2, '0')}`;
  if (format === 'pdf') {
    await sendPdf(res, `${base}.pdf`, { title, subtitle: 'What the check changed in the bill', meta, columns, rows, totals, orientation: 'landscape' });
  } else {
    await sendWorkbook(res, `${base}.xlsx`, { sheetName: 'Bill Conclusion', title, subtitle: 'What the check changed in the bill', meta, columns, rows, totals, orientation: 'landscape' });
  }
}));

/** The printable Analysis & Conclusion sheet: one page per contractor. */
router.get('/bill-conclusion/analysis-pdf', requirePermission('reconciliation', 'view'), ah(async (req, res) => {
  const { contractorId, bsYear, bsMonth } = requirePeriod(req);
  const data = billConclusionData(contractorId, bsYear, bsMonth, {}, req.user);
  const buf = await billConclusionPdf(contractorId, bsYear, bsMonth, req.user);
  const name = `analysis-conclusion-${data.contractor?.code ?? contractorId}-${bsYear}-${String(bsMonth).padStart(2, '0')}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('X-Generated-At', formatNepalDateTime(new Date().toISOString()));
  res.send(buf);
}));

export default router;
