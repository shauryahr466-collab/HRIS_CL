/**
 * Shared helpers for checks that must never touch the real database: start the
 * built server on a throw-away copy, wait until it answers, stop it again.
 *
 * Used by `verify:preview` so the end-to-end check runs against an isolated
 * snapshot instead of the plant's live file.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';

export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export function logTailer(logFile) {
  return () => {
    try {
      return fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-12).join('\n');
    } catch {
      return '(no server log)';
    }
  };
}

export async function waitForHealth(port, child, logTail, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the throwaway server exited with code ${child.exitCode}\n${logTail()}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`the throwaway server did not answer on port ${port}\n${logTail()}`);
}

export async function startThrowawayServer({ entry, dataDir, port, logFile, cwd = dataDir, extraEnv = {} }) {
  const logFd = fs.openSync(logFile, 'a');
  const logTail = logTailer(logFile);
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      DB_FILE: '',
      DISABLE_SCHEDULER: '1',
      ...extraEnv,
    },
    stdio: ['ignore', logFd, logFd],
  });
  // If this process is killed or its output pipe closes, the throwaway server must
  // not survive as an orphan holding a temp database and a port.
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
  } catch (err) {
    process.off('exit', killOnExit);
    throw err;
  } finally {
    fs.closeSync(logFd);
  }
  return { child, logTail, killOnExit };
}

export function stopServer(child, killOnExit) {
  if (killOnExit) process.off('exit', killOnExit);
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
      setTimeout(resolve, 1000).unref?.();
    }, 3000).unref?.();
  });
}
