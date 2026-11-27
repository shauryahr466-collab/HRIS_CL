import { Router } from 'express';
import { all, get, run, tx } from '../db';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest, notFound, optStr, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { diffDays, isDateString } from '../lib/dates';
import { employeeScope } from '../lib/scope';
import { processAttendance } from '../services/attendance';
import { broadcast } from '../realtime';

const router = Router();

// ------------------------------------------------------------------ leave types
router.get('/leave-types', requireAuth, ah((_req, res) => {
  res.json({ rows: all('SELECT * FROM leave_types ORDER BY name') });
}));

router.post('/leave-types', requirePermission('leaves', 'create'), ah((req, res) => {
  const code = str(req.body?.code, 10).toUpperCase();
  const name = str(req.body?.name, 80);
  if (!code || !name) throw badRequest('Leave type code and name are required');
  if (get('SELECT id FROM leave_types WHERE code = ? COLLATE NOCASE', code)) throw badRequest('Leave type code already exists');
  const result = run('INSERT INTO leave_types (code, name, is_paid) VALUES (?, ?, ?)', code, name, req.body?.isPaid === false ? 0 : 1);
  audit(req, { module: 'leaves', action: 'create_type', recordType: 'leave_type', recordId: result.lastInsertRowid, after: { code, name } });
  res.status(201).json({ id: result.lastInsertRowid });
}));

