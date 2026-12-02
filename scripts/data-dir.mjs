#!/usr/bin/env node
/**
 * One place that decides where the database, backups, uploads and logs live.
 *
 * Mirrors `server/src/config.ts` for the scripts that run outside the compiled
 * server (`npm run up`, `serve`, `down`, `verify:preview`, the Windows .bat
 * launchers), so every one of them uses the same folder as the server itself:
 *
 *   1. DATA_DIR / DB_FILE environment variables (a .env is read first);
 *   2. `attendance.config.json` in the application folder;
 *   3. the platform default.
 *
 * The config file and `.env` are read from the application folder, not from the
 * working directory, which is what Task Scheduler, a shortcut or a service give
 * the server.
 *
 * Run it directly to print the resolved data folder (`--db` for the database
 * file), which is how the .bat launchers display and use it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_FILE = path.join(root, 'attendance.config.json');

function applyEnvFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

export const ENV_FILE =
  [process.env.ENV_FILE, path.join(root, '.env')]
    .filter((file) => file && fs.existsSync(file))[0] ?? null;
if (ENV_FILE) applyEnvFile(ENV_FILE);

let fileConfig = {};
if (fs.existsSync(CONFIG_FILE)) {
  try {
    fileConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) ?? {};
  } catch {
    console.error(`[config] ${CONFIG_FILE} could not be read; the default folder is used`);
    fileConfig = {};
  }
}

/** Relative config paths are relative to the application folder; a Windows path
 *  is ignored on a non-Windows machine, exactly as server/src/config.ts does. */
function fromConfigFile(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const cleaned = value.trim();
  if (process.platform !== 'win32' && /^[a-zA-Z]:[\\/]|^\\\\/.test(cleaned)) return null;
  return path.resolve(root, cleaned);
}

function defaultDataDir() {
  return process.platform === 'win32'
    ? path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'AttendanceSystem')
    : path.join(os.homedir(), '.local', 'share', 'attendance-system');
}

const envDataDir = process.env.DATA_DIR ? path.resolve(root, process.env.DATA_DIR) : null;
const envDbFile = process.env.DB_FILE ? path.resolve(root, process.env.DB_FILE) : null;
const configDataDir = fromConfigFile(fileConfig.dataDir);
// An explicit DATA_DIR owns the whole layout, so the config file's dbFile cannot
// pull an isolated run back to the plant's database.
const configDbFile = envDataDir ? null : fromConfigFile(fileConfig.dbFile);

export const dataDir = envDataDir ?? configDataDir ?? defaultDataDir();
export const dbFile = envDbFile ?? configDbFile ?? path.join(dataDir, 'data', 'attendance.db');
export const paths = { dataDir, dbFile };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(process.argv.includes('--db') ? dbFile : dataDir);
}
