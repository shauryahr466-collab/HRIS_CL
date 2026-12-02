import { get, run } from '../db';
import { formatLocalDateTime, insertPunches } from '../services/punches';
import { processAttendance } from '../services/attendance';
import { broadcast } from '../realtime';

/**
 * ZKTeco ADMS / PUSH protocol server side.
 * Devices call these endpoints; we acknowledge with plain text responses as required by ADMS firmware.
 */

function touchHeartbeat(serial: string, ip?: string, query?: Record<string, any>, table?: string) {
  const now = new Date().toISOString();
  run(
    `INSERT INTO adms_heartbeats (device_serial, last_seen_at, ip, firmware, push_version, last_table)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(device_serial) DO UPDATE SET last_seen_at = excluded.last_seen_at, ip = COALESCE(excluded.ip, ip),
       firmware = COALESCE(excluded.firmware, firmware), push_version = COALESCE(excluded.push_version, push_version),
       last_table = COALESCE(excluded.last_table, last_table)`,
    serial,
    now,
    ip ?? null,
    query?.pushver ?? query?.firmware ?? null,
    query?.pushver ?? null,
    table ?? null,
  );
  const device = get<{ id: number }>('SELECT id FROM devices WHERE serial_number = ?', serial);
  if (device) {
    // Capture the firmware/push version the terminal reports so the on-site
    // details are filled automatically where the firmware supplies them.
    run(
      `UPDATE devices
          SET connection_status = 'connected', last_status_at = ?, updated_at = datetime('now'),
              firmware_version = COALESCE(firmware_version, ?),
              push_version = COALESCE(push_version, ?)
        WHERE id = ?`,
      now,
      query?.firmware ? String(query.firmware) : null,
      query?.pushver ? String(query.pushver) : null,
      device.id,
    );
  }
  return device;
}

export function admsHandshake(serial: string, query: Record<string, any>, ip?: string): string {
  touchHeartbeat(serial, ip, query);
  const stamp = query?.Stamp ? String(query.Stamp) : '9999';
  return [
    `GET OPTION FROM: ${serial}`,
    `Stamp=${stamp}`,
    'OpStamp=9999',
    'ErrorDelay=30',
    'RequestDelay=10',
    'TransTimes=00:00;14:00',
    'TransInterval=1',
    'TransFlag=1111000000',
    'TimeZone=5.75',
    'Realtime=1',
    'Encrypt=0',
    'ServerVer=3.0.1',
    '',
  ].join('\n');
}

export interface AdmsPushResult {
  ok: boolean;
  received: number;
  inserted: number;
  duplicates: number;
  message: string;
}

const pendingDates = new Set<string>();
let processTimer: NodeJS.Timeout | null = null;

/** Debounced attendance recalculation after a push batch. */
function scheduleProcessing(dates: string[]) {
  for (const d of dates) pendingDates.add(d);
  if (processTimer) return;
  processTimer = setTimeout(() => {
    processTimer = null;
    const list = [...pendingDates].sort();
    pendingDates.clear();
    if (!list.length) return;
    try {
      processAttendance({ from: list[0], to: list[list.length - 1] });
      broadcast('dashboard.refresh', { reason: 'push-attendance' });
    } catch (err) {
      console.error('[adms] attendance processing failed', err);
    }
  }, 3000);
  processTimer.unref?.();
}

/**
 * Parse ADMS ATTLOG payload. Format: PIN \t YYYY-MM-DD HH:MM:SS \t State \t VerifyMode [\t WorkCode ...]
 */
export function admsAttlog(serial: string, body: string, ip?: string, table = 'ATTLOG'): AdmsPushResult {
  touchHeartbeat(serial, ip, undefined, table);
  let device = get<{ id: number }>('SELECT id FROM devices WHERE serial_number = ?', serial);
  if (!device) {
    // First contact from an unknown terminal: register it (disabled) so an administrator can verify it.
    const res = run(
      `INSERT OR IGNORE INTO devices (name, serial_number, location, model, protocol, is_enabled, connection_status)
       VALUES (?, ?, 'Auto-registered from PUSH - verify and rename', 'ZKTeco PUSH', 'push', 0, 'connected')`,
      `PUSH device ${serial}`,
      serial,
    );
    device = { id: res.lastInsertRowid };
  }
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const punches = [];
  for (const line of lines) {
    const cols = line.split(/\t+/);
    if (cols.length < 2) continue;
    const [pin, stamp, state, verify] = cols;
    punches.push({
      deviceUserId: pin.trim(),
      punchTime: stamp.trim(),
      punchType: state?.trim() ?? '',
      verifyType: verify?.trim() ?? '',
      statusCode: state?.trim() ?? '',
      raw: { line, table, serial },
    });
  }
  if (!device) {
    return {
      ok: false,
      received: punches.length,
      inserted: 0,
      duplicates: 0,
      message: `Device with serial ${serial} is not registered in the system`,
    };
  }
  const res = insertPunches(punches, { deviceId: device.id, scope: serial, source: 'push' });
  run(
    `UPDATE devices SET total_downloaded = total_downloaded + ?, last_sync_at = ?, connection_status = 'connected', last_status_at = ?, updated_at = datetime('now') WHERE id = ?`,
    res.fetched,
    new Date().toISOString(),
    new Date().toISOString(),
    device.id,
  );
  run(
    `INSERT INTO device_sync_logs (device_id, trigger_type, started_at, finished_at, status, fetched, inserted, duplicates, failed, unmatched, message)
     VALUES (?, 'push', datetime('now'), datetime('now'), 'success', ?, ?, ?, ?, ?, ?)`,
    device.id,
    res.fetched,
    res.inserted,
    res.duplicates,
    res.invalid,
    res.unmatched,
    `ADMS push batch (${table})`,
  );
  if (res.inserted > 0) {
    scheduleProcessing(res.dates);
    broadcast('device.sync', { deviceId: device.id, status: 'success', inserted: res.inserted, duplicates: res.duplicates });
  }
  return {
    ok: true,
    received: punches.length,
    inserted: res.inserted,
    duplicates: res.duplicates,
    message: `OK: ${punches.length}`,
  };
}

export function admsGetRequest(serial: string, ip?: string): string {
  touchHeartbeat(serial, ip, undefined, 'GETREQUEST');
  const queue = get<{ id: number; command: string }>(
    `SELECT id, command FROM device_push_queue WHERE device_serial = ? AND status = 'pending' ORDER BY id LIMIT 1`,
    serial,
  );
  if (queue) {
    run(`UPDATE device_push_queue SET status = 'sent', delivered_at = ? WHERE id = ?`, new Date().toISOString(), queue.id);
    return queue.command;
  }
  return 'OK';
}

export function admsAckCommand(serial: string, body: string): string {
  touchHeartbeat(serial, undefined, undefined, 'DEVICECMD');
  // Device reports command results in C:id:result
  const idMatch = /^C:(\d+)/.exec(body.trim());
  if (idMatch) {
    run(`UPDATE device_push_queue SET status = 'done', delivered_at = ? WHERE id = ?`, new Date().toISOString(), Number(idMatch[1]));
  }
  return 'OK';
}

export function queueDeviceCommand(serial: string, command: string) {
  run('INSERT INTO device_push_queue (device_serial, command) VALUES (?, ?)', serial, command);
}

export function heartbeatSummary(serial: string) {
  const hb = get<{ last_seen_at: string }>('SELECT last_seen_at FROM adms_heartbeats WHERE device_serial = ?', serial);
  return hb ? formatLocalDateTime(new Date(hb.last_seen_at)) : null;
}
