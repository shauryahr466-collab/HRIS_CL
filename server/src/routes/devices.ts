import { Router } from 'express';
import { all, get, run } from '../db';
import { requireAuth, requirePermission } from '../auth';
import { ah, badRequest, notFound, optStr, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { adapterFor } from '../devices';
import { syncDevice, deviceStatusView, enableBlockedReason, isSyncing } from '../services/sync';
import type { DeviceRow } from '../devices/types';

const router = Router();

const PROTOCOLS = ['pull', 'push', 'simulator'];

function validate(body: any, id?: number) {
  const name = str(body?.name, 100);
  const serial = str(body?.serialNumber, 80);
  if (!name) throw badRequest('Device name is required');
  if (!serial) throw badRequest('Device serial number is required (used for duplicate prevention and PUSH identification)');
  if (get('SELECT id FROM devices WHERE serial_number = ? AND id <> ?', serial, id ?? 0)) throw badRequest('A device with this serial number already exists');
  const protocol = PROTOCOLS.includes(body?.protocol) ? body.protocol : 'pull';
  const ip = optStr(body?.ip, 60);
  if (protocol === 'pull' && !ip) throw badRequest('IP address is required for a pull-mode device');
  const port = Number(body?.port) || 4370;
  if (port < 1 || port > 65535) throw badRequest('Invalid communication port');
  const device = {
    name,
    serial,
    ip,
    port,
    protocol,
    commKey: str(body?.commKey, 40) || '0',
    location: optStr(body?.location, 120),
    model: optStr(body?.model, 80),
    firmwareVersion: optStr(body?.firmwareVersion, 80),
    pushVersion: optStr(body?.pushVersion, 80),
    protocolConfirmed:
      body?.protocolConfirmed === true || body?.protocolConfirmed === 1 || body?.protocolConfirmed === '1' ? 1 : 0,
    branchId: body?.branchId ? Number(body.branchId) : null,
    syncInterval: Math.max(1, Math.min(1440, Number(body?.syncIntervalMinutes) || 5)),
    overlap: Math.max(0, Math.min(1440, Number(body?.overlapMinutes ?? 120))),
    isEnabled: body?.isEnabled === false || body?.isEnabled === 0 ? 0 : 1,
  };
  if (device.isEnabled) {
    const blocked = enableBlockedReason({
      protocol: device.protocol,
      model: device.model,
      firmware_version: device.firmwareVersion,
      push_version: device.pushVersion,
      protocol_confirmed: device.protocolConfirmed,
    });
    if (blocked) throw badRequest(blocked);
  }
  return device;
}

router.get('/devices', requirePermission('devices', 'view'), ah((_req, res) => {
  const rows = all<DeviceRow>('SELECT * FROM devices ORDER BY name').map(deviceStatusView);
  const summary = {
    total: rows.length,
    connected: rows.filter((d) => d.computedStatus === 'connected').length,
    failed: rows.filter((d) => d.computedStatus === 'failed').length,
    disabled: rows.filter((d) => d.computedStatus === 'disabled').length,
    totalRecords: rows.reduce((a, d) => a + (d.total_downloaded || 0), 0),
    testMode: rows.filter((d) => d.testMode).length,
  };
  res.json({ rows, summary });
}));

router.get('/devices/:id', requirePermission('devices', 'view'), ah((req, res) => {
  const device = get<DeviceRow>('SELECT * FROM devices WHERE id = ?', Number(req.params.id));
  if (!device) throw notFound('Device not found');
  const logs = all('SELECT * FROM device_sync_logs WHERE device_id = ? ORDER BY id DESC LIMIT 25', device.id);
  const pending = get<{ c: number }>('SELECT COUNT(*) AS c FROM raw_punches WHERE device_id = ?', device.id)?.c ?? 0;
  res.json({ device: deviceStatusView(device), logs, pending, syncing: isSyncing(device.id) });
}));

router.post('/devices', requirePermission('devices', 'create'), ah((req, res) => {
  const v = validate(req.body);
  const result = run(
    `INSERT INTO devices (name, serial_number, ip, port, comm_key, location, model, protocol, branch_id, sync_interval_minutes, overlap_minutes, is_enabled,
                          firmware_version, push_version, protocol_confirmed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v.name, v.serial, v.ip, v.port, v.commKey, v.location, v.model, v.protocol, v.branchId, v.syncInterval, v.overlap, v.isEnabled,
    v.firmwareVersion, v.pushVersion, v.protocolConfirmed,
  );
  audit(req, { module: 'devices', action: 'create', recordType: 'device', recordId: result.lastInsertRowid, after: v });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/devices/:id', requirePermission('devices', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const before = get<any>('SELECT * FROM devices WHERE id = ?', id);
  if (!before) throw notFound('Device not found');
  const v = validate(
    {
      ...before,
      ...req.body,
      name: req.body?.name ?? before.name,
      serialNumber: req.body?.serialNumber ?? before.serial_number,
      firmwareVersion: req.body?.firmwareVersion ?? before.firmware_version,
      pushVersion: req.body?.pushVersion ?? before.push_version,
      protocolConfirmed: req.body?.protocolConfirmed ?? !!before.protocol_confirmed,
    },
    id,
  );
  run(
    `UPDATE devices SET name=?, serial_number=?, ip=?, port=?, comm_key=?, location=?, model=?, protocol=?, branch_id=?,
       sync_interval_minutes=?, overlap_minutes=?, is_enabled=?, firmware_version=?, push_version=?, protocol_confirmed=?,
       updated_at=datetime('now') WHERE id=?`,
    v.name, v.serial, v.ip, v.port, v.commKey, v.location, v.model, v.protocol, v.branchId, v.syncInterval, v.overlap, v.isEnabled,
    v.firmwareVersion, v.pushVersion, v.protocolConfirmed, id,
  );
  audit(req, { module: 'devices', action: 'edit', recordType: 'device', recordId: id, before, after: v });
  res.json({ ok: true });
}));

router.delete('/devices/:id', requirePermission('devices', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  const device = get<any>('SELECT * FROM devices WHERE id = ?', id);
  if (!device) throw notFound('Device not found');
  const punches = get<{ c: number }>('SELECT COUNT(*) AS c FROM raw_punches WHERE device_id = ?', id)?.c ?? 0;
  if (punches > 0) throw badRequest('This device has stored attendance records. Disable it instead of deleting so history stays intact.');
  run('DELETE FROM devices WHERE id = ?', id);
  audit(req, { module: 'devices', action: 'delete', recordType: 'device', recordId: id, before: device });
  res.json({ ok: true });
}));

router.post('/devices/:id/test', requirePermission('devices', 'view'), ah(async (req, res) => {
  const device = get<DeviceRow>('SELECT * FROM devices WHERE id = ?', Number(req.params.id));
  if (!device) throw notFound('Device not found');
  const adapter = adapterFor(device);
  const result = await adapter.testConnection(device);
  run(
    `UPDATE devices SET connection_status = ?, last_status_at = ?, last_error = ?, updated_at = datetime('now') WHERE id = ?`,
    result.ok ? 'connected' : 'failed',
    new Date().toISOString(),
    result.ok ? null : result.error ?? 'Connection failed',
    device.id,
  );
  audit(req, { module: 'devices', action: 'test_connection', recordType: 'device', recordId: device.id, after: { ok: result.ok, error: result.error } });
  res.json(result);
}));

router.post('/devices/:id/sync', requirePermission('devices', 'edit'), ah(async (req, res) => {
  const id = Number(req.params.id);
  const device = get<DeviceRow>('SELECT * FROM devices WHERE id = ?', id);
  if (!device) throw notFound('Device not found');
  const result = await syncDevice(id, 'manual', req.user!, req.ip);
  if (result.status === 'failed') return res.status(502).json(result);
  res.json(result);
}));

router.post('/devices/sync-all', requirePermission('devices', 'edit'), ah(async (req, res) => {
  const devices = all<DeviceRow>('SELECT * FROM devices WHERE is_enabled = 1 AND protocol <> ?', 'push');
  const results = [] as any[];
  for (const d of devices) results.push(await syncDevice(d.id, 'manual', req.user!, req.ip));
  res.json({ results });
}));

router.get('/devices/:id/logs', requirePermission('devices', 'view'), ah((req, res) => {
  const pg = paging(req, 50, 200);
  const id = Number(req.params.id);
  const rows = all('SELECT * FROM device_sync_logs WHERE device_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', id, pg.limit, pg.offset);
  const total = get<{ c: number }>('SELECT COUNT(*) AS c FROM device_sync_logs WHERE device_id = ?', id)?.c ?? 0;
  res.json({ rows, total });
}));

router.get('/devices/:id/device-users', requirePermission('devices', 'view'), ah(async (req, res) => {
  const device = get<DeviceRow>('SELECT * FROM devices WHERE id = ?', Number(req.params.id));
  if (!device) throw notFound('Device not found');
  const adapter = adapterFor(device);
  if (!adapter.fetchDeviceUsers) return res.json({ ok: false, users: [], error: 'This adapter does not support reading enrolled users' });
  const result = await adapter.fetchDeviceUsers(device);
  const mapped = new Set(all<{ biometric_id: string }>('SELECT biometric_id FROM employees WHERE biometric_id IS NOT NULL').map((r) => String(r.biometric_id)));
  res.json({
    ...result,
    users: result.users.map((u) => ({ ...u, mapped: mapped.has(String(u.userId)) })),
  });
}));

router.get('/devices/:id/records', requirePermission('biometric', 'view'), ah((req, res) => {
  const pg = paging(req, 50);
  const id = Number(req.params.id);
  const rows = all(
    `SELECT r.id, r.device_user_id, r.punch_time, r.punch_type, r.verify_type, r.source, e.emp_code, e.name
       FROM raw_punches r LEFT JOIN employees e ON e.id = r.employee_id
      WHERE r.device_id = ? ORDER BY r.punch_time DESC LIMIT ? OFFSET ?`,
    id, pg.limit, pg.offset,
  );
  const total = get<{ c: number }>('SELECT COUNT(*) AS c FROM raw_punches WHERE device_id = ?', id)?.c ?? 0;
  res.json({ rows, total });
}));

export default router;
