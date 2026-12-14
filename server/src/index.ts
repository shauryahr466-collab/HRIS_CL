// Load the git-ignored .env (DATA_DIR, PORT, ...) before any module reads
// process.env.
import './env';
import express from 'express';
import cookieParser from 'cookie-parser';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { PORT, HOST, CLIENT_DIST, ENABLE_SCHEDULER, DATA_DIR, DB_FILE, DB_FILE_SOURCE } from './config';
import { closeDb, inMaintenance, runMigrations } from './db';
import { seedBase, settingsMap } from './db/seed';
import { attachUser } from './auth';
import { HttpError } from './lib/http';
import { attachRealtime, broadcast } from './realtime';
import { syncDueDevices } from './services/sync';
import { createBackup, lastBackup } from './services/backup';
import { MIGRATIONS } from './db/migrations';

import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import employeeRoutes from './routes/employees';
import contractorRoutes from './routes/contractors';
import contractorRuleRoutes from './routes/contractorRules';
import deviceRoutes from './routes/devices';
import attendanceRoutes from './routes/attendance';
import contractorClaimRoutes from './routes/contractorClaims';
import contractorBillRoutes from './routes/contractorBill';
import shiftRoutes from './routes/shifts';
import hrRoutes from './routes/hr';
import musterRoutes from './routes/muster';
import importRoutes from './routes/imports';
import attendanceSheetRoutes from './routes/attendanceSheets';
import crossVerificationRoutes from './routes/crossVerification';
import billConclusionRoutes from './routes/billConclusion';
import reportRoutes from './routes/reports';
import overtimeRoutes from './routes/overtime';
import systemRoutes from './routes/system';
import masterRoutes from './routes/masters';
import payrollRoutes from './routes/payroll';
import missedPunchRoutes from './routes/missedPunches';
import pushRoutes from './routes/push';

const migrations = runMigrations();
seedBase((msg) => console.log(`[seed] ${msg}`));
console.log(`[db] schema version ${migrations.current} (${MIGRATIONS.length} migrations), applied now: ${migrations.applied}`);
console.log(`[db] data directory: ${DATA_DIR}`);
console.log(`[db] database file: ${DB_FILE} (from ${DB_FILE_SOURCE})`);

