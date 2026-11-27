import { Router } from 'express';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest } from '../lib/http';
import { bsMonthRange, bsYearMonthLabel, formatBsDate, hoursLabel } from '../lib/dates';
import { musterData } from '../services/muster';
import { sendPdf, sendWorkbook, type ExportColumn } from '../services/export';
import { audit } from '../lib/audit';
import { settingsMap } from '../db/seed';

const router = Router();

interface MusterFiltersInput {
  year: number;
  month: number;
  from?: string;
  to?: string;
  calendar: 'ad' | 'bs';
  bsYear?: number;
  bsMonth?: number;
  branchId?: number;
  departmentId?: number;
  employeeId?: number;
  shiftId?: number;
}

function filtersFrom(req: any): MusterFiltersInput {
  const calendar = String(req.query.calendar ?? 'ad').toLowerCase() === 'bs' ? 'bs' : 'ad';
  let year = Number(req.query.year) || new Date().getFullYear();
  let month = Number(req.query.month) || new Date().getMonth() + 1;
  let from: string | undefined;
  let to: string | undefined;
  if (calendar === 'bs') {
    const bsYear = Number(req.query.bsYear) || new Date().getFullYear() + 56;
    const bsMonth = Number(req.query.bsMonth) || 1;
    if (bsMonth < 1 || bsMonth > 12) throw badRequest('Invalid Bikram Sambat month');
    if (bsYear < 1970 || bsYear > 2100) throw badRequest('Bikram Sambat year must be between 1970 and 2100');
    const range = bsMonthRange(bsYear, bsMonth);
    from = range.from;
    to = range.to;
    year = Number(range.from.slice(0, 4));
    month = Number(range.from.slice(5, 7));
    return {
      year,
      month,
      from,
      to,
      calendar,
      bsYear,
      bsMonth,
      branchId: req.query.branchId ? Number(req.query.branchId) : undefined,
      departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
      shiftId: req.query.shiftId ? Number(req.query.shiftId) : undefined,
    };
  }
  if (month < 1 || month > 12) throw badRequest('Invalid month');
  return {
    year,
    month,
    calendar,
    branchId: req.query.branchId ? Number(req.query.branchId) : undefined,
    departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
    employeeId: req.query.employeeId ? Number(req.query.employeeId) : undefined,
    shiftId: req.query.shiftId ? Number(req.query.shiftId) : undefined,
  };
}

router.get('/muster', requirePermission('muster', 'view'), ah((req, res) => {
  const filters = filtersFrom(req);
  const data = musterData(filters, req.user);
  res.json(data);
}));

