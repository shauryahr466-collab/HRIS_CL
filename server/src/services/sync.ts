import { all, get, run } from '../db';
import { adapterFor } from '../devices';
import type { DeviceRow } from '../devices/types';
import { lastHeartbeat } from '../devices/pushAdapter';
import { insertPunches } from './punches';
import { processAttendance } from './attendance';
import { broadcast } from '../realtime';
import { audit } from '../lib/audit';
import { settingsMap } from '../db/seed';
import { formatLocalDateTime } from './punches';

const running = new Set<number>();

/**
 * A sign-in does not touch the same terminal again within this many seconds.
 * Failed attempts count too, so a switched-off terminal is retried periodically
 * instead of on every login.
 */
const SIGNIN_SYNC_MIN_SECONDS = (() => {
  const value = Number(process.env.SIGNIN_SYNC_MIN_SECONDS);
  return Number.isFinite(value) && value >= 0 ? value : 60;
})();

/** One background sign-in pull at a time, so a slow terminal cannot stack up. */
let signInSyncRunning = false;

export interface SyncResult {
  deviceId: number;
  deviceName: string;
  status: 'success' | 'failed' | 'skipped';
  fetched: number;
  inserted: number;
  duplicates: number;
  unmatched: number;
  failed: number;
  message: string;
  logId?: number;
  startedAt?: string;
  finishedAt?: string;
}

export function getDevice(id: number): DeviceRow | undefined {
  return get<DeviceRow>('SELECT * FROM devices WHERE id = ?', id);
}

function checkpointSince(device: DeviceRow): string {
  const settings = settingsMap();
  if (device.last_sync_at) {
    const overlap = Number(device.overlap_minutes) || 0;
    const t = new Date(new Date(device.last_sync_at).getTime() - overlap * 60000);
    return formatLocalDateTime(t);
  }
  const days = Number(settings.initial_sync_days ?? 90) || 90;
  return formatLocalDateTime(new Date(Date.now() - days * 86400000));
}

/**
 * Synchronise one device.
 * - downloads records (pull) or checks heartbeat (push)
 * - inserts only new records (deterministic fingerprint unique index)
 * - commits the checkpoint ONLY after a successful transaction
 * - logs every run with counts and errors
 */
