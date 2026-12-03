import { Router } from 'express';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest, str } from '../lib/http';
import { reportCatalog, runReport, type ReportContext } from '../services/reports';
import { sendPdf, sendWorkbook } from '../services/export';
import { audit } from '../lib/audit';
import { bsMonthRange, bsYearMonthLabel, formatBsDate, formatNepalDateTime, isDateString, monthRange, todayISO } from '../lib/dates';
import { settingsMap } from '../db/seed';

const router = Router();

router.get('/reports/catalog', requirePermission('reports', 'view'), ah((_req, res) => {
  res.json({ reports: reportCatalog() });
}));

function toNumberArray(v: any): number[] {
  if (v === undefined || v === null || v === '') return [];
  const arr = Array.isArray(v) ? v : String(v).split(',');
  return arr.map((x) => Number(x)).filter((n) => !isNaN(n));
}

function contextFrom(req: any): ReportContext {
  return {
    from: isDateString(req.query.from) ? String(req.query.from) : undefined,
    to: isDateString(req.query.to) ? String(req.query.to) : undefined,
    date: isDateString(req.query.date) ? String(req.query.date) : undefined,
    year: req.query.year ? Number(req.query.year) : undefined,
    month: req.query.month ? Number(req.query.month) : undefined,
    bsYear: req.query.bsYear ? Number(req.query.bsYear) : undefined,
    bsMonth: req.query.bsMonth ? Number(req.query.bsMonth) : undefined,
    departmentId: req.query.departmentId ? Number(Array.isArray(req.query.departmentId) ? req.query.departmentId[0] : req.query.departmentId) : undefined,
    branchId: req.query.branchId ? Number(Array.isArray(req.query.branchId) ? req.query.branchId[0] : req.query.branchId) : undefined,
    employeeId: req.query.employeeId ? Number(Array.isArray(req.query.employeeId) ? req.query.employeeId[0] : req.query.employeeId) : undefined,
    departmentIds: toNumberArray(req.query.departmentId),
    branchIds: toNumberArray(req.query.branchId),
    employeeIds: toNumberArray(req.query.employeeId),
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
    ctx.date ||
    (ctx.bsYear && ctx.bsMonth
      ? `${bsMonthRange(ctx.bsYear, ctx.bsMonth).from} to ${bsMonthRange(ctx.bsYear, ctx.bsMonth).to}`
      : ctx.year && ctx.month
        ? `${monthRange(ctx.year, ctx.month).from} to ${monthRange(ctx.year, ctx.month).to}`
        : `${ctx.from ?? ''} to ${ctx.to ?? ''}`);
  const periodBs =
    ctx.bsYear && ctx.bsMonth
      ? bsYearMonthLabel(ctx.bsYear, ctx.bsMonth)
      : ctx.bsMonth
        ? formatBsDate(todayISO())
        : formatBsDate(String(period).slice(0, 10));
  const company = settingsMap().company_name || 'Attendance Management System';
  const title = result.report.name;
  const meta = [
    `Company: ${company}   |   Period (AD): ${period}`,
    `Bikram Sambat: ${periodBs}   |   Rows: ${result.rows.length}   |   Generated: ${formatNepalDateTime(new Date().toISOString())}`,
  ];
  const subtitle = (result as any).subtitle || result.report.group;
  const base = `${id}-${new Date().toISOString().slice(0, 10)}`;
  if (format === 'pdf') {
    await sendPdf(res, `${base}.pdf`, {
      title,
      subtitle,
      meta,
      columns: result.columns,
      rows: result.rows,
      totals: result.totals,
      orientation: 'landscape',
      company,
    });
  } else {
    await sendWorkbook(res, `${base}.xlsx`, {
      sheetName: title.slice(0, 30),
      title,
      subtitle,
      meta,
      columns: result.columns,
      rows: result.rows,
      totals: result.totals,
      orientation: 'landscape',
      company,
    });
  }
  audit(req, { module: 'reports', action: 'export', recordType: 'report', recordId: id, after: { format, rows: result.rows.length }, remarks: `Exported ${title}` });
}));

export default router;
