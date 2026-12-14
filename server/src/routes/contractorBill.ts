import { Router } from 'express';
import { ah, badRequest, str } from '../lib/http';
import { requirePermission } from '../auth';
import { get, run, all } from '../db';
import { calculateContractorBill, carryArrearsToNextMonth } from '../services/contractorBill';
import { billComparison } from '../services/billComparison';
import { pdfBuffer } from '../services/export';
import { multiSheetWorkbook } from '../services/export';
import { formatBsDate } from '../lib/dates';
import { money } from '../lib/money';

const router = Router();

router.get('/contractor-bills/calculate', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const contractorId = Number(req.query.contractorId);
  if (!contractorId) throw badRequest('contractorId required');
  const bsYear = req.query.bsYear ? Number(req.query.bsYear) : 0;
  const bsMonth = req.query.bsMonth ? Number(req.query.bsMonth) : 0;
  const data = calculateContractorBill(contractorId, bsYear, bsMonth, Number(req.query.year) || undefined, Number(req.query.month) || undefined);
  res.json(data);
}));

router.get('/contractor-bills/compare', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const contractorId = Number(req.query.contractorId);
  if (!contractorId) throw badRequest('contractorId required');
  const bsYear = Number(req.query.bsYear);
  const bsMonth = Number(req.query.bsMonth);
  if (!bsYear || !bsMonth) throw badRequest('bsYear and bsMonth required');
  res.json(billComparison(contractorId, bsYear, bsMonth));
}));

router.post('/contractor-bills', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const contractorId = Number(req.body?.contractorId);
  const bsYear = Number(req.body?.bsYear);
  const bsMonth = Number(req.body?.bsMonth);
  const data = calculateContractorBill(contractorId, bsYear, bsMonth, undefined, undefined);
  const r = run(
    `INSERT INTO contractor_bills (contractor_id, bs_year, bs_month, ad_from, ad_to, status, worker_count, total_days, total_ot_hours, subtotal, service_charge, service_charge_percent, vat, vat_percent, grand_total, created_by)
     VALUES (?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    contractorId, bsYear, bsMonth, data.from, data.to, data.workers.length, data.totalDays, data.totalOtHours, data.subtotal, data.serviceCharge, data.serviceChargePercent, data.vat, data.vatPercent, data.grandTotal, req.user!.id,
  );
  const billId = Number(r.lastInsertRowid);
  for (const w of data.workers) {
    run(
      `INSERT INTO contractor_bill_workers (bill_id, employee_id, paid_days, designation, unit_price, ot_hours, basic, ot_amount, pf, esi, ssf_employee, ssf_employer, gratuity, bonus, service_charge, gst, total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      billId, w.employeeId, w.paidDays, w.designation ?? null, w.unitPrice ?? 0, w.otHours, w.basic, w.otAmount, w.pf, w.esi, w.ssfEmployee, w.ssfEmployer, w.gratuity, w.bonus, w.serviceCharge, w.gst, w.total,
    );
  }
  run(`INSERT INTO contractor_bill_status_history (bill_id, from_status, to_status, changed_by, remarks) VALUES (?, NULL, 'Draft', ?, 'created')`, billId, req.user!.id);
  res.status(201).json({ id: billId });
}));

router.get('/contractor-bills/:id', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const id = Number(req.params.id);
  const bill = get<any>('SELECT * FROM contractor_bills WHERE id = ?', id);
  if (!bill) throw badRequest('Bill not found');
  const workers = all<any>('SELECT * FROM contractor_bill_workers WHERE bill_id = ?', id);
  const history = all<any>('SELECT * FROM contractor_bill_status_history WHERE bill_id = ? ORDER BY id', id);
  res.json({ bill, workers, history });
}));

