#!/usr/bin/env node
/**
 * Proves where the server keeps its data: `npm run verify:paths`
 *
 * The plant's storage folder comes from attendance.config.json (or the .env in the
 * installation folder). This check starts the server and the config resolver from
 * an unrelated working directory — the way Task Scheduler, a shortcut or a service
 * start it — and asserts that:
 *
 *   1. the configured dataDir/dbFile are used and reported as the source, even
 *      though the working directory holds a decoy .env pointing somewhere else;
 *   2. the folders and the database are actually created at the configured path,
 *      and nothing is created in the working directory;
 *   3. a .env in the installation folder (not the working directory) overrides the
 *      config file, exactly as documented;
 *   4. with no config file and no .env, the documented platform default is used;
 *   5. an explicit DATA_DIR owns the database path too, so an isolated test run
 *      cannot be pulled back to the plant's database by the config file.
 *
 * It works with an ASCII temporary data folder, so it does not need a real D: drive
 * and can run on any machine. The repo's attendance.config.json and .env are saved
 * and restored around the run.
 *
 * Exit code 0 means every check passed; any failure prints the reason and exits 1.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, logTailer, stopServer, waitForHealth } from './throwaway-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_FILE = path.join(root, 'attendance.config.json');
const ENV_FILE = path.join(root, '.env');
const CONFIG_JS = path.join(root, 'dist-server', 'config.js');
const SERVER_ENTRY = path.join(root, 'dist-server', 'index.js');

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
    const detail = await fn();
    record(name, true, detail);
  } catch (err) {
    record(name, false, err?.message ?? String(err));
  }
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-paths-'));
const foreignCwd = path.join(scratch, 'foreign-cwd');
const decoyDir = path.join(scratch, 'cwd-decoy');
fs.mkdirSync(foreignCwd, { recursive: true });
// A .env in the working directory must never be read.
fs.writeFileSync(path.join(foreignCwd, '.env'), `DATA_DIR=${decoyDir}\n`);

const savedConfig = fs.existsSync(CONFIG_FILE) ? fs.readFileSync(CONFIG_FILE) : null;
const savedEnv = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE) : null;

function writeConfig(dataDir, dbFile) {
  fs.writeFileSync(CONFIG_FILE, `${JSON.stringify({ dataDir, dbFile }, null, 2)}\n`);
}

function restore() {
  if (savedConfig) fs.writeFileSync(CONFIG_FILE, savedConfig);
  else fs.rmSync(CONFIG_FILE, { force: true });
  if (savedEnv) fs.writeFileSync(ENV_FILE, savedEnv);
  else fs.rmSync(ENV_FILE, { force: true });
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.DATA_DIR;
  delete env.DB_FILE;
  delete env.ENV_FILE;
  return env;
}

/** Resolve the way the server does, from a working directory the process does not share. */
function resolveFrom(cwd) {
  assert(fs.existsSync(CONFIG_JS), `backend build missing at ${path.relative(root, CONFIG_JS)}; run "npm run build" first`);
  const script = `const c = require(${JSON.stringify(CONFIG_JS)});
    console.log(JSON.stringify({ dataDir: c.DATA_DIR, dbFile: c.DB_FILE, dataDirSource: c.DATA_DIR_SOURCE, dbFileSource: c.DB_FILE_SOURCE, configFile: c.CONFIG_FILE }));`;
  const child = spawnSync(process.execPath, ['-e', script], { cwd, env: cleanEnv(), encoding: 'utf8' });
  assert(child.status === 0, `resolver failed from ${cwd}: ${child.stderr || child.stdout}`);
  return JSON.parse(child.stdout.trim().split('\n').pop());
}

function expectedDefaultDataDir() {
  return process.platform === 'win32'
    ? path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'AttendanceSystem')
    : path.join(os.homedir(), '.local', 'share', 'attendance-system');
}

