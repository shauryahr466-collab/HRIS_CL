import type { AdapterResult, DeviceAdapter, DeviceRow, FetchOptions, PunchEvent } from './types';
import { formatLocalDateTime } from '../services/punches';

/**
 * ZKTeco standalone devices (pull mode, port 4370) using the ZK socket protocol.
 * The protocol implementation comes from the community `node-zklib` package which is
 * loaded lazily so the rest of the system keeps working if the dependency is absent.
 */
function loadZkLib(): any {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('node-zklib');
  } catch {
    throw new Error(
      'ZKTeco pull adapter is unavailable: the "node-zklib" package is not installed. Run "npm install node-zklib" on the server.',
    );
  }
}

const VERIFY_TYPES: Record<string, string> = {
  '1': 'Password',
  '2': 'Fingerprint',
  '3': 'Card',
  '4': 'Face',
  '15': 'Face',
  '16': 'Palm',
};

const PUNCH_STATES: Record<string, string> = {
  '0': 'Check In',
  '1': 'Check Out',
  '2': 'Break Out',
  '3': 'Break In',
  '4': 'OT In',
  '5': 'OT Out',
};

async function withDevice<T>(device: DeviceRow, fn: (zk: any) => Promise<T>): Promise<T> {
  if (!device.ip) throw new Error('Device IP address is not configured');
  const ZKLib = loadZkLib();
  const timeout = 10000;
  const zk = new ZKLib(device.ip, Number(device.port) || 4370, timeout, 4000);
  try {
    await zk.createSocket();
    if (device.comm_key && device.comm_key !== '0') {
      // node-zklib sends comm key 0 by default; devices with a key must allow the server IP.
      // Documented in docs/ZKTECO_INTEGRATION.md.
    }
    return await fn(zk);
  } finally {
    try {
      await zk.disconnect();
    } catch {
      /* device may already be closed */
    }
  }
}

export const zkPullAdapter: DeviceAdapter = {
  kind: 'pull',

  async testConnection(device) {
    try {
      const info = await withDevice(device, async (zk) => {
        const info = await zk.getInfo();
        const serial = await zk.getSerialNumber().catch(() => '');
        return { ...(info?.data ?? info ?? {}), serialNumber: serial?.data ?? serial };
      });
      return { ok: true, info };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  },

  async fetchPunches(device, options: FetchOptions): Promise<AdapterResult> {
    const raw = await withDevice(device, async (zk) => {
      const res = await zk.getAttendances();
      return res?.data ?? res ?? [];
    });
    const list: any[] = Array.isArray(raw) ? raw : [];
    const sinceTime = options.since ? new Date(options.since.replace(' ', 'T')).getTime() : 0;
    const untilTime = options.until ? new Date(options.until.replace(' ', 'T')).getTime() : Number.MAX_SAFE_INTEGER;
    const data: PunchEvent[] = [];
    for (const rec of list) {
      const userId = rec.deviceUserId ?? rec.userId ?? rec.user ?? rec.userid;
      const when = rec.recordTime ?? rec.timestamp ?? rec.time;
      if (userId === undefined || when === undefined) continue;
      const dt = when instanceof Date ? when : new Date(when);
      if (isNaN(dt.getTime())) continue;
      if (dt.getTime() < sinceTime || dt.getTime() > untilTime) continue;
      const state = String(rec.state ?? rec.status ?? rec.type ?? '');
      const verify = String(rec.verifyType ?? rec.verify ?? '');
      data.push({
        deviceUserId: String(userId).trim(),
        punchTime: formatLocalDateTime(dt),
        punchType: PUNCH_STATES[state] ?? state,
        verifyType: VERIFY_TYPES[verify] ?? verify,
        statusCode: state,
        raw: { ...rec, recordTime: undefined },
      });
    }
    return { supported: true, data, message: `Downloaded ${data.length} record(s) from device` };
  },

  async fetchDeviceUsers(device) {
    try {
      const res = await withDevice(device, async (zk) => await zk.getUsers());
      const users = res?.data ?? res ?? [];
      return {
        ok: true,
        users: (Array.isArray(users) ? users : []).map((u: any) => ({
          userId: u.userId ?? u.userid ?? u.uid,
          uid: u.uid,
          name: u.name ?? '',
          role: u.role,
          cardNo: u.cardno ?? u.cardNo,
        })),
      };
    } catch (err: any) {
      return { ok: false, users: [], error: err?.message || String(err) };
    }
  },
};