router.post('/contractor-bills/:id/status', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const bill = get<any>('SELECT * FROM contractor_bills WHERE id = ?', id);
  if (!bill) throw badRequest('Bill not found');
  const to = String(req.body?.status);
  const allowed = ['Draft', 'Under Verification', 'Verified', 'Disputed', 'Approved for Payment'];
  if (!allowed.includes(to)) throw badRequest('Unknown status');
  if (to === 'Verified') {
    if (!['Super Admin', 'HR Administrator'].includes(req.user?.roleName ?? '')) throw badRequest('Only HR Administrator may verify');
    const y = Number(bill.ad_from.slice(0, 4));
    const m = Number(bill.ad_from.slice(5, 7));
    const lock = get<any>('SELECT status FROM attendance_month_locks WHERE year = ? AND month = ?', y, m);
    if (!lock || lock.status !== 'locked') throw badRequest('Month must be locked before verification');
    const cmp = billComparison(bill.contractor_id, bill.bs_year, bill.bs_month);
    if (cmp.hasDifference) {
      const remarks = String(req.body?.remarks ?? '').trim();
      if (!remarks) throw badRequest('A reason is required to verify a bill with differences');
    }
  }
  const from = bill.status;
  run(`UPDATE contractor_bills SET status = ?, updated_at = datetime('now') WHERE id = ?`, to, id);
  run(`INSERT INTO contractor_bill_status_history (bill_id, from_status, to_status, changed_by, remarks) VALUES (?, ?, ?, ?, ?)`, id, from, to, req.user!.id, req.body?.remarks ?? null);
  res.json({ ok: true });
}));

router.post('/contractor-bills/:id/carry-arrears', requirePermission('reconciliation', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const bill = get<any>('SELECT * FROM contractor_bills WHERE id = ?', id);
  if (!bill) throw badRequest('Bill not found');
  const toYear = Number(req.body?.toBsYear ?? req.body?.to_bs_year ?? bill.bs_year);
  const toMonth = Number(req.body?.toBsMonth ?? req.body?.to_bs_month ?? bill.bs_month + 1);
  const res2 = carryArrearsToNextMonth(bill.contractor_id, bill.bs_year, bill.bs_month, toYear, toMonth, req.user!.id);
  res.json(res2);
}));

