#!/usr/bin/env node
/**
 * Helpers shared by the checks that must never touch the plant's database:
 * `verify:dup-sync` and `verify:excel`.
 *
 * Every check builds its own throw-away `DATA_DIR` under the OS temp folder and
 * starts the built server against it, so the live database is only ever opened
 * read-only to record what it looked like before and after the run.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { paths, root } from './data-dir.mjs';

export { root, paths };

/**
 * Read-only description of the live/plant database: the three counts the go-live
 * checks care about plus SQLite's own integrity check. Nothing here writes.
 */
export function liveSnapshot() {
  const file = paths.dbFile;
  const snap = {
    file,
    exists: fs.existsSync(file),
    readable: false,
    integrity: null,
    punches: null,
    attendance: null,
    batches: null,
    error: null,
  };
  if (!snap.exists) return snap;
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      snap.integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
      snap.punches = Number(db.prepare('SELECT COUNT(*) AS c FROM raw_punches').get().c);
      snap.attendance = Number(db.prepare('SELECT COUNT(*) AS c FROM attendance_daily').get().c);
      snap.batches = Number(db.prepare('SELECT COUNT(*) AS c FROM import_batches').get().c);
      snap.readable = true;
    } finally {
      db.close();
    }
  } catch (err) {
    snap.error = err?.message ?? String(err);
  }
  return snap;
}

export function describeLive(snap) {
  if (!snap.exists) return `${snap.file} (no live database on this machine)`;
  if (!snap.readable) return `${snap.file} (could not be read read-only: ${snap.error})`;
  return `${snap.punches} punches / ${snap.attendance} attendance rows / ${snap.batches} import batches, integrity_check ${snap.integrity}`;
}

/** The counts and integrity check must be identical before and after the run. */
export function liveUnchanged(before, after) {
  if (!before.exists && !after.exists) {
    return { ok: true, detail: 'no live database on this machine, so nothing to protect' };
  }
  if (!before.readable || !after.readable) {
    return {
      ok: !before.exists && !after.exists,
      detail: `live database could not be read read-only before and after (${before.error ?? after.error})`,
    };
  }
  const same =
    before.integrity === after.integrity &&
    before.punches === after.punches &&
    before.attendance === after.attendance &&
    before.batches === after.batches;
  return {
    ok: same,
    detail: same
      ? `unchanged: ${after.punches} punches / ${after.attendance} attendance rows / ${after.batches} import batches, integrity_check ${after.integrity}`
      : `changed from ${describeLive(before)} to ${describeLive(after)}; this check only reads the live file, so the running server wrote those rows — stop the plant's traffic and run it again`,
  };
}

/** A private data folder and database under the OS temp directory. */
export function freshDataDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  const dbFile = path.join(dir, 'data', 'attendance.db');
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  return {
    dir,
    dbFile,
    logFile: path.join(dir, 'server.log'),
    remove() {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    },
  };
}

/** The temp folder must be the one the server opens, never the plant's folder. */
export function assertUnderTemp(target) {
  const tmp = path.resolve(os.tmpdir()) + path.sep;
  if (!path.resolve(target).startsWith(tmp)) {
    throw new Error(`${target} is not under ${os.tmpdir()}; refusing to run against it`);
  }
}

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

export function countPunches(db) {
  return Number(db.prepare('SELECT COUNT(*) AS c FROM raw_punches').get().c);
}

/** Every stored punch, exactly as stored, for before/after comparison. */
export function punchRows(db) {
  const rows = db.prepare('SELECT * FROM raw_punches ORDER BY id').all();
  return rows.map((r) => JSON.stringify(r));
}

/**
 * Negative control: rebuild `raw_punches` without the UNIQUE constraint on
 * `fingerprint`, keeping every row. `INSERT OR IGNORE` then has nothing to
 * ignore, which is what proves the duplicate check fails when its guarantee is
 * removed. Only used on a throw-away database.
 */
export function removeFingerprintUniqueness(db) {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='raw_punches'").get();
  if (!table?.sql) throw new Error('raw_punches is missing from the throw-away database');

  const patched = table.sql.replace(/fingerprint\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i, 'fingerprint TEXT NOT NULL');
  if (patched === table.sql) throw new Error('could not find the UNIQUE constraint on fingerprint to remove');

  const referencing = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name <> 'raw_punches' AND sql LIKE '%REFERENCES raw_punches%'")
    .all();
  if (referencing.length) {
    throw new Error(`other tables reference raw_punches (${referencing.map((r) => r.name).join(', ')}), the control would need to rebuild them too`);
  }

  const indexSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='raw_punches' AND sql IS NOT NULL")
    .all()
    .map((row) => row.sql);
  const columns = db
    .prepare("SELECT name FROM pragma_table_info('raw_punches')")
    .all()
    .map((row) => `"${row.name}"`)
    .join(', ');

  const before = countPunches(db);
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec('ALTER TABLE raw_punches RENAME TO raw_punches_guarded');
    db.exec(patched);
    db.exec(`INSERT INTO raw_punches (${columns}) SELECT ${columns} FROM raw_punches_guarded`);
    db.exec('DROP TABLE raw_punches_guarded');
    for (const sql of indexSql) db.exec(sql);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const after = countPunches(db);
  if (after !== before) throw new Error(`the rebuild changed the row count (${before} -> ${after})`);

  const unique = db
    .prepare(
      `SELECT il.name AS name FROM pragma_index_list('raw_punches') il
         JOIN pragma_index_info(il.name) ii ON ii.name = 'fingerprint'
        WHERE il."unique" = 1`,
    )
    .get();
  if (unique) throw new Error('the throw-away copy still has a unique index on fingerprint');
  return after;
}
