import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { UPLOAD_DIR } from '../config';
import { all, get, run, tx } from '../db';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest, notFound, optStr, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { employeeScope } from '../lib/scope';
import { isDateString } from '../lib/dates';
import { remapPunches } from '../services/punches';
import { resolveEmployeeRefs } from '../services/masters';

const router = Router();

function validateEmployee(body: any, id?: number) {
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
  const departmentId = body?.departmentId ? Number(body.departmentId) : null;
  if (departmentId && !get('SELECT id FROM departments WHERE id = ?', departmentId)) throw badRequest('Department not found');
  const branchId = body?.branchId ? Number(body.branchId) : null;
  if (branchId && !get('SELECT id FROM branches WHERE id = ?', branchId)) throw badRequest('Branch not found');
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
    shifts: all('SELECT id, code, name, start_time, end_time FROM shifts WHERE is_active = 1 ORDER BY name'),
    supervisors: all(`SELECT id, emp_code, name, designation FROM employees WHERE status = 'active' ORDER BY name`),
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
    where.push('(e.emp_code LIKE ? OR e.name LIKE ? OR e.biometric_id LIKE ? OR e.designation LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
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
  const sql = where.join(' AND ');
  const rows = all(
    `SELECT e.*, d.name AS department, b.name AS branch, s.name AS shift, s.code AS shift_code,
            sup.name AS supervisor_name, hod.name AS hod_name,
            (SELECT COUNT(*) FROM attendance_daily a WHERE a.employee_id = e.id) AS attendance_days
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN branches b ON b.id = e.branch_id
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
            SUM(CASE WHEN e.biometric_id IS NULL OR e.biometric_id='' THEN 1 ELSE 0 END) AS unmapped
       FROM employees e WHERE ${sql}`,
    ...params,
  );
  res.json({ rows, total, page: pg.page, pageSize: pg.pageSize, summary });
}));

router.get('/employees/:id', requirePermission('employees', 'view'), ah((req, res) => {
  const id = Number(req.params.id);
  const employee = get<any>(
    `SELECT e.*, d.name AS department, b.name AS branch, s.name AS shift,
            sup.name AS supervisor_name, sup.emp_code AS supervisor_code, hod.name AS hod_name, hod.emp_code AS hod_code
       FROM employees e LEFT JOIN departments d ON d.id=e.department_id LEFT JOIN branches b ON b.id=e.branch_id
       LEFT JOIN shifts s ON s.id=e.shift_id LEFT JOIN employees sup ON sup.id=e.supervisor_id
       LEFT JOIN employees hod ON hod.id=e.hod_id WHERE e.id = ?`,
    id,
  );
  if (!employee) throw notFound('Employee not found');
  const movements = all('SELECT m.*, d1.name AS from_department, d2.name AS to_department FROM employee_movements m LEFT JOIN departments d1 ON d1.id=m.from_department_id LEFT JOIN departments d2 ON d2.id=m.to_department_id WHERE m.employee_id = ? ORDER BY m.id DESC', id);
  const recent = all(
    `SELECT a.work_date, a.status_code, a.first_in, a.last_out, a.worked_minutes, a.ot_minutes, a.late_minutes, a.early_minutes, a.remarks
       FROM attendance_daily a WHERE a.employee_id = ? ORDER BY a.work_date DESC LIMIT 45`,
    id,
  );
  res.json({ employee, movements, recentAttendance: recent });
}));

router.post('/employees', requirePermission('employees', 'create'), ah((req, res) => {
  const v = validateEmployee(req.body);
  const result = run(
    `INSERT INTO employees (emp_code, biometric_id, name, branch_id, department_id, section, designation, grade, category, status, doj, dol, supervisor_id, hod_id, shift_id, phone, email, address, remarks, ot_eligible, created_by, designation_id, grade_id, category_id, status_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v.empCode, v.biometricId, v.name, v.branchId, v.departmentId, v.section, v.designation, v.grade, v.category, v.status,
    v.doj, v.dol, v.supervisorId, v.hodId, v.shiftId, v.phone, v.email, v.address, v.remarks, v.otEligible, req.user!.id,
    v.designationId, v.gradeId, v.categoryId, v.statusId,
  );
  if (v.biometricId) remapPunches(v.biometricId);
  audit(req, { module: 'employees', action: 'create', recordType: 'employee', recordId: result.lastInsertRowid, after: v });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/employees/:id', requirePermission('employees', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const before = get<any>('SELECT * FROM employees WHERE id = ?', id);
  if (!before) throw notFound('Employee not found');
  const merged: any = { ...before, ...req.body, empCode: req.body?.empCode ?? before.emp_code, name: req.body?.name ?? before.name };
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
       designation_id=?, grade_id=?, category_id=?, status_id=?, updated_at=datetime('now')
     WHERE id=?`,
    v.empCode, v.biometricId, v.name, v.branchId, v.departmentId, v.section, v.designation, v.grade, v.category, v.status,
    v.doj, v.dol, v.supervisorId, v.hodId, v.shiftId, v.phone, v.email, v.address, v.remarks, v.otEligible,
    v.designationId, v.gradeId, v.categoryId, v.statusId, id,
  );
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

export default router;
