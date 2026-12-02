#!/usr/bin/env node
/**
 * Proves the duplicate-prevention check can actually fail:
 * `npm run verify:duplicate-proof`
 *
 * scripts/verify-preview.mjs asserts that a repeated sync is skipped. This script
 * shows that assertion has teeth, without ever writing to the live database:
 *
 *   1. snapshots the live database into a temporary folder with VACUUM INTO from a
 *      read-only connection, so the live file is only read;
 *   2. rebuilds raw_punches in that copy without the UNIQUE constraint on fingerprint
 *      — the only thing that makes a repeated punch a no-op — keeping every row and
 *      the ordinary indexes;
 *   3. starts a throwaway server on the copy (its own port, DATA_DIR and no
 *      scheduler) and runs the unmodified verify-preview check against it;
 *   4. requires that run to fail on the duplicate-prevention check, for the expected
 *      reason, with every other check still passing;
 *   5. re-reads the live database to report that it is unchanged, then deletes the
 *      copy and stops the throwaway server.
 *
 * Exit code 0 means the proof holds: the check failed exactly because uniqueness was
 * removed. Exit code 1 means the check passed on the weakened copy (so it proves
 * nothing), it failed for some other reason, or the copy could not be prepared.
 *
 * The throwaway server needs the built backend (`npm run build`), the same as the
 * preview it is checked like. Nothing is left behind in the project folder.
 *
 * Options (environment variables): DATA_DIR and DB_FILE as the server uses them.
 * PORT is not used; the throwaway server picks a free one.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { paths } from './data-dir.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Same rule as the server (scripts/data-dir.mjs).
const LIVE_DATA_DIR = paths.dataDir;
const LIVE_DB = paths.dbFile;
const SERVER_ENTRY = path.join(root, 'dist-server', 'index.js');
const CHECK_SCRIPT = path.join(root, 'scripts', 'verify-preview.mjs');
const DUPLICATE_CHECK_NAME = 'A repeated sync skips punches that are already stored';

const steps = [];

function record(name, ok, detail) {
  steps.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function readOnlyCounts(db) {
  return {
    punches: Number(db.prepare('SELECT COUNT(*) AS c FROM raw_punches').get().c),
    batches: Number(db.prepare('SELECT COUNT(*) AS c FROM import_batches').get().c),
  };
}

function uniqueFingerprintIndex(db) {
  return db
    .prepare(
      `SELECT il.name AS name FROM pragma_index_list('raw_punches') il
         JOIN pragma_index_info(il.name) ii ON ii.name = 'fingerprint'
        WHERE il."unique" = 1`,
    )
    .get();
}

/** Snapshot the live database read-only into the scratch folder. */
function snapshotLiveDatabase(scratchDb) {
  const live = new DatabaseSync(LIVE_DB, { readOnly: true });
  try {
    const counts = readOnlyCounts(live);
    assert(counts.punches > 0, 'the live database has no raw punches to test against');
    assert(uniqueFingerprintIndex(live), 'the live database has no unique index on fingerprint; there is nothing to remove');
    live.exec(`VACUUM INTO '${scratchDb.replace(/'/g, "''")}'`);
    return counts;
  } finally {
    live.close();
  }
}

/** Rebuild raw_punches in the scratch copy without UNIQUE on fingerprint. */
function removeFingerprintUniqueness(db) {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='raw_punches'").get();
  assert(table?.sql, 'raw_punches is missing from the copy');

  const patched = table.sql.replace(/fingerprint\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i, 'fingerprint TEXT NOT NULL');
  assert(patched !== table.sql, 'could not find the UNIQUE constraint on fingerprint to remove');

  const referencing = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name <> 'raw_punches' AND sql LIKE '%REFERENCES raw_punches%'")
    .all();
  assert(referencing.length === 0, `other tables reference raw_punches (${referencing.map((r) => r.name).join(', ')}); this proof would need to rebuild them too`);

  const indexSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='raw_punches' AND sql IS NOT NULL")
    .all()
    .map((row) => row.sql);
  const columns = db
    .prepare("SELECT name FROM pragma_table_info('raw_punches')")
    .all()
    .map((row) => `"${row.name}"`)
    .join(', ');

  const before = Number(db.prepare('SELECT COUNT(*) AS c FROM raw_punches').get().c);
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

  const after = Number(db.prepare('SELECT COUNT(*) AS c FROM raw_punches').get().c);
  assert(after === before, `the rebuild changed the row count (${before} -> ${after})`);
  assert(!uniqueFingerprintIndex(db), 'the copy still has a unique index on fingerprint');
  return before;
}

async function waitForHealth(port, child, logTail) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the throwaway server exited with code ${child.exitCode}\n${logTail()}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(400);
  }
  throw new Error(`the throwaway server did not answer on port ${port}\n${logTail()}`);
}

function runPreviewCheck(port, dataDir) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, PORT: String(port), PREVIEW_BASE: `http://127.0.0.1:${port}`, DATA_DIR: dataDir };
    delete env.PREVIEW_HOST;
    const child = spawn(process.execPath, [CHECK_SCRIPT], { cwd: root, env });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

