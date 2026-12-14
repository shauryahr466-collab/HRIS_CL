import { all, get, run } from '../db';
import { bsMonthRange } from '../lib/dates';

/** Money is rounded to paisa once, at the point it is first printed. */
function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function roundHalfEven(n: number): number {
  const f = Math.floor(n);
  const frac = n - f;
  if (frac < 0.5) return f;
  if (frac > 0.5) return f + 1;
  return (f % 2 === 0) ? f : f + 1;
}
function monthRange(year: number, month: number) {
  // AD month range fallback
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const d = new Date(year, month, 0);
  const to = `${year}-${String(month).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { from, to };
}

export function calculateContractorBill(contractorId: number, bsYear: number, bsMonth: number, adYear?: number, adMonth?: number) {
  const rule = get<any>('SELECT * FROM contractor_rules WHERE contractor_id = ? ORDER BY id LIMIT 1', contractorId);
  const contractor = get<any>('SELECT * FROM contractors WHERE id = ?', contractorId);
  let period;
  if (bsYear && bsMonth) period = bsMonthRange(bsYear, bsMonth);
  else {
    const now = new Date();
    const y = adYear || now.getFullYear();
    const m = adMonth || (now.getMonth() + 1);
    period = monthRange(y, m);
  }
  const from = period.from;
  const to = period.to;

  const employees = all<any>('SELECT e.*, d.name AS department FROM employees e LEFT JOIN departments d ON d.id=e.department_id WHERE e.contractor_id = ? AND e.status = \'active\'', contractorId);
  // Global Security invoices one line per employee at that employee's own
  // monthly unit price. It does not use the ISTS wage/OT/SSF rule path.
  const isGlobal = contractor?.code === 'GSS';

  const billRow = get<any>('SELECT id FROM contractor_bills WHERE contractor_id = ? AND bs_year = ? AND bs_month = ?', contractorId, bsYear, bsMonth);
  const arrearsByEmp = new Map<number, number>();
  if (billRow) {
    const arRows = all<any>('SELECT employee_id, SUM(amount) AS amt FROM contractor_bill_arrears WHERE bill_id = ? GROUP BY employee_id', billRow.id);
    for (const r of arRows) arrearsByEmp.set(Number(r.employee_id), Number(r.amt ?? 0));
  }

  const workers = employees.map((emp) => {
    if (isGlobal) {
      const designation = emp.designation ?? '';
      // The per-employee unit price is only an optional override. The normal
      // path is the rate for the employee's own designation.
      const overridePrice = Number(emp.unit_price ?? 0);
      let unitPrice = overridePrice;
      if (!unitPrice) {
        const rateRow = get<any>(
          'SELECT rate FROM contractor_designation_rates WHERE contractor_id = ? AND designation = ? COLLATE NOCASE',
          contractorId,
          designation,
        );
        unitPrice = Number(rateRow?.rate ?? 0);
      }
      if (!unitPrice) {
        throw new Error(`No designation rate for ${emp.emp_code} (${designation || 'no designation'})`);
      }
      const paidDays = Number(emp.payable_days ?? 0);
      // Fixed divisor 30, whatever the length of the BS month.
      const amount = Math.round((unitPrice * paidDays / 30) * 100) / 100;
      return {
        employeeId: emp.id,
        empCode: emp.emp_code,
        name: emp.name,
        department: emp.department,
        designation,
        unitPrice,
        monthlyGross: 0,
        daysInMonth: 30,
        workingHours: Number(emp.working_hours ?? 8) || 8,
        paidDays,
        otHours: 0,
        basic: amount,
        otAmount: 0,
        allowances: 0,
        adjAmount: 0,
        arrears: 0,
        pf: 0,
        esi: 0,
        ssfEmployee: 0,
        ssfEmployer: 0,
        gratuity: 0,
        bonus: 0,
        serviceCharge: 0,
        gst: 0,
        total: amount,
      };
    }
    const att = all<any>('SELECT * FROM attendance_daily WHERE employee_id = ? AND work_date >= ? AND work_date <= ?', emp.id, from, to);
    let paidDays = 0;
    let otMinutes = 0;
    if (att.length) {
      for (const a of att) {
        const code = a.status_code;
        if (code === 'WO') paidDays += Number(rule?.weekly_off_pay ?? 1);
        else if (code === 'PH') paidDays += Number(rule?.holiday_pay ?? 1);
        else {
          const c = get<any>('SELECT paid_factor FROM attendance_codes WHERE code = ?', code);
          paidDays += Number(c?.paid_factor ?? 0);
        }
        otMinutes += Number(a.ot_minutes ?? 0);
      }
      // use approved OT if available
      const recon = all<any>('SELECT final_ot_minutes, status FROM overtime_recon WHERE employee_id = ? AND work_date >= ? AND work_date <= ?', emp.id, from, to);
      let approvedOt = 0;
      let hasApproved = false;
      for (const r of recon) {
        if (r.status === 'approved') { approvedOt += Number(r.final_ot_minutes ?? 0); hasApproved = true; }
      }
      if (hasApproved) otMinutes = approvedOt;
    } else {
      paidDays = Number(emp.payable_days ?? 0);
      otMinutes = Number(emp.ot_hours ?? 0) * 60;
    }
    if (emp.pay_basis === 'fixed_monthly') {
      paidDays = Number(emp.fixed_pay_days ?? emp.days_in_month ?? 30);
    }

    const otHours = otMinutes / 60;
    const monthlyGross = roundHalfEven(Number(emp.monthly_gross ?? 0));
    const daysInMonth = Number(emp.days_in_month ?? 30) || 30;
    const workingHours = Number(emp.working_hours ?? 8) || 8;
    const divisor = daysInMonth;
    const allowances = Number(emp.allowances ?? 0);
    const adjAmount = Number(emp.adj_amount ?? 0);
    const adjHours = Number(emp.adj_hours ?? 0);
    const basicWage = Number(emp.basic_wage ?? 12170);
    const carriedArrears = arrearsByEmp.get(Number(emp.id)) ?? 0;
    const adjHoursAmount = adjHours * (monthlyGross > 0 ? (monthlyGross / divisor / workingHours) : 0);
    const arrears = adjAmount + adjHoursAmount + carriedArrears;
    let basic = 0;
    let otAmount = 0;
    if (monthlyGross > 0) {
      basic = (monthlyGross / divisor) * paidDays;
      const otDays = Math.round((otHours / workingHours) * 100) / 100;
      otAmount = otDays * (monthlyGross / divisor) * Number(rule?.ot_rate ?? 1);
    } else {
      const dailyWage = Number(emp.daily_wage_rate ?? rule?.daily_wage_rate ?? 0);
      basic = dailyWage * paidDays;
      otAmount = otHours * (dailyWage / 8) * Number(rule?.ot_rate ?? 1);
    }

    const pfPct = Number(rule?.pf_percent ?? 0);
    const esiPct = Number(rule?.esi_percent ?? 0);
    const bonusPct = Number(rule?.bonus_percent ?? 0);
    const scPct = Number(rule?.service_charge_percent ?? 0);
    const gstPct = Number(rule?.gst_percent ?? 0);

    const pfOn = rule?.pf_on ?? 'basic';
    const esiOn = rule?.esi_on ?? 'basic';
    const bonusOn = rule?.bonus_on ?? 'basic';
    const scOn = rule?.service_charge_on ?? 'basic';
    const gstOn = rule?.gst_on ?? 'basic';

    const baseFor = (on: string) => on === 'basic_ot' ? basic + otAmount : basic;

    const pf = rule?.bill_includes_pf ? (baseFor(pfOn) * pfPct / 100) : 0;
    const esi = rule?.bill_includes_esi ? (baseFor(esiOn) * esiPct / 100) : 0;
    const bonus = rule?.bill_includes_bonus ? (baseFor(bonusOn) * bonusPct / 100) : 0;
    const serviceCharge = rule?.bill_includes_service_charge ? (baseFor(scOn) * scPct / 100) : 0;
    const gst = rule?.bill_includes_gst ? (baseFor(gstOn) * gstPct / 100) : 0;

    const ssfEmpPct = Number(rule?.ssf_employee_percent ?? 11);
    const ssfErPct = Number(rule?.ssf_employer_percent ?? 20);
    const gratuityPct = Number(rule?.gratuity_percent ?? 8.33);
    const ssfBase = (paidDays / 30);
    const ssfEmployee = rule?.bill_includes_ssf_employee ? (basicWage * ssfEmpPct / 100 * ssfBase) : 0;
    const ssfEmployer = rule?.bill_includes_ssf_employer ? (basicWage * ssfErPct / 100 * ssfBase) : 0;
    const gratuity = rule?.bill_includes_gratuity ? (basic * gratuityPct / 100) : 0;

    const total = basic + otAmount + allowances + arrears + pf + esi + bonus + serviceCharge + gst + ssfEmployer + gratuity;

    return {
      employeeId: emp.id,
      empCode: emp.emp_code,
      name: emp.name,
      department: emp.department,
      designation: emp.designation ?? null,
      unitPrice: 0,
      monthlyGross: Math.round(monthlyGross * 100) / 100,
      daysInMonth,
      workingHours,
      paidDays,
      otHours: Math.round(otHours * 100) / 100,
      basic: Math.round(basic * 100) / 100,
      otAmount: Math.round(otAmount * 100) / 100,
      allowances: Math.round(allowances * 100) / 100,
      adjAmount: Math.round(adjAmount * 100) / 100,
      arrears: Math.round(arrears * 100) / 100,
      pf: Math.round(pf * 100) / 100,
      esi: Math.round(esi * 100) / 100,
      ssfEmployee: Math.round(ssfEmployee * 100) / 100,
      ssfEmployer: Math.round(ssfEmployer * 100) / 100,
      gratuity: Math.round(gratuity * 100) / 100,
      bonus: Math.round(bonus * 100) / 100,
      serviceCharge: Math.round(serviceCharge * 100) / 100,
      gst: Math.round(gst * 100) / 100,
      total: Math.round(total * 100) / 100,
    };
  });

  const totalDays = workers.reduce((s, w) => s + w.paidDays, 0);
  const totalOtHours = workers.reduce((s, w) => s + w.otHours, 0);
  // The gross is the sum of the rounded line totals: exactly the number printed
  // on the bill. Every figure below is built from the line above it and rounded
  // once, so the printed lines always add up to the grand total. The service
  // charge must never be worked out from a second, different sum.
  const subtotal = round2(workers.reduce((s, w) => s + w.total, 0));
  let scPercent: number;
  let serviceCharge: number;
  let vatPercent: number;
  let vat: number;
  let grandTotal: number;
  if (isGlobal) {
    // Global Security invoice: subtotal, then VAT 13%, then grand total. No service charge.
    scPercent = 0;
    serviceCharge = 0;
    vatPercent = 13;
    vat = round2(subtotal * vatPercent / 100);
    grandTotal = round2(subtotal + vat);
  } else {
    scPercent = Number(rule?.invoice_service_charge_percent ?? 6.5);
    // Base: the printed gross (subtotal), never an unrounded or second sum.
    serviceCharge = round2(subtotal * scPercent / 100);
    vatPercent = Number(rule?.vat_percent ?? 0);
    vat = rule?.bill_includes_vat ? round2((subtotal + serviceCharge) * vatPercent / 100) : 0;
    grandTotal = round2(subtotal + serviceCharge + vat);
  }

  return {
    contractor,
    rule,
    from,
    to,
    bsYear,
    bsMonth,
    workers,
    totalDays: Math.round(totalDays * 100) / 100,
    totalOtHours: Math.round(totalOtHours * 100) / 100,
    mode: isGlobal ? 'global' : 'ists',
    subtotal,
    serviceCharge,
    serviceChargePercent: scPercent,
    vat,
    vatPercent,
    grandTotal,
  };
}


export function carryArrearsToNextMonth(contractorId: number, fromBsYear: number, fromBsMonth: number, toBsYear: number, toBsMonth: number, userId?: number) {
  const fromBill = get<any>('SELECT id FROM contractor_bills WHERE contractor_id = ? AND bs_year = ? AND bs_month = ?', contractorId, fromBsYear, fromBsMonth);
  if (!fromBill) throw new Error('Source bill not found');
  let toBill = get<any>('SELECT id FROM contractor_bills WHERE contractor_id = ? AND bs_year = ? AND bs_month = ?', contractorId, toBsYear, toBsMonth);
  if (!toBill) {
    const data = calculateContractorBill(contractorId, toBsYear, toBsMonth);
    const r = run(
      `INSERT INTO contractor_bills (contractor_id, bs_year, bs_month, ad_from, ad_to, status, worker_count, total_days, total_ot_hours, subtotal, service_charge, service_charge_percent, vat, vat_percent, grand_total, created_by)
       VALUES (?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      contractorId, toBsYear, toBsMonth, data.from, data.to, data.workers.length, data.totalDays, data.totalOtHours, data.subtotal, data.serviceCharge, data.serviceChargePercent, data.vat, data.vatPercent, data.grandTotal, userId ?? null,
    );
    const billId = Number(r.lastInsertRowid);
    for (const w of data.workers) {
      run(
        `INSERT INTO contractor_bill_workers (bill_id, employee_id, paid_days, designation, unit_price, ot_hours, basic, ot_amount, pf, esi, ssf_employee, ssf_employer, gratuity, bonus, service_charge, gst, total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        billId, w.employeeId, w.paidDays, w.designation ?? null, w.unitPrice ?? 0, w.otHours, w.basic, w.otAmount, w.pf, w.esi, w.ssfEmployee, w.ssfEmployer, w.gratuity, w.bonus, w.serviceCharge, w.gst, w.total,
      );
    }
    toBill = { id: billId };
  }
  const rows = all<any>('SELECT employee_id, SUM(amount) AS amt FROM contractor_bill_arrears WHERE bill_id = ? GROUP BY employee_id', fromBill.id);
  let carried = 0;
  for (const r of rows) {
    run(
      `INSERT INTO contractor_bill_arrears (bill_id, employee_id, amount, source_bs_year, source_bs_month, carried_by, carried_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
      toBill.id, r.employee_id, r.amt, fromBsYear, fromBsMonth, userId ?? null,
    );
    carried++;
  }
  return { fromBillId: fromBill.id, toBillId: toBill.id, carried };
}
