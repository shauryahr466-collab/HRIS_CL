#!/usr/bin/env node
/**
 * Proves duplicate-proof biometric sync end to end on the current code.
 *
 *   npm run verify:dup-sync
 *
 * It needs no account of any kind: punches arrive through the real ZKTeco
 * ADMS/PUSH endpoint (`POST /iclock/cdata?table=ATTLOG`) that a terminal uses,
 * against a fresh throw-away `DATA_DIR` and database under the OS temp folder.
 * The plant's live database is never written to; it is only read to record its
 * punch/attendance/import-batch counts and integrity_check before and after.
 *
 * What it shows:
 *   1. a device payload stores its punches once;
 *   2. replaying the identical payload adds zero rows;
 *   3. a payload mixing known and new punches inserts only the new ones;
 *   4. the guard really bites: after rebuilding `raw_punches` without the UNIQUE
 *      constraint on `fingerprint`, the same replay inserts duplicates, so the
 *      passing result above cannot come from an accidentally empty insert.
 *
 * Needs the built backend (`npm run build`).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  assertUnderTemp,
  countPunches,
  describeLive,
  freshDataDir,
  liveSnapshot,
  liveUnchanged,
  openDb,
  punchRows,
  removeFingerprintUniqueness,
  root,
} from './verify-isolated.mjs';
import { freePort, logTailer, startThrowawayServer, stopServer } from './throwaway-server.mjs';

const SERVER_ENTRY = path.join(root, 'dist-server', 'index.js');
const SERIAL = 'PROOF-ZK-1';
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function check(name, fn) {
  try {
    record(name, true, await fn());
  } catch (err) {
    record(name, false, err?.message ?? String(err));
  }
}

/** Payload in the ADMS ATTLOG format: PIN \t YYYY-MM-DD HH:MM:SS \t State \t VerifyMode */
const FIRST_PAYLOAD = [
  '1001\t2026-12-01 08:03:12\t0\t1',
  '1001\t2026-12-01 17:04:55\t1\t1',
  '1002\t2026-12-01 08:07:40\t0\t1',
].join('\n');

const MIXED_PAYLOAD = [
  ...FIRST_PAYLOAD.split('\n'), // the three punches the terminal already sent
  '1001\t2026-12-01 20:15:30\t1\t1', // genuinely new
  '1003\t2026-12-01 09:00:00\t0\t1', // genuinely new, new employee id
].join('\n');

async function push(base, payload) {
  const res = await fetch(`${base}/iclock/cdata?SN=${encodeURIComponent(SERIAL)}&table=ATTLOG`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: payload,
    signal: AbortSignal.timeout(15000),
  });
  return { status: res.status, text: await res.text() };
}