router.get('/contractor-bills/:id/pdf', requirePermission('reconciliation', 'view'), ah(async (req, res) => {
  const id = Number(req.params.id);
  const bill = get<any>('SELECT * FROM contractor_bills WHERE id = ?', id);
  if (!bill) throw badRequest('Bill not found');
  const workers = all<any>('SELECT * FROM contractor_bill_workers WHERE bill_id = ?', id);
  const contractor = get<any>('SELECT name, code FROM contractors WHERE id = ?', bill.contractor_id);
  const isGlobal = contractor?.code === 'GSS';
  let cols: any[];
  let rows: any[];
  let totals: any;
  let meta: string[];
  if (isGlobal) {
    // One line per employee: Name, Employee Code, Quantity (days), Unit Price, Amount.
    cols = [
      { key: 'name', header: 'Name', width: 16 },
      { key: 'emp_code', header: 'Employee Code', width: 10 },
      { key: 'designation', header: 'Designation', width: 12 },
      { key: 'quantity', header: 'Quantity (days)', width: 10 },
      { key: 'unit_price', header: 'Unit Price', width: 10, money: true },
      { key: 'amount', header: 'Amount', width: 11, money: true },
    ];
    rows = workers.map((w: any) => {
      const emp = get<any>('SELECT emp_code, name, unit_price FROM employees WHERE id = ?', w.employee_id);
      return {
        name: emp?.name,
        emp_code: emp?.emp_code,
        designation: w.designation ?? emp?.designation,
        quantity: w.paid_days,
        unit_price: Number(w.unit_price) || Number(emp?.unit_price) || 0,
        amount: w.basic,
      };
    });
    totals = { name: 'Subtotal', quantity: bill.total_days, amount: bill.subtotal };
    meta = [
      `Contractor: ${contractor?.name}`,
      `Period: ${bill.ad_from} to ${bill.ad_to}`,
      `Subtotal: ${money(bill.subtotal)}   Service charge: ${money(bill.service_charge)}`,
      `VAT ${bill.vat_percent ?? 13}%: ${money(bill.vat)}   Grand total: ${money(bill.grand_total)}`,
    ];
  } else {
    cols = [
      { key: 'emp_code', header: 'Code', width: 8 },
      { key: 'name', header: 'Name', width: 14 },
      { key: 'paid_days', header: 'Paid days', width: 8 },
      { key: 'ot_hours', header: 'OT hrs', width: 7 },
      { key: 'basic', header: 'Basic', width: 9, money: true },
      { key: 'ot_amount', header: 'OT amt', width: 9, money: true },
      { key: 'ssf_employee', header: 'SSF emp', width: 9, money: true },
      { key: 'ssf_employer', header: 'SSF er', width: 9, money: true },
      { key: 'gratuity', header: 'Gratuity', width: 9, money: true },
      { key: 'total', header: 'Total', width: 9, money: true },
    ];
    rows = workers.map((w: any) => ({
      emp_code: get<any>('SELECT emp_code, name FROM employees WHERE id = ?', w.employee_id)?.emp_code,
      name: get<any>('SELECT name FROM employees WHERE id = ?', w.employee_id)?.name,
      paid_days: w.paid_days,
      ot_hours: w.ot_hours,
      basic: w.basic,
      ot_amount: w.ot_amount,
      ssf_employee: w.ssf_employee,
      ssf_employer: w.ssf_employer,
      gratuity: w.gratuity,
      total: w.total,
    }));
    totals = { name: 'Total', paid_days: bill.total_days, ot_hours: bill.total_ot_hours, total: bill.grand_total };
    meta = [
      `Contractor: ${contractor?.name}`,
      `Period: ${bill.ad_from} to ${bill.ad_to}`,
      `Subtotal: ${money(bill.subtotal ?? bill.grand_total)}   Service charge: ${money(bill.service_charge ?? 0)}`,
      `VAT ${bill.vat_percent ?? 13}%: ${money(bill.vat ?? 0)}   Grand total: ${money(bill.grand_total)}`,
    ];
  }
  const buf = await pdfBuffer({
    title: `Contractor Bill - ${bill.bs_year}/${bill.bs_month}`,
    company: 'Factory',
    columns: cols,
    rows,
    totals,
    meta,
  });
  const fname = `contractor-bill-${bill.bs_year}-${bill.bs_month}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
  res.send(buf);
}));

router.get('/contractor-bills/:id/excel', requirePermission('reconciliation', 'view'), ah(async (req, res) => {
  const id = Number(req.params.id);
  const bill = get<any>('SELECT * FROM contractor_bills WHERE id = ?', id);
  if (!bill) throw badRequest('Bill not found');
  const workers = all<any>('SELECT * FROM contractor_bill_workers WHERE bill_id = ?', id);
  const contractor = get<any>('SELECT name, code FROM contractors WHERE id = ?', bill.contractor_id);
  const isGlobal = contractor?.code === 'GSS';
  let sheets: any[];
  if (isGlobal) {
    // One line per employee: Name, Employee Code, Quantity (days), Unit Price, Amount.
    const rows = workers.map((w: any) => {
      const emp = get<any>('SELECT emp_code, name, unit_price FROM employees WHERE id = ?', w.employee_id);
      return {
        name: emp?.name,
        code: emp?.emp_code,
        designation: w.designation ?? emp?.designation,
        quantity: w.paid_days,
        unitPrice: Number(w.unit_price) || Number(emp?.unit_price) || 0,
        amount: w.basic,
      };
    });
    sheets = [
      { sheetName: 'Bill', title: `Contractor Bill ${bill.bs_year}/${bill.bs_month}`, columns: [{ key: 'name', header: 'Name' }, { key: 'code', header: 'Employee Code' }, { key: 'designation', header: 'Designation' }, { key: 'quantity', header: 'Quantity (days)' }, { key: 'unitPrice', header: 'Unit Price', money: true }, { key: 'amount', header: 'Amount', money: true }], rows },
      { sheetName: 'Totals', title: 'Bill Totals', columns: [{ key: 'label', header: 'Line' }, { key: 'value', header: 'Amount', money: true }], rows: [{ label: 'Subtotal', value: bill.subtotal }, { label: `VAT ${bill.vat_percent ?? 13}%`, value: bill.vat }, { label: 'Grand total', value: bill.grand_total }] },
    ];
  } else {
    const billRows = workers.map((w: any) => {
      const emp = get<any>('SELECT emp_code, name FROM employees WHERE id = ?', w.employee_id);
      return { code: emp?.emp_code, name: emp?.name, paidDays: w.paid_days, otHours: w.ot_hours, basic: w.basic, otAmount: w.ot_amount, ssfEmployee: w.ssf_employee, ssfEmployer: w.ssf_employer, gratuity: w.gratuity, bonus: w.bonus, serviceCharge: w.service_charge, gst: w.gst, total: w.total };
    });
    const detailRows = workers.map((w: any) => {
      const emp = get<any>('SELECT emp_code, name FROM employees WHERE id = ?', w.employee_id);
      return { code: emp?.emp_code, name: emp?.name, paidDays: w.paid_days, otHours: w.ot_hours, basic: w.basic, otAmount: w.ot_amount, ssfEmployee: w.ssf_employee, ssfEmployer: w.ssf_employer, gratuity: w.gratuity, bonus: w.bonus, serviceCharge: w.service_charge, gst: w.gst, total: w.total };
    });
    sheets = [
      { sheetName: 'Bill', title: `Contractor Bill ${bill.bs_year}/${bill.bs_month}`, columns: [{ key: 'code', header: 'Code' }, { key: 'name', header: 'Name' }, { key: 'paidDays', header: 'Paid days' }, { key: 'otHours', header: 'OT hrs' }, { key: 'basic', header: 'Basic', money: true }, { key: 'otAmount', header: 'OT amt', money: true }, { key: 'ssfEmployee', header: 'SSF emp', money: true }, { key: 'ssfEmployer', header: 'SSF er', money: true }, { key: 'gratuity', header: 'Gratuity', money: true }, { key: 'bonus', header: 'Bonus', money: true }, { key: 'serviceCharge', header: 'SC', money: true }, { key: 'gst', header: 'GST', money: true }, { key: 'total', header: 'Total', money: true }], rows: billRows },
      { sheetName: 'Worker Detail', title: 'Worker Detail', columns: [{ key: 'code', header: 'Code' }, { key: 'name', header: 'Name' }, { key: 'paidDays', header: 'Paid days' }, { key: 'otHours', header: 'OT hrs' }, { key: 'basic', header: 'Basic', money: true }, { key: 'otAmount', header: 'OT amt', money: true }, { key: 'ssfEmployee', header: 'SSF emp', money: true }, { key: 'ssfEmployer', header: 'SSF er', money: true }, { key: 'gratuity', header: 'Gratuity', money: true }, { key: 'bonus', header: 'Bonus', money: true }, { key: 'serviceCharge', header: 'SC', money: true }, { key: 'gst', header: 'GST', money: true }, { key: 'total', header: 'Total', money: true }], rows: detailRows },
      { sheetName: 'Totals', title: 'Bill Totals', columns: [{ key: 'label', header: 'Line' }, { key: 'value', header: 'Amount', money: true }], rows: [{ label: 'Subtotal', value: bill.subtotal ?? bill.grand_total }, { label: 'Service charge', value: bill.service_charge ?? 0 }, { label: 'Total after service charge', value: (bill.subtotal ?? 0) + (bill.service_charge ?? 0) }, { label: 'VAT', value: bill.vat ?? 0 }, { label: 'Grand total', value: bill.grand_total }] },
    ];
  }
  const buf = await multiSheetWorkbook(sheets);
  const fname = `contractor-bill-${bill.bs_year}-${bill.bs_month}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
  res.send(buf);
}));