async function main() {
  console.log(`\n=== STORAGE PATH CHECK (foreign working directory: ${foreignCwd}) ===\n`);

  // ---------------------------------------------------------------- 1. config file
  const configDataDir = path.join(scratch, 'config-data');
  const configDbFile = path.join(configDataDir, 'Storage', 'attendance.db');

  await check('Config file decides the paths while the process runs from another folder', async () => {
    fs.rmSync(ENV_FILE, { force: true });
    writeConfig(configDataDir, configDbFile);
    const resolved = resolveFrom(foreignCwd);
    assert(resolved.dataDir === configDataDir, `dataDir ${resolved.dataDir}, expected ${configDataDir}`);
    assert(resolved.dbFile === configDbFile, `dbFile ${resolved.dbFile}, expected ${configDbFile}`);
    assert(resolved.dataDirSource.endsWith('attendance.config.json'), `source is ${resolved.dataDirSource}`);
    assert(resolved.configFile === CONFIG_FILE, `config file reported as ${resolved.configFile}`);
    return `${path.basename(resolved.dataDirSource)} -> ${resolved.dataDir}`;
  });

  await check('The decoy .env in the working directory is ignored', async () => {
    assert(!fs.existsSync(decoyDir), `the working-directory .env was read: ${decoyDir} exists`);
    assert(!fs.existsSync(path.join(foreignCwd, 'data')), 'a data folder was created in the working directory');
    return `${path.join(foreignCwd, '.env')} not used`;
  });

  await check('Folders are created at the configured path', async () => {
    for (const dir of [
      path.join(configDataDir, 'backups'),
      path.join(configDataDir, 'uploads'),
      path.join(configDataDir, 'logs'),
      path.dirname(configDbFile),
    ]) {
      assert(fs.existsSync(dir), `${dir} was not created`);
    }
    return `${path.join(configDataDir, 'backups')}, uploads, logs and ${path.dirname(configDbFile)}`;
  });

  // ---------------------------------------------------------------- 2. real server
  await check('The server starts from the foreign folder and opens the configured database', async () => {
    const port = await freePort();
    const logFile = path.join(scratch, 'server.log');
    const logFd = fs.openSync(logFile, 'a');
    const logTail = logTailer(logFile);
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: foreignCwd, // Task Scheduler / shortcut / service style working directory
      env: { ...cleanEnv(), PORT: String(port), HOST: '127.0.0.1', DISABLE_SCHEDULER: '1' },
      stdio: ['ignore', logFd, logFd],
    });
    const killOnExit = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    };
    process.on('exit', killOnExit);
    try {
      await waitForHealth(port, child, logTail);
      assert(logTail().includes(`[db] data directory: ${configDataDir}`), `server log does not name the configured folder:\n${logTail()}`);
      assert(fs.existsSync(configDbFile), `no database was created at ${configDbFile}`);
      assert(fs.statSync(configDbFile).size > 0, 'the database file is empty');
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      assert(res.ok, `/api/health -> ${res.status}`);
      return `${configDbFile} (${fs.statSync(configDbFile).size} bytes), health 200`;
    } finally {
      process.off('exit', killOnExit);
      fs.closeSync(logFd);
      await stopServer(child);
    }
  });

  // ---------------------------------------------------------------- 3. install-root .env
  await check('A .env in the installation folder wins over the config, never the working directory', async () => {
    const envDataDir = path.join(scratch, 'env-data');
    const envDbFile = path.join(envDataDir, 'env.db');
    fs.writeFileSync(ENV_FILE, `DATA_DIR=${envDataDir}\nDB_FILE=${envDbFile}\n`);
    writeConfig(configDataDir, configDbFile);
    const resolved = resolveFrom(foreignCwd);
    assert(resolved.dataDir === envDataDir, `dataDir ${resolved.dataDir}, expected ${envDataDir}`);
    assert(resolved.dbFile === envDbFile, `dbFile ${resolved.dbFile}, expected ${envDbFile}`);
    assert(resolved.dataDirSource === 'environment variable DATA_DIR', `source is ${resolved.dataDirSource}`);
    assert(fs.existsSync(path.dirname(envDbFile)), `no database folder was created at ${path.dirname(envDbFile)}`);
    return `${ENV_FILE} -> ${envDataDir}`;
  });

  // ---------------------------------------------------------------- 4. no configuration
  await check('With no config file and no .env the documented default folder is used', async () => {
    fs.rmSync(ENV_FILE, { force: true });
    fs.rmSync(CONFIG_FILE, { force: true });
    const resolved = resolveFrom(foreignCwd);
    const expectedDir = expectedDefaultDataDir();
    assert(resolved.dataDir === expectedDir, `dataDir ${resolved.dataDir}, expected ${expectedDir}`);
    assert(resolved.dbFile === path.join(expectedDir, 'data', 'attendance.db'), `dbFile ${resolved.dbFile}`);
    assert(resolved.dataDirSource === 'built-in default', `source is ${resolved.dataDirSource}`);
    return `${resolved.dataDir} (${resolved.dataDirSource})`;
  });

  // ---------------------------------------------------------------- 5. isolation precedence
  await check('An explicit DATA_DIR owns the database path, ignoring dbFile in the config', async () => {
    writeConfig(configDataDir, configDbFile);
    const isolatedDir = path.join(scratch, 'isolated-run');
    const script = `const c = require(${JSON.stringify(CONFIG_JS)});
      console.log(JSON.stringify({ dataDir: c.DATA_DIR, dbFile: c.DB_FILE, dataDirSource: c.DATA_DIR_SOURCE }));`;
    const child = spawnSync(process.execPath, ['-e', script], {
      cwd: foreignCwd,
      env: { ...cleanEnv(), DATA_DIR: isolatedDir },
      encoding: 'utf8',
    });
    assert(child.status === 0, `resolver failed: ${child.stderr || child.stdout}`);
    const resolved = JSON.parse(child.stdout.trim().split('\n').pop());
    assert(resolved.dataDir === isolatedDir, `dataDir ${resolved.dataDir}, expected ${isolatedDir}`);
    assert(
      resolved.dbFile === path.join(isolatedDir, 'data', 'attendance.db'),
      `dbFile ${resolved.dbFile} still comes from the config file, so an isolated run would open the plant database`,
    );
    assert(resolved.dataDirSource === 'environment variable DATA_DIR', `source is ${resolved.dataDirSource}`);
    return `${resolved.dbFile} (config dbFile suppressed)`;
  });

  const failures = results.filter((r) => !r.ok);
  console.log(`\n=== ${results.length - failures.length}/${results.length} checks passed ===`);
  if (failures.length) {
    console.log('\nFAILURES:');
    for (const failure of failures) console.log(` - ${failure.name}: ${failure.detail}`);
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error(`\nPATH CHECK FAILED: ${err?.message ?? err}`);
    process.exitCode = 1;
  })
  .finally(() => {
    restore();
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      /* temporary folder cleanup is best effort */
    }
  });
