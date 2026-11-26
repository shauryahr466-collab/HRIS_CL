import { get } from '../db';
import type { AdapterResult, DeviceAdapter } from './types';
import { formatLocalDateTime } from '../services/punches';

/**
 * ZKTeco ADMS / PUSH devices: the terminal connects to us.
 * Endpoints: /iclock/cdata, /iclock/getrequest, /iclock/devicecmd, /iclock/ping
 * A push device is only "connected" while it is actively checking in.
 */
const HEARTBEAT_FRESH_MINUTES = 15;

export function lastHeartbeat(serial: string) {
  return get<{ last_seen_at: string; ip: string | null; firmware: string | null }>(
    'SELECT last_seen_at, ip, firmware FROM adms_heartbeats WHERE device_serial = ?',
    serial,
  );
}

export const pushAdapter: DeviceAdapter = {
  kind: 'push',

  async testConnection(device) {
    const hb = lastHeartbeat(device.serial_number);
    if (!hb) {
      return { ok: false, error: 'No heartbeat received yet. Configure the device server (cloud server) settings to point at this server.' };
    }
    const ageMin = (Date.now() - new Date(hb.last_seen_at).getTime()) / 60000;
    if (ageMin > HEARTBEAT_FRESH_MINUTES) {
      return {
        ok: false,
        error: `No device contact for ${Math.round(ageMin)} minutes (last heartbeat ${formatLocalDateTime(new Date(hb.last_seen_at))}).`,
      };
    }
    return { ok: true, info: { lastHeartbeat: hb.last_seen_at, ip: hb.ip, mode: 'ADMS push' } };
  },

  async fetchPunches(): Promise<AdapterResult> {
    // Records are delivered by the device; there is nothing to pull.
    return { supported: true, data: [], message: 'PUSH device: attendance is received automatically from the terminal.' };
  },
};
