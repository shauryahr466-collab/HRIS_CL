/**
 * Go-live cleanup: disable the accounts created by the demo seed.
 *
 *   npm run demo:off            (or double-click scripts\disable-demo-users.bat)
 *
 * The database comes from the application's own data path (the same resolution,
 * connection settings and busy timeout the server uses), and deactivation goes
 * through `deactivateAccount()` - the function the user-management API uses - so a
 * disabled account and its revoked sessions cannot drift between the two.
 *
 * For hr, supervisor, hod, payroll, viewer and auditor it prints what it changed:
 * the account is deactivated (row and history kept) and every session is revoked.
 * `admin` and any Super Admin account are refused, in the loop and in the SQL.
 *
 * Safe while the server is running (WAL) and safe to run twice.
 */
import { all, closeDb } from '../db';
import { DB_FILE } from '../config';
import { audit } from '../lib/audit';
import { deactivateAccount } from '../services/users';

const DEMO_USERNAMES = ['hr', 'supervisor', 'hod', 'payroll', 'viewer', 'auditor'];
const ALWAYS_PROTECTED = new Set(['admin']);

interface AccountRow {
  id: number;
  username: string;
  full_name: string;
  is_active: number;
  role_name: string;
  is_super_admin: number;
}

function main(): number {
  console.log('Attendance System - go-live demo account cleanup');
  console.log(`Database: ${DB_FILE}\n`);

  let accounts: AccountRow[];
  try {
    accounts = all<AccountRow>(
      `SELECT u.id, u.username, u.full_name, u.is_active, r.name AS role_name, r.is_super_admin
         FROM users u JOIN roles r ON r.id = u.role_id`,
    );
  } catch (err: any) {
    console.error(`[ERROR] ${DB_FILE} does not look like an attendance database (${err?.message ?? err}).`);
    console.error('Check attendance.config.json / DATA_DIR and run this on the server PC.');
    return 1;
  }
  if (!accounts.length) {
    console.error('[ERROR] No user accounts found. Nothing was changed.');
    return 1;
  }

  const byName = new Map(accounts.map((a) => [a.username.toLowerCase(), a]));
  let disabled = 0;
  let alreadyDisabled = 0;
  let missing = 0;
  let refused = 0;
  let sessionsRevoked = 0;

  for (const username of DEMO_USERNAMES) {
    const account = byName.get(username);
    if (!account) {
      missing += 1;
      console.log(`  ${username.padEnd(12)} not found (nothing to do)`);
      continue;
    }
    if (account.is_super_admin || ALWAYS_PROTECTED.has(account.username.toLowerCase())) {
      refused += 1;
      console.log(`  ${account.username.padEnd(12)} REFUSED - administrator account, left unchanged`);
      continue;
    }

    const result = deactivateAccount(account.id, { allowSuperAdmin: false });
    sessionsRevoked += result.sessionsRevoked;
    const detail = `${account.full_name} (${account.role_name}) - ${result.sessionsRevoked} session(s) revoked`;
    if (result.changed) {
      audit(null, {
        module: 'users',
        action: 'deactivate',
        recordType: 'user',
        recordId: account.id,
        before: { isActive: 1 },
        after: { isActive: 0 },
        remarks: 'Go-live cleanup: seeded demo account disabled (npm run demo:off)',
      });
      disabled += 1;
      console.log(`  ${account.username.padEnd(12)} DISABLED  ${detail}`);
    } else if (result.blocked) {
      refused += 1;
      console.log(`  ${account.username.padEnd(12)} REFUSED - administrator account, left unchanged`);
    } else {
      alreadyDisabled += 1;
      console.log(`  ${account.username.padEnd(12)} already disabled  ${detail}`);
    }
  }

  const activeAdmins = all<{ username: string }>(
    `SELECT u.username FROM users u JOIN roles r ON r.id = u.role_id
      WHERE r.is_super_admin = 1 AND u.is_active = 1 ORDER BY u.username`,
  );
  console.log(
    `\n${disabled} account(s) disabled, ${alreadyDisabled} already disabled, ${missing} not found, ` +
      `${refused} refused, ${sessionsRevoked} session(s) revoked.`,
  );
  console.log(`Administrator account(s) left active: ${activeAdmins.map((u) => u.username).join(', ') || '(none!)'}`);
  if (!activeAdmins.length) {
    console.error('[WARNING] No active Super Admin account remains, so nobody could sign in. Check User Management.');
    return 1;
  }
  console.log('Demo accounts can no longer sign in. Your own account is unchanged.');
  return 0;
}

try {
  process.exitCode = main();
} catch (err: any) {
  console.error(`\n[ERROR] ${err?.message ?? err}`);
  process.exitCode = 1;
} finally {
  closeDb();
}
