import { Router } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { all, get, run, tableCounts, integrityCheck } from '../db';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest, notFound, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { APP_VERSION, CONFIG_FILE, DATA_DIR, DATA_DIR_SOURCE, DB_FILE, DB_FILE_SOURCE, BACKUP_DIR } from '../config';
import { createBackup, deleteBackup, health, lastBackup, listBackups, restoreBackup } from '../services/backup';
import { settingsMap } from '../db/seed';
import { realtimeStatus } from '../realtime';
import { sendWorkbook, type ExportColumn } from '../services/export';
import { adToBs, formatBsDate, formatNepalDateTime, isDateString, nepalDateISO, periodLabel, todayNepalISO } from '../lib/dates';

const router = Router();

// Public health endpoint (no credentials/secrets exposed).
router.get('/health', ah((_req, res) => {
  const h = health();
  res.status(h.status === 'ok' ? 200 : 503).json({
    status: h.status,
    database: h.database.ok,
    integrity: h.integrity,
    uptimeSeconds: h.uptimeSeconds,
    version: APP_VERSION,
  });
}));



// ------------------------------------------------------------------ audit trail
router.get('/audit', requirePermission('audit', 'view'), ah((req, res) => {
  const pg = paging(req, 50, 500);
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (req.query.module) { where.push('module = ?'); params.push(str(req.query.module, 40)); }
  if (req.query.action) { where.push('action = ?'); params.push(str(req.query.action, 60)); }
  if (req.query.username) { where.push('username = ?'); params.push(str(req.query.username, 60)); }
  if (req.query.from) { where.push('date(created_at) >= ?'); params.push(str(req.query.from, 10)); }
  if (req.query.to) { where.push('date(created_at) <= ?'); params.push(str(req.query.to, 10)); }
  const search = str(req.query.search, 120);
  if (search) {
    where.push('(remarks LIKE ? OR record_type LIKE ? OR record_id LIKE ? OR username LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }
  const sql = where.join(' AND ');
  const rows = all(
    `SELECT id, user_id, username, created_at, module, action, record_type, record_id, remarks, ip
       FROM audit_logs WHERE ${sql} ORDER BY id DESC LIMIT ? OFFSET ?`,
    ...params, pg.limit, pg.offset,
  );
  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM audit_logs WHERE ${sql}`, ...params)?.c ?? 0;
  res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

// Must be registered BEFORE /audit/:id, otherwise "export" is treated as an id.
router.get('/audit/export', requirePermission('audit', 'export'), ah(async (req, res) => {
  const from = isDateString(req.query.from) ? String(req.query.from) : todayNepalISO();
  const to = isDateString(req.query.to) ? String(req.query.to) : from;
  if (from > to) throw badRequest('From date must be on or before the To date');
  const rows = all<any>(
    `SELECT created_at, username, module, action, record_type, record_id, remarks, ip
       FROM audit_logs WHERE date(created_at) >= ? AND date(created_at) <= ? ORDER BY id DESC LIMIT 100000`,
    from, to,
  );
  const columns: ExportColumn[] = [
    { key: 'created_at', header: 'Date/Time (AD)', width: 20 },
    { key: 'created_date_bs', header: 'Date (BS)' },
    { key: 'username', header: 'User' },
    { key: 'module', header: 'Module' },
    { key: 'action', header: 'Action' },
    { key: 'record_type', header: 'Record Type' },
    { key: 'record_id', header: 'Record ID' },
    { key: 'remarks', header: 'Remarks', width: 40 },
    { key: 'ip', header: 'IP' },
  ];
  await sendWorkbook(res, `audit-trail-${from}-to-${to}.xlsx`, {
    sheetName: 'Audit Trail',
    title: 'User Activity & Audit Report',
    subtitle: 'Read-only activity history with AD and BS dates',
    meta: [`Period: ${periodLabel(from, to)}   |   ${rows.length} entries   |   Generated ${formatNepalDateTime(new Date().toISOString())}`, `BS ${formatBsDate(todayNepalISO())}`],
    columns,
    rows: rows.map((r: any) => ({ ...r, created_at: formatNepalDateTime(r.created_at), created_date_bs: adToBs(nepalDateISO(r.created_at)) })),
    orientation: 'landscape',
    company: settingsMap().company_name,
  });
  audit(req, { module: 'audit', action: 'export', after: { rows: rows.length, from, to } });
}));

router.get('/audit/:id', requirePermission('audit', 'view'), ah((req, res) => {
  const row = get<any>('SELECT * FROM audit_logs WHERE id = ?', Number(req.params.id));
  if (!row) throw notFound('Audit entry not found');
  res.json({ row });
}));

// ------------------------------------------------------------------ backups
router.get('/backups', requirePermission('backup', 'view'), ah((_req, res) => {
  res.json({ rows: listBackups(), last: lastBackup(), directory: BACKUP_DIR, health: health() });
}));

router.post('/backups', requirePermission('backup', 'create'), ah((req, res) => {
  const created = createBackup('manual', req.user!);
  res.status(201).json(created);
}));

router.post('/backups/:id/restore', requirePermission('backup', 'restore'), ah((req, res) => {
  if (!req.body?.confirm) throw badRequest('Restore requires explicit confirmation');
  const result = restoreBackup(Number(req.params.id), req.user!);
  res.json(result);
}));

router.delete('/backups/:id', requirePermission('backup', 'create'), ah((req, res) => {
  deleteBackup(Number(req.params.id), req.user!);
  res.json({ ok: true });
}));

router.get('/backups/:id/download', requirePermission('backup', 'view'), ah((req, res) => {
  const row = get<any>('SELECT * FROM backups WHERE id = ?', Number(req.params.id));
  if (!row || !fs.existsSync(row.file_path)) throw notFound('Backup file not found');
  res.download(row.file_path, row.file_name);
}));

// ------------------------------------------------------------------ settings
router.get('/settings', requirePermission('settings', 'view'), ah((_req, res) => {
  res.json({ settings: settingsMap() });
}));

const NUMERIC_SETTINGS = new Set([
  'default_grace_late', 'default_grace_early', 'attendance_processing_days', 'backup_interval_hours',
  'backup_retention', 'session_hours', 'late_early_report_threshold', 'initial_sync_days',
  'device_sync_interval_minutes',
  'time_tolerance_minutes',
]);
const BOOLEAN_SETTINGS = new Set(['workflow_supervisor', 'workflow_hod', 'workflow_hr', 'backup_auto_enabled']);
const JSON_SETTINGS = new Set(['muster_signatories']);
const ALLOWED_SETTINGS = new Set([
  'company_name', 'company_address', 'company_phone', 'default_grace_late', 'default_grace_early',
  'work_on_weekly_off_status', 'holiday_work_status', 'attendance_processing_days', 'workflow_supervisor',
  'workflow_hod', 'workflow_hr', 'backup_auto_enabled', 'backup_interval_hours', 'backup_retention',
  'backup_time', 'session_hours', 'muster_signatories', 'late_early_report_threshold', 'initial_sync_days',
  'device_sync_interval_minutes',
  'time_tolerance_minutes',
]);

router.put('/settings', requirePermission('settings', 'configure'), ah((req, res) => {
  const input = req.body?.settings ?? req.body;
  if (!input || typeof input !== 'object') throw badRequest('Settings object is required');
  const before = settingsMap();
  const changed: Record<string, string> = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!ALLOWED_SETTINGS.has(key)) continue;
    let value = typeof raw === 'string' ? raw.trim() : String(raw ?? '');
    if (NUMERIC_SETTINGS.has(key)) {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) throw badRequest(`Setting ${key} must be a non-negative number`);
    }
    if (BOOLEAN_SETTINGS.has(key)) value = raw === true || value === '1' || value === 'true' ? '1' : '0';
    if (JSON_SETTINGS.has(key)) {
      try {
        JSON.parse(value);
      } catch {
        throw badRequest(`Setting ${key} must be valid JSON`);
      }
    }
    if (key === 'work_on_weekly_off_status' || key === 'holiday_work_status') {
      if (!get('SELECT code FROM attendance_codes WHERE code = ?', value)) throw badRequest(`Unknown attendance code in ${key}`);
    }
    changed[key] = value.slice(0, 2000);
  }
  for (const [key, value] of Object.entries(changed)) {
    run(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, datetime('now'), ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by`,
      key, value, req.user!.id,
    );
  }
  if (changed.session_hours) {
    run('DELETE FROM sessions WHERE expires_at < datetime(\'now\')');
  }
  audit(req, { module: 'settings', action: 'update', before: Object.fromEntries(Object.keys(changed).map((k) => [k, before[k]])), after: changed });
  res.json({ ok: true, settings: settingsMap() });
}));

router.get('/system/info', requirePermission('settings', 'view'), ah((_req, res) => {
  res.json({
    version: APP_VERSION,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    dataDirectory: DATA_DIR,
    dataDirectorySource: DATA_DIR_SOURCE,
    databaseFile: DB_FILE,
    databaseFileSource: DB_FILE_SOURCE,
    configFile: CONFIG_FILE,
    uploads: path.join(DATA_DIR, 'uploads'),
    backups: BACKUP_DIR,
    tableCounts: tableCounts(),
    health: health(),
    realtime: realtimeStatus(),
    settings: settingsMap(),
  });
}));

router.post('/system/integrity-check', requirePermission('backup', 'create'), ah((req, res) => {
  const result = integrityCheck();
  audit(req, { module: 'backup', action: 'integrity_check', remarks: result });
  res.json({ ok: result === 'ok', result });
}));

export default router;
