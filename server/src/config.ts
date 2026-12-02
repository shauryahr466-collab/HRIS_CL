import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { APP_ROOT } from './appRoot';
// Side-effect import: it must never be elided, otherwise requiring this module on
// its own (scripts, checks) would skip the install-root .env and silently fall
// back to the plant default folder.
import './env';

/**
 * Where the database, backups, uploads and logs live.
 *
 * The folder is decided in one place, in this order:
 *   1. the DATA_DIR / DB_FILE environment variables;
 *   2. `attendance.config.json` in the application folder;
 *   3. the platform default (~/.local/share on Linux, %PROGRAMDATA% on Windows).
 *
 * The application folder - never the working directory - is used for the config
 * file, so starting the server from Task Scheduler, a shortcut or a service
 * cannot silently open a different database than the one the plant uses.
 */
export const CONFIG_FILE = path.join(APP_ROOT, 'attendance.config.json');

type PathConfig = { dataDir?: string; dbFile?: string };

function readPathConfig(): PathConfig {
  if (!fs.existsSync(CONFIG_FILE)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const pick = (key: string) => (typeof parsed?.[key] === 'string' ? String(parsed[key]).trim() : '');
    return { dataDir: pick('dataDir') || undefined, dbFile: pick('dbFile') || undefined };
  } catch (err: any) {
    console.error(`[config] ${CONFIG_FILE} could not be read (${err?.message ?? err}); the default folder is used`);
    return {};
  }
}

const fileConfig = readPathConfig();

/**
 * A path from the config file is relative to the application folder. A Windows
 * path such as `D:\AttendanceAppData` is rejected on a non-Windows machine so a
 * Linux test run cannot create a folder literally named `D:\AttendanceAppData`.
 */
function fromConfigFile(value: string | undefined, key: string): string | null {
  if (!value) return null;
  if (process.platform !== 'win32' && /^[a-zA-Z]:[\\/]|^\\\\/.test(value)) {
    console.error(`[config] ${key} = ${value} in ${CONFIG_FILE} is a Windows path and is ignored on ${process.platform}`);
    return null;
  }
  return path.resolve(APP_ROOT, value);
}

function fromEnvironment(value: string | undefined): string | null {
  return value ? path.resolve(APP_ROOT, value) : null;
}

function defaultDataDir(): string {
  if (process.platform === 'win32') {
    return path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'AttendanceSystem');
  }
  return path.join(os.homedir(), '.local', 'share', 'attendance-system');
}

const envDataDir = fromEnvironment(process.env.DATA_DIR);
const configDataDir = fromConfigFile(fileConfig.dataDir, 'dataDir');
export const DATA_DIR = envDataDir ?? configDataDir ?? defaultDataDir();
export const DATA_DIR_SOURCE = envDataDir
  ? 'environment variable DATA_DIR'
  : configDataDir
    ? CONFIG_FILE
    : 'built-in default';

const envDbFile = fromEnvironment(process.env.DB_FILE);
// An explicit DATA_DIR owns the whole layout. Without this, the config file's
// dbFile would still win and drag an isolated test/verify run back to the plant's
// database, which is exactly what DATA_DIR was set to avoid.
const configDbFile = envDataDir ? null : fromConfigFile(fileConfig.dbFile, 'dbFile');
export const DB_FILE = envDbFile ?? configDbFile ?? path.join(DATA_DIR, 'data', 'attendance.db');
export const DB_FILE_SOURCE = envDbFile
  ? 'environment variable DB_FILE'
  : configDbFile
    ? CONFIG_FILE
    : `default location in ${DATA_DIR}`;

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
    path.join(APP_ROOT, 'dist'),
  ].filter(Boolean) as string[];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) return candidate;
  }
  return path.join(APP_ROOT, 'dist');
}

export const CLIENT_DIST = resolveClientDist();
