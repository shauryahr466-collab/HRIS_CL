import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

/**
 * All persistent data lives OUTSIDE the application source tree.
 * Override with the DATA_DIR environment variable (see docs/WINDOWS_INSTALL.md).
 */
function defaultDataDir(): string {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  if (process.platform === 'win32') {
    return path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'AttendanceSystem');
  }
  return path.join(os.homedir(), '.local', 'share', 'attendance-system');
}

export const DATA_DIR = defaultDataDir();
export const DB_FILE = process.env.DB_FILE
  ? path.resolve(process.env.DB_FILE)
  : path.join(DATA_DIR, 'data', 'attendance.db');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const LOG_DIR = path.join(DATA_DIR, 'logs');

for (const dir of [path.dirname(DB_FILE), BACKUP_DIR, UPLOAD_DIR, LOG_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

export const PORT = Number(process.env.PORT || 3000);
export const HOST = process.env.HOST || '0.0.0.0';
export const SESSION_HOURS = Number(process.env.SESSION_HOURS || 12);
export const DEVICE_SYNC_DEFAULT_MINUTES = Number(process.env.DEVICE_SYNC_MINUTES || 5);
export const ENABLE_SCHEDULER = process.env.DISABLE_SCHEDULER !== '1';
export const APP_VERSION = '1.0.0';

/**
 * Directory of the built front-end assets.
 *
 * This file runs from two locations: `server/src` in development (tsx) and
 * `dist-server` after `tsc`. A fixed `../../dist` therefore resolves correctly
 * in one case and to a sibling of the project in the other. Prefer an explicit
 * override, then the project `dist` folder relative to the working directory,
 * then the paths relative to this file, and pick the first that actually
 * contains the built index.html.
 */
function resolveClientDist(): string {
  const candidates = [
    process.env.CLIENT_DIST,
    path.resolve(process.cwd(), 'dist'),
    path.resolve(__dirname, '../dist'),
    path.resolve(__dirname, '../../dist'),
  ].filter(Boolean) as string[];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) return candidate;
  }
  return candidates[1] ?? path.resolve(process.cwd(), 'dist');
}

export const CLIENT_DIST = resolveClientDist();
