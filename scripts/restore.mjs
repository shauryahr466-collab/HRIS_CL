import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const dataDir = process.env.DATA_DIR || join(homedir(), '.local', 'share', 'attendance-system');
const dbFile = process.env.DB_FILE || join(dataDir, 'data', 'attendance.db');
const backupFile = process.argv[2];
if (!backupFile) {
  console.error('Usage: npm run restore -- <backup-file>');
  process.exit(1);
}
if (!existsSync(backupFile)) {
  console.error(`[restore] backup file not found: ${backupFile}`);
  process.exit(1);
}
mkdirSync(join(dataDir, 'data'), { recursive: true });
// back up current db first
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
const preRestore = join(dataDir, 'data', `pre-restore-${stamp}.db`);
if (existsSync(dbFile)) {
  copyFileSync(dbFile, preRestore);
  console.log(`[restore] current database backed up to ${preRestore}`);
}
copyFileSync(backupFile, dbFile);
console.log(`[restore] restored ${backupFile} -> ${dbFile}`);
console.log('[restore] done. Restart the app to use the restored database.');
