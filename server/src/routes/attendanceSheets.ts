import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import { requirePermission } from '../auth';
import { ah, badRequest, str } from '../lib/http';
import { audit } from '../lib/audit';
import { adToBs, formatNepalDateTime, hoursLabel } from '../lib/dates';
import { sendPdf, sendWorkbook, type ExportColumn } from '../services/export';
import {
  SHEET_FIELDS,
  commitAttendanceSheet,
  getAttendanceSheet,
  listAttendanceSheets,
  previewAttendanceSheet,
  type SheetMapping,
} from '../services/attendanceSheet';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

/** Old .xls files are often HTML or CSV with the wrong name. Read those. */
function htmlTableToCsv(html: string): string {
  const rows = html.split(/<\/tr>/i);
  const out: string[] = [];
  for (const row of rows) {
    const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) =>
      m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/"/g, '""').trim(),
    );
    if (cells.length) out.push(cells.map((c) => `"${c}"`).join(','));
  }
  return out.join('\n');
}

function normalizeUpload(file: { buffer: Buffer; originalname: string }): { buffer: Buffer; originalname: string } {
  const ext = path.extname(file.originalname).toLowerCase();
  if (ext !== '.xls') return file;
  const text = file.buffer.toString('utf8');
  if (text.includes('\u0000')) {
    throw badRequest('This .xls file is an old binary workbook. Open it in Excel and save it as .xlsx or .csv, then upload again.');
  }
  const cleaned = /<table/i.test(text) ? htmlTableToCsv(text) : text;
  return { buffer: Buffer.from(cleaned, 'utf8'), originalname: file.originalname.replace(/\.xls$/i, '.csv') };
}

/** A pasted block of cells becomes the same CSV buffer as an uploaded file. */
function pastedUpload(rows: string): { buffer: Buffer; originalname: string } {
  const text = String(rows ?? '').trim();
  if (!text) throw badRequest('Paste the rows from Excel, or choose a file');
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const csv = lines
    .map((line) => (line.includes('\t') ? line.split('\t') : line.split(','))
      .map((cell) => `"${cell.trim().replace(/"/g, '""')}"`)
      .join(','))
    .join('\n');
  return { buffer: Buffer.from(csv, 'utf8'), originalname: 'pasted-sheet.csv' };
}

function inputFrom(req: any): { buffer: Buffer; originalname: string } {
  if (req.file) return normalizeUpload(req.file);
  return pastedUpload(req.body?.rows);
}

function mappingFrom(req: any): SheetMapping | undefined {
  const raw = req.body?.mapping;
  if (!raw) return undefined;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const mapping: SheetMapping = {};
    for (const field of SHEET_FIELDS) {
      const value = parsed?.[field.key];
      mapping[field.key] = value === null || value === undefined || value === '' ? null : Number(value);
    }
    return mapping;
  } catch {
    throw badRequest('Invalid column mapping');
  }
}

function periodFrom(req: any) {
  return {
    contractorId: Number(req.body?.contractorId ?? req.query.contractorId ?? 0),
    bsYear: Number(req.body?.bsYear ?? req.query.bsYear ?? 0),
    bsMonth: Number(req.body?.bsMonth ?? req.query.bsMonth ?? 0),
  };
}

router.get('/attendance-sheets/fields', requirePermission('import_export', 'view'), ah((_req, res) => {
  res.json({ fields: SHEET_FIELDS });
}));

router.post('/attendance-sheets/preview', requirePermission('import_export', 'import'), upload.single('file'), ah(async (req, res) => {
  const file = inputFrom(req);
  const period = periodFrom(req);
  if (!period.contractorId) throw badRequest('Select a contractor');
  const preview = await previewAttendanceSheet({
    buffer: file.buffer,
    fileName: file.originalname,
    sheetName: req.body?.sheet || undefined,
    contractorId: period.contractorId,
    bsYear: period.bsYear,
    bsMonth: period.bsMonth,
    mapping: mappingFrom(req),
  });
  res.json(preview);
}));

router.post('/attendance-sheets', requirePermission('import_export', 'import'), upload.single('file'), ah(async (req, res) => {
  const file = inputFrom(req);
  const period = periodFrom(req);
  const result = await commitAttendanceSheet(
    {
      buffer: file.buffer,
      fileName: file.originalname,
      sheetName: req.body?.sheet || undefined,
      contractorId: period.contractorId,
      bsYear: period.bsYear,
      bsMonth: period.bsMonth,
      mapping: mappingFrom(req),
    },
    req.user!,
    req.ip,
  );
  res.status(201).json(result);
}));

router.get('/attendance-sheets', requirePermission('import_export', 'view'), ah((req, res) => {
  res.json(
    listAttendanceSheets({
      contractorId: req.query.contractorId ? Number(req.query.contractorId) : undefined,
      bsYear: req.query.bsYear ? Number(req.query.bsYear) : undefined,
      bsMonth: req.query.bsMonth ? Number(req.query.bsMonth) : undefined,
      search: req.query.search ? String(req.query.search) : undefined,
      page: req.query.page ? Number(req.query.page) : undefined,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
    }),
  );
}));

