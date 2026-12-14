import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { UPLOAD_DIR } from '../config';
import { all, get, run, tx } from '../db';
import { can, requireAuth, requirePermission } from '../auth';
import { ah, badRequest, notFound, optStr, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { assertEmployeeInScope, employeeScope } from '../lib/scope';
import { isDateString } from '../lib/dates';
import { remapPunches } from '../services/punches';
import { resolveEmployeeRefs } from '../services/masters';

const router = Router();

const WORK_LOCATIONS = ['Factory', 'Mines'];
const SKILL_CATEGORIES = ['Skilled', 'Semi-skilled', 'Unskilled', 'Security'];
const ID_DOCUMENT_TYPES = ['Citizenship', 'Aadhaar'];

function validateEmployee(body: any, id?: number) {
  const isNew = !id;
  const empCode = str(body?.empCode, 40);
  const name = str(body?.name, 120);
  if (!empCode) throw badRequest('Employee code is required');
  if (!name) throw badRequest('Employee name is required');
  if (get('SELECT id FROM employees WHERE emp_code = ? COLLATE NOCASE AND id <> ?', empCode, id ?? 0)) {
    throw badRequest(`Employee code "${empCode}" already exists`);
  }
  const biometricId = optStr(body?.biometricId, 60);
  if (biometricId) {
    const conflict = get<{ emp_code: string }>('SELECT emp_code FROM employees WHERE biometric_id = ? AND id <> ?', biometricId, id ?? 0);
    if (conflict) throw badRequest(`Biometric ID ${biometricId} is already mapped to ${conflict.emp_code}`);
  }
  const biometricDeviceId = body?.biometricDeviceId ? Number(body.biometricDeviceId) : null;
  if (biometricDeviceId && !get('SELECT id FROM devices WHERE id = ?', biometricDeviceId)) throw badRequest('Biometric device not found');
  if (isNew && biometricId && !biometricDeviceId) throw badRequest('Select the biometric device for this ID');

  const contractorId = body?.contractorId ? Number(body.contractorId) : null;
  if (contractorId && !get('SELECT id FROM contractors WHERE id = ?', contractorId)) throw badRequest('Contractor not found');
  if (isNew && !contractorId) throw badRequest('Select a contractor');

  const workLocation = str(body?.workLocation, 20);
  if (workLocation && !WORK_LOCATIONS.includes(workLocation)) throw badRequest('Work location must be Factory or Mines');
  if (isNew && !workLocation) throw badRequest('Select a work location');

  const skillCategory = str(body?.skillCategory, 30);
  if (skillCategory && !SKILL_CATEGORIES.includes(skillCategory)) throw badRequest('Select a valid skill category');
  if (isNew && !skillCategory) throw badRequest('Select a skill category');

  const idDocumentType = str(body?.idDocumentType, 20);
  if (idDocumentType && !ID_DOCUMENT_TYPES.includes(idDocumentType)) throw badRequest('ID document type must be Citizenship or Aadhaar');
  const idNumber = optStr(body?.idNumber, 60);
  if (idDocumentType && !idNumber) throw badRequest('Enter the ID number');
  if (idNumber && !idDocumentType) throw badRequest('Select the ID document type');
  if (isNew && (!idDocumentType || !idNumber)) throw badRequest('Select the ID document type and enter the ID number');

  const dailyWageRate = Number(body?.dailyWageRate ?? 0);
  if (!Number.isFinite(dailyWageRate) || dailyWageRate < 0) throw badRequest('Daily wage rate must be zero or more');
  const unitPrice = Number(body?.unitPrice ?? body?.unit_price ?? 0);
  if (!Number.isFinite(unitPrice) || unitPrice < 0) throw badRequest('Unit price must be zero or more');

  const monthlyGross = Number(body?.monthlyGross ?? body?.monthly_gross ?? 0);
  if (!Number.isFinite(monthlyGross) || monthlyGross < 0) throw badRequest('Monthly gross must be zero or more');
  const basicWage = Number(body?.basicWage ?? body?.basic_wage ?? 12170);
  if (!Number.isFinite(basicWage) || basicWage < 0) throw badRequest('Basic wage must be zero or more');
  const asl = Number(body?.asl ?? body?.ASL ?? 0);
  if (!Number.isFinite(asl) || asl < 0) throw badRequest('ASL must be zero or more');
  const daysInMonth = Number(body?.daysInMonth ?? body?.days_in_month ?? 30);
  if (!Number.isFinite(daysInMonth) || daysInMonth <= 0) throw badRequest('Days in month must be positive');
  const workingHours = Number(body?.workingHours ?? body?.working_hours ?? 8);
  if (!Number.isFinite(workingHours) || workingHours <= 0) throw badRequest('Working hours must be positive');
  const payableDays = Number(body?.payableDays ?? body?.payable_days ?? 0);
  if (!Number.isFinite(payableDays) || payableDays < 0) throw badRequest('Payable days must be zero or more');
  const otHours = Number(body?.otHours ?? body?.ot_hours ?? 0);
  if (!Number.isFinite(otHours) || otHours < 0) throw badRequest('OT hours must be zero or more');
  const adjHours = Number(body?.adjHours ?? body?.adj_hours ?? 0);
  if (!Number.isFinite(adjHours)) throw badRequest('Adjustment hours must be a number');
  const adjAmount = Number(body?.adjAmount ?? body?.adj_amount ?? 0);
  if (!Number.isFinite(adjAmount)) throw badRequest('Adjustment amount must be a number');
  const gatePassHours = Number(body?.gatePassHours ?? body?.gate_pass_hours ?? 0);
  if (!Number.isFinite(gatePassHours) || gatePassHours < 0) throw badRequest('Gate pass hours must be zero or more');
  const allowances = Number(body?.allowances ?? body?.Allownces ?? 0);
  if (!Number.isFinite(allowances)) throw badRequest('Allowances must be a number');
  const advance = Number(body?.advance ?? 0);
  if (!Number.isFinite(advance)) throw badRequest('Advance must be a number');
  const payBasis = str(body?.payBasis ?? body?.pay_basis ?? 'punch', 20);
  if (payBasis && !['punch', 'fixed_monthly'].includes(payBasis)) throw badRequest('Pay basis must be punch or fixed monthly');
  const fixedPayDays = Number(body?.fixedPayDays ?? body?.fixed_pay_days ?? 30);
  if (!Number.isFinite(fixedPayDays) || fixedPayDays < 0) throw badRequest('Fixed pay days must be zero or more');

  const departmentId = body?.departmentId ? Number(body.departmentId) : null;
  if (departmentId && !get('SELECT id FROM departments WHERE id = ?', departmentId)) throw badRequest('Department not found');

  // Work Location is the screen value. The old branch column stays in sync so
  // existing reports and transfers keep working.
  let branchId = body?.branchId ? Number(body.branchId) : null;
  if (workLocation) {
    const code = workLocation === 'Factory' ? 'FAC' : 'MINE';
    const branch = get<{ id: number }>('SELECT id FROM branches WHERE code = ?', code);
    if (branch) branchId = branch.id;
  }
  if (branchId && !get('SELECT id FROM branches WHERE id = ?', branchId)) throw badRequest('Branch not found');
  let resolvedWorkLocation = workLocation;
  if (!resolvedWorkLocation && branchId) {
    const branch = get<{ code: string }>('SELECT code FROM branches WHERE id = ?', branchId);
    resolvedWorkLocation = branch?.code === 'FAC' ? 'Factory' : branch?.code === 'MINE' ? 'Mines' : '';
  }

  const shiftId = body?.shiftId ? Number(body.shiftId) : null;
  if (shiftId && !get('SELECT id FROM shifts WHERE id = ?', shiftId)) throw badRequest('Shift not found');
  const supervisorId = body?.supervisorId ? Number(body.supervisorId) : null;
  if (supervisorId && !get('SELECT id FROM employees WHERE id = ?', supervisorId)) throw badRequest('Reporting supervisor not found');
  const hodId = body?.hodId ? Number(body.hodId) : null;
  if (hodId && !get('SELECT id FROM employees WHERE id = ?', hodId)) throw badRequest('HOD not found');
  if (supervisorId && supervisorId === id) throw badRequest('An employee cannot be their own supervisor');
  const doj = optStr(body?.doj, 10);
  if (doj && !isDateString(doj)) throw badRequest('Invalid date of joining');
  const dol = optStr(body?.dol, 10);
  if (dol && !isDateString(dol)) throw badRequest('Invalid date of leaving');
  // Designation, grade, category and status are list-driven masters now. The
  // resolved text keeps the legacy display/search columns accurate.
  // A new label entered through the API (or an older client) becomes a master
  // row, so every employee value is always backed by a real reference.
  const refs = resolveEmployeeRefs(body, { createMissing: true });
  return {
    empCode,
    name,
    biometricId,
    biometricDeviceId,
    contractorId,
    workLocation: resolvedWorkLocation || null,
    skillCategory: skillCategory || null,
    fatherName: optStr(body?.fatherName, 120),
    idDocumentType: idDocumentType || null,
    idNumber,
    bankAccount: optStr(body?.bankAccount, 60),
    pfNumber: optStr(body?.pfNumber, 40),
    esiNumber: optStr(body?.esiNumber, 40),
    dailyWageRate: Math.round(dailyWageRate * 100) / 100,
    unitPrice: Math.round(unitPrice * 100) / 100,
    monthlyGross: ((): number => { const f = Math.floor(monthlyGross); const frac = monthlyGross - f; if (frac < 0.5) return f; if (frac > 0.5) return f + 1; return (f % 2 === 0) ? f : f + 1; })(),
    weeklyOffDay: optStr(body?.weeklyOffDay ?? body?.weekly_off_day ?? body?.weeklyOff ?? null, 20),
    asl: Math.round(asl * 100) / 100,
    daysInMonth: Math.round(daysInMonth),
    workingHours: Math.round(workingHours * 100) / 100,
    payableDays: Math.round(payableDays * 100) / 100,
    otHours: Math.round(otHours * 100) / 100,
    adjHours: Math.round(adjHours * 100) / 100,
    adjAmount: Math.round(adjAmount * 100) / 100,
    gatePassHours: Math.round(gatePassHours * 100) / 100,
    allowances: Math.round(allowances * 100) / 100,
    advance: Math.round(advance * 100) / 100,
    bankName: optStr(body?.bankName ?? body?.bank_name ?? null, 120),
    accountName: optStr(body?.accountName ?? body?.account_name ?? body?.acName ?? null, 120),
    accountNumber: optStr(body?.accountNumber ?? body?.account_number ?? body?.acNo ?? null, 60),
    panNumber: optStr(body?.panNumber ?? body?.pan_number ?? body?.panNo ?? null, 40),
    ssfName: optStr(body?.ssfName ?? body?.ssf_name ?? null, 120),
    ssfNumber: optStr(body?.ssfNumber ?? body?.ssf_number ?? body?.ssfNo ?? null, 60),
    nationality: optStr(body?.nationality ?? null, 30),
    maritalStatus: optStr(body?.maritalStatus ?? body?.marital_status ?? null, 30),
    ssfImplemented: body?.ssfImplemented === '0' || body?.ssfImplemented === 0 || body?.ssfImplemented === false || body?.ssf_implemented === 0 ? 0 : (body?.ssfImplemented === '1' || body?.ssfImplemented === 1 || body?.ssfImplemented === true || body?.ssf_implemented === 1 ? 1 : null),
    centreCode: optStr(body?.centreCode ?? body?.centre_code ?? body?.centerCode ?? null, 40),
    centreName: optStr(body?.centreName ?? body?.centre_name ?? body?.centerName ?? null, 120),
    fieldDepartment: optStr(body?.fieldDepartment ?? body?.field_department ?? null, 120),
    payBasis: payBasis || 'punch',
    fixedPayDays: Math.round(fixedPayDays * 100) / 100,
    basicWage,
    departmentId,
    branchId,
    shiftId,
    supervisorId,
    hodId,
    doj,
    dol,
    category: refs.category,
    status: refs.status,
    categoryId: refs.categoryId,
    statusId: refs.statusId,
    designationId: refs.designationId,
    gradeId: refs.gradeId,
    section: optStr(body?.section, 80),
    designation: refs.designation,
    grade: refs.grade,
    phone: optStr(body?.phone, 40),
    email: optStr(body?.email, 120),
    address: optStr(body?.address, 400),
    remarks: optStr(body?.remarks, 500),
    otEligible:
      body?.otEligible === '0' || body?.otEligible === 0 || body?.otEligible === false
        ? 0
        : body?.otEligible === '1' || body?.otEligible === 1 || body?.otEligible === true
          ? 1
          : null,
  };
}

router.get('/employees/options', requirePermission('employees', 'view'), ah((_req, res) => {
  res.json({
    departments: all('SELECT id, code, name, branch_id FROM departments WHERE is_active = 1 ORDER BY name'),
    branches: all('SELECT id, code, name, location FROM branches WHERE is_active = 1 ORDER BY name'),
    contractors: all('SELECT id, code, name FROM contractors WHERE is_active = 1 ORDER BY name COLLATE NOCASE'),
    devices: all('SELECT id, name, serial_number, is_enabled FROM devices ORDER BY name COLLATE NOCASE'),
    workLocations: WORK_LOCATIONS,
    skillCategories: SKILL_CATEGORIES,
    idDocumentTypes: ID_DOCUMENT_TYPES,
    shifts: all('SELECT id, code, name, start_time, end_time FROM shifts WHERE is_active = 1 ORDER BY name'),
    supervisors: all(`SELECT id, emp_code, name, designation, weekly_off_days FROM employees WHERE status = 'active' ORDER BY name`),
    designations: all('SELECT id, code, name, is_active FROM designations ORDER BY sort_order, name COLLATE NOCASE'),
    grades: all('SELECT id, code, name, is_active FROM grades ORDER BY sort_order, name COLLATE NOCASE'),
    categories: all('SELECT id, code, name, is_active FROM employee_categories ORDER BY sort_order, name COLLATE NOCASE'),
    statuses: all('SELECT id, code, name, is_active FROM employee_statuses ORDER BY sort_order, name COLLATE NOCASE'),
    attendanceCodes: all('SELECT * FROM attendance_codes WHERE is_active = 1 ORDER BY sort_order'),
    leaveTypes: all('SELECT * FROM leave_types WHERE is_active = 1 ORDER BY name'),
    holidays: all('SELECT * FROM holidays ORDER BY date'),
  });
}));

router.get('/employees', requirePermission('employees', 'view'), ah((req, res) => {
  const pg = paging(req, 25, 500);
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  const search = str(req.query.search, 120);
  if (search) {
    where.push('(e.emp_code LIKE ? OR e.name LIKE ? OR e.biometric_id LIKE ? OR e.designation LIKE ? OR e.id_number LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (req.query.contractorId) {
    where.push('e.contractor_id = ?');
    params.push(Number(req.query.contractorId));
  }
  if (req.query.workLocation) {
    where.push('e.work_location = ?');
    params.push(str(req.query.workLocation, 20));
  }
  if (req.query.verificationStatus) {
    where.push('e.verification_status = ?');
    params.push(str(req.query.verificationStatus, 20));
  }
  if (req.query.departmentId) {
    where.push('e.department_id = ?');
    params.push(Number(req.query.departmentId));
  }
  if (req.query.branchId) {
    where.push('e.branch_id = ?');
    params.push(Number(req.query.branchId));
  }
  if (req.query.shiftId) {
    where.push('e.shift_id = ?');
    params.push(Number(req.query.shiftId));
  }
  if (req.query.status) {
    where.push('e.status = ?');
    params.push(str(req.query.status, 20));
  }
  const scope = employeeScope(req.user, 'e');
  if (scope.sql) {
    where.push(scope.sql.replace(/^\s*AND\s*/, ''));
    params.push(...scope.params);
  }
  const sc = req.user?.scopeContractors ?? [];
  const sl = req.user?.scopeLocations ?? [];
  const sd = req.user?.scopeDepartments ?? [];
  if (sc.length) { where.push('e.contractor_id IN (' + sc.map(() => '?').join(',') + ')'); params.push(...sc); }
  if (sl.length && !sl.includes('All')) { where.push('e.work_location IN (' + sl.map(() => '?').join(',') + ')'); params.push(...sl); }
  if (sd.length) { where.push('e.department_id IN (' + sd.map(() => '?').join(',') + ')'); params.push(...sd); }
  const sql = where.join(' AND ');
  const rows = all(
    `SELECT e.*, d.name AS department, b.name AS branch, s.name AS shift, s.code AS shift_code,
            c.name AS contractor_name, c.code AS contractor_code,
            dev.name AS device_name, dev.serial_number AS device_serial,
            sup.name AS supervisor_name, hod.name AS hod_name,
            cdr.rate AS designation_rate,
            CASE WHEN e.unit_price > 0 THEN e.unit_price ELSE cdr.rate END AS effective_unit_price,
            (SELECT COUNT(*) FROM attendance_daily a WHERE a.employee_id = e.id) AS attendance_days
       FROM employees e
       LEFT JOIN contractor_designation_rates cdr ON cdr.contractor_id = e.contractor_id AND cdr.designation = e.designation COLLATE NOCASE
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN branches b ON b.id = e.branch_id
       LEFT JOIN contractors c ON c.id = e.contractor_id
       LEFT JOIN devices dev ON dev.id = e.biometric_device_id
       LEFT JOIN shifts s ON s.id = e.shift_id
       LEFT JOIN employees sup ON sup.id = e.supervisor_id
       LEFT JOIN employees hod ON hod.id = e.hod_id
      WHERE ${sql} ORDER BY e.emp_code LIMIT ? OFFSET ?`,
    ...params,
    pg.limit,
    pg.offset,
  );
  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM employees e WHERE ${sql}`, ...params)?.c ?? 0;
  const summary = get<any>(
    `SELECT SUM(CASE WHEN e.status='active' THEN 1 ELSE 0 END) AS active,
            SUM(CASE WHEN e.status='inactive' THEN 1 ELSE 0 END) AS inactive,
            SUM(CASE WHEN e.status='separated' THEN 1 ELSE 0 END) AS separated,
            SUM(CASE WHEN e.biometric_id IS NULL OR e.biometric_id='' THEN 1 ELSE 0 END) AS unmapped,
            SUM(CASE WHEN e.verification_status='pending' THEN 1 ELSE 0 END) AS pending_verification,
            SUM(CASE WHEN e.verification_status='verified' THEN 1 ELSE 0 END) AS verified,
            SUM(CASE WHEN e.verification_status='rejected' THEN 1 ELSE 0 END) AS rejected
       FROM employees e WHERE ${sql}`,
    ...params,
  );
  res.json({ rows, total, page: pg.page, pageSize: pg.pageSize, summary });
}));

router.get('/employees/:id', requirePermission('employees', 'view'), ah((req, res) => {
  const id = Number(req.params.id);
  const employee = get<any>(
    `SELECT e.*, d.name AS department, b.name AS branch, s.name AS shift,
            c.name AS contractor_name, c.code AS contractor_code,
            dev.name AS device_name, dev.serial_number AS device_serial,
            sup.name AS supervisor_name, sup.emp_code AS supervisor_code, hod.name AS hod_name, hod.emp_code AS hod_code
       FROM employees e LEFT JOIN departments d ON d.id=e.department_id LEFT JOIN branches b ON b.id=e.branch_id
       LEFT JOIN contractors c ON c.id=e.contractor_id
       LEFT JOIN devices dev ON dev.id=e.biometric_device_id
       LEFT JOIN shifts s ON s.id=e.shift_id LEFT JOIN employees sup ON sup.id=e.supervisor_id
       LEFT JOIN employees hod ON hod.id=e.hod_id WHERE e.id = ?`,
    id,
  );
  if (!employee) throw notFound('Employee not found');
  assertEmployeeInScope(req.user, employee);
  const designationRate = employee.contractor_id && employee.designation
    ? get<any>('SELECT rate FROM contractor_designation_rates WHERE contractor_id = ? AND designation = ? COLLATE NOCASE', employee.contractor_id, employee.designation)?.rate ?? null
    : null;
  const hasOverride = Number(employee.unit_price ?? 0) > 0;
  const effectiveUnitPrice = hasOverride ? Number(employee.unit_price) : (designationRate ?? 0);
  const movements = all('SELECT m.*, d1.name AS from_department, d2.name AS to_department FROM employee_movements m LEFT JOIN departments d1 ON d1.id=m.from_department_id LEFT JOIN departments d2 ON d2.id=m.to_department_id WHERE m.employee_id = ? ORDER BY m.id DESC', id);
  const recent = all(
    `SELECT a.work_date, a.status_code, a.first_in, a.last_out, a.worked_minutes, a.ot_minutes, a.late_minutes, a.early_minutes, a.remarks
       FROM attendance_daily a WHERE a.employee_id = ? ORDER BY a.work_date DESC LIMIT 45`,
    id,
  );
  const verifications = all(
    `SELECT v.id, v.status, v.remarks, v.username, v.created_at
       FROM employee_verifications v WHERE v.employee_id = ? ORDER BY v.id DESC`,
    id,
  );
  const roster = all(
    `SELECT r.date, r.is_week_off, s.name AS shift_name, s.start_time, s.end_time
       FROM roster r LEFT JOIN shifts s ON s.id = r.shift_id
      WHERE r.employee_id = ? AND r.date >= date('now') ORDER BY r.date LIMIT 14`,
    id,
  );
  const otRows = all(
    `SELECT work_date, status_code, ot_minutes, first_in, last_out
       FROM attendance_daily WHERE employee_id = ? AND ot_minutes > 0 ORDER BY work_date DESC LIMIT 30`,
    id,
  );
  res.json({
    employee,
    designationRate,
    effectiveUnitPrice,
    unitPriceSource: hasOverride ? 'override' : 'designation',
    movements,
    recentAttendance: recent,
    verifications,
    roster,
    otRows,
  });
}));

router.post('/employees', requirePermission('employees', 'create'), ah((req, res) => {
  const v = validateEmployee(req.body);
  const result = run(
    `INSERT INTO employees (emp_code, biometric_id, name, branch_id, department_id, section, designation, grade, category, status, doj, dol, supervisor_id, hod_id, shift_id, phone, email, address, remarks, ot_eligible, created_by, designation_id, grade_id, category_id, status_id,
       contractor_id, work_location, skill_category, father_name, id_document_type, id_number, bank_account, pf_number, esi_number, daily_wage_rate, verification_status, biometric_device_id,
       monthly_gross, basic_wage, weekly_off_day, asl, days_in_month, working_hours, payable_days, ot_hours, adj_hours, adj_amount, gate_pass_hours, allowances, advance, bank_name, account_name, account_number, pan_number, ssf_name, ssf_number, nationality, marital_status, ssf_implemented, centre_code, centre_name, field_department, pay_basis, fixed_pay_days)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             ?, ?, ?, ?, ?, 'pending', ?,
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v.empCode, v.biometricId, v.name, v.branchId, v.departmentId, v.section, v.designation, v.grade, v.category, v.status,
    v.doj, v.dol, v.supervisorId, v.hodId, v.shiftId, v.phone, v.email, v.address, v.remarks, v.otEligible, req.user!.id,
    v.designationId, v.gradeId, v.categoryId, v.statusId,
    v.contractorId, v.workLocation, v.skillCategory, v.fatherName, v.idDocumentType, v.idNumber, v.bankAccount, v.pfNumber, v.esiNumber, v.dailyWageRate, v.biometricDeviceId,
    v.monthlyGross, v.basicWage, v.weeklyOffDay, v.asl, v.daysInMonth, v.workingHours, v.payableDays, v.otHours, v.adjHours, v.adjAmount, v.gatePassHours, v.allowances, v.advance, v.bankName, v.accountName, v.accountNumber, v.panNumber, v.ssfName, v.ssfNumber, v.nationality, v.maritalStatus, v.ssfImplemented, v.centreCode, v.centreName, v.fieldDepartment,
    v.payBasis, v.fixedPayDays,
  );
  run('UPDATE employees SET unit_price = ? WHERE id = ?', v.unitPrice, result.lastInsertRowid);
  if (v.biometricId) remapPunches(v.biometricId);
  audit(req, { module: 'employees', action: 'create', recordType: 'employee', recordId: result.lastInsertRowid, after: v });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/employees/:id', requirePermission('employees', 'view'), ah((req, res) => {
  const id = Number(req.params.id);
  const before = get<any>('SELECT * FROM employees WHERE id = ?', id);
  if (!before) throw notFound('Employee not found');
  assertEmployeeInScope(req.user, before);
  if (!can(req.user, 'employees', 'edit')) {
    const reason = String(req.body?.reason ?? req.body?.remarks ?? '').trim();
    const fields = Object.keys(req.body ?? {}).filter((k) => !['reason','remarks'].includes(k));
    const ids: number[] = [];
    for (const f of fields) {
      const newVal = req.body[f];
      const col = f.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase());
      const oldVal = before[f] !== undefined ? before[f] : before[col];
      if (newVal === undefined || newVal === oldVal) continue;
      const r = run(
        `INSERT INTO employee_change_requests (employee_id, requested_by, field_name, old_value, new_value, status, remarks)
         VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
        id, req.user!.id, f, oldVal == null ? null : String(oldVal), String(newVal), reason || null,
      );
      ids.push(Number(r.lastInsertRowid));
    }
    res.status(202).json({ pending: true, requestIds: ids });
    return;
  }
  const merged: any = {
    ...before,
    ...req.body,
    empCode: req.body?.empCode ?? before.emp_code,
    name: req.body?.name ?? before.name,
    biometricId: req.body?.biometricId ?? before.biometric_id,
    biometricDeviceId: req.body?.biometricDeviceId ?? before.biometric_device_id,
    contractorId: req.body?.contractorId ?? before.contractor_id,
    workLocation: req.body?.workLocation ?? before.work_location,
    skillCategory: req.body?.skillCategory ?? before.skill_category,
    fatherName: req.body?.fatherName ?? before.father_name,
    idDocumentType: req.body?.idDocumentType ?? before.id_document_type,
    idNumber: req.body?.idNumber ?? before.id_number,
    bankAccount: req.body?.bankAccount ?? before.bank_account,
    pfNumber: req.body?.pfNumber ?? before.pf_number,
    esiNumber: req.body?.esiNumber ?? before.esi_number,
    dailyWageRate: req.body?.dailyWageRate ?? before.daily_wage_rate,
    unitPrice: req.body?.unitPrice ?? req.body?.unit_price ?? before.unit_price,
    monthlyGross: req.body?.monthlyGross ?? req.body?.monthly_gross ?? before.monthly_gross,
    basicWage: req.body?.basicWage ?? req.body?.basic_wage ?? before.basic_wage,
    weeklyOffDay: req.body?.weeklyOffDay ?? req.body?.weekly_off_day ?? before.weekly_off_day,
    asl: req.body?.asl ?? before.asl,
    daysInMonth: req.body?.daysInMonth ?? req.body?.days_in_month ?? before.days_in_month,
    workingHours: req.body?.workingHours ?? req.body?.working_hours ?? before.working_hours,
    payableDays: req.body?.payableDays ?? req.body?.payable_days ?? before.payable_days,
    otHours: req.body?.otHours ?? req.body?.ot_hours ?? before.ot_hours,
    adjHours: req.body?.adjHours ?? req.body?.adj_hours ?? before.adj_hours,
    adjAmount: req.body?.adjAmount ?? req.body?.adj_amount ?? before.adj_amount,
    gatePassHours: req.body?.gatePassHours ?? req.body?.gate_pass_hours ?? before.gate_pass_hours,
    allowances: req.body?.allowances ?? before.allowances,
    advance: req.body?.advance ?? before.advance,
    bankName: req.body?.bankName ?? req.body?.bank_name ?? before.bank_name,
    accountName: req.body?.accountName ?? req.body?.account_name ?? before.account_name,
    accountNumber: req.body?.accountNumber ?? req.body?.account_number ?? before.account_number,
    panNumber: req.body?.panNumber ?? req.body?.pan_number ?? before.pan_number,
    ssfName: req.body?.ssfName ?? req.body?.ssf_name ?? before.ssf_name,
    ssfNumber: req.body?.ssfNumber ?? req.body?.ssf_number ?? before.ssf_number,
    nationality: req.body?.nationality ?? before.nationality,
    maritalStatus: req.body?.maritalStatus ?? req.body?.marital_status ?? before.marital_status,
    ssfImplemented: req.body?.ssfImplemented ?? req.body?.ssf_implemented ?? before.ssf_implemented,
    centreCode: req.body?.centreCode ?? req.body?.centre_code ?? before.centre_code,
    centreName: req.body?.centreName ?? req.body?.centre_name ?? before.centre_name,
    fieldDepartment: req.body?.fieldDepartment ?? req.body?.field_department ?? before.field_department,
    payBasis: req.body?.payBasis ?? req.body?.pay_basis ?? before.pay_basis,
    fixedPayDays: req.body?.fixedPayDays ?? req.body?.fixed_pay_days ?? before.fixed_pay_days,
    departmentId: req.body?.departmentId ?? before.department_id,
    branchId: req.body?.branchId ?? before.branch_id,
    shiftId: req.body?.shiftId ?? before.shift_id,
    supervisorId: req.body?.supervisorId ?? before.supervisor_id,
    hodId: req.body?.hodId ?? before.hod_id,
    doj: req.body?.doj ?? before.doj,
    dol: req.body?.dol ?? before.dol,
    section: req.body?.section ?? before.section,
    designation: req.body?.designation ?? before.designation,
    grade: req.body?.grade ?? before.grade,
    category: req.body?.category ?? before.category,
    status: req.body?.status ?? before.status,
    phone: req.body?.phone ?? before.phone,
    email: req.body?.email ?? before.email,
    address: req.body?.address ?? before.address,
    remarks: req.body?.remarks ?? before.remarks,
  };
  // The stored reference ids must not win over text the caller is changing.
  for (const [camel, snake] of [
    ['designationId', 'designation_id'],
    ['gradeId', 'grade_id'],
    ['categoryId', 'category_id'],
    ['statusId', 'status_id'],
  ]) {
    if (req.body?.[camel] === undefined && req.body?.[snake] === undefined) delete merged[snake];
  }
  const v = validateEmployee(merged, id);
  const empMoves = before.department_id !== v.departmentId || before.branch_id !== v.branchId;
  run(
    `UPDATE employees SET emp_code=?, biometric_id=?, name=?, branch_id=?, department_id=?, section=?, designation=?, grade=?,
       category=?, status=?, doj=?, dol=?, supervisor_id=?, hod_id=?, shift_id=?, phone=?, email=?, address=?, remarks=?, ot_eligible=?,
       designation_id=?, grade_id=?, category_id=?, status_id=?, contractor_id=?, work_location=?, skill_category=?, father_name=?,
       id_document_type=?, id_number=?, bank_account=?, pf_number=?, esi_number=?, daily_wage_rate=?, biometric_device_id=?,
       monthly_gross=?, basic_wage=?, weekly_off_day=?, asl=?, days_in_month=?, working_hours=?, payable_days=?, ot_hours=?, adj_hours=?, adj_amount=?, gate_pass_hours=?, allowances=?, advance=?, bank_name=?, account_name=?, account_number=?, pan_number=?, ssf_name=?, ssf_number=?, nationality=?, marital_status=?, ssf_implemented=?, centre_code=?, centre_name=?, field_department=?, pay_basis=?, fixed_pay_days=?,
       updated_at=datetime('now')
     WHERE id=?`,
    v.empCode, v.biometricId, v.name, v.branchId, v.departmentId, v.section, v.designation, v.grade, v.category, v.status,
    v.doj, v.dol, v.supervisorId, v.hodId, v.shiftId, v.phone, v.email, v.address, v.remarks, v.otEligible,
    v.designationId, v.gradeId, v.categoryId, v.statusId,
    v.contractorId, v.workLocation, v.skillCategory, v.fatherName, v.idDocumentType, v.idNumber, v.bankAccount, v.pfNumber, v.esiNumber, v.dailyWageRate, v.biometricDeviceId,
    v.monthlyGross, v.basicWage, v.weeklyOffDay, v.asl, v.daysInMonth, v.workingHours, v.payableDays, v.otHours, v.adjHours, v.adjAmount, v.gatePassHours, v.allowances, v.advance, v.bankName, v.accountName, v.accountNumber, v.panNumber, v.ssfName, v.ssfNumber, v.nationality, v.maritalStatus, v.ssfImplemented, v.centreCode, v.centreName, v.fieldDepartment,
    v.payBasis, v.fixedPayDays,
    id,
  );
  run('UPDATE employees SET unit_price = ? WHERE id = ?', v.unitPrice, id);
  if (empMoves) {
    run(
      `INSERT INTO employee_movements (employee_id, kind, from_department_id, to_department_id, effective_date, reason, created_by)
       VALUES (?, 'transfer', ?, ?, ?, ?, ?)`,
      id,
      before.department_id,
      v.departmentId,
      optStr(req.body?.effectiveDate, 10) || new Date().toISOString().slice(0, 10),
      optStr(req.body?.reason, 300) || 'Updated from employee profile',
      req.user!.id,
    );
  }
  if (v.biometricId && v.biometricId !== before.biometric_id) remapPunches(v.biometricId);
  audit(req, { module: 'employees', action: 'edit', recordType: 'employee', recordId: id, before, after: v });
  res.json({ ok: true });
}));

// ---------------------------------------------------------- verification
router.post('/employees/:id/verify', requirePermission('employees', 'approve'), ah((req, res) => {
  const id = Number(req.params.id);
  const emp = get<any>('SELECT id, emp_code, name, verification_status, verification_remarks FROM employees WHERE id = ?', id);
  if (!emp) throw notFound('Employee not found');
  const status = str(req.body?.status, 20).toLowerCase();
  if (!['verified', 'rejected'].includes(status)) throw badRequest('Select Verified or Rejected');
  const remarks = str(req.body?.remarks, 500);
  if (status === 'rejected' && !remarks) throw badRequest('A remark is required when you reject an employee');
  tx(() => {
    run(
      `UPDATE employees
          SET verification_status = ?, verification_remarks = ?, verified_by = ?, verified_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ?`,
      status,
      remarks || null,
      req.user!.id,
      id,
    );
    run(
      `INSERT INTO employee_verifications (employee_id, status, remarks, user_id, username)
       VALUES (?, ?, ?, ?, ?)`,
      id,
      status,
      remarks || null,
      req.user!.id,
      req.user!.username,
    );
  });
  audit(req, {
    module: 'employees',
    action: status === 'verified' ? 'verify' : 'reject',
    recordType: 'employee',
    recordId: id,
    before: { verification_status: emp.verification_status, verification_remarks: emp.verification_remarks },
    after: { verification_status: status, verification_remarks: remarks || null },
    remarks,
  });
  res.json({ ok: true, status });
}));

router.get('/employees/:id/verifications', requirePermission('employees', 'view'), ah((req, res) => {
  const id = Number(req.params.id);
  if (!get('SELECT id FROM employees WHERE id = ?', id)) throw notFound('Employee not found');
  res.json({
    rows: all(
      `SELECT id, status, remarks, username, created_at FROM employee_verifications
        WHERE employee_id = ? ORDER BY id DESC`,
      id,
    ),
  });
}));

router.post('/employees/:id/transfer', requirePermission('employees', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const emp = get<any>('SELECT * FROM employees WHERE id = ?', id);
  if (!emp) throw notFound('Employee not found');
  const departmentId = Number(req.body?.departmentId);
  const branchId = req.body?.branchId ? Number(req.body.branchId) : emp.branch_id;
  if (!departmentId || !get('SELECT id FROM departments WHERE id = ?', departmentId)) throw badRequest('Select a valid department');
  const effectiveDate = str(req.body?.effectiveDate, 10) || new Date().toISOString().slice(0, 10);
  if (!isDateString(effectiveDate)) throw badRequest('Invalid effective date');
  tx(() => {
    run('UPDATE employees SET department_id = ?, branch_id = ?, updated_at = datetime(\'now\') WHERE id = ?', departmentId, branchId, id);
    run(
      `INSERT INTO employee_movements (employee_id, kind, from_department_id, to_department_id, effective_date, reason, created_by)
       VALUES (?, 'transfer', ?, ?, ?, ?, ?)`,
      id,
      emp.department_id,
      departmentId,
      effectiveDate,
      optStr(req.body?.reason, 300),
      req.user!.id,
    );
  });
  audit(req, { module: 'employees', action: 'transfer', recordType: 'employee', recordId: id, before: { department_id: emp.department_id }, after: { department_id: departmentId, effectiveDate }, remarks: req.body?.reason });
  res.json({ ok: true });
}));

router.post('/employees/:id/separate', requirePermission('employees', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const emp = get<any>('SELECT * FROM employees WHERE id = ?', id);
  if (!emp) throw notFound('Employee not found');
  const date = str(req.body?.date, 10) || new Date().toISOString().slice(0, 10);
  if (!isDateString(date)) throw badRequest('Invalid separation date');
  const separated = resolveEmployeeRefs({ status: 'separated' });
  tx(() => {
    run(`UPDATE employees SET status = ?, status_id = ?, dol = ?, updated_at = datetime('now') WHERE id = ?`, separated.status, separated.statusId, date, id);
    run(
      `INSERT INTO employee_movements (employee_id, kind, from_department_id, to_department_id, effective_date, reason, created_by)
       VALUES (?, 'separation', ?, NULL, ?, ?, ?)`,
      id,
      emp.department_id,
      date,
      optStr(req.body?.reason, 300),
      req.user!.id,
    );
  });
  audit(req, { module: 'employees', action: 'separate', recordType: 'employee', recordId: id, after: { date, reason: req.body?.reason } });
  res.json({ ok: true });
}));

router.post('/employees/:id/reactivate', requirePermission('employees', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const emp = get<any>('SELECT * FROM employees WHERE id = ?', id);
  if (!emp) throw notFound('Employee not found');
  const active = resolveEmployeeRefs({ status: 'active' });
  run(`UPDATE employees SET status = ?, status_id = ?, dol = NULL, updated_at = datetime('now') WHERE id = ?`, active.status, active.statusId, id);
  audit(req, { module: 'employees', action: 'reactivate', recordType: 'employee', recordId: id });
  res.json({ ok: true });
}));

router.delete('/employees/:id', requirePermission('employees', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  const emp = get<any>('SELECT * FROM employees WHERE id = ?', id);
  if (!emp) throw notFound('Employee not found');
  const attendance = get<{ c: number }>('SELECT COUNT(*) AS c FROM attendance_daily WHERE employee_id = ?', id)?.c ?? 0;
  const punches = get<{ c: number }>('SELECT COUNT(*) AS c FROM raw_punches WHERE employee_id = ?', id)?.c ?? 0;
  if (attendance > 0 || punches > 0) {
    throw badRequest('This employee has attendance history and cannot be deleted. Mark the employee inactive or separated instead.');
  }
  run('DELETE FROM employees WHERE id = ?', id);
  audit(req, { module: 'employees', action: 'delete', recordType: 'employee', recordId: id, before: emp });
  res.json({ ok: true });
}));

// ---------------------------------------------------------- employee documents
// Attachments on the employee master. Files are written under
// <DATA_DIR>/uploads/employee-docs with a generated name; the row keeps the
// original file name and the metadata, and the client never supplies a path.
const DOC_DIR = path.join(UPLOAD_DIR, 'employee-docs');
const DOC_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.doc', '.docx', '.xls', '.xlsx', '.txt', '.csv']);
const docUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

router.get('/employees/:id/documents', requirePermission('employees', 'view'), ah((req, res) => {
  const id = Number(req.params.id);
  if (!get('SELECT id FROM employees WHERE id = ?', id)) throw notFound('Employee not found');
  res.json({
    rows: all(
      `SELECT d.id, d.title, d.category, d.file_name, d.mime_type, d.size_bytes, d.created_at,
              u.full_name AS uploaded_by
         FROM employee_documents d LEFT JOIN users u ON u.id = d.uploaded_by
        WHERE d.employee_id = ? ORDER BY d.id DESC`,
      id,
    ),
  });
}));

router.post('/employees/:id/documents', requirePermission('employees', 'edit'), docUpload.single('file'), ah((req, res) => {
  const id = Number(req.params.id);
  const emp = get<any>('SELECT id, emp_code, name FROM employees WHERE id = ?', id);
  if (!emp) throw notFound('Employee not found');
  if (!req.file) throw badRequest('Choose a file to upload');
  const ext = path.extname(req.file.originalname || '').toLowerCase();
  if (!DOC_EXTENSIONS.has(ext)) throw badRequest(`Unsupported file type "${ext || 'unknown'}"`);
  const storedName = `${randomUUID()}${ext}`;
  fs.mkdirSync(DOC_DIR, { recursive: true });
  fs.writeFileSync(path.join(DOC_DIR, storedName), req.file.buffer);
  const result = run(
    `INSERT INTO employee_documents (employee_id, title, category, file_name, stored_name, mime_type, size_bytes, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    optStr(req.body?.title, 160) || req.file.originalname,
    optStr(req.body?.category, 40),
    str(req.file.originalname, 255) || `document${ext}`,
    storedName,
    req.file.mimetype || null,
    req.file.size,
    req.user!.id,
  );
  audit(req, {
    module: 'employees',
    action: 'upload_document',
    recordType: 'employee_document',
    recordId: result.lastInsertRowid,
    after: { employee: emp.emp_code, file: req.file.originalname, bytes: req.file.size },
  });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.get('/documents/:id/download', requirePermission('employees', 'view'), ah((req, res) => {
  const doc = get<any>('SELECT * FROM employee_documents WHERE id = ?', Number(req.params.id));
  if (!doc) throw notFound('Document not found');
  const full = path.join(DOC_DIR, doc.stored_name);
  if (!fs.existsSync(full)) throw notFound('The stored file is missing from the uploads folder');
  res.download(full, doc.file_name);
}));

router.delete('/documents/:id', requirePermission('employees', 'edit'), ah((req, res) => {
  const doc = get<any>('SELECT * FROM employee_documents WHERE id = ?', Number(req.params.id));
  if (!doc) throw notFound('Document not found');
  const full = path.join(DOC_DIR, doc.stored_name);
  if (fs.existsSync(full)) fs.unlinkSync(full);
  run('DELETE FROM employee_documents WHERE id = ?', doc.id);
  audit(req, { module: 'employees', action: 'delete_document', recordType: 'employee_document', recordId: doc.id, before: { employee_id: doc.employee_id, file: doc.file_name } });
  res.json({ ok: true });
}));

// ---------------------------------------------------------- departments & branches
router.post('/departments', requirePermission('employees', 'create'), ah((req, res) => {
  const code = str(req.body?.code, 20).toUpperCase();
  const name = str(req.body?.name, 100);
  if (!code || !name) throw badRequest('Department code and name are required');
  if (get('SELECT id FROM departments WHERE code = ? COLLATE NOCASE', code)) throw badRequest('Department code already exists');
  const result = run('INSERT INTO departments (code, name, branch_id) VALUES (?, ?, ?)', code, name, req.body?.branchId ? Number(req.body.branchId) : null);
  audit(req, { module: 'employees', action: 'create_department', recordType: 'department', recordId: result.lastInsertRowid, after: { code, name } });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/departments/:id', requirePermission('employees', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const dept = get<any>('SELECT * FROM departments WHERE id = ?', id);
  if (!dept) throw notFound('Department not found');
  run('UPDATE departments SET name = ?, branch_id = ?, is_active = ? WHERE id = ?', str(req.body?.name, 100) || dept.name, req.body?.branchId ? Number(req.body.branchId) : dept.branch_id, req.body?.isActive === false ? 0 : 1, id);
  audit(req, { module: 'employees', action: 'edit_department', recordType: 'department', recordId: id, before: dept });
  res.json({ ok: true });
}));

router.post('/branches', requirePermission('employees', 'create'), ah((req, res) => {
  const code = str(req.body?.code, 20).toUpperCase();
  const name = str(req.body?.name, 100);
  if (!code || !name) throw badRequest('Branch code and name are required');
  if (get('SELECT id FROM branches WHERE code = ? COLLATE NOCASE', code)) throw badRequest('Branch code already exists');
  const result = run('INSERT INTO branches (code, name, location) VALUES (?, ?, ?)', code, name, optStr(req.body?.location, 200));
  audit(req, { module: 'employees', action: 'create_branch', recordType: 'branch', recordId: result.lastInsertRowid, after: { code, name } });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/branches/:id', requirePermission('employees', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const branch = get<any>('SELECT * FROM branches WHERE id = ?', id);
  if (!branch) throw notFound('Branch not found');
  run('UPDATE branches SET name = ?, location = ?, is_active = ? WHERE id = ?', str(req.body?.name, 100) || branch.name, optStr(req.body?.location, 200), req.body?.isActive === false ? 0 : 1, id);
  audit(req, { module: 'employees', action: 'edit_branch', recordType: 'branch', recordId: id, before: branch });
  res.json({ ok: true });
}));

router.post('/employees/:id/weekly-off', requirePermission('employees', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const row = get<any>('SELECT * FROM employees WHERE id = ?', id);
  if (!row) throw notFound('Employee not found');
  const days = Array.isArray(req.body?.days) ? req.body.days.map(Number).filter((n: number) => n >= 0 && n <= 6) : [];
  run('UPDATE employees SET weekly_off_days = ?, updated_at = datetime(\'now\') WHERE id = ?', JSON.stringify(days), id);
  audit(req, { module: 'employees', action: 'weekly_off', recordType: 'employee', recordId: id, before: { weekly_off_days: row.weekly_off_days }, after: { weekly_off_days: days } });
  res.json({ ok: true });
}));

router.post('/employees/weekly-off/bulk', requirePermission('employees', 'edit'), ah((req, res) => {
  const departmentId = req.body?.departmentId ? Number(req.body.departmentId) : null;
  const days = Array.isArray(req.body?.days) ? req.body.days.map(Number).filter((n: number) => n >= 0 && n <= 6) : [];
  let rows: any[] = [];
  if (departmentId) rows = all<any>('SELECT id FROM employees WHERE department_id = ? AND status = \'active\'', departmentId);
  else rows = all<any>("SELECT id FROM employees WHERE status = 'active'");
  for (const r of rows) {
    run('UPDATE employees SET weekly_off_days = ?, updated_at = datetime(\'now\') WHERE id = ?', JSON.stringify(days), r.id);
  }
  audit(req, { module: 'employees', action: 'weekly_off_bulk', recordType: 'employee', recordId: 0, after: { departmentId, days, count: rows.length } });
  res.json({ ok: true, count: rows.length });
}));

router.get('/employee-change-requests', requirePermission('employees', 'approve'), ah((_req, res) => {
  const rows = all<any>(`SELECT r.*, u.full_name AS requester_name, e.emp_code, e.name AS employee_name
     FROM employee_change_requests r
     LEFT JOIN users u ON u.id = r.requested_by
     LEFT JOIN employees e ON e.id = r.employee_id
    WHERE r.status = 'pending' ORDER BY r.id DESC`);
  res.json(rows);
}));

router.post('/employee-change-requests/:id/approve', requirePermission('employees', 'approve'), ah((req, res) => {
  const id = Number(req.params.id);
  const r = get<any>('SELECT * FROM employee_change_requests WHERE id = ?', id);
  if (!r) throw notFound('Request not found');
  if (r.status !== 'pending') throw badRequest('Request already reviewed');
  const emp = get<any>('SELECT * FROM employees WHERE id = ?', r.employee_id);
  if (!emp) throw notFound('Employee not found');
  const col = r.field_name.replace(/[A-Z]/g, (m: string) => '_' + m.toLowerCase());
  const dbCol = col in emp ? col : r.field_name;
  run(`UPDATE employees SET ${dbCol} = ? WHERE id = ?`, r.new_value, r.employee_id);
  run(`UPDATE employee_change_requests SET status='approved', reviewed_by=?, reviewed_at=datetime('now'), remarks=? WHERE id=?`, req.user!.id, req.body?.remarks ?? null, id);
  audit(req, { module: 'employees', action: 'change_approved', recordType: 'employee', recordId: r.employee_id, before: { [dbCol]: r.old_value }, after: { [dbCol]: r.new_value } });
  res.json({ ok: true });
}));

router.post('/employee-change-requests/:id/reject', requirePermission('employees', 'approve'), ah((req, res) => {
  const id = Number(req.params.id);
  const r = get<any>('SELECT * FROM employee_change_requests WHERE id = ?', id);
  if (!r) throw notFound('Request not found');
  if (r.status !== 'pending') throw badRequest('Request already reviewed');
  run(`UPDATE employee_change_requests SET status='rejected', reviewed_by=?, reviewed_at=datetime('now'), remarks=? WHERE id=?`, req.user!.id, req.body?.remarks ?? null, id);
  res.json({ ok: true });
}));

router.get('/employees-strip', requirePermission('employees', 'view'), ah((req, res) => {
  const sc = req.user?.scopeContractors ?? [];
  const sl = req.user?.scopeLocations ?? [];
  const sd = req.user?.scopeDepartments ?? [];
  const parts: string[] = [];
  if (sc.length) { parts.push('contractor_id IN (' + sc.join(',') + ')'); }
  if (sl.length && !sl.includes('All')) { parts.push('work_location IN (' + sl.map((x: string) => `'${x}'`).join(',') + ')'); }
  if (sd.length) { parts.push('department_id IN (' + sd.join(',') + ')'); }
  const scopeSql = parts.length ? parts.join(' AND ') : '1=1';
  const active = get<{ c: number }>(`SELECT COUNT(*) AS c FROM employees WHERE status='active' AND ${scopeSql}`)?.c ?? 0;
  const inactive = get<{ c: number }>(`SELECT COUNT(*) AS c FROM employees WHERE status<>'active' AND ${scopeSql}`)?.c ?? 0;
  const noVerify = get<{ c: number }>(`SELECT COUNT(*) AS c FROM employees e WHERE (${scopeSql.replace(/contractor_id/g,'e.contractor_id').replace(/work_location/g,'e.work_location').replace(/department_id/g,'e.department_id')}) AND NOT EXISTS (SELECT 1 FROM employee_verifications v WHERE v.employee_id = e.id)`)?.c ?? 0;
  res.json({ active, inactive, noVerify });
}));

export default router;
