import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import { all, get } from '../db';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest, notFound, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { IMPORT_KINDS, autoMap, commitImport, parseWorkbook, previewImport, storeUploadedFile } from '../services/importEngine';
import { deleteImportTemplate, listImportTemplates, saveImportTemplate } from '../services/importTemplates';
import { sendPdf, sendWorkbook, type ExportColumn } from '../services/export';
import { adToBs, formatBsDate, formatNepalDateTime, hoursLabel, isDateString, periodLabel, todayISO, todayNepalISO } from '../lib/dates';
import { settingsMap } from '../db/seed';
import { employeeScope } from '../lib/scope';
import { listRecon } from '../services/recon';
import { addDays } from '../lib/dates';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

router.get('/import/kinds', requirePermission('import_export', 'view'), ah((_req, res) => {
  res.json({ kinds: Object.values(IMPORT_KINDS).map(({ key, label, description, fields }) => ({ key, label, description, fields })) });
}));

router.post('/import/preview', requirePermission('import_export', 'import'), upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw badRequest('Select an Excel or CSV file to upload');
  const kind = str(req.body?.kind, 30);
  if (!IMPORT_KINDS[kind]) throw badRequest('Select the type of data you are importing');
  let mapping: Record<string, number | null> | undefined;
  if (req.body?.mapping) {
    try {
      mapping = JSON.parse(req.body.mapping);
    } catch {
      throw badRequest('Invalid column mapping');
    }
  }
  const result = await previewImport(req.file.buffer, req.file.originalname, kind, mapping, req.body?.sheet || undefined);
  res.json(result);
}));

router.post('/import/preview-sheet', requirePermission('import_export', 'import'), upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw badRequest('Select an Excel or CSV file to upload');
  const parsed = await parseWorkbook(req.file.buffer, req.file.originalname, req.body?.sheet || undefined);
  const kind = str(req.body?.kind, 30);
  const { hash } = storeUploadedFile(req.file.buffer, req.file.originalname);
  res.json({
    fileHash: hash,
    fileName: req.file.originalname,
    sheets: parsed.sheets,
    sheetName: parsed.sheetName,
    headers: parsed.headers,
    sampleRows: parsed.rows.slice(0, 15),
    mapping: kind ? autoMap(parsed.headers, kind) : {},
    totalRows: parsed.rows.length,
  });
}));

router.post('/import/commit', requirePermission('import_export', 'import'), ah((req, res) => {
  const fileHash = str(req.body?.fileHash, 64);
  const kind = str(req.body?.kind, 30);
  if (!fileHash || !kind) throw badRequest('fileHash and kind are required');
  const mapping = req.body?.mapping;
  if (!mapping || typeof mapping !== 'object') throw badRequest('Column mapping is required');
  const result = commitImport(
    {
      fileHash,
      kind,
      mapping,
      options: {
        policy: req.body?.policy === 'skip_existing' ? 'skip_existing' : 'update',
        templateId: req.body?.templateId ? Number(req.body.templateId) : undefined,
        fileName: str(req.body?.fileName, 200) || undefined,
      },
    },
    req.user!,
    req.ip,
  );
  res.json(result);
}));

