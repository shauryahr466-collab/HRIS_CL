import { Router } from 'express';
import multer from 'multer';
import { requirePermission } from '../auth';
import { ah, badRequest, str } from '../lib/http';
import { get } from '../db';
import { assertContractorInScope } from '../lib/scope';
import { audit } from '../lib/audit';
import { formatBsDate, formatNepalDateTime, hoursLabel, todayNepalISO } from '../lib/dates';
import { settingsMap } from '../db/seed';
import { multiSheetWorkbook, type ExportColumn } from '../services/export';
import { claimComparison } from '../services/claimComparison';
import {
  CLAIM_FIELDS,
  claimMonth,
  importContractorClaim,
  listContractorClaims,
  previewContractorClaim,
  type ClaimMapping,
} from '../services/contractorClaims';
import { monthGrid } from '../services/monthlyGrid';
import { bsMonthRange } from '../lib/dates';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

function parseMapping(raw: unknown): ClaimMapping | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') throw badRequest('Invalid column mapping');
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad');
    return parsed as ClaimMapping;
  } catch {
    throw badRequest('Invalid column mapping');
  }
}

function readPeriod(body: any) {
  const bsYear = body?.bsYear ? Number(body.bsYear) : undefined;
  const bsMonth = body?.bsMonth ? Number(body.bsMonth) : undefined;
  const year = bsYear ? 0 : Number(body?.year);
  const month = bsYear ? 0 : Number(body?.month);
  const period = claimMonth({ year, month, bsYear, bsMonth });
  return { year: period.year, month: period.month, bsYear: period.bsYear, bsMonth: period.bsMonth, from: period.from, to: period.to };
}

router.get('/contractor-claims', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const bsYear = req.query.bsYear ? Number(req.query.bsYear) : undefined;
  const bsMonth = req.query.bsMonth ? Number(req.query.bsMonth) : undefined;
  const period = claimMonth({
    year: bsYear ? undefined : Number(req.query.year),
    month: bsYear ? undefined : Number(req.query.month),
    bsYear,
    bsMonth,
  });
  res.json({
    year: period.year,
    month: period.month,
    bsYear: period.bsYear,
    bsMonth: period.bsMonth,
    from: period.from,
    to: period.to,
    rows: (() => {
      const cid = req.query.contractorId ? Number(req.query.contractorId) : undefined;
      if (cid) assertContractorInScope(req.user, cid);
      const r = listContractorClaims(period.year, period.month, cid);
      const sc = req.user?.scopeContractors ?? [];
      return sc.length ? r.filter((x: any) => sc.includes(x.contractor_id ?? x.contractorId)) : r;
    })(),
    fields: CLAIM_FIELDS,
  });
}));

router.post('/contractor-claims/preview', requirePermission('reconciliation', 'import'), upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw badRequest('Select the contractor Excel file');
  const contractorId = Number(req.body?.contractorId);
  if (!contractorId) throw badRequest('Select a contractor');
  assertContractorInScope(req.user, contractorId);
  const period = readPeriod(req.body);
  const result = await previewContractorClaim({
    buffer: req.file.buffer,
    fileName: req.file.originalname,
    contractorId,
    year: period.year,
    month: period.month,
    bsYear: period.bsYear ?? undefined,
    bsMonth: period.bsMonth ?? undefined,
    mapping: parseMapping(req.body?.mapping),
    sheet: req.body?.sheet ? str(req.body.sheet, 100) : undefined,
  });
  res.json({ ...result, year: period.year, month: period.month, bsYear: period.bsYear, bsMonth: period.bsMonth, from: period.from, to: period.to, contractorId });
}));

router.post('/contractor-claims/import', requirePermission('reconciliation', 'import'), upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw badRequest('Select the contractor Excel file');
  const contractorId = Number(req.body?.contractorId);
  if (!contractorId) throw badRequest('Select a contractor');
  assertContractorInScope(req.user, contractorId);
  const period = readPeriod(req.body);
  const mapping = parseMapping(req.body?.mapping);
  if (!mapping) throw badRequest('Column mapping is required');
  const result = await importContractorClaim({
    buffer: req.file.buffer,
    fileName: req.file.originalname,
    contractorId,
    year: period.year,
    month: period.month,
    bsYear: period.bsYear ?? undefined,
    bsMonth: period.bsMonth ?? undefined,
    mapping,
    sheet: req.body?.sheet ? str(req.body.sheet, 100) : undefined,
    user: req.user!,
    ip: req.ip,
  });
  res.status(201).json(result);
}));

