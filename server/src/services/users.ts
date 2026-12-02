import { get, run, tx } from '../db';

/**
 * Account status changes shared by the user-management API and the go-live
 * cleanup CLI, so both end a login the same way (deactivate + revoke sessions).
 */
export type DeactivationBlock = 'not_found' | 'super_admin';

export interface DeactivationResult {
  /** The account was active and is now inactive. */
  changed: boolean;
  sessionsRevoked: number;
  /** Set when nothing was changed. */
  blocked: DeactivationBlock | null;
}

/** End every session of a user (used when the account is deactivated or its password reset). */
export function revokeSessions(userId: number): number {
  return run('DELETE FROM sessions WHERE user_id = ?', userId).changes;
}

/**
 * Deactivate an account and revoke its sessions, keeping the users row and its
 * history. `allowSuperAdmin` is false for unattended callers: a Super Admin row is
 * then refused, and the UPDATE itself carries the same guard.
 */
export function deactivateAccount(userId: number, options: { allowSuperAdmin: boolean }): DeactivationResult {
  const target = get<{ id: number; is_super_admin: number }>(
    `SELECT u.id, r.is_super_admin FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
    userId,
  );
  if (!target) return { changed: false, sessionsRevoked: 0, blocked: 'not_found' };
  if (target.is_super_admin && !options.allowSuperAdmin) {
    return { changed: false, sessionsRevoked: 0, blocked: 'super_admin' };
  }
  return tx(() => {
    const changed =
      run(
        `UPDATE users SET is_active = 0, updated_at = datetime('now')
          WHERE id = ? AND is_active = 1
            AND (? = 1 OR (SELECT is_super_admin FROM roles WHERE roles.id = users.role_id) = 0)`,
        userId,
        options.allowSuperAdmin ? 1 : 0,
      ).changes > 0;
    return { changed, sessionsRevoked: revokeSessions(userId), blocked: null };
  });
}