router.get('/import/batches', requirePermission('import_export', 'view'), ah((req, res) => {
  const pg = paging(req, 25, 200);
  const rows = all(
    `SELECT id, kind, file_name, total_rows, inserted, updated, skipped, rejected, status, username, created_at, finished_at
       FROM import_batches ORDER BY id DESC LIMIT ? OFFSET ?`,
    pg.limit, pg.offset,
  );
  const total = get<{ c: number }>('SELECT COUNT(*) AS c FROM import_batches')?.c ?? 0;
  res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

router.get('/import/batches/:id', requirePermission('import_export', 'view'), ah((req, res) => {
  const row = get<any>('SELECT * FROM import_batches WHERE id = ?', Number(req.params.id));
  if (!row) throw notFound('Import batch not found');
  let errors: any[] = [];
  try {
    errors = row.error_json ? JSON.parse(row.error_json) : [];
  } catch {
    errors = [];
  }
  res.json({ batch: { ...row, error_json: undefined }, errors });
}));

/**
 * Download the original workbook of an import batch, byte for byte.
 *
 * HR files are stored unchanged on upload, so this returns HR's own layout with
 * its headers, column order, date formats, sheet names and any columns the app
 * did not map. Exporting and re-importing the same file therefore keeps every
 * row and adds nothing new.
 */
router.get('/import/batches/:id/file', requirePermission('import_export', 'view'), ah((req, res) => {
  const batch = get<any>('SELECT file_name, stored_path FROM import_batches WHERE id = ?', Number(req.params.id));
  if (!batch) throw notFound('Import batch not found');
  if (!batch.stored_path || !fs.existsSync(batch.stored_path)) throw notFound('The original file for this import is no longer stored');
  res.setHeader('Cache-Control', 'no-store');
  res.download(batch.stored_path, batch.file_name);
}));

// Saved mapping templates live in the central SQLite database like every other
// record (services/importTemplates.ts), so imports work with no external service.
router.get('/import/templates', requirePermission('import_export', 'view'), ah(async (_req, res) => {
  res.json({ rows: await listImportTemplates() });
}));

router.post('/import/templates', requirePermission('import_export', 'configure'), ah(async (req, res) => {
  const name = str(req.body?.name, 120);
  const kind = str(req.body?.kind, 30);
  const mapping = req.body?.mapping;
  if (!name || !kind || !mapping) throw badRequest('Template name, type and mapping are required');
  if (!IMPORT_KINDS[kind]) throw badRequest('Unknown import type');
  const saved = await saveImportTemplate({ name, kind, mapping, userId: req.user!.id });
  audit(req, {
    module: 'import_export',
    action: saved.created ? 'create_template' : 'update_template',
    recordType: 'import_template',
    recordId: saved.id,
    after: { name, kind },
  });
  res.status(saved.created ? 201 : 200).json({ id: saved.id });
}));

router.delete('/import/templates/:id', requirePermission('import_export', 'configure'), ah(async (req, res) => {
  const id = Number(req.params.id);
  const row = Number.isInteger(id) ? await deleteImportTemplate(id) : null;
  if (!row) throw notFound('Template not found');
  audit(req, { module: 'import_export', action: 'delete_template', recordType: 'import_template', recordId: id, before: row });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ exports
router.get('/export/employees', requirePermission('employees', 'export'), ah(async (req, res) => {
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (req.query.status) { where.push('e.status = ?'); params.push(str(req.query.status, 20)); }
  if (req.query.departmentId) { where.push('e.department_id = ?'); params.push(Number(req.query.departmentId)); }
  if (req.query.contractorId) { where.push('e.contractor_id = ?'); params.push(Number(req.query.contractorId)); }
  if (req.query.workLocation) { where.push('e.work_location = ?'); params.push(str(req.query.workLocation, 20)); }
  if (req.query.verificationStatus) { where.push('e.verification_status = ?'); params.push(str(req.query.verificationStatus, 20)); }
  const scope = employeeScope(req.user, 'e');
  if (scope.sql) { where.push(scope.sql.replace(/^\s*AND\s*/,'')); params.push(...scope.params); }
  const rows = all<any>(
    `SELECT e.emp_code, e.biometric_id, e.name, c.name AS contractor, e.work_location, b.name AS branch,
            d.name AS department, e.section, e.designation, e.skill_category, e.father_name,
            e.id_document_type, e.id_number, e.bank_account, e.pf_number, e.esi_number, e.daily_wage_rate,
            e.verification_status, e.verification_remarks, dev.name AS biometric_device,
            e.grade, e.category, e.status, e.doj, e.dol, sup.name AS supervisor, hod.name AS hod, s.code AS shift,
            e.phone, e.email, e.address, e.remarks
       FROM employees e LEFT JOIN departments d ON d.id=e.department_id LEFT JOIN branches b ON b.id=e.branch_id
       LEFT JOIN contractors c ON c.id=e.contractor_id
       LEFT JOIN devices dev ON dev.id=e.biometric_device_id
       LEFT JOIN shifts s ON s.id=e.shift_id LEFT JOIN employees sup ON sup.id=e.supervisor_id
       LEFT JOIN employees hod ON hod.id=e.hod_id
      WHERE ${where.join(' AND ')} ORDER BY e.emp_code`,
    ...params,
  );
  const columns: ExportColumn[] = [
    { key: 'emp_code', header: 'Employee Code' },
    { key: 'name', header: 'Employee Name', width: 24 },
    { key: 'father_name', header: "Father's Name", width: 20 },
    { key: 'contractor', header: 'Contractor', width: 24 },
    { key: 'work_location', header: 'Work Location' },
    { key: 'department', header: 'Department' },
    { key: 'designation', header: 'Designation' },
    { key: 'skill_category', header: 'Skill Category' },
    { key: 'id_document_type', header: 'ID Document' },
    { key: 'id_number', header: 'ID Number', width: 18 },
    { key: 'bank_account', header: 'Bank Account', width: 20 },
    { key: 'pf_number', header: 'PF Number' },
    { key: 'esi_number', header: 'ESI Number' },
    { key: 'daily_wage_rate', header: 'Daily Wage Rate', align: 'right' },
    { key: 'verification_status', header: 'Verification' },
    { key: 'verification_remarks', header: 'Verification Remarks', width: 22 },
    { key: 'biometric_device', header: 'Biometric Device' },
    { key: 'biometric_id', header: 'Biometric ID' },
    { key: 'branch', header: 'Branch' },
    { key: 'section', header: 'Section' },
    { key: 'grade', header: 'Grade' },
    { key: 'category', header: 'Category' },
    { key: 'status', header: 'Status' },
    { key: 'doj', header: 'Date of Joining (AD)' },
    { key: 'dojBs', header: 'Date of Joining (BS)' },
    { key: 'dol', header: 'Date of Leaving (AD)' },
    { key: 'dolBs', header: 'Date of Leaving (BS)' },
    { key: 'supervisor', header: 'Supervisor' },
    { key: 'hod', header: 'HOD' },
    { key: 'shift', header: 'Shift' },
    { key: 'phone', header: 'Phone' },
    { key: 'email', header: 'Email' },
    { key: 'address', header: 'Address', width: 24 },
    { key: 'remarks', header: 'Remarks', width: 20 },
  ];
  await sendWorkbook(res, `employees-${todayISO()}.xlsx`, {
    sheetName: 'Employees',
    title: 'Employee Master',
    subtitle: 'Master data with AD and BS service dates',
    meta: [
      `Company: ${settingsMap().company_name || 'Attendance Management System'}   |   ${rows.length} employee(s)   |   Exported ${formatNepalDateTime(new Date().toISOString())}`,
      `BS date: ${formatBsDate(todayNepalISO())}`,
    ],
    columns,
    rows: rows.map((r: any) => ({
      ...r,
      dojBs: r.doj ? adToBs(String(r.doj).slice(0, 10)) : '',
      dolBs: r.dol ? adToBs(String(r.dol).slice(0, 10)) : '',
    })),
    orientation: 'landscape',
    company: settingsMap().company_name,
  });
  audit(req, { module: 'employees', action: 'export', after: { rows: rows.length } });
}));

router.get('/export/attendance', requirePermission('reconciliation', 'export'), ah(async (req, res) => {
  const format = String(req.query.format ?? 'xlsx').toLowerCase();
  const from = isDateString(req.query.from) ? String(req.query.from) : addDays(todayISO(), -7);
  const to = isDateString(req.query.to) ? String(req.query.to) : todayISO();
  const result = listRecon(
    {
      from,
      to,
      departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
      branchId: req.query.branchId ? Number(req.query.branchId) : undefined,
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
      status: req.query.status ? str(req.query.status, 4) : undefined,
      limit: 20000,
    },
    req.user,
  );
  const columns: ExportColumn[] = [
    { key: 'sn', header: 'SN', width: 5 },
    { key: 'empCode', header: 'Employee Code' },
    { key: 'employeeName', header: 'Employee Name', width: 24 },
    { key: 'branch', header: 'Branch' },
    { key: 'department', header: 'Department' },
    { key: 'designation', header: 'Designation' },
    { key: 'shift', header: 'Shift' },
    { key: 'workDate', header: 'Date (AD)' },
    { key: 'bsDate', header: 'Date (BS)' },
    { key: 'firstIn', header: 'First IN' },
    { key: 'lastOut', header: 'Last OUT' },
    { key: 'worked', header: 'Working Hours' },
    { key: 'late', header: 'Late In' },
    { key: 'early', header: 'Early Out' },
    { key: 'ot', header: 'OT Hours' },
    { key: 'status', header: 'Status' },
    { key: 'stage', header: 'Approval' },
    { key: 'remarks', header: 'Remarks', width: 26 },
  ];
  const rows = result.rows.map((r: any, i: number) => ({
    sn: i + 1,
    empCode: r.emp_code,
    employeeName: r.employee_name,
    branch: r.branch ?? '',
    department: r.department ?? '',
    designation: r.designation ?? '',
    shift: r.shift ?? '',
    workDate: r.work_date,
    bsDate: adToBs(r.work_date),
    firstIn: r.first_in ? r.first_in.slice(11, 16) : '',
    lastOut: r.last_out ? r.last_out.slice(11, 16) : '',
    worked: hoursLabel(r.worked_minutes),
    late: r.late_minutes || 0,
    early: r.early_minutes || 0,
    ot: hoursLabel(r.ot_minutes),
    status: r.status_code,
    stage: r.stage ?? 'draft',
    remarks: r.remarks ?? '',
  }));
  const title = `Daily Attendance Reconciliation (${from} to ${to})`;
  const company = settingsMap().company_name || 'Attendance Management System';
  const meta = [`Company: ${company}   |   Period: ${periodLabel(from, to)}   |   Rows: ${rows.length}`, `Generated: ${formatNepalDateTime(new Date().toISOString())}   |   BS ${formatBsDate(todayNepalISO())}`];
  if (format === 'pdf') {
    await sendPdf(res, `attendance-${from}-to-${to}.pdf`, { title, subtitle: 'Bikram Sambat date included for every day', meta, columns, rows, orientation: 'landscape', company });
  } else {
    await sendWorkbook(res, `attendance-${from}-to-${to}.xlsx`, { sheetName: 'Attendance', title, subtitle: 'Bikram Sambat date included for every day', meta, columns, rows, orientation: 'landscape', company });
  }
  audit(req, { module: 'reconciliation', action: 'export', after: { rows: rows.length, format, from, to } });
}));

router.get('/export/raw-punches', requirePermission('biometric', 'export'), ah(async (req, res) => {
  const from = isDateString(req.query.from) ? String(req.query.from) : todayISO();
  const to = isDateString(req.query.to) ? String(req.query.to) : from;
  const rows = all<any>(
    `SELECT r.punch_time, r.device_user_id, e.emp_code, e.name AS employee_name, d.name AS device_name,
            r.punch_type, r.verify_type, r.source
       FROM raw_punches r LEFT JOIN employees e ON e.id=r.employee_id LEFT JOIN devices d ON d.id=r.device_id
      WHERE r.punch_date >= ? AND r.punch_date <= ? ORDER BY r.punch_time LIMIT 100000`,
    from, to,
  );
  await sendWorkbook(res, `biometric-punches-${from}-to-${to}.xlsx`, {
    sheetName: 'Raw Punches',
    title: 'Raw Biometric Punches (immutable source data)',
    meta: [`Period: ${periodLabel(from, to)}`, `Generated: ${formatNepalDateTime(new Date().toISOString())}   |   BS ${formatBsDate(todayNepalISO())}`],
    columns: [
      { key: 'punch_time', header: 'Punch Date & Time (AD)', width: 20 },
      { key: 'punch_date_bs', header: 'Punch Date (BS)' },
      { key: 'device_user_id', header: 'Device User ID' },
      { key: 'emp_code', header: 'Employee Code' },
      { key: 'employee_name', header: 'Employee Name', width: 24 },
      { key: 'device_name', header: 'Device' },
      { key: 'punch_type', header: 'Punch Type' },
      { key: 'verify_type', header: 'Verify Type' },
      { key: 'source', header: 'Source' },
    ],
    rows: rows.map((r: any) => ({ ...r, punch_date_bs: adToBs(String(r.punch_time).slice(0, 10)) })),
    orientation: 'landscape',
    company: settingsMap().company_name,
  });
  audit(req, { module: 'biometric', action: 'export', after: { rows: rows.length, from, to } });
}));

export default router;