async function main() {
  assert(fs.existsSync(SERVER_ENTRY), `backend build missing at ${path.relative(root, SERVER_ENTRY)}. Run "npm run build" first.`);

  const liveBefore = liveSnapshot();
  console.log(`\n=== DUPLICATE-PROOF SYNC CHECK ===`);
  console.log(`Live database before: ${describeLive(liveBefore)}\n`);

  const scratch = freshDataDir('attendance-dup-sync');
  assertUnderTemp(scratch.dir);
  console.log(`Throw-away data folder: ${scratch.dir}\n`);

  let server = null;
  let killOnExit = null;
  let base = '';
  try {
    // ---------------------------------------------------------------- phase 1
    const port = await freePort();
    const started = await startThrowawayServer({ entry: SERVER_ENTRY, dataDir: scratch.dir, port, logFile: scratch.logFile });
    server = started.child;
    killOnExit = started.killOnExit;
    base = `http://127.0.0.1:${port}`;
    const logTail = logTailer(scratch.logFile);

    await check('A fresh, isolated database is used', async () => {
      assert(logTail().includes(`[db] data directory: ${scratch.dir}`), `server log does not name the throw-away folder:\n${logTail()}`);
      assert(fs.existsSync(scratch.dbFile), `no database at ${scratch.dbFile}`);
      const health = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
      assert(health.ok, `/api/health -> ${health.status}`);
      const db = openDb(scratch.dbFile);
      try {
        assert(countPunches(db) === 0, 'a new throw-away database already has punches');
        const dbDir = path.dirname(scratch.dbFile);
        const dbs = fs.readdirSync(dbDir).filter((n) => n.endsWith('.db'));
        assert(dbs.length === 1, `${dbDir} holds ${dbs.length} databases: ${dbs.join(', ')}`);
      } finally {
        db.close();
      }
      return `${scratch.dbFile}, 0 punches, one database file`;
    });

    let storedRows = [];
    await check('A device payload stores its punches once', async () => {
      const res = await push(base, FIRST_PAYLOAD);
      assert(res.status === 200, `device push -> ${res.status}: ${res.text}`);
      assert(res.text.startsWith('OK'), `device push answered ${res.text}`);
      const db = openDb(scratch.dbFile);
      try {
        assert(countPunches(db) === 3, `expected 3 stored punches, found ${countPunches(db)}`);
        storedRows = punchRows(db);
        const sources = db.prepare('SELECT DISTINCT source FROM raw_punches').all().map((r) => r.source);
        assert(sources.length === 1 && sources[0] === 'push', `punches were stored with source(s) ${sources.join(', ')}`);
      } finally {
        db.close();
      }
      return `3 punches from /iclock/cdata, source "push"`;
    });

    await check('Replaying the identical device payload adds zero rows', async () => {
      const res = await push(base, FIRST_PAYLOAD);
      assert(res.status === 200, `replay -> ${res.status}: ${res.text}`);
      const db = openDb(scratch.dbFile);
      try {
        assert(countPunches(db) === 3, `a repeated payload added ${countPunches(db) - 3} row(s)`);
        assert(JSON.stringify(punchRows(db)) === JSON.stringify(storedRows), 'a repeated payload changed stored punch rows');
        const log = db
          .prepare("SELECT fetched, inserted, duplicates FROM device_sync_logs WHERE trigger_type = 'push' ORDER BY id DESC LIMIT 1")
          .get();
        assert(Number(log.inserted) === 0, `the last push log reports ${log.inserted} inserted`);
        assert(Number(log.duplicates) === 3, `the last push log reports ${log.duplicates} duplicate(s), expected 3`);
      } finally {
        db.close();
      }
      return `still 3 punches; the push log recorded 0 inserted / 3 skipped`;
    });

    await check('A mixed payload inserts only the genuinely new punches', async () => {
      const res = await push(base, MIXED_PAYLOAD);
      assert(res.status === 200, `mixed push -> ${res.status}: ${res.text}`);
      const db = openDb(scratch.dbFile);
      try {
        const total = countPunches(db);
        assert(total === 5, `expected 5 punches after the mixed payload, found ${total} (added ${total - 3})`);
        const rows = punchRows(db);
        assert(JSON.stringify(rows.slice(0, storedRows.length)) === JSON.stringify(storedRows), 'the earlier punches are no longer byte-identical');
        const added = db
          .prepare('SELECT device_user_id, punch_time FROM raw_punches ORDER BY id DESC LIMIT 2')
          .all()
          .map((r) => `${r.device_user_id}@${r.punch_time}`)
          .reverse();
        assert(
          JSON.stringify(added) === JSON.stringify(['1001@2026-12-01 20:15:30', '1003@2026-12-01 09:00:00']),
          `the rows added were ${JSON.stringify(added)}`,
        );
      } finally {
        db.close();
      }
      return 'added exactly 1001@20:15:30 and 1003@09:00:00; the three known punches were skipped';
    });

    // ---------------------------------------------------------------- control
    await stopServer(server, killOnExit);
    server = null;
    killOnExit = null;

    await check('The duplicate check fails when uniqueness is removed (negative control)', async () => {
      const db = openDb(scratch.dbFile);
      let kept;
      try {
        kept = removeFingerprintUniqueness(db);
      } finally {
        db.close();
      }
      assert(kept === 5, `the rebuilt table kept ${kept} rows, expected 5`);

      const port2 = await freePort();
      const restarted = await startThrowawayServer({ entry: SERVER_ENTRY, dataDir: scratch.dir, port: port2, logFile: scratch.logFile });
      server = restarted.child;
      killOnExit = restarted.killOnExit;
      base = `http://127.0.0.1:${port2}`;
      const res = await push(base, FIRST_PAYLOAD);
      assert(res.status === 200, `replay on the weakened copy -> ${res.status}: ${res.text}`);

      const after = openDb(scratch.dbFile);
      try {
        const total = countPunches(after);
        assert(total === 8, `expected the replay to insert 3 duplicates (8 rows), found ${total}. If it stayed at 5 the control proved nothing.`);
        const duplicateFingerprints = after
          .prepare('SELECT fingerprint, COUNT(*) AS n FROM raw_punches GROUP BY fingerprint HAVING n > 1')
          .all();
        assert(duplicateFingerprints.length === 3, `${duplicateFingerprints.length} fingerprints are duplicated, expected 3`);
      } finally {
        after.close();
      }
      return `the same replay inserted 3 duplicate rows (5 -> 8) once the UNIQUE fingerprint was gone`;
    });
  } finally {
    if (server) await stopServer(server, killOnExit);
    server = null;
    const liveAfter = liveSnapshot();
    const unchanged = liveUnchanged(liveBefore, liveAfter);
    record('Live plant database untouched', unchanged.ok, unchanged.detail);
    try {
      scratch.remove();
    } catch (err) {
      console.log(`\nNote: could not delete ${scratch.dir}: ${err.message}`);
    }
  }

  const failures = results.filter((r) => !r.ok);
  console.log(`\n=== ${results.length - failures.length}/${results.length} checks passed ===`);
  if (failures.length) {
    console.log('\nFAILURES:');
    for (const failure of failures) console.log(` - ${failure.name}: ${failure.detail}`);
  }
  // The throw-away servers are stopped; exit explicitly so no pooled socket keeps
  // the command alive after it has printed its result.
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error(`\nDUPLICATE-SYNC CHECK FAILED: ${err?.message ?? err}`);
  process.exit(1);
});
