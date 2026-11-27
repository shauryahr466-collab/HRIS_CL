#!/usr/bin/env node
/**
 * Stop the supervised server: `npm run down`
 *
 * Reads the supervisor PID from <DATA_DIR>/run/serve.pid, asks it to stop (it
 * shuts its backend down first), and waits until the port stops answering.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const port = Number(process.env.PORT || 3000);
const probeHost = process.env.HOST && process.env.HOST !== '0.0.0.0' ? process.env.HOST : '127.0.0.1';
const healthUrl = `http://${probeHost}:${port}/api/health`;

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.platform === 'win32'
    ? path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'AttendanceSystem')
    : path.join(os.homedir(), '.local', 'share', 'attendance-system');
const pidFile = path.join(dataDir, 'run', 'serve.pid');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function healthy() {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A stopped process whose parent never reaps it stays visible as a zombie and
 * still answers `kill(pid, 0)`. Treat that as stopped.
 */
function zombie(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z');
  } catch {
    return false;
  }
}

function running(pid) {
  return alive(pid) && !zombie(pid);
}

async function main() {
  let pid = 0;
  try {
    pid = Number(fs.readFileSync(pidFile, 'utf8').trim()) || 0;
  } catch {
    pid = 0;
  }

  if (!pid || !running(pid)) {
    console.log('[down] No supervised server is running.');
    if (await healthy()) console.log(`[down] A server is still answering on port ${port}; it was not started by "npm run up".`);
    return;
  }

  console.log(`[down] Stopping supervisor pid ${pid} ...`);
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'inherit' });
  } else {
    process.kill(pid, 'SIGTERM');
  }

  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(250);
    if (!running(pid) && !(await healthy())) {
      console.log('[down] Server stopped. Data and settings are untouched.');
      return;
    }
  }
  console.error('[down] The server did not stop within 10s. Kill the process shown above manually.');
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
