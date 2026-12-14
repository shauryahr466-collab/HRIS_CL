import { all, get } from '../db';
import { bsMonthRange } from '../lib/dates';

export function calculatePayrollSheet(contractorId: number, bsYear: number, bsMonth: number, departmentId?: number, search?: string) {
  const rule = get<any>('SELECT * FROM contractor_rules WHERE contractor_id = ? ORDER BY id LIMIT 1', contractorId);
  const contractor = get<any>('SELECT * FROM contractors WHERE id = ?', contractorId);
  const period = bsMonthRange(bsYear, bsMonth);
  const from = period.from;
  const to = period.to;
  const daysInMonth = period.days;

  let sql = `SELECT e.*, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.contractor_id = ? AND e.status = 'active'`;
  const params: any[] = [contractorId];
  if (departmentId) { sql += ' AND e.department_id = ?'; params.push(departmentId); }
  if (search) { sql += ' AND (e.name LIKE ? OR e.emp_code LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }
  sql += ' ORDER BY e.name COLLATE NOCASE';
  const employees = all<any>(sql, ...params);

  const rows = employees.map((emp) => {
    const dailyWage = Number(emp.daily_wage_rate ?? rule?.daily_wage_rate ?? 0);
    const monthlySalary = dailyWage * daysInMonth;
    const dayPay = daysInMonth > 0 ? monthlySalary / daysInMonth : 0;

    const att = all<any>('SELECT * FROM attendance_daily WHERE employee_id = ? AND work_date >= ? AND work_date <= ?', emp.id, from, to);
    let paidDays = 0;
    let otMinutes = 0;
    for (const a of att) {
      const code = a.status_code;
      if (code === 'P') paidDays += 1;
      else if (code === 'H') paidDays += 0.5;
      else if (code === 'WO') paidDays += Number(rule?.weekly_off_pay ?? 1);
      else if (code === 'PH') paidDays += Number(rule?.holiday_pay ?? 1);
      else if (code === 'FP') paidDays += 1;
      otMinutes += Number(a.ot_minutes ?? 0);
    }
    const recon = all<any>('SELECT final_ot_minutes, status FROM overtime_recon WHERE employee_id = ? AND work_date >= ? AND work_date <= ?', emp.id, from, to);
    let approvedOt = 0;
    let hasApproved = false;
    for (const r of recon) {
      if (r.status === 'approved') { approvedOt += Number(r.final_ot_minutes ?? 0); hasApproved = true; }
    }
    if (hasApproved) otMinutes = approvedOt;

    const otHours = otMinutes / 60;
    const salary = Math.round(dayPay * paidDays * 100) / 100;
    const otAmount = Math.round(otHours * (dailyWage / 8) * Number(rule?.ot_rate ?? 1) * 100) / 100;

    const ssfEmpPct = Number(rule?.ssf_employee_percent ?? 11);
    const ssfEmployee = rule?.bill_includes_ssf_employee ? Math.round(salary * ssfEmpPct / 100 * 100) / 100 : 0;
    const otherDeduction = 0;
    const netPay = Math.round((salary + otAmount - ssfEmployee - otherDeduction) * 100) / 100;

    return {
      employeeId: emp.id,
      empCode: emp.emp_code,
      name: emp.name,
      department: emp.department,
      monthlySalary: Math.round(monthlySalary * 100) / 100,
      dayPay: Math.round(dayPay * 100) / 100,
      daysInMonth,
      paidDays: Math.round(paidDays * 100) / 100,
      salary,
      otHours: Math.round(otHours * 100) / 100,
      otAmount,
      ssfEmployee,
      otherDeduction,
      netPay,
    };
  });

  const totals = {
    count: rows.length,
    paidDays: Math.round(rows.reduce((s, r) => s + r.paidDays, 0) * 100) / 100,
    salary: Math.round(rows.reduce((s, r) => s + r.salary, 0) * 100) / 100,
    otAmount: Math.round(rows.reduce((s, r) => s + r.otAmount, 0) * 100) / 100,
    ssfEmployee: Math.round(rows.reduce((s, r) => s + r.ssfEmployee, 0) * 100) / 100,
    otherDeduction: Math.round(rows.reduce((s, r) => s + r.otherDeduction, 0) * 100) / 100,
    netPay: Math.round(rows.reduce((s, r) => s + r.netPay, 0) * 100) / 100,
  };

  return {
    contractor,
    rule,
    bsYear,
    bsMonth,
    adFrom: from,
    adTo: to,
    daysInMonth,
    rows,
    totals,
  };
}
