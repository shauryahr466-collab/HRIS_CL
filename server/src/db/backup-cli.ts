/**
 * Create a verified database backup without the web UI.
 * Useful for Windows Task Scheduler:  node dist-server/db/backup-cli.js
 */
import { runMigrations, closeDb, tableCounts } from './index';
import { createBackup } from '../services/backup';
import { DB_FILE } from '../config';

runMigrations();
try {
  const res = createBackup('manual');
  const counts = tableCounts();
  console.log(`Backup created: ${res.fileName}`);
  console.log(`  Path:      ${res.filePath}`);
  console.log(`  Size:      ${(res.size / 1048576).toFixed(2)} MB`);
  console.log(`  Integrity: ${res.integrity}`);
  console.log(`  Database:  ${DB_FILE}`);
  console.log(`  Raw punches: ${counts.find((t) => t.table === 'raw_punches')?.rows ?? 0}`);
  if (res.integrity !== 'ok') process.exitCode = 1;
} finally {
  closeDb();
}