const app = express();
app.disable('x-powered-by');
// Only trust forwarded client IPs when an operator explicitly enables it (for a
// reverse proxy). Trusting every proxy lets a LAN client spoof X-Forwarded-For
// and bypass the per-IP login rate limit.
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy) app.set('trust proxy', trustProxy === 'true' || trustProxy === '1' ? true : trustProxy);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-XSS-Protection', '0');
  next();
});
app.use(express.json({ limit: '3mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(cookieParser());

// Device (ADMS/PUSH) endpoints - must be available before browser session handling.
app.use('/iclock', pushRoutes);

app.use(attachUser);

const PUBLIC_API = new Set(['/auth/login', '/auth/app-info', '/health']);
app.use('/api', (req, res, next) => {
  if (inMaintenance() && !PUBLIC_API.has(req.path)) return res.status(503).json({ error: 'System is restoring a database backup. Please try again in a moment.' });
  if (PUBLIC_API.has(req.path)) return next();
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api', userRoutes);
app.use('/api', employeeRoutes);
app.use('/api', contractorRoutes);
app.use('/api', contractorRuleRoutes);
app.use('/api', deviceRoutes);
app.use('/api', attendanceRoutes);
app.use('/api', contractorClaimRoutes);
app.use('/api', contractorBillRoutes);
app.use('/api', shiftRoutes);
app.use('/api', hrRoutes);
app.use('/api', musterRoutes);
app.use('/api', importRoutes);
app.use('/api', attendanceSheetRoutes);
app.use('/api', crossVerificationRoutes);
app.use('/api', billConclusionRoutes);
app.use('/api', reportRoutes);
app.use('/api', overtimeRoutes);
app.use('/api', systemRoutes);
app.use('/api', masterRoutes);
app.use('/api', payrollRoutes);
app.use('/api', missedPunchRoutes);

app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found' }));

// ---------------------------------------------------------------- static client
if (fs.existsSync(path.join(CLIENT_DIST, 'index.html'))) {
  app.use(express.static(CLIENT_DIST, { index: false, maxAge: '1h', setHeaders: (res, file) => {
    if (file.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
  } }));
  app.get('*', (_req, res) => res.sendFile(path.join(CLIENT_DIST, 'index.html')));
} else {
  app.get('/', (_req, res) =>
    res
      .status(200)
      .type('text/plain')
      .send('Attendance Management System API is running. Build the frontend with "npm run build", or run "npm run dev" for development.'),
  );
}

// ---------------------------------------------------------------- errors
app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (res.headersSent) return;
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, details: err.details });
    return;
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({ error: 'Uploaded file is too large (maximum 25 MB)' });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid request body' });
    return;
  }
  console.error(`[error] ${req.method} ${req.originalUrl}`, err);
  res.status(500).json({ error: 'An unexpected server error occurred. Please check the server log.' });
});

const server = http.createServer(app);
// Browsers, preview panels and proxies pool idle connections. Node closes an idle
// socket after 5s by default, so a pooled socket looks usable after the server has
// already dropped it and an untouched preview tab fails to reconnect until it is
// reloaded. Keep sockets open longer than any intermediary's idle timeout.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
attachRealtime(server);

server.listen(PORT, HOST, () => {
  console.log(`[startup] address=http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT} port=${PORT} database=${DB_FILE}`);
  console.log(`[server] listening on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  const lan = Object.values(require('node:os').networkInterfaces()).flat().filter((i: any) => i && i.family === 'IPv4' && !i.internal);
  for (const iface of lan as any[]) console.log(`[server] LAN access: http://${iface.address}:${PORT}`);
});

// ---------------------------------------------------------------- background scheduler
let schedulerBusy = false;
async function schedulerTick() {
  if (schedulerBusy) return;
  schedulerBusy = true;
  try {
    const results = await syncDueDevices();
    if (results.some((r) => r.inserted > 0)) broadcast('dashboard.refresh', { reason: 'scheduled-sync' });
  } catch (err) {
    console.error('[scheduler] device sync failed', err);
  } finally {
    schedulerBusy = false;
  }
}

function autoBackupTick() {
  try {
    const settings = settingsMap();
    if (settings.backup_auto_enabled !== '1') return;
    const hours = Math.max(1, Number(settings.backup_interval_hours) || 24);
    const last = lastBackup();
    const due = !last || Date.now() - new Date(last.created_at.replace(' ', 'T') + 'Z').getTime() >= hours * 3600_000;
    if (due) {
      const created = createBackup('auto');
      console.log(`[backup] automatic backup created: ${created.fileName} (${created.integrity})`);
      broadcast('backup.created', { fileName: created.fileName });
    }
  } catch (err) {
    console.error('[backup] automatic backup failed', err);
  }
}

let tickTimer: NodeJS.Timeout | null = null;
let backupTimer: NodeJS.Timeout | null = null;
if (ENABLE_SCHEDULER) {
  tickTimer = setInterval(schedulerTick, 60_000);
  tickTimer.unref?.();
  backupTimer = setInterval(autoBackupTick, 10 * 60_000);
  backupTimer.unref?.();
  setTimeout(autoBackupTick, 30_000).unref?.();
  setTimeout(schedulerTick, 5_000).unref?.();
  console.log('[scheduler] device synchronisation and automatic backup enabled');
}

function shutdown(signal: string, code = 0) {
  console.log(`[server] ${signal} received, shutting down`);
  if (tickTimer) clearInterval(tickTimer);
  if (backupTimer) clearInterval(backupTimer);
  server.close(() => {
    closeDb();
    process.exit(code);
  });
  setTimeout(() => process.exit(code), 5000).unref?.();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// An uncaught exception leaves Node in an unknown state. Log it and shut down
// cleanly so the self-healing supervisor (scripts/serve.mjs) starts a fresh
// process instead of serving requests from a corrupted runtime.
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
  shutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

export { app, server };