router.get('/attendance/claim-mismatches', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const bsYear = req.query.bsYear ? Number(req.query.bsYear) : undefined;
  const bsMonth = req.query.bsMonth ? Number(req.query.bsMonth) : undefined;
  const period = claimMonth({
    year: bsYear ? undefined : Number(req.query.year),
    month: bsYear ? undefined : Number(req.query.month),
    bsYear,
    bsMonth,
  });
  const result = claimComparison(
    {
      year: period.year,
      month: period.month,
      bsYear: period.bsYear ?? undefined,
      bsMonth: period.bsMonth ?? undefined,
      from: period.from,
      to: period.to,
      contractorId: req.query.contractorId ? Number(req.query.contractorId) : undefined,
      workLocation: req.query.workLocation ? str(req.query.workLocation, 20) : undefined,
      departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
      search: req.query.search ? str(req.query.search, 120) : undefined,
    },
    req.user,
  );
  res.json(result);
}));

// --------------------------------------------------------------- Excel export
router.get('/attendance/month-grid/export', requirePermission('reconciliation', 'export'), ah(async (req, res) => {
  const calendar = (req.query.calendar === 'bs' ? 'bs' : 'ad') as 'ad' | 'bs';
  let year = Number(req.query.year);
  let month = Number(req.query.month);
  let bsYear: number | undefined;
  let bsMonth: number | undefined;
  if (calendar === 'bs') {
    bsYear = Number(req.query.bsYear);
    bsMonth = Number(req.query.bsMonth);
    if (!bsYear || !bsMonth) throw badRequest('Choose a BS year and month');
  } else {
    claimMonth({ year, month });
  }
  const filters = {
    year,
    month,
    calendar,
    bsYear,
    bsMonth,
    bsFrom: req.query.bsFrom ? str(req.query.bsFrom, 10) : undefined,
    bsTo: req.query.bsTo ? str(req.query.bsTo, 10) : undefined,
    contractorId: req.query.contractorId ? Number(req.query.contractorId) : undefined,
    workLocation: req.query.workLocation ? str(req.query.workLocation, 20) : undefined,
    departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
    search: req.query.search ? str(req.query.search, 120) : undefined,
  };
  const grid = monthGrid(filters, req.user);
  const columns: ExportColumn[] = [
    { key: 'sn', header: 'SN', width: 5 },
    { key: 'empCode', header: 'Employee Code' },
    { key: 'name', header: 'Employee Name', width: 24 },
    { key: 'contractor', header: 'Contractor', width: 22 },
    { key: 'workLocation', header: 'Work Location' },
    { key: 'department', header: 'Department' },
    ...Array.from({ length: grid.days }, (_, i) => ({ key: `d${i + 1}`, header: String(i + 1), width: 5, align: 'center' as const })),
    { key: 'ot', header: 'OT Hours' },
    { key: 'paidDays', header: 'Paid Days', align: 'right' },
  ];
  const gridRows = grid.rows.map((row, index) => {
    const out: Record<string, any> = {
      sn: index + 1,
      empCode: row.empCode,
      name: row.name,
      contractor: row.contractorName || 'Own staff',
      workLocation: row.workLocation || '',
      department: row.department || '',
      ot: '',
      paidDays: '',
    };
    let ot = 0;
    let paid = 0;
    for (let i = 0; i < grid.days; i++) {
      const date = grid.dates[i];
      const cell: any = row.days[date];
      out[`d${i + 1}`] = cell ? `${cell.code}${cell.late ? '*' : ''}` : '';
      ot += Number(cell?.otMinutes ?? 0);
      paid += Number(cell?.paidFactor ?? 0);
    }
    out.ot = (ot / 60).toFixed(2);
    out.paidDays = Math.round(paid * 100) / 100;
    return out;
  });

  const summaryColumns: ExportColumn[] = [
    { key: 'sn', header: 'SN', width: 5 },
    { key: 'empCode', header: 'Employee Code' },
    { key: 'name', header: 'Employee Name', width: 24 },
    { key: 'contractor', header: 'Contractor', width: 22 },
    { key: 'workLocation', header: 'Work Location' },
    { key: 'department', header: 'Department' },
    ...['P', 'A', 'H', 'WO', 'PH', 'L', 'FP'].map((code) => ({ key: code, header: code, align: 'right' as const })),
    { key: 'otMinutes', header: 'OT Hours' },
    { key: 'paidDays', header: 'Paid Days', align: 'right' as const },
  ];
  const summaryRows = grid.summary.map((row: any, index: number) => ({
    sn: index + 1,
    empCode: row.empCode,
    name: row.name,
    contractor: row.contractorName || 'Own staff',
    workLocation: row.workLocation || '',
    department: row.department || '',
    ...row.counts,
    otMinutes: (row.otMinutes / 60).toFixed(2),
    paidDays: row.paidDays,
  }));
  const period = grid.calendar === 'bs' && grid.bs
    ? `${grid.bs.year} ${['Baisakh','Jestha','Ashadh','Shrawan','Bhadra','Ashwin','Kartik','Mangsir','Poush','Magh','Falgun','Chaitra'][grid.bs.month - 1]} (${grid.from} to ${grid.to})`
    : `${new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' })} (${grid.from} to ${grid.to})`;
  const company = settingsMap().company_name || 'Attendance Management System';
  const meta = [
    `Company: ${company}   |   Period: ${period}   |   BS date: ${formatBsDate(todayNepalISO())}`,
    `Generated: ${formatNepalDateTime(new Date().toISOString())}   |   Codes: P Present, A Absent, H Half Day, WO Weekly Off, PH Paid Holiday, L Leave, FP Force Present`,
  ];
  const buffer = await multiSheetWorkbook([
    {
      sheetName: 'Monthly Grid',
      title: 'Monthly Attendance Grid',
      subtitle: 'One column per day. * means late arrival.',
      meta,
      columns,
      rows: gridRows,
      orientation: 'landscape',
      company,
    },
    {
      sheetName: 'Monthly Summary',
      title: 'Monthly Attendance Summary',
      subtitle: 'Totals per employee. Filters match the grid.',
      meta,
      columns: summaryColumns,
      rows: summaryRows,
      totals: { name: 'TOTAL', ...grid.totals.counts, otMinutes: (grid.totals.otMinutes / 60).toFixed(2), paidDays: grid.totals.paidDays },
      orientation: 'landscape',
      company,
    },
  ]);
  audit(req, {
    module: 'reconciliation',
    action: 'export_month_grid',
    after: { year, month, rows: grid.rows.length, filters },
  });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const exportName = grid.calendar === 'bs' && grid.bs
    ? `monthly-attendance-${grid.bs.year}-${['Baisakh','Jestha','Ashadh','Shrawan','Bhadra','Ashwin','Kartik','Mangsir','Poush','Magh','Falgun','Chaitra'][grid.bs.month - 1]}.xlsx`
    : `monthly-attendance-${year}-${String(month).padStart(2, '0')}.xlsx`;
  res.setHeader('Content-Disposition', `attachment; filename="${exportName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(buffer);
}));

router.get('/contractor-claims/strip', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const bsYear = req.query.bsYear ? Number(req.query.bsYear) : undefined;
  const bsMonth = req.query.bsMonth ? Number(req.query.bsMonth) : undefined;
  const contractorId = req.query.contractorId ? Number(req.query.contractorId) : undefined;
  let period;
  if (bsYear && bsMonth) {
    period = (require('../lib/dates') as any).bsMonthRange(bsYear, bsMonth);
  } else {
    const y = Number(req.query.year) || new Date().getFullYear();
    const m = Number(req.query.month) || new Date().getMonth() + 1;
    const last = new Date(y, m, 0).getDate();
    period = { from: `${y}-${String(m).padStart(2,'0')}-01`, to: `${y}-${String(m).padStart(2,'0')}-${String(last).padStart(2,'0')}` };
  }
  const claim = get<any>('SELECT id, created_at FROM contractor_claims WHERE year = ? AND month = ?' + (contractorId ? ' AND contractor_id = ?' : ''), period.from.slice(0,4), period.from.slice(5,7), ...(contractorId ? [contractorId] : []));
  // contractor_claims uses ad year/month; use from date
  const claimId = claim?.id;
  const rowsUploaded = claimId ? (get<{ c: number }>('SELECT COUNT(*) AS c FROM contractor_claim_rows WHERE claim_id = ?', claimId)?.c ?? 0) : 0;
  // differences: rows where paid days differ from HR record — approximate by counting claim rows with mismatch flag; if none, 0
  const diffCount = null;
  res.json({ rowsUploaded, diffCount, lastUpload: claim?.created_at ?? null });
}));

export default router;
