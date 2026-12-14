import { all, get, run } from '../db';
import { HttpError } from '../lib/http';
import { parseISODate } from '../lib/dates';

export interface MonthLockRow {
  id: number;
  year: number;
  month: number;
  status: 'locked' | 'unlocked';
  locked_by: number | null;
  locked_by_name: string | null;
  locked_at: string | null;
  unlock_reason: string | null;
  unlocked_by: number | null;
  unlocked_by_name: string | null;
  unlocked_at: string | null;
}

export function monthLabel(year: number, month: number): string {
  return new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

export function getMonthLock(year: number, month: number): MonthLockRow | undefined {
  return get<MonthLockRow>(
    `SELECT l.*, ul.full_name AS locked_by_name, uu.full_name AS unlocked_by_name
       FROM attendance_month_locks l
       LEFT JOIN users ul ON ul.id = l.locked_by
       LEFT JOIN users uu ON uu.id = l.unlocked_by
      WHERE l.year = ? AND l.month = ?`,
    year,
    month,
  );
}

export function listMonthLocks(year: number): MonthLockRow[] {
  return all<MonthLockRow>(
    `SELECT l.*, ul.full_name AS locked_by_name, uu.full_name AS unlocked_by_name
       FROM attendance_month_locks l
       LEFT JOIN users ul ON ul.id = l.locked_by
       LEFT JOIN users uu ON uu.id = l.unlocked_by
      WHERE l.year = ? ORDER BY l.month`,
    year,
  );
}

/** Locked month keys in a date range, for the attendance engine. */
export function lockedMonthKeys(from: string, to: string): Set<string> {
  const a = parseISODate(from);
  const b = parseISODate(to);
  const rows = all<{ year: number; month: number }>(
    `SELECT year, month FROM attendance_month_locks
      WHERE status = 'locked'
        AND (year * 100 + month) >= ? AND (year * 100 + month) <= ?`,
    a.y * 100 + a.m,
    b.y * 100 + b.m,
  );
  return new Set(rows.map((r) => `${r.year}-${String(r.month).padStart(2, '0')}`));
}

/** Throws 409 when the day's month is locked. Used by every day-level edit. */
export function assertDateUnlocked(dateISO: string): void {
  const { y, m } = parseISODate(dateISO);
  const lock = getMonthLock(y, m);
  if (lock?.status === 'locked') {
    const who = lock.locked_by_name ? ` by ${lock.locked_by_name}` : '';
    throw new HttpError(409, `${monthLabel(y, m)} is locked${who}. Unlock the month before you change a day.`);
  }
}

export function assertMonthUnlocked(year: number, month: number): void {
  const lock = getMonthLock(year, month);
  if (lock?.status === 'locked') {
    const who = lock.locked_by_name ? ` by ${lock.locked_by_name}` : '';
    throw new HttpError(409, `${monthLabel(year, month)} is locked${who}. Unlock the month before you change it.`);
  }
}

export function lockMonth(year: number, month: number, userId: number, ip?: string) {
  run(
    `INSERT INTO attendance_month_locks (year, month, status, locked_by, locked_at, unlock_reason, unlocked_by, unlocked_at, updated_at)
     VALUES (?, ?, 'locked', ?, datetime('now'), NULL, NULL, NULL, datetime('now'))
     ON CONFLICT(year, month) DO UPDATE SET
       status = 'locked', locked_by = excluded.locked_by, locked_at = datetime('now'),
       unlock_reason = NULL, unlocked_by = NULL, unlocked_at = NULL, updated_at = datetime('now')`,
    year,
    month,
    userId,
  );
  void ip;
  return getMonthLock(year, month)!;
}

export function unlockMonth(year: number, month: number, reason: string, userId: number, ip?: string) {
  const lock = getMonthLock(year, month);
  if (!lock || lock.status !== 'locked') throw new HttpError(400, `${monthLabel(year, month)} is not locked`);
  run(
    `UPDATE attendance_month_locks
        SET status = 'unlocked', unlock_reason = ?, unlocked_by = ?, unlocked_at = datetime('now'), updated_at = datetime('now')
      WHERE year = ? AND month = ?`,
    reason,
    userId,
    year,
    month,
  );
  void ip;
  return getMonthLock(year, month)!;
}
