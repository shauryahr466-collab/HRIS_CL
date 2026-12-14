import { Router } from 'express';
import { ah, badRequest } from '../lib/http';
import { requirePermission } from '../auth';
import { get } from '../db';
import { calculatePayrollSheet } from '../services/payrollSheet';
import { pdfBuffer } from '../services/export';
import { multiSheetWorkbook } from '../services/export';
import { bsMonthLabel } from '../lib/dates';

const router = Router();

router.get('/payroll-sheet', requirePermission('reconciliation', 'view'), ah((req, res) => {
  const contractorId = Number(req.query.contractorId);
  if (!contractorId) throw badRequest('contractorId required');
  const bsYear = Number(req.query.bsYear);
  const bsMonth = Number(req.query.bsMonth);
  if (!bsYear || !bsMonth) throw badRequest('bsYear and bsMonth required');
  const departmentId = req.query.departmentId ? Number(req.query.departmentId) : undefined;
  const search = req.query.search ? String(req.query.search) : undefined;
  res.json(calculatePayrollSheet(contractorId, bsYear, bsMonth, departmentId, search));
}));

router.get('/payroll-sheet/pdf', requirePermission('reconciliation', 'view'), ah(async (req, res) => {
  const contractorId = Number(req.query.contractorId);
  const bsYear = Number(req.query.bsYear);
  const bsMonth = Number(req.query.bsMonth);
  const data = calculatePayrollSheet(contractorId, bsYear, bsMonth, req.query.departmentId ? Number(req.query.departmentId) : undefined, req.query.search ? String(req.query.search) : undefined);
  const cols = [
    { key: 'empCode', header: 'Code', width: 8 },
    { key: 'name', header: 'Name', width: 14 },
    { key: 'monthlySalary', header: 'Monthly', width: 10, money: true },
    { key: 'dayPay', header: 'Day pay', width: 9, money: true },
    { key: 'paidDays', header: 'Paid days', width: 9 },
    { key: 'salary', header: 'Salary', width: 10, money: true },
    { key: 'otHours', header: 'OT hrs', width: 9 },
    { key: 'otAmount', header: 'OT amt', width: 9, money: true },
    { key: 'ssfEmployee', header: 'SSF emp', width: 9, money: true },
    { key: 'netPay', header: 'Net pay', width: 10, money: true },
  ];
  const rows = data.rows.map((r: any) => ({ empCode: r.empCode, name: r.name, monthlySalary: r.monthlySalary, dayPay: r.dayPay, paidDays: r.paidDays, salary: r.salary, otHours: r.otHours, otAmount: r.otAmount, ssfEmployee: r.ssfEmployee, netPay: r.netPay }));
  const buf = await pdfBuffer({
    title: `Payroll Sheet - ${bsMonthLabel(data.adFrom)}`,
    company: 'Factory',
    columns: cols,
    rows,
    totals: { name: 'Total', paidDays: data.totals.paidDays, salary: data.totals.salary, otAmount: data.totals.otAmount, ssfEmployee: data.totals.ssfEmployee, netPay: data.totals.netPay },
    meta: [`Contractor: ${data.contractor?.name}`, `Period: ${data.adFrom} to ${data.adTo}`, `Days in month: ${data.daysInMonth}`],
  });
  const fname = `payroll-sheet-${data.bsYear}-${data.bsMonth}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
  res.send(buf);
}));

router.get('/payroll-sheet/excel', requirePermission('reconciliation', 'view'), ah(async (req, res) => {
  const contractorId = Number(req.query.contractorId);
  const bsYear = Number(req.query.bsYear);
  const bsMonth = Number(req.query.bsMonth);
  const data = calculatePayrollSheet(contractorId, bsYear, bsMonth, req.query.departmentId ? Number(req.query.departmentId) : undefined, req.query.search ? String(req.query.search) : undefined);
  const rows = data.rows.map((r: any) => ({ code: r.empCode, name: r.name, department: r.department, monthlySalary: r.monthlySalary, dayPay: r.dayPay, paidDays: r.paidDays, salary: r.salary, otHours: r.otHours, otAmount: r.otAmount, ssfEmployee: r.ssfEmployee, otherDeduction: r.otherDeduction, netPay: r.netPay }));
  const buf = await multiSheetWorkbook([
    { sheetName: 'Payroll', title: `Payroll Sheet ${data.bsYear}/${data.bsMonth}`, columns: [
      { key: 'code', header: 'Code' }, { key: 'name', header: 'Name' }, { key: 'department', header: 'Department' },
      { key: 'monthlySalary', header: 'Monthly salary', money: true }, { key: 'dayPay', header: 'One day pay', money: true }, { key: 'paidDays', header: 'Paid days' },
      { key: 'salary', header: 'Salary', money: true }, { key: 'otHours', header: 'OT hrs' }, { key: 'otAmount', header: 'OT amt', money: true },
      { key: 'ssfEmployee', header: 'SSF emp', money: true }, { key: 'otherDeduction', header: 'Other deduction', money: true }, { key: 'netPay', header: 'Net pay', money: true },
    ], rows },
  ]);
  const fname = `payroll-sheet-${data.bsYear}-${data.bsMonth}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
  res.send(buf);
}));

export default router;
