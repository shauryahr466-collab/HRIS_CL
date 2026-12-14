import PDFDocument from 'pdfkit';
import { all, get, run } from '../db';
import { settingsMap } from '../db/seed';
import { audit } from '../lib/audit';
import { badRequest, HttpError } from '../lib/http';
import { bsMonthRange, formatNepalDateTime } from '../lib/dates';
import { money } from '../lib/money';
import { calculateContractorBill } from './contractorBill';
import { collectCrossVerification } from './crossVerification';
import type { AuthUser } from '../types';

/**
 * Bill conclusion: what the three-way check changed in the bill, and in money.
 *
 * Every amount comes from calculateContractorBill, the same function the bill
 * uses, so the two can never disagree by a paisa.
 */

const BS_MONTHS = ['Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type ConclusionStatus = 'Draft' | 'Reviewed' | 'Locked' | 'Disputed';

export interface BillConclusionRow {
  employee_id: number;
  emp_code: string;
  employee_name: string;
  department: string;
  original_days: number;
  final_days: number;
  days_added: number;
  days_removed: number;
  original_amount: number;
  final_amount: number;
  difference: number;
  exceptions_open: number;
  exceptions_resolved: number;
  sign_off: ConclusionStatus;
}

export function conclusionRow(contractorId: number, bsYear: number, bsMonth: number) {
  return get<any>(
    'SELECT * FROM bill_conclusions WHERE contractor_id = ? AND bs_year = ? AND bs_month = ?',
    contractorId, bsYear, bsMonth,
  );
}

export function billConclusionData(
  contractorId: number,
  bsYear: number,
  bsMonth: number,
  filters: { search?: string; department?: string; change?: string } = {},
  user?: AuthUser,
) {
  if (!contractorId) throw badRequest('Select a contractor');
  if (!Number.isInteger(bsYear) || !Number.isInteger(bsMonth) || bsMonth < 1 || bsMonth > 12) throw badRequest('Select a BS month');

  const range = bsMonthRange(bsYear, bsMonth);
  const current = calculateContractorBill(contractorId, bsYear, bsMonth);
  const savedBill = get<any>(
    'SELECT * FROM contractor_bills WHERE contractor_id = ? AND bs_year = ? AND bs_month = ? ORDER BY id DESC LIMIT 1',
    contractorId, bsYear, bsMonth,
  );
  const savedWorkers = savedBill ? all<any>('SELECT * FROM contractor_bill_workers WHERE bill_id = ?', savedBill.id) : [];
  const savedByEmp = new Map<number, any>(savedWorkers.map((w) => [Number(w.employee_id), w]));
  const finalByEmp = new Map<number, any>(current.workers.map((w) => [Number(w.employeeId), w]));

  const cv = collectCrossVerification({ contractorId, bsYear, bsMonth }, user);
  const openByEmp = new Map<number, number>();
  const resolvedByEmp = new Map<number, number>();
  for (const row of cv.allRows) {
    if (row.status === 'resolved') resolvedByEmp.set(row.employee_id, (resolvedByEmp.get(row.employee_id) ?? 0) + 1);
    else if (row.status === 'new' || row.status === 'under_review') openByEmp.set(row.employee_id, (openByEmp.get(row.employee_id) ?? 0) + 1);
  }

  const conclusion = conclusionRow(contractorId, bsYear, bsMonth);
  const signOff = (conclusion?.status ?? 'Draft') as ConclusionStatus;

  const ids = new Set<number>([...finalByEmp.keys(), ...savedByEmp.keys()]);
  const rows: BillConclusionRow[] = [];
  for (const id of ids) {
    const finalWorker = finalByEmp.get(id);
    const savedWorker = savedByEmp.get(id);
    const originalDays = Number(savedWorker?.paid_days ?? finalWorker?.paidDays ?? 0);
    const finalDays = Number(finalWorker?.paidDays ?? 0);
    const originalAmount = round2(Number(savedWorker?.total ?? finalWorker?.total ?? 0));
    const finalAmount = round2(Number(finalWorker?.total ?? 0));
    rows.push({
      employee_id: id,
      emp_code: finalWorker?.empCode ?? get<{ emp_code: string }>('SELECT emp_code FROM employees WHERE id = ?', id)?.emp_code ?? '',
      employee_name: finalWorker?.name ?? get<{ name: string }>('SELECT name FROM employees WHERE id = ?', id)?.name ?? '',
      department: finalWorker?.department ?? '',
      original_days: round2(originalDays),
      final_days: round2(finalDays),
      days_added: round2(Math.max(0, finalDays - originalDays)),
      days_removed: round2(Math.max(0, originalDays - finalDays)),
      original_amount: originalAmount,
      final_amount: finalAmount,
      difference: round2(finalAmount - originalAmount),
      exceptions_open: openByEmp.get(id) ?? 0,
      exceptions_resolved: resolvedByEmp.get(id) ?? 0,
      sign_off: signOff,
    });
  }
  rows.sort((a, b) => a.emp_code.localeCompare(b.emp_code));

  const totals = {
    employees: rows.length,
    original_days: round2(rows.reduce((s, r) => s + r.original_days, 0)),
    final_days: round2(rows.reduce((s, r) => s + r.final_days, 0)),
    days_added: round2(rows.reduce((s, r) => s + r.days_added, 0)),
    days_removed: round2(rows.reduce((s, r) => s + r.days_removed, 0)),
    original_amount: round2(rows.reduce((s, r) => s + r.original_amount, 0)),
    final_amount: round2(rows.reduce((s, r) => s + r.final_amount, 0)),
    difference: round2(rows.reduce((s, r) => s + r.difference, 0)),
    exceptions_open: rows.reduce((s, r) => s + r.exceptions_open, 0),
  };

  // The card shows what the bill total does, which is the line change plus the
  // service charge and VAT that ride on top of it.
  const hasSavedBill = !!savedBill;
  const originalGrand = round2(Number(savedBill?.grand_total ?? current.grandTotal));
  const finalGrand = round2(current.grandTotal);
  const moneyImpact = round2(finalGrand - originalGrand);
  const daysChangedNoEffect = rows.filter((r) => r.exceptions_resolved > 0 && r.days_added === 0 && r.days_removed === 0).length;

  const search = String(filters.search ?? '').trim().toLowerCase();
  const department = String(filters.department ?? '').trim();
  const change = String(filters.change ?? '').trim();
  let list = rows;
  if (search) list = list.filter((r) => r.emp_code.toLowerCase().includes(search) || r.employee_name.toLowerCase().includes(search));
  if (department) list = list.filter((r) => r.department === department);
  if (change === 'added') list = list.filter((r) => r.days_added > 0);
  else if (change === 'removed') list = list.filter((r) => r.days_removed > 0);
  else if (change === 'changed') list = list.filter((r) => r.days_added > 0 || r.days_removed > 0);

  const departments = [...new Set(rows.map((r) => r.department).filter(Boolean))].sort();

  return {
    contractorId,
    contractor: current.contractor,
    bsYear,
    bsMonth,
    from: range.from,
    to: range.to,
    mode: current.mode,
    hasSavedBill,
    savedBillId: savedBill?.id ?? null,
    billStatus: savedBill?.status ?? null,
    current: {
      subtotal: current.subtotal,
      serviceCharge: current.serviceCharge,
      serviceChargePercent: current.serviceChargePercent,
      vat: current.vat,
      vatPercent: current.vatPercent,
      grandTotal: current.grandTotal,
    },
    original: {
      subtotal: round2(Number(savedBill?.subtotal ?? current.subtotal)),
      serviceCharge: round2(Number(savedBill?.service_charge ?? current.serviceCharge)),
      vat: round2(Number(savedBill?.vat ?? current.vat)),
      grandTotal: originalGrand,
    },
    moneyImpact,
    moneyImpactLabel: `${moneyImpact >= 0 ? '+' : '−'}${money(Math.abs(moneyImpact))}`,
    summary: {
      employees: rows.length,
      exceptionsFound: cv.summary.flagged,
      exceptionsResolved: cv.summary.resolved,
      exceptionsOpen: cv.summary.open,
      daysAdded: totals.days_added,
      daysRemoved: totals.days_removed,
      daysChangedNoEffect,
      moneyImpact,
    },
    signOff,
    signOffDetail: conclusion ?? null,
    departments,
    rows: list,
    totals,
    page: 1,
    pageSize: list.length,
    total: list.length,
  };
}

export function signOffBillConclusion(
  input: { contractorId: number; bsYear: number; bsMonth: number; action: 'review' | 'lock' | 'dispute'; remark?: string },
  user: AuthUser,
  ip?: string,
) {
  const contractorId = Number(input.contractorId);
  const bsYear = Number(input.bsYear);
  const bsMonth = Number(input.bsMonth);
  if (!contractorId) throw badRequest('Select a contractor');
  if (!Number.isInteger(bsYear) || !Number.isInteger(bsMonth)) throw badRequest('Select a BS month');
  if (!['review', 'lock', 'dispute'].includes(input.action)) throw badRequest('Unknown sign-off action');
  const remark = String(input.remark ?? '').trim().slice(0, 400);
  if (!remark) throw badRequest('A reason is required for every sign-off');

  const before = conclusionRow(contractorId, bsYear, bsMonth);
  const status = (before?.status ?? 'Draft') as ConclusionStatus;
  if (status === 'Locked') throw new HttpError(409, 'This conclusion is locked. No further change is allowed.');

  if (input.action === 'review') {
    if (status !== 'Draft' && status !== 'Disputed') throw badRequest('Only a Draft or Disputed conclusion can be reviewed');
  } else if (input.action === 'lock') {
    if (status !== 'Reviewed') throw badRequest('Review the conclusion before locking it');
  }

  const next: ConclusionStatus = input.action === 'review' ? 'Reviewed' : input.action === 'lock' ? 'Locked' : 'Disputed';
  const now = new Date().toISOString();
  const column = input.action === 'review' ? 'reviewed' : input.action === 'lock' ? 'locked' : 'disputed';

  if (before?.id) {
    run(
      `UPDATE bill_conclusions SET status = ?, ${column}_by = ?, ${column}_by_name = ?, ${column}_at = ?, ${column}_remark = ?,
         updated_at = datetime('now') WHERE id = ?`,
      next, user.id, user.username, now, remark, before.id,
    );
  } else {
    run(
      `INSERT INTO bill_conclusions (contractor_id, bs_year, bs_month, status, ${column}_by, ${column}_by_name, ${column}_at, ${column}_remark)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      contractorId, bsYear, bsMonth, next, user.id, user.username, now, remark,
    );
  }

  audit({ user, ip } as any, {
    module: 'bill_conclusion',
    action: input.action === 'review' ? 'review' : input.action === 'lock' ? 'lock' : 'dispute',
    recordType: 'bill_conclusion',
    recordId: `${contractorId}:${bsYear}-${String(bsMonth).padStart(2, '0')}`,
    before: before ? { status: before.status } : { status: 'Draft' },
    after: { status: next, remark },
    remarks: remark,
  });

  return { ok: true, status: next };
}

/** The printable Analysis & Conclusion sheet. Always one page per contractor. */
export async function billConclusionPdf(contractorId: number, bsYear: number, bsMonth: number, user?: AuthUser): Promise<Buffer> {
  const data = billConclusionData(contractorId, bsYear, bsMonth, {}, user);
  const company = settingsMap().company_name || 'Attendance Management System';
  const monthName = `${BS_MONTHS[bsMonth - 1] ?? ''} ${bsYear}`;

  const sheet = get<any>(
    `SELECT uploaded_at, username, file_name FROM attendance_sheets
      WHERE contractor_id = ? AND bs_year = ? AND bs_month = ? AND is_current = 1 ORDER BY id DESC LIMIT 1`,
    contractorId, bsYear, bsMonth,
  );
  const devices = all<any>('SELECT name, last_sync_at FROM devices ORDER BY name');
  const cv = collectCrossVerification({ contractorId, bsYear, bsMonth }, user);
  const resolved = cv.allRows.filter((r) => r.status === 'resolved');
  const sample = resolved.slice(0, 8);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', layout: 'portrait', margin: 36, bufferPages: true });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const left = doc.page.margins.left;
      const width = doc.page.width - left - doc.page.margins.right;

      doc.save();
      doc.rect(24, 24, doc.page.width - 48, doc.page.height - 48).lineWidth(0.7).strokeColor('#1e3a5f').stroke();
      doc.restore();

      doc.save();
      doc.rect(left, 40, width, 46).fill('#1e3a5f');
      doc.restore();
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(13).text(company, left + 10, 50, { width: width - 20 });
      doc.fontSize(10).font('Helvetica').text('Analysis & Conclusion — Biometric, Attendance Sheet and Bill', left + 10, 68, { width: width - 20 });
      doc.fillColor('#0f172a');

      let y = 100;
      const line = (label: string, value: string, bold = false) => {
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#334155').text(label, left, y, { width: 150, continued: false });
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#0f172a').text(value, left + 155, y, { width: width - 155 });
        y += 14;
      };

      line('Contractor', `${data.contractor?.name ?? ''} (${data.contractor?.code ?? ''})`, true);
      line('BS month', `${monthName}   ·   AD ${data.from} to ${data.to}`, true);
      line('Sheet uploaded', sheet ? `${formatNepalDateTime(sheet.uploaded_at)} by ${sheet.username ?? '—'}${sheet.file_name ? ` (${sheet.file_name})` : ''}` : 'No sheet uploaded for this month');
      const syncText = devices.length ? devices.map((d) => `${d.name}: ${d.last_sync_at ? formatNepalDateTime(d.last_sync_at) : 'never'}`).join('   |   ') : 'No devices';
      line('Device sync', syncText);
      y += 6;

      doc.save();
      doc.rect(left, y, width, 1).fill('#cbd5e1');
      doc.restore();
      y += 12;

      doc.font('Helvetica-Bold').fontSize(11).fillColor('#1e3a5f').text('Check numbers', left, y);
      y += 16;
      line('Employees processed', String(data.summary.employees));
      line('Exceptions found', String(data.summary.exceptionsFound));
      line('Exceptions resolved / open', `${data.summary.exceptionsResolved} resolved, ${data.summary.exceptionsOpen} open`);
      line('Days added by corrections', String(data.summary.daysAdded));
      line('Days removed by corrections', String(data.summary.daysRemoved));
      line('Days changed, no total effect', String(data.summary.daysChangedNoEffect));
      line('Net money impact', `Rs ${data.moneyImpactLabel}`, true);
      y += 6;

      doc.save();
      doc.rect(left, y, width, 1).fill('#cbd5e1');
      doc.restore();
      y += 12;

      doc.font('Helvetica-Bold').fontSize(11).fillColor('#1e3a5f').text('Conclusion', left, y);
      y += 16;
      const impactWord = data.moneyImpact > 0 ? 'increased' : data.moneyImpact < 0 ? 'decreased' : 'did not change';
      const paragraph =
        `${data.summary.employees} employee(s) were checked for ${monthName}. ` +
        `${cv.summary.flagged} employee-day(s) did not agree between the machine, the attendance sheet and the bill. ` +
        `${data.summary.exceptionsResolved} of them were fixed and ${data.summary.exceptionsOpen} are still open. ` +
        `The corrections added ${data.summary.daysAdded} day(s) and removed ${data.summary.daysRemoved} day(s). ` +
        `The bill total ${impactWord}${data.moneyImpact === 0 ? '' : ` by Rs ${money(Math.abs(data.moneyImpact))}`}.`;
      doc.font('Helvetica').fontSize(9).fillColor('#0f172a').text(paragraph, left, y, { width, align: 'left' });
      y = doc.y + 12;

      doc.font('Helvetica-Bold').fontSize(11).fillColor('#1e3a5f').text('Resolved exceptions', left, y);
      y += 15;
      doc.fontSize(8);
      if (!sample.length) {
        doc.font('Helvetica').fontSize(9).fillColor('#475569').text('No exception has been resolved for this month.', left, y);
        y += 14;
      } else {
        for (const row of sample) {
          const text = `${row.bs_date} · ${row.emp_code} ${row.employee_name}: ${row.flags.map((f: any) => f.label).join('; ')} — ${row.remark || 'no remark'} (${row.resolved_by_name || '—'})`;
          doc.font('Helvetica').fontSize(8).fillColor('#0f172a').text(text, left, y, { width, lineBreak: true, ellipsis: true, height: 20 });
          y += 18;
        }
        if (resolved.length > sample.length) {
          doc.font('Helvetica').fontSize(8).fillColor('#475569').text(`and ${resolved.length - sample.length} more in the application.`, left, y);
          y += 14;
        }
      }

      y = Math.min(y + 8, doc.page.height - doc.page.margins.bottom - 90);
      doc.save();
      doc.rect(left, y, width, 1).fill('#cbd5e1');
      doc.restore();
      y += 10;

      const detail = data.signOffDetail;
      const stamp = (who?: string | null, at?: string | null) => (who ? `${who} on ${at ? formatNepalDateTime(at) : '—'}` : 'not signed');
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#1e3a5f').text(`Sign-off: ${data.signOff}`, left, y);
      y += 14;
      doc.font('Helvetica').fontSize(8).fillColor('#334155');
      doc.text(`Reviewed by: ${stamp(detail?.reviewed_by_name, detail?.reviewed_at)}`, left, y, { width });
      y += 11;
      doc.text(`Locked by: ${stamp(detail?.locked_by_name, detail?.locked_at)}`, left, y, { width });
      y += 11;
      if (detail?.disputed_by_name) {
        doc.text(`Disputed by: ${stamp(detail.disputed_by_name, detail.disputed_at)}`, left, y, { width });
        y += 11;
      }
      doc.text(`Printed ${formatNepalDateTime(new Date().toISOString())}`, left, y, { width });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
