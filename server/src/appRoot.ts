import fs from 'node:fs';
import path from 'node:path';

/**
 * The folder the application is installed in.
 *
 * Windows starts the server from Task Scheduler, a shortcut or a service, which
 * usually use a different working directory (often `C:\Windows\System32`). Any
 * setting resolved against `process.cwd()` is then silently ignored, so the
 * application folder is found from this file instead: `<root>/dist-server`
 * after a build, `<root>/server/src` under tsx.
 */
function findAppRoot(): string {
  const candidates = [
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '../..'),
    process.cwd(),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
  }
  return process.cwd();
}

export const APP_ROOT = findAppRoot();
