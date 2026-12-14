import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { DB_FILE } from '../config';
import { MIGRATIONS } from './migrations';

function open(): DatabaseSync {
  const database = new DatabaseSync(DB_FILE);
  database.exec('PRAGMA journal_mode = WAL');
  database.exec('PRAGMA synchronous = NORMAL');
  database.exec('PRAGMA foreign_keys = ON');
  database.exec('PRAGMA busy_timeout = 10000');
  database.exec('PRAGMA wal_autocheckpoint = 1000');
  return database;
}

export let db = open();
let maintenance = false;

export function setMaintenance(value: boolean) {
  maintenance = value;
}

export function inMaintenance(): boolean {
  return maintenance;
}

export function closeDb() {
  try {
    db.close();
  } catch {
    /* already closed */
  }
}

export function reopenDb() {
  db = open();
}

export type Params = Array<string | number | null | bigint | Uint8Array>;

export function all<T = any>(sql: string, ...params: Params): T[] {
  return db.prepare(sql).all(...(params as any)) as T[];
}

export function get<T = any>(sql: string, ...params: Params): T | undefined {
  return db.prepare(sql).get(...(params as any)) as T | undefined;
}

export function run(sql: string, ...params: Params) {
  return db.prepare(sql).run(...(params as any)) as { changes: number; lastInsertRowid: number };
}

export function exec(sql: string) {
  db.exec(sql);
}

let txDepth = 0;

/** Run a synchronous function inside a write transaction (serialized, WAL-safe). */
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth++;
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* already rolled back */
    }
    throw err;
  } finally {
    txDepth--;
  }
}

/**
 * Add a column only when the table does not have it yet.
 *
 * SQLite has no `ADD COLUMN IF NOT EXISTS`. Migration 21 gained the two login
 * lockout columns after some databases had already applied it, so those
 * databases are at the current schema version but miss the columns and every
 * sign-in fails. Repair them here instead of changing an applied migration.
 */
function ensureColumn(table: string, column: string, ddl: string) {
  const exists = all<{ name: string }>(`PRAGMA table_info(${table})`).some((c) => c.name === column);
  if (!exists) run(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

export function runMigrations(): { applied: number; current: number } {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const done = new Set(all<{ id: number }>('SELECT id FROM schema_migrations').map((r) => r.id));
  const pending = MIGRATIONS.filter((m) => !done.has(m.id));
  if (pending.length > 0) {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(DB_FILE, `${DB_FILE}.bak-${stamp}`);
    } catch {
      /* backup is best-effort; never block a migration */
    }
  }
  let applied = 0;
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    tx(() => {
      db.exec(m.sql);
      run('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)', m.id, m.name, new Date().toISOString());
    });
    applied++;
  }
  const tables = new Set(all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`).map((t) => t.name));
  if (tables.has('users')) {
    ensureColumn('users', 'failed_login_count', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('users', 'locked_until', 'TEXT');
  }
  const row = get<{ v: number }>('SELECT COALESCE(MAX(id), 0) AS v FROM schema_migrations');
  return { applied, current: row?.v ?? 0 };
}

export function dbSizeBytes(): number {
  try {
    return fs.statSync(DB_FILE).size;
  } catch {
    return 0;
  }
}

export function integrityCheck(): string {
  try {
    const row = get<{ integrity_check: string }>('PRAGMA integrity_check');
    return row?.integrity_check ?? 'unknown';
  } catch (err: any) {
    return `error: ${err.message}`;
  }
}

export function tableCounts(): Array<{ table: string; rows: number }> {
  const tables = all<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY name`,
  );
  return tables.map((t) => ({
    table: t.name,
    rows: get<{ c: number }>(`SELECT COUNT(*) AS c FROM "${t.name}"`)?.c ?? 0,
  }));
}

export { DB_FILE };
