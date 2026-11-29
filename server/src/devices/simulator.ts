import { all, get } from '../db';
import type { AdapterResult, DeviceAdapter, DeviceRow, FetchOptions, PunchEvent } from './types';
import { addDays, todayISO } from '../lib/dates';

/**
 * TEST MODE ONLY. Generates deterministic punches for demo/testing of the whole
 * pipeline. A simulator device is always displayed as "Simulator (test mode)" and
 * must never be used to claim real ZKTeco connectivity.
 */
function seededRandom(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

export const simulatorAdapter: DeviceAdapter = {
  kind: 'simulator',

  async testConnection() {
    return { ok: true, info: { mode: 'simulator', warning: 'TEST MODE - no real device is contacted' } };
  },

  async fetchPunches(device: DeviceRow, options: FetchOptions): Promise<AdapterResult> {
    const employees = all<{
      id: number;
      biometric_id: string;
      shift_id: number | null;
      department_id: number | null;
    }>(
      `SELECT id, biometric_id, shift_id, department_id FROM employees
        WHERE status = 'active' AND biometric_id IS NOT NULL AND biometric_id <> ''`,
    );
    const shifts = new Map<number, any>();
    for (const s of all<any>('SELECT * FROM shifts')) shifts.set(s.id, s);
    const fallbackShift = all<any>('SELECT * FROM shifts WHERE is_active = 1 ORDER BY id LIMIT 1')[0];
    const roster = new Map<string, number>();
    for (const r of all<{ employee_id: number; date: string; shift_id: number | null }>(
      'SELECT employee_id, date, shift_id FROM roster WHERE shift_id IS NOT NULL',
    )) roster.set(`${r.employee_id}|${r.date}`, Number(r.shift_id));

    const sinceDate = (options.since ?? addDays(todayISO(), -30)).slice(0, 10);
    const untilDate = (options.until ?? todayISO()).slice(0, 10);
    const data: PunchEvent[] = [];
    const now = new Date();

    for (const emp of employees) {
      for (let date = sinceDate; date <= untilDate; date = addDays(date, 1)) {
        // Seed per employee and day: an overlapping re-read of the same day must
        // reproduce exactly the same punches so duplicate detection can skip them.
        const rand = seededRandom(emp.id * 7919 + Number(date.replace(/-/g, '')) * 31 + 13);
        const shift = (roster.get(`${emp.id}|${date}`) && shifts.get(roster.get(`${emp.id}|${date}`)!)) || (emp.shift_id && shifts.get(emp.shift_id)) || fallbackShift;
        if (!shift) continue;
        const wd = new Date(`${date}T00:00:00`).getDay();
        const offs = String(shift.weekly_offs || '').split(',').map((x) => Number(x));
        if (offs.includes(wd)) continue;
        const roll = rand();
        if (roll < 0.06) continue; // absent
        const [sh, sm] = String(shift.start_time).split(':').map(Number);
        const [eh, em] = String(shift.end_time).split(':').map(Number);
        const start = new Date(`${date}T00:00:00`);
        start.setHours(sh, sm, 0, 0);
        if (shift.is_overnight && eh < sh) start.setDate(start.getDate());
        const end = new Date(start);
        end.setHours(eh, em, 0, 0);
        if (shift.is_overnight && end <= start) end.setDate(end.getDate() + 1);

        const inOffset = Math.floor(rand() * 40) - 20;
        const lateExtra = rand() < 0.14 ? 20 + Math.floor(rand() * 40) : 0;
        const inTime = new Date(start.getTime() + (inOffset + lateExtra) * 60000);
        const outOffset = Math.floor(rand() * 50) - 15;
        const otExtra = rand() < 0.22 ? 30 + Math.floor(rand() * 120) : 0;
        const outTime = new Date(end.getTime() + (outOffset + otExtra) * 60000);

        if (inTime > now) continue;
        const onlyOne = rand() < 0.045;
        if (!(onlyOne && rand() < 0.5)) {
          data.push({
            deviceUserId: String(emp.biometric_id),
            punchTime: `${date} ${pad(inTime.getHours())}:${pad(inTime.getMinutes())}:${pad(inTime.getSeconds())}`,
            punchType: 'Check In',
            verifyType: 'Fingerprint',
            statusCode: '0',
            raw: { simulator: true },
          });
        }
        if (!onlyOne && outTime < now) {
          data.push({
            deviceUserId: String(emp.biometric_id),
            punchTime: `${formatDate(outTime)} ${pad(outTime.getHours())}:${pad(outTime.getMinutes())}:${pad(outTime.getSeconds())}`,
            punchType: 'Check Out',
            verifyType: 'Fingerprint',
            statusCode: '1',
            raw: { simulator: true },
          });
        }
      }
    }
    return { supported: true, data, message: `Test-mode simulator produced ${data.length} punch(es)` };
  },
};

function formatDate(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function simulatorPunchFor(employeeId: number, date: string): PunchEvent[] {
  const emp = get<{ biometric_id: string }>('SELECT biometric_id FROM employees WHERE id = ?', employeeId);
  if (!emp?.biometric_id) return [];
  return [
    {
      deviceUserId: emp.biometric_id,
      punchTime: `${date} 08:02:00`,
      punchType: 'Check In',
      verifyType: 'Fingerprint',
      statusCode: '0',
      raw: { simulator: true },
    },
    {
      deviceUserId: emp.biometric_id,
      punchTime: `${date} 17:05:00`,
      punchType: 'Check Out',
      verifyType: 'Fingerprint',
      statusCode: '1',
      raw: { simulator: true },
    },
  ];
}
