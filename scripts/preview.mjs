#!/usr/bin/env node
/**
 * Preview launcher: `npm run preview`
 *
 * Runs the API and the Vite dev server on ports that do not collide with an
 * installed copy of the app on 3000: API on 4000, client on 3003 by default.
 * Both ports can be changed:
 *
 *   PREVIEW_API_PORT=4100 PREVIEW_CLIENT_PORT=3103 npm run preview
 *
 * This launcher only serves a preview. A change reaches the real app when it is
 * committed and pushed, not when it shows here.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiPort = Number(process.env.PREVIEW_API_PORT || 4000);
const clientPort = Number(process.env.PREVIEW_CLIENT_PORT || 3003);
const apiOrigin = `http://127.0.0.1:${apiPort}`;

const env = { ...process.env, PORT: String(apiPort), API_ORIGIN: apiOrigin };
const tsxEntry = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const viteEntry = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

const children = [
  spawn(process.execPath, [tsxEntry, 'server/src/index.ts'], { cwd: root, env, stdio: 'inherit' }),
  spawn(process.execPath, [viteEntry, '--host', '0.0.0.0', '--port', String(clientPort), '--strictPort'], {
    cwd: root,
    env,
    stdio: 'inherit',
  }),
];

console.log(`[preview] API      http://localhost:${apiPort}`);
console.log(`[preview] client   http://localhost:${clientPort}`);
console.log('[preview] This is a preview only. The app changes when the work is committed.');

let stopping = false;
function shutdown(signal = 'SIGINT') {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
  }
  setTimeout(() => process.exit(0), 1500).unref?.();
  process.once('exit', () => process.exit(0));
  if (signal) process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

for (const [index, child] of children.entries()) {
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`[preview] ${index === 0 ? 'API' : 'client'} stopped (exit code ${code}); stopping the other process`);
    shutdown(null);
    process.exit(code ?? 1);
  });
}
