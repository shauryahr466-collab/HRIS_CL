import { all, get } from '../db';
import { bsMonthRange } from '../lib/dates';

function num(v: any) { return Number(v ?? 0) || 0; }
function roundHalfEven(n: number): number {
  const f = Math.floor(n);
  const frac = n - f;
  if (frac < 0.5) return f;
  if (frac > 0.5) return f + 1;
  return (f % 2 === 0) ? f : f + 1;
}

export function billComparison(contractorId: number, bsYear: number, bsMonth: number) {
  const period = bsMonthRange(bsYear, bsMonth);
  const from = period.from;
  const to = period.to;
  const rule = get<any>('SELECT * FROM contractor_rules WHERE contractor_id = ? ORDER BY id LIMIT 1', contractorId);
  const employees = all<any>('SELECT e.*, d.name AS department FROM employees e LEFT JOIN departments d ON d.id=e.department_id WHERE e.contractor_id = ? AND e.status = \'active\'', contractorId);

  const rows: any[] = [];
  let totalOurPaid = 0, totalTheirPaid = 0, totalOurOt = 0, totalTheirOt = 0, totalOurGross = 0, totalTheirGross = 0;

  for (const emp of employees) {
    const att = all<any>('SELECT * FROM attendance_daily WHERE employee_id = ? AND work_date >= ? AND work_date <= ?', emp.id, from, to);
    let ourPaid = 0;
    let ourOtMin = 0;
    for (const a of att) {
      const code = a.status_code;
      if (code === 'WO') ourPaid += Number(rule?.weekly_off_pay ?? 1);
      else if (code === 'PH') ourPaid += Number(rule?.holiday_pay ?? 1);
      else {
        const c = get<any>('SELECT paid_factor FROM attendance_codes WHERE code = ?', code);
        ourPaid += Number(c?.paid_factor ?? 0);
      }
      ourOtMin += Number(a.ot_minutes ?? 0);
    }
    const recon = all<any>('SELECT final_ot_minutes, status FROM overtime_recon WHERE employee_id = ? AND work_date >= ? AND work_date <= ?', emp.id, from, to);
    let approvedOt = 0, hasApproved = false;
    for (const r of recon) {
      if (r.status === 'approved') { approvedOt += Number(r.final_ot_minutes ?? 0); hasApproved = true; }
    }
    if (hasApproved) ourOtMin = approvedOt;

    const ourOt = ourOtMin / 60;
    const theirPaid = num(emp.payable_days);
    const theirOt = num(emp.ot_hours);

    const monthlyGross = roundHalfEven(num(emp.monthly_gross));
    const daysInMonth = num(emp.days_in_month) || 30;
    const workingHours = num(emp.working_hours) || 8;
    const allowances = num(emp.allowances);
    const adjAmount = num(emp.adj_amount);
    const ssfErPct = num(rule?.ssf_employer_percent ?? 20);
    const otRate = num(rule?.ot_rate ?? 1);

    const grossFor = (paidDays: number, otHours: number) => {
      let basic = 0, otAmount = 0;
      if (monthlyGross > 0) {
        basic = (monthlyGross / daysInMonth) * paidDays;
        const otDays = Math.round((otHours / workingHours) * 100) / 100;
        otAmount = otDays * (monthlyGross / daysInMonth) * otRate;
      } else {
        const dailyWage = num(emp.daily_wage_rate ?? rule?.daily_wage_rate ?? 0);
        basic = dailyWage * paidDays;
        otAmount = otHours * (dailyWage / 8) * otRate;
      }
      const ssfEmployer = rule?.bill_includes_ssf_employer ? basic * ssfErPct / 100 : 0;
      return basic + otAmount + allowances + adjAmount + ssfEmployer;
    };

    const ourGross = grossFor(ourPaid, ourOt);
    const theirGross = grossFor(theirPaid, theirOt);

    const diffPaid = Math.round((ourPaid - theirPaid) * 100) / 100;
    const diffOt = Math.round((ourOt - theirOt) * 100) / 100;
    const diffGross = Math.round((ourGross - theirGross) * 100) / 100;
    const hasDifference = diffPaid !== 0 || diffOt !== 0 || diffGross !== 0;

    rows.push({
      employeeId: emp.id,
      empCode: emp.emp_code,
      name: emp.name,
      department: emp.department,
      ourPaidDays: Math.round(ourPaid * 100) / 100,
      ourOtHours: Math.round(ourOt * 100) / 100,
      ourGross: Math.round(ourGross * 100) / 100,
      theirPaidDays: Math.round(theirPaid * 100) / 100,
      theirOtHours: Math.round(theirOt * 100) / 100,
      theirGross: Math.round(theirGross * 100) / 100,
      diffPaidDays: diffPaid,
      diffOtHours: diffOt,
      diffGross: diffGross,
      hasDifference,
    });

    totalOurPaid += ourPaid;
    totalTheirPaid += theirPaid;
    totalOurOt += ourOt;
    totalTheirOt += theirOt;
    totalOurGross += ourGross;
    totalTheirGross += theirGross;
  }

  return {
    contractorId,
    bsYear,
    bsMonth,
    from,
    to,
    rows,
    totals: {
      ourPaidDays: Math.round(totalOurPaid * 100) / 100,
      theirPaidDays: Math.round(totalTheirPaid * 100) / 100,
      diffPaidDays: Math.round((totalOurPaid - totalTheirPaid) * 100) / 100,
      ourOtHours: Math.round(totalOurOt * 100) / 100,
      theirOtHours: Math.round(totalTheirOt * 100) / 100,
      diffOtHours: Math.round((totalOurOt - totalTheirOt) * 100) / 100,
      ourGross: Math.round(totalOurGross * 100) / 100,
      theirGross: Math.round(totalTheirGross * 100) / 100,
      diffGross: Math.round((totalOurGross - totalTheirGross) * 100) / 100,
    },
    hasDifference: rows.some((r) => r.hasDifference),
  };
}
