#!/usr/bin/env node
/**
 * Self-healing server supervisor: `npm run serve`
 *
 * Runs the built backend (`dist-server/index.js`) as a child process and keeps it
 * alive:
 *
 *  - restarts it within a second or two if it crashes, is killed, or exits;
 *  - probes `/api/health` every HEARTBEAT_SECONDS (default 30) so an idle preview
 *    panel, proxy or tunnel keeps a warm path to the app instead of dropping the
 *    connection while nobody is using it, and restarts a backend that stopped
 *    answering;
 *  - records its own PID in <DATA_DIR>/run/serve.pid so `npm run down` can stop
 *    the whole tree cleanly.
 *
 * `npm run up` starts this supervisor, so the normal one-command launch is already
 * self-healing. Running it in a visible terminal (`npm run serve`) shows the same
 * logs and keeps the server alive while the window is open.
 *
 * Stop it with Ctrl+C, `npm run down`, or scripts\stop-server.bat.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const probeHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
const healthUrl = `http://${probeHost}:${port}/api/health`;
const entry = path.join(root, 'dist-server', 'index.js');

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.platform === 'win32'
    ? path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'AttendanceSystem')
    : path.join(os.homedir(), '.local', 'share', 'attendance-system');
const runDir = path.join(dataDir, 'run');
const pidFile = path.join(runDir, 'serve.pid');

const heartbeatMs = Math.max(5, Number(process.env.HEARTBEAT_SECONDS || 30)) * 1000;
const maxRestartsPerMinute = 5;

let child = null;
let stopping = false;
let heartbeatTimer = null;
let healthMisses = 0;
let restarts = [];
let exitCode = 0;

async function healthy(timeout = 2500) {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.status === 'ok';
  } catch {
    return false;
  }
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function runningPid() {
  try {
    return Number(fs.readFileSync(pidFile, 'utf8').trim()) || 0;
  } catch {
    return 0;
  }
}

function writePidFile() {
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(pidFile, `${process.pid}\n`);
}

function removePidFile() {
  try {
    if (runningPid() === process.pid) fs.unlinkSync(pidFile);
  } catch {
    /* nothing to clean up */
  }
}

function finish(code) {
  removePidFile();
  process.exit(code);
}

function startChild() {
  console.log(`[serve] starting ${path.relative(root, entry)} (port ${port}, host ${host})`);
  child = spawn(process.execPath, [entry], { cwd: root, env: process.env, stdio: 'inherit' });
  healthMisses = 0;
  child.on('error', (err) => console.error('[serve] could not start the server:', err));
  child.on('exit', (code, signal) => {
    child = null;
    if (stopping) return finish(exitCode);
    const reason = signal ? `signal ${signal}` : `exit code ${code}`;
    console.error(`[serve] server stopped unexpectedly (${reason}); restarting`);
    restartSoon();
  });
}

function restartSoon() {
  const now = Date.now();
  restarts = restarts.filter((at) => now - at < 60_000);
  restarts.push(now);
  if (restarts.length > maxRestartsPerMinute) {
    console.error(`[serve] the server failed ${restarts.length} times in a minute; giving up. See the log above.`);
    exitCode = 1;
    return finish(1);
  }
  const delay = Math.min(500 * restarts.length, 5000);
  setTimeout(() => {
    if (!stopping && !child) startChild();
  }, delay).unref?.();
}

function stopChild(signal = 'SIGTERM') {
  if (!child) return;
  try {
    child.kill(signal);
  } catch {
    /* already gone */
  }
}

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[serve] ${signal} received, stopping the server`);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  stopChild('SIGTERM');
  setTimeout(() => {
    if (child) stopChild('SIGKILL');
    finish(0);
  }, 8000).unref?.();
}

// A closed terminal window must not take the attendance backend down with it.
process.on('SIGHUP', () => console.log('[serve] SIGHUP ignored; the server keeps running'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => console.error('[serve] unexpected supervisor error:', err));

async function main() {
  if (!fs.existsSync(entry)) {
    console.error('[serve] dist-server/index.js is missing. Run "npm run build" (or "npm run up") first.');
    process.exit(1);
  }

  if (await healthy()) {
    const pid = runningPid();
    if (pid && alive(pid) && pid !== process.pid) {
      console.log(`[serve] Already running and healthy (supervisor pid ${pid}) at http://localhost:${port}.`);
      process.exit(0);
    }
    console.log(`[serve] A server is already answering on port ${port} but is not managed by this supervisor.`);
    console.log('[serve] Stop it with "npm run down" (or scripts\\stop-server.bat), then run this again.');
    process.exit(0);
  }

  writePidFile();
  console.log(`[serve] supervisor pid ${process.pid}; heartbeat every ${Math.round(heartbeatMs / 1000)}s (${healthUrl})`);
  console.log('[serve] the backend is restarted automatically if it stops; press Ctrl+C to stop everything');
  startChild();

  heartbeatTimer = setInterval(async () => {
    if (!child) return;
    if (await healthy()) {
      healthMisses = 0;
      return;
    }
    healthMisses += 1;
    console.warn(`[serve] heartbeat ${healthMisses}/3 failed: ${healthUrl} did not answer`);
    if (healthMisses >= 3 && child) {
      console.error('[serve] the server stopped answering; restarting it');
      healthMisses = 0;
      stopChild('SIGTERM');
      setTimeout(() => stopChild('SIGKILL'), 5000).unref?.();
    }
  }, heartbeatMs);
}

main().catch((err) => {
  console.error(err);
  finish(1);
});
