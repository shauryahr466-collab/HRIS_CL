import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { get, run, all } from './db';
import { SESSION_HOURS } from './config';
import { forbidden, HttpError } from './lib/http';
import type { AuthUser } from './types';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
function safeJson(v: any): any[] { try { return JSON.parse(v ?? '[]'); } catch { return []; } }

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }).toString('hex');
  return `scrypt$${SCRYPT.N}$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [scheme, nStr, salt, hash] = stored.split('$');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const expected = Buffer.from(hash, 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length, {
      N: Number(nStr) || SCRYPT.N,
      r: SCRYPT.r,
      p: SCRYPT.p,
    });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function passwordProblem(password: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters long';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'Password must contain letters and numbers';
  return null;
}

export function createSession(userId: number, ip: string | undefined, userAgent: string | undefined): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const hours = Number(get<{ value: string }>('SELECT value FROM settings WHERE key = ?', 'session_hours')?.value ?? SESSION_HOURS) || SESSION_HOURS;
  const expires = new Date(Date.now() + hours * 3600_000);
  run(
    'INSERT INTO sessions (token, user_id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
    token,
    userId,
    new Date().toISOString(),
    expires.toISOString(),
    ip ?? null,
    (userAgent ?? '').slice(0, 300),
  );
  run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
  return { token, expiresAt: expires.toISOString() };
}

export function destroySession(token: string) {
  run('DELETE FROM sessions WHERE token = ?', token);
}

export function loadUserBySession(token: string): AuthUser | null {
  const row = get<any>(
    `SELECT u.id, u.username, u.full_name, u.role_id, u.employee_id, u.is_active,
            r.name AS role_name, r.is_super_admin, r.data_scope, u.scope_contractors, u.scope_locations, u.scope_departments, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN roles r ON r.id = u.role_id
      WHERE s.token = ?`,
    token,
  );
  if (!row) return null;
  if (!row.is_active) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    destroySession(token);
    return null;
  }
  return buildAuthUser(row);
}

export function buildAuthUser(row: any): AuthUser {
  const permissions = new Set<string>();
  if (row.is_super_admin) {
    permissions.add('*');
  } else {
    const rows = all<{ module_key: string; action: string }>(
      `SELECT rp.module_key, rp.action
         FROM role_permissions rp
         JOIN role_modules rm ON rm.role_id = rp.role_id AND rm.module_key = rp.module_key
         JOIN modules m ON m.key = rp.module_key
        WHERE rp.role_id = ? AND rm.is_enabled = 1 AND m.is_enabled = 1`,
      row.role_id,
    );
    for (const p of rows) permissions.add(`${p.module_key}:${p.action}`);
  }
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    roleId: row.role_id,
    roleName: row.role_name,
    isSuperAdmin: !!row.is_super_admin,
    dataScope: (row.data_scope ?? 'all') as AuthUser['dataScope'],
    employeeId: row.employee_id ?? null,
    scopeContractors: safeJson(row.scope_contractors),
    scopeLocations: safeJson(row.scope_locations),
    scopeDepartments: safeJson(row.scope_departments),
    permissions,
  };
}

export function can(user: AuthUser | undefined, moduleKey: string, action: string): boolean {
  if (!user) return false;
  if (user.isSuperAdmin) return true;
  return user.permissions.has(`${moduleKey}:${action}`);
}

/**
 * A module is usable only when it is enabled system-wide AND enabled for the
 * user's role. Super Admin always retains access so a module cannot lock the
 * administrator out of the configuration screen.
 */
export function moduleAllowed(roleId: number, moduleKey: string, isSuperAdmin = false): boolean {
  if (isSuperAdmin) return true;
  const system = get<{ is_enabled: number }>('SELECT is_enabled FROM modules WHERE key = ?', moduleKey);
  if (system && !system.is_enabled) return false;
  const role = get<{ is_enabled: number }>(
    'SELECT is_enabled FROM role_modules WHERE role_id = ? AND module_key = ?',
    roleId,
    moduleKey,
  );
  return !role || !!role.is_enabled;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Authentication required'));
  next();
}

/** Super Admin only. Used for master data that no other role may change. */
export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Authentication required'));
  if (!req.user.isSuperAdmin) return next(forbidden('Master data can only be managed by a Super Admin'));
  next();
}

export function requirePermission(moduleKey: string, action: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, 'Authentication required'));
    if (!moduleAllowed(req.user.roleId, moduleKey, req.user.isSuperAdmin)) return next(forbidden('This module is disabled'));
    if (!can(req.user, moduleKey, action)) return next(forbidden());
    next();
  };
}

/** Month lock and unlock are limited to HR Administrator (and Super Admin). */
export function requireMonthControl(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Authentication required'));
  if (req.user.isSuperAdmin) return next();
  if (req.user.roleName !== 'HR Administrator') {
    return next(forbidden('Only HR Administrator can lock or unlock an attendance month'));
  }
  next();
}

/** Attach the session user (if any) to every request. */
export function attachUser(req: Request, _res: Response, next: NextFunction) {
  const cookieToken = req.cookies?.sid as string | undefined;
  const headerToken = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : undefined;
  const token = cookieToken || headerToken;
  if (token) {
    const user = loadUserBySession(token);
    if (user) {
      req.user = user;
      req.sessionToken = token;
    }
  }
  next();
}

// --- simple brute-force protection -------------------------------------------------
const attempts = new Map<string, { count: number; firstAt: number }>();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export function checkLoginRate(ip: string, username: string) {
  // Drop expired keys so a long-running server does not accumulate every
  // username/IP pair ever attempted.
  if (attempts.size > 2000) {
    for (const [key, rec] of attempts) {
      if (Date.now() - rec.firstAt >= WINDOW_MS) attempts.delete(key);
    }
  }
  const key = `${ip}|${username.toLowerCase()}`;
  const rec = attempts.get(key);
  if (rec && Date.now() - rec.firstAt < WINDOW_MS && rec.count >= MAX_ATTEMPTS) {
    throw new HttpError(429, 'Too many failed login attempts. Please wait a few minutes and try again.');
  }
}

export function recordLoginFailure(ip: string, username: string) {
  const key = `${ip}|${username.toLowerCase()}`;
  const rec = attempts.get(key);
  if (!rec || Date.now() - rec.firstAt >= WINDOW_MS) attempts.set(key, { count: 1, firstAt: Date.now() });
  else rec.count++;
}

export function clearLoginFailures(ip: string, username: string) {
  attempts.delete(`${ip}|${username.toLowerCase()}`);
}
