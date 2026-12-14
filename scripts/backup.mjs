import { copyFileSync, mkdirSync, readdirSync, statSync, unlinkSync, existsSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';

const dataDir = process.env.DATA_DIR || join(homedir(), '.local', 'share', 'attendance-system');
const dbFile = process.env.DB_FILE || join(dataDir, 'data', 'attendance.db');
const backupDir = join(dataDir, 'backups');
mkdirSync(backupDir, { recursive: true });

const now = new Date();
const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-');
const dest = join(backupDir, `attendance-${stamp}.db`);

// copy
copyFileSync(dbFile, dest);
console.log(`[backup] copied ${dbFile} -> ${dest}`);

// verify
try {
  const db = new DatabaseSync(dest, { readOnly: true });
  const r = db.prepare('PRAGMA integrity_check').get();
  db.close();
  if (r?.integrity_check !== 'ok') throw new Error(r?.integrity_check);
  console.log('[backup] integrity check: ok');
} catch (e) {
  console.error('[backup] integrity check FAILED:', e.message);
  process.exit(1);
}

// retention: keep 7 daily, 8 weekly, 12 monthly
const files = readdirSync(backupDir)
  .filter((f) => /^attendance-.*\.db$/.test(f))
  .map((f) => ({ name: f, path: join(backupDir, f), mtime: statSync(join(backupDir, f)).mtime }))
  .sort((a, b) => b.mtime - a.mtime);

// group by day/week/month
const daily = new Map();
const weekly = new Map();
const monthly = new Map();
for (const f of files) {
  const d = f.mtime;
  const dayKey = d.toISOString().slice(0, 10);
  const weekKey = `${d.getUTCFullYear()}-W${String(Math.ceil((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 604800000)).padStart(2, '0')}`;
  const monthKey = d.toISOString().slice(0, 7);
  if (!daily.has(dayKey)) daily.set(dayKey, f);
  if (!weekly.has(weekKey)) weekly.set(weekKey, f);
  if (!monthly.has(monthKey)) monthly.set(monthKey, f);
}

const keep = new Set();
// keep newest 7 daily
[...daily.values()].slice(0, 7).forEach((f) => keep.add(f.name));
// keep newest 8 weekly
[...weekly.values()].slice(0, 8).forEach((f) => keep.add(f.name));
// keep newest 12 monthly
[...monthly.values()].slice(0, 12).forEach((f) => keep.add(f.name));

let deleted = 0;
for (const f of files) {
  if (!keep.has(f.name)) {
    unlinkSync(f.path);
    deleted++;
    console.log(`[backup] trimmed ${f.name}`);
  }
}
console.log(`[backup] retention: kept ${keep.size}, trimmed ${deleted}`);

// Google Drive copy if configured
let gdFolder = null;
const cfgPath = join(dataDir, 'backup.config.json');
if (existsSync(cfgPath)) {
  try { gdFolder = JSON.parse(readFileSync(cfgPath, 'utf8')).googleDriveFolder; } catch {}
}
if (gdFolder) {
  try {
    mkdirSync(gdFolder, { recursive: true });
    copyFileSync(dest, join(gdFolder, basename(dest)));
    console.log(`[backup] copied to Google Drive folder: ${gdFolder}`);
  } catch (e) {
    console.log(`[backup] Google Drive copy failed: ${e.message}`);
  }
} else {
  console.log('[backup] Google Drive folder not set; skipped. Add "googleDriveFolder" to backup.config.json to enable.');
}
appendFileSync(join(backupDir, 'backup.log'), `${new Date().toISOString()} OK ${dest}\n`);
writeFileSync(join(dataDir, 'last-backup.txt'), `${new Date().toISOString()} ${dest}\n`);
console.log('[backup] done');
