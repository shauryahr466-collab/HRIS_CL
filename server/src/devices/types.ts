export interface DeviceRow {
  id: number;
  name: string;
  serial_number: string;
  ip: string | null;
  port: number;
  comm_key: string;
  location: string | null;
  model: string | null;
  firmware_version: string | null;
  push_version: string | null;
  protocol_confirmed: number;
  protocol: 'pull' | 'push' | 'simulator';
  branch_id: number | null;
  sync_interval_minutes: number;
  overlap_minutes: number;
  is_enabled: number;
  connection_status: string;
  last_status_at: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  total_downloaded: number;
  next_sync_at: string | null;
}

/** Normalised punch event produced by every adapter. */
export interface PunchEvent {
  deviceUserId: string;
  /** Local wall-clock timestamp, format YYYY-MM-DD HH:MM:SS */
  punchTime: string;
  punchType: string;
  verifyType: string;
  statusCode: string;
  raw?: Record<string, unknown>;
}

export interface FetchOptions {
  /** Only records at/after this local timestamp should be returned (adapters may return more). */
  since?: string;
  until?: string;
}

export interface AdapterResult {
  supported: boolean;
  message?: string;
  data: PunchEvent[];
}

export interface DeviceAdapter {
  readonly kind: 'pull' | 'push' | 'simulator';
  /** Actively verify that the device is reachable right now. Never assume connectivity. */
  testConnection(device: DeviceRow): Promise<{ ok: boolean; info?: Record<string, unknown>; error?: string }>;
  fetchPunches(device: DeviceRow, options: FetchOptions): Promise<AdapterResult>;
  fetchDeviceUsers?(device: DeviceRow): Promise<{ ok: boolean; users: Array<Record<string, unknown>>; error?: string }>;
}
