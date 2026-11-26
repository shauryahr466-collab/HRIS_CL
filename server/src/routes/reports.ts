import { Router } from 'express';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest, str } from '../lib/http';
import { reportCatalog, runReport, type ReportContext } from '../services/reports';
import { sendPdf, sendWorkbook } from '../services/export';
import { audit } from '../lib/audit';
import { isDateString, monthRange } from '../lib/dates';

const router = Router();

router.get('/reports/catalog', requirePermission('reports', 'view'), ah((_req, res) => {
  res.json({ reports: reportCatalog() });
}));

function contextFrom(req: any): ReportContext {
  return {
    from: isDateString(req.query.from) ? String(req.query.from) : undefined,
    to: isDateString(req.query.to) ? String(req.query.to) : undefined,
    date: isDateString(req.query.date) ? String(req.query.date) : undefined,
    year: req.query.year ? Number(req.query.year) : undefined,
    month: req.query.month ? Number(req.query.month) : undefined,
    departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
    branchId: req.query.branchId ? Number(req.query.branchId) : undefined,
    employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
    status: req.query.status ? str(req.query.status, 4) : undefined,
    user: req.user,
    limit: req.query.limit ? Number(req.query.limit) : undefined,
  };
}

router.get('/reports/:id', requirePermission('reports', 'view'), ah((req, res) => {
  const result = runReport(String(req.params.id), contextFrom(req));
  res.json(result);
}));

router.get('/reports/:id/export', requirePermission('reports', 'export'), ah(async (req, res) => {
  const id = String(req.params.id);
  const format = String(req.query.format ?? 'xlsx').toLowerCase();
  if (!['xlsx', 'pdf'].includes(format)) throw badRequest('Format must be xlsx or pdf');
  const ctx = contextFrom(req);
  const result = runReport(id, ctx);
  const period =
    ctx.date || (ctx.year && ctx.month ? `${monthRange(ctx.year, ctx.month).from} to ${monthRange(ctx.year, ctx.month).to}` : `${ctx.from ?? ''} to ${ctx.to ?? ''}`);
  const title = result.report.name;
  const meta = [`Period: ${period}`, `Generated: ${new Date().toLocaleString()} | Rows: ${result.rows.length}`];
  const base = `${id}-${new Date().toISOString().slice(0, 10)}`;
  if (format === 'pdf') {
    await sendPdf(res, `${base}.pdf`, {
      title,
      meta,
      columns: result.columns,
      rows: result.rows,
      orientation: 'landscape',
    });
  } else {
    await sendWorkbook(res, `${base}.xlsx`, {
      sheetName: title.slice(0, 30),
      title,
      meta,
      columns: result.columns,
      rows: result.rows,
      totals: result.totals,
    });
  }
  audit(req, { module: 'reports', action: 'export', recordType: 'report', recordId: id, after: { format, rows: result.rows.length }, remarks: `Exported ${title}` });
}));

export default router;