// ------------------------------------------------------------------ leaves
router.get('/leaves', requirePermission('leaves', 'view'), ah((req, res) => {
  const pg = paging(req, 50, 500);
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (req.query.status) { where.push('l.status = ?'); params.push(str(req.query.status, 20)); }
  if (req.query.employeeId) { where.push('l.employee_id = ?'); params.push(Number(req.query.employeeId)); }
  if (req.query.departmentId) { where.push('e.department_id = ?'); params.push(Number(req.query.departmentId)); }
  if (isDateString(req.query.from)) { where.push('l.to_date >= ?'); params.push(String(req.query.from)); }
  if (isDateString(req.query.to)) { where.push('l.from_date <= ?'); params.push(String(req.query.to)); }
  const scope = employeeScope(req.user, 'e');
  if (scope.sql) { where.push(scope.sql.replace(/^\s*AND\s*/,'')); params.push(...scope.params); }
  const sql = where.join(' AND ');
  const rows = all(
    `SELECT l.*, e.emp_code, e.name AS employee_name, d.name AS department, lt.name AS leave_type, lt.code AS leave_code,
            lt.is_paid, ua.full_name AS approved_by_name, ur.full_name AS requested_by_name
       FROM leaves l JOIN employees e ON e.id = l.employee_id
       JOIN leave_types lt ON lt.id = l.leave_type_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN users ua ON ua.id = l.approved_by
       LEFT JOIN users ur ON ur.id = l.applied_by
      WHERE ${sql} ORDER BY l.id DESC LIMIT ? OFFSET ?`,
    ...params, pg.limit, pg.offset,
  );
  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM leaves l JOIN employees e ON e.id=l.employee_id WHERE ${sql}`, ...params)?.c ?? 0;
  res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

router.post('/leaves', requirePermission('leaves', 'create'), ah((req, res) => {
  const employeeId = Number(req.body?.employeeId);
  const leaveTypeId = Number(req.body?.leaveTypeId);
  const fromDate = str(req.body?.fromDate, 10);
  const toDate = str(req.body?.toDate, 10) || fromDate;
  if (!employeeId || !get('SELECT id FROM employees WHERE id = ?', employeeId)) throw badRequest('Select a valid employee');
  if (!leaveTypeId || !get('SELECT id FROM leave_types WHERE id = ?', leaveTypeId)) throw badRequest('Select a valid leave type');
  if (!isDateString(fromDate) || !isDateString(toDate) || fromDate > toDate) throw badRequest('Invalid leave dates');
  const overlap = get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM leaves WHERE employee_id = ? AND status <> 'rejected'
       AND from_date <= ? AND to_date >= ?`,
    employeeId, toDate, fromDate,
  )?.c ?? 0;
  if (overlap) throw badRequest('This employee already has a leave request overlapping these dates');
  const days = diffDays(fromDate, toDate) + 1;
  const result = run(
    `INSERT INTO leaves (employee_id, leave_type_id, from_date, to_date, days, reason, status, applied_by)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    employeeId, leaveTypeId, fromDate, toDate, days, optStr(req.body?.reason, 400), req.user!.id,
  );
  audit(req, { module: 'leaves', action: 'create', recordType: 'leave', recordId: result.lastInsertRowid, after: { employeeId, fromDate, toDate, days } });
  broadcast('leaves.updated', {});
  res.status(201).json({ id: result.lastInsertRowid, days });
}));

function decideLeave(req: any, status: 'approved' | 'rejected') {
  const id = Number(req.params.id);
  const leave = get<any>('SELECT * FROM leaves WHERE id = ?', id);
  if (!leave) throw notFound('Leave request not found');
  if (leave.status !== 'pending') throw badRequest(`This leave request is already ${leave.status}`);
  tx(() => {
    run(`UPDATE leaves SET status = ?, approved_by = ?, approved_at = datetime('now'), remarks = ? WHERE id = ?`, status, req.user!.id, optStr(req.body?.remarks, 400), id);
  });
  if (status === 'approved') {
    processAttendance({ from: leave.from_date, to: leave.to_date, employeeIds: [leave.employee_id] });
  }
  audit(req, { module: 'leaves', action: status, recordType: 'leave', recordId: id, before: { status: leave.status }, after: { status }, remarks: req.body?.remarks });
  broadcast('leaves.updated', { id });
  return { ok: true, status };
}

router.post('/leaves/:id/approve', requirePermission('leaves', 'approve'), ah((req, res) => {
  res.json(decideLeave(req, 'approved'));
}));

router.post('/leaves/:id/reject', requirePermission('leaves', 'reject'), ah((req, res) => {
  res.json(decideLeave(req, 'rejected'));
}));

router.delete('/leaves/:id', requirePermission('leaves', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  const leave = get<any>('SELECT * FROM leaves WHERE id = ?', id);
  if (!leave) throw notFound('Leave request not found');
  if (leave.status === 'approved') throw badRequest('Approved leave cannot be deleted. Reject or adjust attendance instead.');
  run('DELETE FROM leaves WHERE id = ?', id);
  audit(req, { module: 'leaves', action: 'delete', recordType: 'leave', recordId: id, before: leave });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ force attendance
router.get('/force-attendance', requirePermission('force_attendance', 'view'), ah((req, res) => {
  const pg = paging(req, 50, 500);
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (req.query.status) { where.push('f.status = ?'); params.push(str(req.query.status, 20)); }
  if (req.query.employeeId) { where.push('f.employee_id = ?'); params.push(Number(req.query.employeeId)); }
  if (isDateString(req.query.from)) { where.push('f.work_date >= ?'); params.push(String(req.query.from)); }
  if (isDateString(req.query.to)) { where.push('f.work_date <= ?'); params.push(String(req.query.to)); }
  const scope = employeeScope(req.user, 'e');
  if (scope.sql) { where.push(scope.sql.replace(/^\s*AND\s*/,'')); params.push(...scope.params); }
  const sql = where.join(' AND ');
  const rows = all(
    `SELECT f.*, e.emp_code, e.name AS employee_name, d.name AS department,
            ru.full_name AS requested_by_name, du.full_name AS decided_by_name
       FROM force_attendance f JOIN employees e ON e.id = f.employee_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN users ru ON ru.id = f.requested_by
       LEFT JOIN users du ON du.id = f.decided_by
      WHERE ${sql} ORDER BY f.id DESC LIMIT ? OFFSET ?`,
    ...params, pg.limit, pg.offset,
  );
  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM force_attendance f JOIN employees e ON e.id=f.employee_id WHERE ${sql}`, ...params)?.c ?? 0;
  res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

router.post('/force-attendance', requirePermission('force_attendance', 'create'), ah((req, res) => {
  const employeeId = Number(req.body?.employeeId);
  const workDate = str(req.body?.workDate, 10);
  const reason = str(req.body?.reason, 400);
  if (!employeeId || !get('SELECT id FROM employees WHERE id = ?', employeeId)) throw badRequest('Select a valid employee');
  if (!isDateString(workDate)) throw badRequest('A valid date is required');
  if (!reason) throw badRequest('A reason is mandatory for a force attendance request');
  const inTime = optStr(req.body?.inTime, 8);
  const outTime = optStr(req.body?.outTime, 8);
  const existing = get<{ c: number }>(`SELECT COUNT(*) AS c FROM force_attendance WHERE employee_id = ? AND work_date = ? AND status <> 'rejected'`, employeeId, workDate)?.c ?? 0;
  if (existing) throw badRequest('A force attendance request already exists for this employee and date');
  const result = run(
    `INSERT INTO force_attendance (employee_id, work_date, in_time, out_time, status_code, reason, status, requested_by)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    employeeId, workDate, inTime, outTime, str(req.body?.statusCode, 4) || 'FA', reason, req.user!.id,
  );
  audit(req, { module: 'force_attendance', action: 'create', recordType: 'force_attendance', recordId: result.lastInsertRowid, after: { employeeId, workDate, reason } });
  broadcast('force.updated', {});
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.post('/force-attendance/:id/approve', requirePermission('force_attendance', 'approve'), ah((req, res) => {
  const id = Number(req.params.id);
  const row = get<any>('SELECT * FROM force_attendance WHERE id = ?', id);
  if (!row) throw notFound('Force attendance request not found');
  if (row.status !== 'pending') throw badRequest(`This request is already ${row.status}`);
  run(`UPDATE force_attendance SET status = 'approved', decided_by = ?, decided_at = datetime('now'), decision_remarks = ? WHERE id = ?`, req.user!.id, optStr(req.body?.remarks, 300), id);
  processAttendance({ from: row.work_date, to: row.work_date, employeeIds: [row.employee_id] });
  audit(req, { module: 'force_attendance', action: 'approve', recordType: 'force_attendance', recordId: id, remarks: req.body?.remarks });
  broadcast('force.updated', { id });
  res.json({ ok: true });
}));

router.post('/force-attendance/:id/reject', requirePermission('force_attendance', 'reject'), ah((req, res) => {
  const id = Number(req.params.id);
  const row = get<any>('SELECT * FROM force_attendance WHERE id = ?', id);
  if (!row) throw notFound('Force attendance request not found');
  if (row.status !== 'pending') throw badRequest(`This request is already ${row.status}`);
  run(`UPDATE force_attendance SET status = 'rejected', decided_by = ?, decided_at = datetime('now'), decision_remarks = ? WHERE id = ?`, req.user!.id, optStr(req.body?.remarks, 300), id);
  audit(req, { module: 'force_attendance', action: 'reject', recordType: 'force_attendance', recordId: id, remarks: req.body?.remarks });
  broadcast('force.updated', { id });
  res.json({ ok: true });
}));

router.delete('/force-attendance/:id', requirePermission('force_attendance', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  const row = get<any>('SELECT * FROM force_attendance WHERE id = ?', id);
  if (!row) throw notFound('Force attendance request not found');
  if (row.status === 'approved') throw badRequest('Approved force attendance cannot be deleted. It is part of attendance history.');
  run('DELETE FROM force_attendance WHERE id = ?', id);
  audit(req, { module: 'force_attendance', action: 'delete', recordType: 'force_attendance', recordId: id, before: row });
  res.json({ ok: true });
}));

export default router;