router.get('/attendance-sheets/export', requirePermission('import_export', 'view'), ah(async (req, res) => {
  const format = String(req.query.format ?? 'xlsx').toLowerCase();
  if (!['xlsx', 'pdf'].includes(format)) throw badRequest('Format must be xlsx or pdf');
  const result = listAttendanceSheets({
    contractorId: req.query.contractorId ? Number(req.query.contractorId) : undefined,
    bsYear: req.query.bsYear ? Number(req.query.bsYear) : undefined,
    bsMonth: req.query.bsMonth ? Number(req.query.bsMonth) : undefined,
    search: req.query.search ? String(req.query.search) : undefined,
    pageSize: 200,
  });
  const columns: ExportColumn[] = [
    { key: 'period', header: 'BS Month' },
    { key: 'contractor', header: 'Contractor', width: 26 },
    { key: 'fileName', header: 'File', width: 28 },
    { key: 'rows', header: 'Rows', align: 'right' },
    { key: 'matched', header: 'Matched', align: 'right' },
    { key: 'unmatched', header: 'Unmatched', align: 'right' },
    { key: 'badDates', header: 'Bad dates', align: 'right' },
    { key: 'status', header: 'Status' },
    { key: 'uploadedBy', header: 'Uploaded by' },
    { key: 'uploadedAt', header: 'Uploaded at' },
  ];
  const rows = result.rows.map((r: any) => ({
    period: `${r.bs_year}-${String(r.bs_month).padStart(2, '0')}`,
    contractor: r.contractor_name,
    fileName: r.file_name ?? '',
    rows: r.row_count,
    matched: r.matched,
    unmatched: r.unmatched,
    badDates: r.bad_dates,
    status: r.is_current ? 'Current' : 'Replaced',
    uploadedBy: r.username ?? '',
    uploadedAt: formatNepalDateTime(r.uploaded_at),
  }));
  const title = 'Attendance Sheets';
  const meta = [`Sheets: ${result.total}`, `Generated: ${formatNepalDateTime(new Date().toISOString())}`];
  const base = 'attendance-sheets';
  if (format === 'pdf') {
    await sendPdf(res, `${base}.pdf`, { title, subtitle: 'Uploaded factory attendance sheets', meta, columns, rows, orientation: 'landscape' });
  } else {
    await sendWorkbook(res, `${base}.xlsx`, { sheetName: 'Attendance Sheets', title, subtitle: 'Uploaded factory attendance sheets', meta, columns, rows, orientation: 'landscape' });
  }
  audit(req, { module: 'attendance_sheet', action: 'export', recordType: 'attendance_sheet', after: { format, rows: rows.length } });
}));

router.get('/attendance-sheets/:id', requirePermission('import_export', 'view'), ah((req, res) => {
  const data = getAttendanceSheet(Number(req.params.id));
  res.json({
    ...data,
    sheet: { ...data.sheet, bsLabel: adToBs(data.sheet.uploaded_at?.slice(0, 10) ?? '') },
  });
}));

router.get('/attendance-sheets/:id/export', requirePermission('import_export', 'view'), ah(async (req, res) => {
  const format = String(req.query.format ?? 'xlsx').toLowerCase();
  const { sheet, rows } = getAttendanceSheet(Number(req.params.id));
  const columns: ExportColumn[] = [
    { key: 'rowNo', header: 'Row', align: 'right' },
    { key: 'empCode', header: 'Employee Code' },
    { key: 'employeeName', header: 'Employee Name', width: 24 },
    { key: 'bsDate', header: 'Date (BS)' },
    { key: 'workDate', header: 'Date (AD)' },
    { key: 'shift', header: 'Shift' },
    { key: 'inTime', header: 'In Time' },
    { key: 'outTime', header: 'Out Time' },
    { key: 'remarks', header: 'Remarks', width: 24 },
    { key: 'status', header: 'Status' },
  ];
  const data = rows.map((r: any) => ({
    rowNo: r.row_no,
    empCode: r.emp_code ?? '',
    employeeName: r.employee_name ?? '',
    bsDate: r.work_date ? adToBs(r.work_date) : '',
    workDate: r.work_date ?? '',
    shift: r.shift ?? '',
    inTime: r.in_time ?? '',
    outTime: r.out_time ?? '',
    remarks: r.remarks ?? '',
    status: r.status,
  }));
  const title = `Attendance Sheet ${sheet.bs_year}-${String(sheet.bs_month).padStart(2, '0')}`;
  const meta = [`Contractor: ${sheet.contractor_name}`, `File: ${sheet.file_name ?? '—'}`, `Rows: ${rows.length}`];
  const base = `attendance-sheet-${sheet.id}`;
  if (format === 'pdf') {
    await sendPdf(res, `${base}.pdf`, { title, meta, columns, rows: data, orientation: 'landscape' });
  } else {
    await sendWorkbook(res, `${base}.xlsx`, { sheetName: 'Attendance Sheet', title, meta, columns, rows: data, orientation: 'landscape' });
  }
}));

export default router;
