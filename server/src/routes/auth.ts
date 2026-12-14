import { Router } from 'express';
import { all, get, run } from '../db';
import {
  attachUser,
  checkLoginRate,
  clearLoginFailures,
  createSession,
  destroySession,
  hashPassword,
  passwordProblem,
  recordLoginFailure,
  requireAuth,
  verifyPassword,
} from '../auth';
import { ah, badRequest, HttpError, str } from '../lib/http';
import { audit } from '../lib/audit';
import { APP_VERSION } from '../config';
import { settingsMap } from '../db/seed';
import { syncDevicesOnSignIn } from '../services/sync';

const router = Router();

function userPayload(userId: number) {
  const row = get<any>(
    `SELECT u.id, u.username, u.full_name, u.email, u.phone, u.role_id, u.employee_id, u.must_change_password,
            u.last_login_at, r.name AS role_name, r.is_super_admin, r.data_scope
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
    userId,
  );
  if (!row) throw new HttpError(401, 'User no longer exists');
  const permissions = row.is_super_admin
    ? ['*']
    : all<{ module_key: string; action: string }>(
        `SELECT rp.module_key, rp.action FROM role_permissions rp
           JOIN role_modules rm ON rm.role_id = rp.role_id AND rm.module_key = rp.module_key AND rm.is_enabled = 1
           JOIN modules m ON m.key = rp.module_key AND m.is_enabled = 1
          WHERE rp.role_id = ?`,
        row.role_id,
      ).map((p) => `${p.module_key}:${p.action}`);
  const modules = row.is_super_admin
    ? all<{ key: string }>('SELECT key FROM modules WHERE is_enabled = 1 ORDER BY sort_order').map((m) => m.key)
    : all<{ key: string }>(
        `SELECT m.key FROM modules m JOIN role_modules rm ON rm.module_key = m.key AND rm.role_id = ? AND rm.is_enabled = 1
          WHERE m.is_enabled = 1 ORDER BY m.sort_order`,
        row.role_id,
      ).map((m) => m.key);
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    roleId: row.role_id,
    roleName: row.role_name,
    isSuperAdmin: !!row.is_super_admin,
    dataScope: row.data_scope,
    employeeId: row.employee_id,
    mustChangePassword: !!row.must_change_password,
    lastLoginAt: row.last_login_at,
    permissions,
    modules,
  };
}

router.get('/app-info', ah((_req, res) => {
  const s = settingsMap();
  res.json({ companyName: s.company_name, companyAddress: s.company_address, version: APP_VERSION });
}));

router.post('/login', ah((req, res) => {
  const username = str(req.body?.username, 60);
  const password = String(req.body?.password ?? '');
  if (!username || !password) throw badRequest('Username and password are required');
  const ip = req.ip ?? '';
  checkLoginRate(ip, username);
  const user = get<any>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', username);
  if (user?.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    run('INSERT INTO login_log (username, user_id, ip, result) VALUES (?, ?, ?, ?)', username, user?.id ?? null, ip, 'locked');
    throw new HttpError(423, 'Account is locked. Contact your administrator.');
  }
  if (!user || !verifyPassword(password, user.password_hash)) {
    recordLoginFailure(ip, username);
    if (user) {
      const n = (user.failed_login_count ?? 0) + 1;
      const locked = n >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      run('UPDATE users SET failed_login_count = ?, locked_until = ? WHERE id = ?', n, locked, user.id);
      run('INSERT INTO login_log (username, user_id, ip, result) VALUES (?, ?, ?, ?)', username, user.id, ip, 'failed');
    } else {
      run('INSERT INTO login_log (username, user_id, ip, result) VALUES (?, ?, ?, ?)', username, null, ip, 'failed');
    }
    throw new HttpError(401, 'Invalid username or password');
  }
  if (!user.is_active) throw new HttpError(403, 'This account has been deactivated. Contact your administrator.');
  clearLoginFailures(ip, username);
  run('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?', user.id);
  run('INSERT INTO login_log (username, user_id, ip, result) VALUES (?, ?, ?, ?)', username, user.id, ip, 'success');
  const session = createSession(user.id, ip, req.headers['user-agent']);
  res.cookie('sid', session.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: false,
    maxAge: Math.max(3600_000, new Date(session.expiresAt).getTime() - Date.now()),
    path: '/',
  });
  run('UPDATE users SET last_login_at = datetime(\'now\') WHERE id = ?', user.id);
  audit({ user: { id: user.id, username: user.username } as any, ip } as any, {
    module: 'users',
    action: 'login',
    recordType: 'session',
    remarks: 'Successful login',
  });
  res.json({ user: userPayload(user.id) });
  // Pull any new biometric punches as soon as someone signs in. This runs after
  // the response is sent so an unreachable terminal never delays a sign-in.
  setImmediate(() => {
    syncDevicesOnSignIn().catch((err) => console.error('[signin-sync]', err));
  });
}));

router.post('/logout', attachUser, ah((req, res) => {
  if (req.sessionToken) destroySession(req.sessionToken);
  res.clearCookie('sid', { path: '/' });
  res.json({ ok: true });
}));

router.get('/me', requireAuth, ah((req, res) => {
  res.json({ user: userPayload(req.user!.id) });
}));

router.post('/change-password', requireAuth, ah((req, res) => {
  const current = String(req.body?.currentPassword ?? '');
  const next = String(req.body?.newPassword ?? '');
  const row = get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', req.user!.id);
  if (!row || !verifyPassword(current, row.password_hash)) throw badRequest('Current password is incorrect');
  const problem = passwordProblem(next);
  if (problem) throw badRequest(problem);
  if (current === next) throw badRequest('New password must be different from the current password');
  run('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = datetime(\'now\') WHERE id = ?', hashPassword(next), req.user!.id);
  run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', req.user!.id, req.sessionToken ?? '');
  audit(req, { module: 'users', action: 'change_password', recordType: 'user', recordId: req.user!.id });
  res.json({ ok: true });
}));

export default router;
