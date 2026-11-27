#!/usr/bin/env node
/**
 * One-command launcher: `npm run up`
 *
 * Installs dependencies and builds only if they are missing, starts the backend
 * detached under the self-healing supervisor (scripts/serve.mjs, logging to
 * <DATA_DIR>/logs/server.log), waits for /api/health and prints the URLs. If a
 * healthy server is already listening it starts nothing.
 *
 * The supervisor restarts the backend if it stops and probes /api/health every
 * 30s, which also keeps an idle preview panel's connection warm.
 *
 * Stop the detached server with `npm run down`, scripts\stop-server.bat (Windows)
 * or by killing the PID it prints.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const port = Number(process.env.PORT || 3000);
const probeHost = process.env.HOST && process.env.HOST !== '0.0.0.0' ? process.env.HOST : '127.0.0.1';
const healthUrl = `http://${probeHost}:${port}/api/health`;

// Same rule as server/src/config.ts, so the log lands in the folder the server uses.
const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.platform === 'win32'
    ? path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'AttendanceSystem')
    : path.join(os.homedir(), '.local', 'share', 'attendance-system');

function run(command, args, label) {
  console.log(`[up] ${label} ...`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    console.error(`[up] ${label} failed with exit code ${result.status ?? 'unknown'}.`);
    process.exit(result.status ?? 1);
  }
}

async function healthy() {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.status === 'ok';
  } catch {
    return false;
  }
}

function printUrls() {
  console.log(`[up] Ready. Open http://localhost:${port} (or http://<server-ip>:${port} from other PCs).`);
  for (const addresses of Object.values(os.networkInterfaces() ?? {})) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) {
        console.log(`[up] LAN: http://${address.address}:${port}`);
      }
    }
  }
}

if (!existsSync(path.join(root, 'node_modules'))) {
  run(npm, ['ci', '--no-audit', '--no-fund'], 'Installing dependencies from the lockfile');
}

if (!existsSync(path.join(root, 'dist', 'index.html')) || !existsSync(path.join(root, 'dist-server', 'index.js'))) {
  run(npm, ['run', 'build'], 'Building client and server');
}

if (await healthy()) {
  console.log(`[up] Server is already running and healthy (${healthUrl}).`);
  printUrls();
  process.exit(0);
}

const logFile = path.join(dataDir, 'logs', 'server.log');
mkdirSync(path.dirname(logFile), { recursive: true });

console.log(`[up] Starting server on port ${port} (self-healing supervisor); logging to ${logFile}`);
const logFd = openSync(logFile, 'a');
const child = spawn(process.execPath, ['scripts/serve.mjs'], {
  cwd: root,
  detached: true,
  stdio: ['ignore', logFd, logFd],
});
child.unref();
console.log(`[up] Supervisor started (pid ${child.pid}); it restarts the backend if it stops. Stop it with "npm run down".`);

const startedAt = Date.now();
while (Date.now() - startedAt < 60_000) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (await healthy()) {
    console.log(`[up] Server healthy after ${Math.round((Date.now() - startedAt) / 1000)}s.`);
    printUrls();
    process.exit(0);
  }
}

console.error(`[up] The server did not become healthy within 60s. Last lines of ${logFile}:`);
try {
  console.error(readFileSync(logFile, 'utf8').trimEnd().split('\n').slice(-25).join('\n'));
} catch {
  console.error('(log file could not be read)');
}
process.exit(1);