function killServer(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    child.once('exit', done);
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
      setTimeout(done, 1000);
    }, 3000).unref?.();
  });
}

async function main() {
  console.log(`\n=== DUPLICATE-PREVENTION PROOF (live: ${LIVE_DB}) ===\n`);
  assert(fs.existsSync(LIVE_DB), `live database not found at ${LIVE_DB}`);
  assert(fs.existsSync(SERVER_ENTRY), `backend build missing at ${path.relative(root, SERVER_ENTRY)}. Run "npm run build" first.`);

  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-duplicate-proof-'));
  // The scratch root is a DATA_DIR of its own, so the server resolves the same
  // <DATA_DIR>/data/attendance.db layout it uses on the plant's machine.
  const scratchDataDir = scratchRoot;
  const scratchDbFile = path.join(scratchDataDir, 'data', 'attendance.db');
  const serverLogFile = path.join(scratchRoot, 'server.log');
  fs.mkdirSync(path.dirname(scratchDbFile), { recursive: true });

  let server;
  let liveBefore;
  try {
    liveBefore = snapshotLiveDatabase(scratchDbFile);
    record('Live database copied by a read-only snapshot', true, `${liveBefore.punches} punches, ${liveBefore.batches} import batches`);

    const db = new DatabaseSync(scratchDbFile);
    let copyPunches;
    try {
      copyPunches = removeFingerprintUniqueness(db);
    } finally {
      db.close();
    }
    record('The copy has no unique index on fingerprint', true, `${copyPunches} punches kept, ordinary indexes rebuilt`);

    const port = await freePort();
    const logFd = fs.openSync(serverLogFile, 'a');
    const logTail = () => {
      try {
        return fs.readFileSync(serverLogFile, 'utf8').trim().split('\n').slice(-10).join('\n');
      } catch {
        return '(no server log)';
      }
    };
    server = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: scratchRoot, // no project .env here, so nothing overrides DATA_DIR/PORT
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        DATA_DIR: scratchDataDir,
        DISABLE_SCHEDULER: '1',
      },
      stdio: ['ignore', logFd, logFd],
    });
    await waitForHealth(port, server, logTail);
    assert(logTail().includes(`[db] data directory: ${scratchDataDir}`), `the throwaway server opened a different data directory:\n${logTail()}`);
    record('Throwaway server answers on the weakened copy', true, `127.0.0.1:${port}, DATA_DIR ${scratchDataDir}`);

    const { code, output } = await runPreviewCheck(port, scratchDataDir);
    // Check lines are "FAIL  <name>  — <detail>"; the summary's "FAILURES:" is not one.
    const failLines = output.split('\n').filter((line) => /^FAIL\s{2}/.test(line));
    const passLines = output.split('\n').filter((line) => /^PASS\s{2}/.test(line));

    console.log('\n--- verify-preview output against the weakened copy ---\n');
    console.log(output.trim());
    console.log('\n--- end of output ---\n');

    assert(code !== 0, 'the check passed against a copy without fingerprint uniqueness, so it proves nothing');
    assert(failLines.length === 1, `expected exactly one failing check, saw ${failLines.length}: ${failLines.join(' | ') || 'none'}`);
    assert(failLines[0].includes(DUPLICATE_CHECK_NAME), `the failing check was not the duplicate check: ${failLines[0]}`);
    assert(/added \d+ row\(s\)/.test(failLines[0]), `the duplicate check failed for an unexpected reason: ${failLines[0]}`);

    record('The duplicate check fails on the copy', true, failLines[0].replace(/^FAIL\s+/, ''));
    record('No other check failed', true, `${passLines.length} checks still pass`);

    const liveAfter = (() => {
      const live = new DatabaseSync(LIVE_DB, { readOnly: true });
      try {
        return { ...readOnlyCounts(live), guard: Boolean(uniqueFingerprintIndex(live)) };
      } finally {
        live.close();
      }
    })();
    const liveDbFiles = fs.readdirSync(path.dirname(LIVE_DB)).filter((name) => name.endsWith('.db'));
    assert(liveAfter.guard, 'the live database lost its unique index on fingerprint');
    assert(liveDbFiles.length === 1, `the live data folder now holds ${liveDbFiles.length} databases: ${liveDbFiles.join(', ')}`);

    const unchanged = liveAfter.punches === liveBefore.punches && liveAfter.batches === liveBefore.batches;
    record(
      'Live database untouched',
      true,
      unchanged
        ? `${liveAfter.punches} punches, ${liveAfter.batches} batches, unique index present, 1 database file — same as before`
        : `${liveAfter.punches} punches and ${liveAfter.batches} batches after the run (was ${liveBefore.punches}/${liveBefore.batches}); this script only reads the live file, so the running server wrote those rows`,
    );

    console.log(`\n=== PROOF ESTABLISHED: without the unique fingerprint the repeated punch is inserted and the check fails ===`);
  } finally {
    await killServer(server);
    try {
      fs.rmSync(scratchRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch (err) {
      console.log(`\nNote: could not delete ${scratchRoot}: ${err.message}`);
    }
  }
}

main().catch((err) => {
  console.error(`\nPROOF FAILED: ${err?.message ?? err}`);
  process.exit(1);
});