function buildExport(req: any) {
  const filters = filtersFrom(req);
  const data = musterData(filters, req.user);
  const columns: ExportColumn[] = [
    { key: 'sn', header: 'SN', width: 5, align: 'center' },
    { key: 'empCode', header: 'Employee Code', width: 12 },
    { key: 'name', header: 'Employee Name', width: 24 },
    { key: 'department', header: 'Department', width: 14 },
    { key: 'designation', header: 'Designation', width: 14 },
    { key: 'shift', header: 'Shift', width: 10 },
  ];
  for (let d = 1; d <= data.days; d++) columns.push({ key: `d${d}`, header: String(d), width: 4, align: 'center' });
  for (const code of ['P', 'PWO', 'P+OT', 'PPH', 'A', 'WO', 'PH', 'L', 'UL', 'MI', 'MD', 'SPF', 'REVIEW']) {
    columns.push({ key: `t_${code}`, header: code, width: 6, align: 'center' });
  }
  columns.push(
    { key: 'otHours', header: 'OT Hrs', width: 8 },
    { key: 'paidDays', header: 'Paid Days', width: 8 },
    { key: 'remarks', header: 'Remarks', width: 16 },
  );
  const rows = data.rows.map((r, i) => {
    const row: Record<string, any> = {
      sn: i + 1,
      empCode: r.empCode,
      name: r.name,
      department: r.department,
      designation: r.designation,
      shift: r.shift,
      otHours: hoursLabel(r.totals.otMinutes),
      paidDays: r.totals.paidDays,
      remarks: r.remarks,
    };
    for (const code of ['P', 'PWO', 'P+OT', 'PPH', 'A', 'WO', 'PH', 'L', 'UL', 'MI', 'MD', 'SPF', 'REVIEW']) {
      row[`t_${code}`] = r.totals.counts[code] ?? 0;
    }
    for (let d = 1; d <= data.days; d++) {
      const key = `${data.from.slice(0, 8)}${String(d).padStart(2, '0')}`;
      const cell = r.days[key];
      row[`d${d}`] = cell ? `${cell.code}${cell.late ? '*' : ''}` : '';
    }
    return row;
  });
  const totals = {
    sn: '',
    empCode: `${rows.length} employee(s)`,
    present: data.totals.present,
    absent: data.totals.absent,
    otHours: hoursLabel(data.totals.otMinutes),
    paidDays: Math.round(data.totals.paidDays * 100) / 100,
  };
  for (const code of ['P', 'PWO', 'P+OT', 'PPH', 'A', 'WO', 'PH', 'L', 'UL', 'MI', 'MD', 'SPF', 'REVIEW']) {
    (totals as any)[`t_${code}`] = data.rows.reduce((a, r) => a + (r.totals.counts[code] ?? 0), 0);
  }
  const monthLabel = new Date(filters.year, filters.month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const displayMonth = (filters as any).calendar === 'bs' ? bsYearMonthLabel((filters as any).bsYear, (filters as any).bsMonth) : monthLabel;
  const s = settingsMap();
  const signatories = data.signatories ?? {};
  return {
    data,
    rows,
    columns,
    totals,
    title: `Monthly Muster Roll - ${displayMonth}`,
    meta: [
      `Company: ${s.company_name}   Month: ${displayMonth}${(filters as any).calendar === 'bs' ? ' (Bikram Sambat)' : ''}   Days: ${data.days}`,
      `AD period: ${data.from} to ${data.to}   |   BS period: ${formatBsDate(data.from)} to ${formatBsDate(data.to)}`,
      `Legend: P Present | PWO Present in Weekly Off | P+OT Present + Overtime | PPH Present in Public Holiday | A Absent | WO Weekly Off | PH Public Holiday | L Approved Leave | MI Miss In | MD Miss Out | SPF Single Punch | REVIEW Requires HR Verification | * Late`,
    ],
    signatures: [
      `Prepared By: ${signatories.preparedBy ?? ''} ____________________`,
      `Checked By: ${signatories.checkedBy ?? ''} ____________________`,
      `Approved By: ${signatories.approvedBy ?? ''} ____________________`,
    ],
  };
}

router.get('/muster/export', requirePermission('muster', 'export'), ah(async (req, res) => {
  const format = String(req.query.format ?? 'xlsx').toLowerCase();
  const built = buildExport(req);
  const filters = filtersFrom(req);
  const base =
    filters.calendar === 'bs'
      ? `muster-bs-${filters.bsYear}-${String(filters.bsMonth).padStart(2, '0')}`
      : `muster-${filters.year}-${String(filters.month).padStart(2, '0')}`;
  const company = settingsMap().company_name || 'Attendance Management System';
  const subtitle = filters.calendar === 'bs' ? 'Bikram Sambat month (AD period in header)' : 'Gregorian month';
  if (format === 'pdf') {
    await sendPdf(res, `${base}.pdf`, {
      title: built.title,
      subtitle,
      meta: built.meta,
      columns: built.columns,
      rows: built.rows,
      totals: built.totals,
      orientation: 'landscape',
      signatures: built.signatures,
      company,
    });
  } else {
    await sendWorkbook(res, `${base}.xlsx`, {
      sheetName: 'Muster Roll',
      title: built.title,
      subtitle,
      meta: built.meta,
      columns: built.columns,
      rows: built.rows,
      totals: built.totals,
      signatures: built.signatures,
      orientation: 'landscape',
      company,
    });
  }
  audit(req, { module: 'muster', action: 'export', remarks: `${format.toUpperCase()} muster ${base}`, after: { format, filters } });
}));

export default router;
