import { Router } from 'express';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest } from '../lib/http';
import { hoursLabel, monthRange } from '../lib/dates';
import { musterData } from '../services/muster';
import { sendPdf, sendWorkbook, type ExportColumn } from '../services/export';
import { audit } from '../lib/audit';
import { settingsMap } from '../db/seed';

const router = Router();

function filtersFrom(req: any) {
  const year = Number(req.query.year) || new Date().getFullYear();
  const month = Number(req.query.month) || new Date().getMonth() + 1;
  if (month < 1 || month > 12) throw badRequest('Invalid month');
  return {
    year,
    month,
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
    const { from } = monthRange(filters.year, filters.month);
    const [fy, fm] = from.split('-').map(Number);
    for (let d = 1; d <= data.days; d++) {
      const key = `${fy}-${String(fm).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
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
  const s = settingsMap();
  const signatories = data.signatories ?? {};
  return {
    data,
    rows,
    columns,
    totals,
    title: `Monthly Muster Roll - ${monthLabel}`,
    meta: [
      `Company: ${s.company_name}   Month: ${monthLabel}   Days: ${data.days}`,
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
  const base = `muster-${filters.year}-${String(filters.month).padStart(2, '0')}`;
  if (format === 'pdf') {
    await sendPdf(res, `${base}.pdf`, {
      title: built.title,
      meta: built.meta,
      columns: built.columns,
      rows: built.rows,
      orientation: 'landscape',
      signatures: built.signatures,
      company: settingsMap().company_name,
    });
  } else {
    await sendWorkbook(res, `${base}.xlsx`, {
      sheetName: 'Muster Roll',
      title: built.title,
      meta: built.meta,
      columns: built.columns,
      rows: built.rows,
      totals: built.totals,
      signatures: built.signatures,
    });
  }
  audit(req, { module: 'muster', action: 'export', remarks: `${format.toUpperCase()} muster ${filters.month}/${filters.year}`, after: { format, filters } });
}));

export default router;