export async function syncDevice(deviceId: number, trigger: 'manual' | 'auto' | 'push' | 'login' = 'manual', user?: { id: number; username: string }, ip?: string): Promise<SyncResult> {
  const device = getDevice(deviceId);
  if (!device) throw new Error('Device not found');
  const base: SyncResult = {
    deviceId,
    deviceName: device.name,
    status: 'skipped',
    fetched: 0,
    inserted: 0,
    duplicates: 0,
    unmatched: 0,
    failed: 0,
    message: '',
  };
  if (running.has(deviceId)) {
    base.message = 'A synchronisation is already running for this device';
    return base;
  }
  if (!device.is_enabled && trigger === 'auto') {
    base.message = 'Device is disabled';
    return base;
  }
  running.add(deviceId);
  const startedAt = new Date().toISOString();
  // Who started the run: the signed-in user, or the schedule when it runs alone.
  const starter = user?.username ?? (trigger === 'auto' || trigger === 'push' || trigger === 'login' ? 'schedule' : null);
  const log = run(
    `INSERT INTO device_sync_logs (device_id, trigger_type, started_at, status, user_id, username)
     VALUES (?, ?, ?, 'running', ?, ?)`,
    deviceId,
    trigger,
    startedAt,
    user?.id ?? null,
    starter,
  );
  const logId = log.lastInsertRowid;

  try {
    const adapter = adapterFor(device);
    const test = await adapter.testConnection(device);
    if (!test.ok) throw new Error(test.error || 'Device is not reachable');

    const since = checkpointSince(device);
    let fetched = 0;
    let inserted = 0;
    let duplicates = 0;
    let unmatched = 0;
    let failed = 0;
    let message = test.info ? `Connected. ${adapter.kind === 'push' ? 'Heartbeat OK' : 'Device reachable'}.` : 'Connected.';

    if (adapter.kind !== 'push') {
      const res = await adapter.fetchPunches(device, { since });
      const ins = insertPunches(res.data, {
        deviceId: device.id,
        scope: device.serial_number,
        source: adapter.kind === 'simulator' ? 'simulator' : 'device',
      });
      fetched = ins.fetched;
      inserted = ins.inserted;
      duplicates = ins.duplicates;
      unmatched = ins.unmatched;
      failed = ins.invalid;
      message = `${res.message ?? ''} ${inserted} new, ${duplicates} duplicate(s) skipped.`;
      if (inserted > 0 && ins.dates.length) {
        // Attendance calculation uses the raw data we just committed.
        processAttendance({ from: ins.dates[0], to: ins.dates[ins.dates.length - 1] });
      }
    } else {
      const hb = lastHeartbeat(device.serial_number);
      message = `PUSH device heartbeat ${hb ? formatLocalDateTime(new Date(hb.last_seen_at)) : 'not received'}. Punches are received automatically.`;
    }

    const finishedAt = new Date().toISOString();
    const now = new Date();
    // The system setting wins over the per-device value. 0 means the schedule is off.
    const systemInterval = Number(settingsMap().device_sync_interval_minutes ?? 15);
    const intervalMinutes = Number.isFinite(systemInterval) && systemInterval > 0 ? systemInterval : device.sync_interval_minutes || 5;
    const next = new Date(now.getTime() + intervalMinutes * 60000);

    run(
      `UPDATE devices SET connection_status = 'connected', last_status_at = ?, last_sync_at = ?, last_error = NULL,
         total_downloaded = total_downloaded + ?, next_sync_at = ?, updated_at = datetime('now')
       WHERE id = ?`,
      finishedAt,
      finishedAt,
      fetched,
      next.toISOString(),
      deviceId,
    );
    run(
      `UPDATE device_sync_logs SET finished_at = ?, status = 'success', fetched = ?, inserted = ?, duplicates = ?, failed = ?, unmatched = ?, message = ?
       WHERE id = ?`,
      finishedAt,
      fetched,
      inserted,
      duplicates,
      failed,
      unmatched,
      message.slice(0, 1000),
      logId,
    );
    audit({ user, ip } as any, {
      module: 'devices',
      action: 'sync',
      recordType: 'device',
      recordId: deviceId,
      after: { fetched, inserted, duplicates, unmatched, failed, trigger },
      remarks: message.slice(0, 500),
    });
    broadcast('device.sync', { deviceId, status: 'success', inserted, duplicates });
    broadcast('dashboard.refresh', { reason: 'device-sync' });

    return {
      ...base,
      status: 'success',
      fetched,
      inserted,
      duplicates,
      unmatched,
      failed,
      message,
      logId,
      startedAt,
      finishedAt,
    };
  } catch (err: any) {
    const finishedAt = new Date().toISOString();
    const msg = err?.message || String(err);
    // Checkpoint (last_sync_at) intentionally NOT advanced on failure.
    run(
      `UPDATE devices SET connection_status = 'failed', last_status_at = ?, last_error = ?, updated_at = datetime('now') WHERE id = ?`,
      finishedAt,
      msg.slice(0, 1000),
      deviceId,
    );
    run(
      `UPDATE device_sync_logs SET finished_at = ?, status = 'failed', message = ? WHERE id = ?`,
      finishedAt,
      msg.slice(0, 1000),
      logId,
    );
    audit({ user, ip } as any, {
      module: 'devices',
      action: 'sync_failed',
      recordType: 'device',
      recordId: deviceId,
      remarks: msg.slice(0, 500),
    });
    broadcast('device.sync', { deviceId, status: 'failed', message: msg });
    return { ...base, status: 'failed', message: msg, logId, startedAt, finishedAt };
  } finally {
    running.delete(deviceId);
  }
}

export function isSyncing(deviceId: number): boolean {
  return running.has(deviceId);
}

/**
 * Download new punches from enabled pull terminals right after a successful
 * sign-in. PUSH terminals are skipped (they deliver their own punches), and a
 * terminal is skipped when any earlier attempt - successful or failed, manual
 * or automatic - is newer than SIGNIN_SYNC_MIN_SECONDS.
 *
 * Only records that are not already stored are inserted. This runs detached
 * from the login response, one pull at a time, and never throws, so a slow or
 * unreachable terminal cannot delay or fail a sign-in.
 */
