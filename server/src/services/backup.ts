import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BACKUP_DIR, DB_FILE } from '../config';
import { all, closeDb, exec, get, reopenDb, run, runMigrations, dbSizeBytes, integrityCheck } from '../db';
import { audit } from '../lib/audit';
import { settingsMap } from '../db/seed';
import { badRequest, notFound } from '../lib/http';
import type { AuthUser } from '../types';

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  const unique = Math.random().toString(36).slice(2, 6);
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${ms}-${unique}`;
};

function integrityOf(file: string): string {
  let test: DatabaseSync | null = null;
  try {
    test = new DatabaseSync(file, { readOnly: true });
    const row = test.prepare('PRAGMA integrity_check').get() as any;
    return row?.integrity_check ?? 'unknown';
  } catch (err: any) {
    return `error: ${err.message}`;
  } finally {
    try {
      test?.close();
    } catch {
      /* ignore */
    }
  }
}

export function createBackup(kind: 'auto' | 'manual' | 'pre-restore', user?: AuthUser) {
  const fileName = `attendance-${stamp()}-${kind}.db`;
  const filePath = path.join(BACKUP_DIR, fileName);
  const safe = filePath.replace(/'/g, "''");
  exec(`VACUUM INTO '${safe}'`);
  const integrity = integrityOf(filePath);
  const size = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  const res = run(
    `INSERT INTO backups (file_name, file_path, size_bytes, kind, integrity, status, created_by, username)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    fileName,
    filePath,
    size,
    kind,
    integrity,
    integrity === 'ok' ? 'ok' : 'corrupt',
    user?.id ?? null,
    user?.username ?? 'system',
  );
  audit({ user } as any, {
    module: 'backup',
    action: 'create',
    recordType: 'backup',
    recordId: res.lastInsertRowid,
    after: { fileName, size, integrity, kind },
  });
  if (kind === 'auto') pruneBackups();
  return { id: res.lastInsertRowid, fileName, filePath, size, integrity, kind };
}

export function pruneBackups() {
  const settings = settingsMap();
  const retention = Math.max(1, Number(settings.backup_retention ?? 30));
  const old = all<{ id: number; file_path: string }>(
    `SELECT id, file_path FROM backups WHERE kind <> 'manual' ORDER BY id DESC LIMIT -1 OFFSET ?`,
    retention,
  );
  for (const b of old) {
    try {
      if (fs.existsSync(b.file_path)) fs.unlinkSync(b.file_path);
    } catch {
      /* keep record if file cannot be removed */
    }
    run('DELETE FROM backups WHERE id = ?', b.id);
  }
  return old.length;
}

export function listBackups() {
  return all(
    `SELECT id, file_name, size_bytes, kind, integrity, status, username, created_at FROM backups ORDER BY id DESC LIMIT 200`,
  );
}

/** Restore with integrity verification and an automatic pre-restore safety copy. */
export function restoreBackup(id: number, user: AuthUser) {
  const backup = get<{ id: number; file_path: string; integrity: string }>('SELECT * FROM backups WHERE id = ?', id);
  if (!backup) throw notFound('Backup not found');
  if (!fs.existsSync(backup.file_path)) throw badRequest('Backup file is missing on disk');
  const integrity = integrityOf(backup.file_path);
  if (integrity !== 'ok') throw badRequest(`Backup failed integrity verification: ${integrity}`);

  const safety = createBackup('pre-restore', user);
  closeDb();
  try {
    fs.copyFileSync(backup.file_path, DB_FILE);
    for (const suffix of ['-wal', '-shm']) {
      const f = `${DB_FILE}${suffix}`;
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  } finally {
    reopenDb();
    runMigrations();
  }
  const check = integrityCheck();
  audit({ user } as any, {
    module: 'backup',
    action: 'restore',
    recordType: 'backup',
    recordId: id,
    remarks: `Restored ${backup.file_path}; safety copy ${safety.fileName}; integrity ${check}`,
  });
  return { ok: true, restoredFrom: backup.file_path, safetyCopy: safety.fileName, integrity: check };
}

export function deleteBackup(id: number, user: AuthUser) {
  const backup = get<{ file_path: string }>('SELECT file_path FROM backups WHERE id = ?', id);
  if (!backup) throw notFound('Backup not found');
  try {
    if (fs.existsSync(backup.file_path)) fs.unlinkSync(backup.file_path);
  } catch {
    /* ignore */
  }
  run('DELETE FROM backups WHERE id = ?', id);
  audit({ user } as any, { module: 'backup', action: 'delete', recordType: 'backup', recordId: id });
}

export function health() {
  let dbOk = true;
  let dbError: string | null = null;
  try {
    get('SELECT 1 AS ok');
  } catch (err: any) {
    dbOk = false;
    dbError = err.message;
  }
  return {
    status: dbOk ? 'ok' : 'degraded',
    database: { ok: dbOk, file: DB_FILE, sizeBytes: dbSizeBytes(), error: dbError, wal: fs.existsSync(`${DB_FILE}-wal`) },
    integrity: dbOk ? integrityCheck() : 'unknown',
    uptimeSeconds: Math.round(process.uptime()),
    node: process.version,
    memoryMb: Math.round(process.memoryUsage().rss / 1048576),
    serverTime: new Date().toISOString(),
  };
}

export function lastBackup() {
  return get<{ created_at: string; file_name: string; kind: string }>(
    'SELECT created_at, file_name, kind FROM backups ORDER BY id DESC LIMIT 1',
  );
}