router.get('/contractor-bills/:id/drilldown', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const id = Number(req.params.id);
  const bill = get<any>('SELECT * FROM contractor_bills WHERE id = ?', id);
  if (!bill) throw badRequest('Bill not found');
  const employeeId = Number(req.query.employeeId);
  const worker = get<any>('SELECT * FROM contractor_bill_workers WHERE bill_id = ? AND employee_id = ?', id, employeeId);
  if (!worker) throw badRequest('Worker not in bill');
  const att = all<any>('SELECT work_date, status_code, ot_minutes FROM attendance_daily WHERE employee_id = ? AND work_date >= ? AND work_date <= ? ORDER BY work_date', employeeId, bill.ad_from, bill.ad_to);
  res.json({ bill, worker, attendance: att });
}));

router.get('/contractor-bills-strip', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const contractorId = Number(req.query.contractorId);
  const bsYear = Number(req.query.bsYear);
  const bsMonth = Number(req.query.bsMonth);
  const data = bsYear && bsMonth ? (require('../lib/dates') as any).bsMonthRange(bsYear, bsMonth) : null;
  const from = data?.from;
  const where = contractorId ? 'WHERE contractor_id = ?' : 'WHERE 1=1';
  const params = contractorId ? [contractorId] : [];
  const draft = get<{ c: number }>(`SELECT COUNT(*) AS c FROM contractor_bills ${where} AND status='Draft'`.replace('AND', 'AND'), ...params)?.c ?? 0;
  const under = get<{ c: number }>(`SELECT COUNT(*) AS c FROM contractor_bills ${where} AND status='Under Verification'`, ...params)?.c ?? 0;
  const verified = get<{ c: number }>(`SELECT COUNT(*) AS c FROM contractor_bills ${where} AND status='Verified'`, ...params)?.c ?? 0;
  const waiting = get<{ c: number }>(`SELECT COALESCE(SUM(grand_total),0) AS c FROM contractor_bills ${where} AND status IN ('Draft','Under Verification')`, ...params)?.c ?? 0;
  res.json({ draft, under, verified, waiting });
}));

export default router;
