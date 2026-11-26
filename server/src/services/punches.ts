import crypto from 'node:crypto';
import { all, get, run, tx } from '../db';

export interface PunchInput {
  deviceUserId: string;
  /** local wall clock: YYYY-MM-DD HH:MM:SS */
  punchTime: string;
  punchType?: string;
  verifyType?: string;
  statusCode?: string;
  raw?: unknown;
}

export interface InsertResult {
  fetched: number;
  inserted: number;
  duplicates: number;
  unmatched: number;
  employeeMatched: number;
  dates: string[];
  invalid: number;
}

/**
 * Deterministic fingerprint => identical events from any source (device pull,
 * device push, Excel import) are stored exactly once. The source/device serial
 * is deliberately NOT part of the fingerprint: one employee cannot punch twice
 * at the same second, so the same employee + timestamp is the same event even
 * when it arrives through a different device or an Excel file.
 */
export function fingerprint(_scope: string, p: PunchInput): string {
  // Only the employee (device user id) and the exact timestamp identify a punch.
  // Punch/verify type and status codes differ between devices, ADMS push and
  // Excel exports of the same physical event, so they are excluded; otherwise
  // the same punch would be counted twice when it arrives through another path.
  const payload = [p.deviceUserId.trim(), p.punchTime].join('|');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function normalizePunchTime(value: unknown): string | null {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return formatLocalDateTime(value);
  }
  const s = String(value ?? '').trim();
  if (!s) return null;
  // 2024-05-01 08:03:12 / 2024-05-01T08:03:12 / 2024-05-01 08:03
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    const pad = (n: string | undefined) => String(n ?? '0').padStart(2, '0');
    return `${m[1]}-${pad(m[2])}-${pad(m[3])} ${pad(m[4])}:${pad(m[5])}:${pad(m[6])}`;
  }
  const d = new Date(s);
  if (!isNaN(d.getTime())) return formatLocalDateTime(d);
  return null;
}

export function formatLocalDateTime(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Insert raw biometric events. Raw records are immutable: duplicates are skipped,
 * never updated, and never deleted during synchronisation.
 */
export function insertPunches(
  punches: PunchInput[],
  opts: { deviceId: number | null; scope: string; source: string; importBatchId?: number | null },
): InsertResult {
  const result: InsertResult = {
    fetched: punches.length,
    inserted: 0,
    duplicates: 0,
    unmatched: 0,
    employeeMatched: 0,
    dates: [],
    invalid: 0,
  };
  const dates = new Set<string>();

  tx(() => {
    const employeeByBio = new Map<string, number>();
    for (const row of all<{ id: number; biometric_id: string }>(
      `SELECT id, biometric_id FROM employees WHERE biometric_id IS NOT NULL AND biometric_id <> ''`,
    )) {
      employeeByBio.set(String(row.biometric_id).trim(), row.id);
    }

    for (const p of punches) {
      const time = normalizePunchTime(p.punchTime);
      const userId = String(p.deviceUserId ?? '').trim();
      if (!time || !userId) {
        result.invalid++;
        continue;
      }
      const fp = fingerprint(opts.scope, { ...p, punchTime: time });
      const punchDate = time.slice(0, 10);
      const employeeId = employeeByBio.get(userId) ?? null;
      const res = run(
        `INSERT OR IGNORE INTO raw_punches
          (device_id, device_user_id, biometric_id, employee_id, punch_time, punch_date, punch_type, verify_type, status_code, fingerprint, source, import_batch_id, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        opts.deviceId,
        userId,
        userId,
        employeeId,
        time,
        punchDate,
        p.punchType ?? null,
        p.verifyType ?? null,
        p.statusCode ?? null,
        fp,
        opts.source,
        opts.importBatchId ?? null,
        p.raw ? JSON.stringify(p.raw).slice(0, 4000) : null,
      );
      if (res.changes === 1) {
        result.inserted++;
        dates.add(punchDate);
        if (employeeId) result.employeeMatched++;
        else result.unmatched++;
      } else {
        result.duplicates++;
      }
    }
  });

  result.dates = [...dates].sort();
  return result;
}

/** Link existing raw punches to employees after a biometric ID is mapped. */
export function remapPunches(biometricId?: string): number {
  const rows = biometricId
    ? all<{ id: number; biometric_id: string }>(
        'SELECT id, biometric_id FROM employees WHERE biometric_id = ?',
        biometricId,
      )
    : all<{ id: number; biometric_id: string }>(
        `SELECT id, biometric_id FROM employees WHERE biometric_id IS NOT NULL AND biometric_id <> ''`,
      );
  let updated = 0;
  tx(() => {
    for (const e of rows) {
      const res = run(
        `UPDATE raw_punches SET employee_id = ?, biometric_id = ?
          WHERE device_user_id = ? AND (employee_id IS NULL OR employee_id <> ?)`,
        e.id,
        e.biometric_id,
        e.biometric_id,
        e.id,
      );
      updated += res.changes;
    }
  });
  return updated;
}

export function unmatchedDeviceUsers(): Array<{ device_user_id: string; punches: number; first_seen: string; last_seen: string }> {
  return all(
    `SELECT device_user_id, COUNT(*) AS punches, MIN(punch_time) AS first_seen, MAX(punch_time) AS last_seen
       FROM raw_punches WHERE employee_id IS NULL GROUP BY device_user_id ORDER BY punches DESC`,
  );
}

export function employeeByBiometric(biometricId: string): { id: number } | undefined {
  return get('SELECT id FROM employees WHERE biometric_id = ?', biometricId);
}
