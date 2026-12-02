// Local runs keep their settings in a git-ignored .env; production sets real
// environment variables. Express has no built-in env-file loader, so load it
// once, before any module reads process.env (import this module first).
//
// The file is read from the application folder, not from the working directory.
// A .env in the working directory is deliberately never read: Task Scheduler, a
// shortcut or a service must not be able to point the server at another database.
// Starting the server from Task Scheduler, a shortcut or a service gives it a
// different working directory. Only the installation folder (or an explicit
// ENV_FILE) is read, never the working directory: a stray .env there must not be
// able to point the server at another database.
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from './appRoot';

function loadEnvFile(): string | null {
  const candidates = [process.env.ENV_FILE, path.join(APP_ROOT, '.env')].filter(Boolean) as string[];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      process.loadEnvFile(candidate);
      return candidate;
    } catch (err: any) {
      console.error(`[env] ${candidate} could not be read (${err?.message ?? err}); using the environment as it is`);
    }
  }
  return null;
}

export const ENV_FILE = loadEnvFile();
