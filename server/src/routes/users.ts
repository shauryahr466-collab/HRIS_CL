import { Router } from 'express';
import { all, get, run, tx } from '../db';
import { hashPassword, passwordProblem, requireAuth, requirePermission } from '../auth';
import { ah, badRequest, forbidden, notFound, optStr, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { deactivateAccount, revokeSessions } from '../services/users';
import { ACTIONS, MODULES, moduleActions } from '../catalog';

const router = Router();

// ---------------------------------------------------------------- users
router.get('/users', requirePermission('users', 'view'), ah((req, res) => {
  const pg = paging(req, 50);
  const search = str(req.query.search, 100);
  const where = search ? 'WHERE u.username LIKE ? OR u.full_name LIKE ? OR r.name LIKE ?' : '';
  const params = search ? [`%${search}%`, `%${search}%`, `%${search}%`] : [];
  const rows = all(
    `SELECT u.id, u.username, u.full_name, u.email, u.phone, u.is_active, u.must_change_password, u.last_login_at,
            u.created_at, u.role_id, r.name AS role_name, r.is_super_admin, e.emp_code, e.name AS employee_name,
            u.scope_contractors, u.scope_locations, u.scope_departments, u.failed_login_count, u.locked_until
       FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN employees e ON e.id = u.employee_id
       ${where} ORDER BY u.username LIMIT ? OFFSET ?`,
    ...params,
    pg.limit,
    pg.offset,
  );
  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id ${where}`, ...params)?.c ?? 0;
  res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

function assertCanManageRole(req: any, roleId: number) {
  const role = get<any>('SELECT * FROM roles WHERE id = ?', roleId);
  if (!role) throw badRequest('Role not found');
  if (role.is_super_admin && !req.user.isSuperAdmin) throw forbidden('Only a Super Admin can assign or modify the Super Admin role');
  return role;
}

router.post('/users', requirePermission('users', 'create'), ah((req, res) => {
  const username = str(req.body?.username, 60).toLowerCase();
  const fullName = str(req.body?.fullName, 120);
  const password = String(req.body?.password ?? '');
  const roleId = Number(req.body?.roleId);
  if (!username || !fullName || !roleId) throw badRequest('Username, full name and role are required');
  if (!/^[a-z0-9._-]{3,60}$/.test(username)) throw badRequest('Username may contain letters, numbers, dots, dashes and underscores (min 3 characters)');
  const problem = passwordProblem(password);
  if (problem) throw badRequest(problem);
  if (get('SELECT id FROM users WHERE username = ? COLLATE NOCASE', username)) throw badRequest('Username already exists');
  assertCanManageRole(req, roleId);
  const employeeId = req.body?.employeeId ? Number(req.body.employeeId) : null;
  if (employeeId && !get('SELECT id FROM employees WHERE id = ?', employeeId)) throw badRequest('Linked employee not found');
  const result = run(
    `INSERT INTO users (username, password_hash, full_name, email, phone, role_id, employee_id, is_active, must_change_password, scope_contractors, scope_locations, scope_departments, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    username,
    hashPassword(password),
    fullName,
    optStr(req.body?.email, 120),
    optStr(req.body?.phone, 40),
    roleId,
    employeeId,
    1,
    JSON.stringify(req.body?.scopeContractors ?? []),
    JSON.stringify(req.body?.scopeLocations ?? []),
    JSON.stringify(req.body?.scopeDepartments ?? []),
    req.user!.id,
  );
  audit(req, { module: 'users', action: 'create', recordType: 'user', recordId: result.lastInsertRowid, after: { username, fullName, roleId } });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/users/:id', requirePermission('users', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const before = get<any>('SELECT * FROM users WHERE id = ?', id);
  if (!before) throw notFound('User not found');
  if (!req.user!.isSuperAdmin) {
    const targetRole = get<any>('SELECT is_super_admin FROM roles WHERE id = ?', before.role_id);
    if (targetRole?.is_super_admin) throw forbidden('Only a Super Admin can modify a Super Admin account');
  }
  const roleId = req.body?.roleId ? Number(req.body.roleId) : before.role_id;
  assertCanManageRole(req, roleId);
  const fullName = str(req.body?.fullName, 120) || before.full_name;
  const isActive = req.body?.isActive !== undefined ? (req.body.isActive ? 1 : 0) : before.is_active;
  if (id === req.user!.id && isActive === 0) throw badRequest('You cannot deactivate your own account');
  const employeeId = req.body?.employeeId !== undefined ? (req.body.employeeId ? Number(req.body.employeeId) : null) : before.employee_id;
  const scopeContractors = req.body?.scopeContractors !== undefined ? JSON.stringify(req.body.scopeContractors) : before.scope_contractors;
  const scopeLocations = req.body?.scopeLocations !== undefined ? JSON.stringify(req.body.scopeLocations) : before.scope_locations;
  const scopeDepartments = req.body?.scopeDepartments !== undefined ? JSON.stringify(req.body.scopeDepartments) : before.scope_departments;
  run(
    `UPDATE users SET full_name = ?, email = ?, phone = ?, role_id = ?, employee_id = ?, is_active = ?, scope_contractors = ?, scope_locations = ?, scope_departments = ?, updated_at = datetime('now') WHERE id = ?`,
    fullName,
    optStr(req.body?.email ?? before.email, 120),
    optStr(req.body?.phone ?? before.phone, 40),
    roleId,
    employeeId,
    isActive,
    scopeContractors,
    scopeLocations,
    scopeDepartments,
    id,
  );
  if (!isActive) revokeSessions(id);
  audit(req, {
    module: 'users',
    action: 'edit',
    recordType: 'user',
    recordId: id,
    before: { fullName: before.full_name, roleId: before.role_id, isActive: before.is_active },
    after: { fullName, roleId, isActive },
  });
  res.json({ ok: true });
}));

router.post('/users/:id/reset-password', requirePermission('users', 'manage_users'), ah((req, res) => {
  const id = Number(req.params.id);
  const target = get<any>('SELECT u.*, r.is_super_admin FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?', id);
  if (!target) throw notFound('User not found');
  if (target.is_super_admin && !req.user!.isSuperAdmin) throw forbidden('Only a Super Admin can reset a Super Admin password');
  const password = String(req.body?.newPassword ?? '');
  const problem = passwordProblem(password);
  if (problem) throw badRequest(problem);
  run('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = datetime(\'now\') WHERE id = ?', hashPassword(password), id);
  revokeSessions(id);
  audit(req, { module: 'users', action: 'reset_password', recordType: 'user', recordId: id });
  res.json({ ok: true });
}));

router.delete('/users/:id', requirePermission('users', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  if (id === req.user!.id) throw badRequest('You cannot deactivate your own account');
  const result = deactivateAccount(id, { allowSuperAdmin: req.user!.isSuperAdmin });
  if (result.blocked === 'not_found') throw notFound('User not found');
  if (result.blocked === 'super_admin') throw forbidden('Only a Super Admin can deactivate a Super Admin account');
  audit(req, { module: 'users', action: 'deactivate', recordType: 'user', recordId: id });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- roles & permissions
router.get('/roles', requirePermission('roles', 'view'), ah((_req, res) => {
  const rows = all(
    `SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS user_count,
            (SELECT COUNT(*) FROM role_permissions rp WHERE rp.role_id = r.id) AS permission_count
       FROM roles r ORDER BY r.is_super_admin DESC, r.name`,
  );
  res.json({ rows });
}));

router.get('/permissions/catalog', requirePermission('roles', 'view'), ah((_req, res) => {
  res.json({
    actions: ACTIONS,
    modules: MODULES.map((m) => ({ ...m, actions: moduleActions(m.key) })),
  });
}));

router.get('/roles/:id', requirePermission('roles', 'view'), ah((req, res) => {
  const id = Number(req.params.id);
  const role = get<any>('SELECT * FROM roles WHERE id = ?', id);
  if (!role) throw notFound('Role not found');
  const perms = all<{ module_key: string; action: string }>('SELECT module_key, action FROM role_permissions WHERE role_id = ?', id);
  const modules = all<{ module_key: string; is_enabled: number }>('SELECT module_key, is_enabled FROM role_modules WHERE role_id = ?', id);
  res.json({ role, permissions: perms.map((p) => `${p.module_key}:${p.action}`), modules: modules.map((m) => ({ key: m.module_key, enabled: !!m.is_enabled })) });
}));

router.post('/roles', requirePermission('roles', 'create'), ah((req, res) => {
  const name = str(req.body?.name, 80);
  if (!name) throw badRequest('Role name is required');
  if (get('SELECT id FROM roles WHERE name = ? COLLATE NOCASE', name)) throw badRequest('A role with this name already exists');
  const dataScope = ['all', 'own_department', 'own_team'].includes(req.body?.dataScope) ? req.body.dataScope : 'all';
  const result = run('INSERT INTO roles (name, description, is_system, is_super_admin, data_scope) VALUES (?, ?, 0, 0, ?)', name, optStr(req.body?.description, 400), dataScope);
  const roleId = result.lastInsertRowid;
  tx(() => {
    for (const m of MODULES) run('INSERT OR IGNORE INTO role_modules (role_id, module_key, is_enabled) VALUES (?, ?, 1)', roleId, m.key);
    if (req.body?.copyFromRoleId) {
      for (const p of all<{ module_key: string; action: string }>('SELECT module_key, action FROM role_permissions WHERE role_id = ?', Number(req.body.copyFromRoleId))) {
        run('INSERT OR IGNORE INTO role_permissions (role_id, module_key, action) VALUES (?, ?, ?)', roleId, p.module_key, p.action);
      }
    }
  });
  audit(req, { module: 'roles', action: 'create', recordType: 'role', recordId: roleId, after: { name, dataScope } });
  res.status(201).json({ id: roleId });
}));

router.put('/roles/:id', requirePermission('roles', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const role = get<any>('SELECT * FROM roles WHERE id = ?', id);
  if (!role) throw notFound('Role not found');
  if (role.is_super_admin) throw forbidden('The Super Admin role cannot be modified');
  const name = str(req.body?.name, 80) || role.name;
  if (name.toLowerCase() !== role.name.toLowerCase() && get('SELECT id FROM roles WHERE name = ? COLLATE NOCASE', name)) throw badRequest('A role with this name already exists');
  const dataScope = ['all', 'own_department', 'own_team'].includes(req.body?.dataScope) ? req.body.dataScope : role.data_scope;
  run('UPDATE roles SET name = ?, description = ?, data_scope = ?, updated_at = datetime(\'now\') WHERE id = ?', name, optStr(req.body?.description ?? role.description, 400), dataScope, id);
  audit(req, { module: 'roles', action: 'edit', recordType: 'role', recordId: id, before: { name: role.name, dataScope: role.data_scope }, after: { name, dataScope } });
  res.json({ ok: true });
}));

router.delete('/roles/:id', requirePermission('roles', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  const role = get<any>('SELECT * FROM roles WHERE id = ?', id);
  if (!role) throw notFound('Role not found');
  if (role.is_system || role.is_super_admin) throw badRequest('System roles cannot be deleted');
  const users = get<{ c: number }>('SELECT COUNT(*) AS c FROM users WHERE role_id = ?', id)?.c ?? 0;
  if (users > 0) throw badRequest(`This role is assigned to ${users} user(s). Reassign them before deleting.`);
  run('DELETE FROM roles WHERE id = ?', id);
  audit(req, { module: 'roles', action: 'delete', recordType: 'role', recordId: id, before: role });
  res.json({ ok: true });
}));

router.put('/roles/:id/permissions', requirePermission('roles', 'configure'), ah((req, res) => {
  const id = Number(req.params.id);
  const role = get<any>('SELECT * FROM roles WHERE id = ?', id);
  if (!role) throw notFound('Role not found');
  if (role.is_super_admin) throw forbidden('Super Admin permissions are fixed and cannot be reduced');
  const list = req.body?.permissions;
  if (!Array.isArray(list)) throw badRequest('permissions array is required');
  const valid = new Set<string>();
  for (const m of MODULES) for (const a of moduleActions(m.key)) valid.add(`${m.key}:${a}`);
  tx(() => {
    run('DELETE FROM role_permissions WHERE role_id = ?', id);
    for (const p of list) {
      const key = String(p?.key ?? `${p?.moduleKey}:${p?.action}`);
      if (!valid.has(key)) continue;
      const [moduleKey, action] = key.split(':');
      run('INSERT OR IGNORE INTO role_permissions (role_id, module_key, action) VALUES (?, ?, ?)', id, moduleKey, action);
      run('INSERT OR IGNORE INTO role_modules (role_id, module_key, is_enabled) VALUES (?, ?, 1)', id, moduleKey);
    }
  });
  audit(req, { module: 'roles', action: 'configure_permissions', recordType: 'role', recordId: id, after: { permissions: list.length } });
  res.json({ ok: true });
}));

router.put('/roles/:id/modules', requirePermission('roles', 'configure'), ah((req, res) => {
  const id = Number(req.params.id);
  const role = get<any>('SELECT * FROM roles WHERE id = ?', id);
  if (!role) throw notFound('Role not found');
  if (role.is_super_admin) throw forbidden('Super Admin module access cannot be restricted');
  const list = req.body?.modules;
  if (!Array.isArray(list)) throw badRequest('modules array is required');
  tx(() => {
    for (const m of list) {
      if (!MODULES.some((x) => x.key === m?.key)) continue;
      run(
        `INSERT INTO role_modules (role_id, module_key, is_enabled) VALUES (?, ?, ?)
         ON CONFLICT(role_id, module_key) DO UPDATE SET is_enabled = excluded.is_enabled`,
        id,
        m.key,
        m.enabled ? 1 : 0,
      );
    }
  });
  audit(req, { module: 'roles', action: 'configure_modules', recordType: 'role', recordId: id, after: list });
  res.json({ ok: true });
}));

router.get('/modules', requireAuth, ah((_req, res) => {
  res.json({ rows: all('SELECT key, name, sort_order, is_enabled FROM modules ORDER BY sort_order') });
}));

router.put('/modules/:key', requirePermission('roles', 'configure'), ah((req, res) => {
  const key = String(req.params.key);
  const module = get<any>('SELECT * FROM modules WHERE key = ?', key);
  if (!module) throw notFound('Module not found');
  if (key === 'settings' && req.body?.isEnabled === false) throw badRequest('The System Configuration module cannot be disabled');
  run('UPDATE modules SET is_enabled = ? WHERE key = ?', req.body?.isEnabled ? 1 : 0, key);
  audit(req, { module: 'roles', action: 'toggle_module', recordType: 'module', recordId: key, before: { enabled: module.is_enabled }, after: { enabled: !!req.body?.isEnabled } });
  res.json({ ok: true });
}));

router.post('/users/:id/unlock', requirePermission('users', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  run('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?', id);
  audit(req, { module: 'users', action: 'unlock', recordType: 'user', recordId: id });
  res.json({ ok: true });
}));

export default router;