export async function syncDevicesOnSignIn(): Promise<{ devices: number; inserted: number; results: SyncResult[] }> {
  const results: SyncResult[] = [];
  if (signInSyncRunning) return { devices: 0, inserted: 0, results };
  signInSyncRunning = true;
  try {
    const cutoff = new Date(Date.now() - SIGNIN_SYNC_MIN_SECONDS * 1000).toISOString();
    const devices = all<DeviceRow>(
      `SELECT id, name FROM devices
        WHERE is_enabled = 1 AND protocol <> 'push'
          AND (last_status_at IS NULL OR last_status_at <= ?)
        ORDER BY id`,
      cutoff,
    );
    for (const device of devices) {
      if (running.has(device.id)) continue;
      try {
        results.push(await syncDevice(device.id, 'login'));
      } catch (err: any) {
        console.error(`[signin-sync] ${device.name} failed: ${err?.message ?? err}`);
      }
    }
  } finally {
    signInSyncRunning = false;
  }
  return { devices: results.length, inserted: results.reduce((sum, r) => sum + r.inserted, 0), results };
}

export async function syncDueDevices(): Promise<SyncResult[]> {
  // "Off" stops the automatic pull. A manual Sync now always works.
  const interval = Number(settingsMap().device_sync_interval_minutes ?? 15);
  if (!Number.isFinite(interval) || interval <= 0) return [];
  const now = new Date().toISOString();
  const due = all<DeviceRow>(
    `SELECT * FROM devices WHERE is_enabled = 1 AND protocol <> 'push'
       AND (next_sync_at IS NULL OR next_sync_at <= ?)`,
    now,
  );
  const out: SyncResult[] = [];
  for (const d of due) out.push(await syncDevice(d.id, 'auto'));
  return out;
}

type SiteDetailFields = Pick<DeviceRow, 'protocol' | 'model' | 'firmware_version' | 'push_version' | 'protocol_confirmed'>;

/**
 * The on-site details a real terminal must have: the exact model and firmware
 * decide which SDK/protocol to use, a PUSH terminal also reports its ADMS
 * version, and the confirmation records that someone read these from the
 * device menu itself.
 */
export function missingSiteDetails(device: SiteDetailFields): string[] {
  const missing: string[] = [];
  if (!device.model?.trim()) missing.push('exact model');
  if (!device.firmware_version?.trim()) missing.push('firmware version');
  if (device.protocol === 'push' && !device.push_version?.trim()) missing.push('ADMS/PUSH version');
  if (!device.protocol_confirmed) missing.push('on-site protocol confirmation');
  return missing;
}

/**
 * Server-side gate for enabling a terminal. Returns the error message to show,
 * or null when the terminal may be enabled. Simulators need no site details.
 */
export function enableBlockedReason(device: SiteDetailFields): string | null {
  if (device.protocol === 'simulator') return null;
  const missing = missingSiteDetails(device);
  if (!missing.length) return null;
  return `A real terminal cannot be enabled until its site details are complete. Missing: ${missing.join(', ')}. ` +
    'Read them from the device (Menu → Info, Menu → Comm) and fill them in under Site details.';
}

export function integrationReadiness(device: DeviceRow): {
  applicable: boolean;
  ready: boolean;
  missing: string[];
} {
  if (device.protocol === 'simulator') return { applicable: false, ready: false, missing: [] };
  const missing = missingSiteDetails(device);
  return { applicable: true, ready: missing.length === 0, missing };
}

export function deviceStatusView(device: DeviceRow) {
  let connection = device.connection_status;
  let detail = device.last_error;
  if (device.protocol === 'push') {
    const hb = lastHeartbeat(device.serial_number);
    if (!hb) {
      connection = 'unknown';
      detail = 'No heartbeat received yet';
    } else {
      const ageMin = (Date.now() - new Date(hb.last_seen_at).getTime()) / 60000;
      connection = ageMin <= 15 ? 'connected' : 'failed';
      detail = `Last heartbeat ${ageMin < 60 ? `${Math.round(ageMin)} min ago` : formatLocalDateTime(new Date(hb.last_seen_at))}`;
    }
  }
  if (!device.is_enabled) connection = 'disabled';
  const lastSync = get<{ inserted: number; duplicates: number; fetched: number; failed: number; started_at: string; status: string }>(
    'SELECT inserted, duplicates, fetched, failed, started_at, status FROM device_sync_logs WHERE device_id = ? AND status <> ? ORDER BY id DESC LIMIT 1',
    device.id,
    'running',
  );
  return {
    ...device,
    computedStatus: connection,
    statusDetail: detail,
    lastRun: lastSync,
    testMode: device.protocol === 'simulator',
    integration: integrationReadiness(device),
  };
}
