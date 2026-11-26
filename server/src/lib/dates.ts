import NepaliDate from 'nepali-date-converter';

const pad = (n: number) => String(n).padStart(2, '0');

/** Local calendar date (YYYY-MM-DD) - the business date, not UTC. */
export function todayISO(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function nowISO(): string {
  return new Date().toISOString();
}

export function parseISODate(s: string): { y: number; m: number; d: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) throw new Error(`Invalid date: ${s}`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

export function isDateString(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const { y, m, d } = parseISODate(s);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function addDays(dateISO: string, days: number): string {
  const { y, m, d } = parseISODate(dateISO);
  return todayISO(new Date(y, m - 1, d + days));
}

export function diffDays(fromISO: string, toISO: string): number {
  const a = parseISODate(fromISO);
  const b = parseISODate(toISO);
  return Math.round((+new Date(b.y, b.m - 1, b.d) - +new Date(a.y, a.m - 1, a.d)) / 86400000);
}

export function eachDate(fromISO: string, toISO: string): string[] {
  const out: string[] = [];
  for (let cur = fromISO; cur <= toISO; cur = addDays(cur, 1)) out.push(cur);
  return out;
}

export function monthRange(year: number, month: number): { from: string; to: string; days: number } {
  const from = `${year}-${pad(month)}-01`;
  const days = new Date(year, month, 0).getDate();
  return { from, to: `${year}-${pad(month)}-${pad(days)}`, days };
}

/** Weekday index: 0 = Sunday ... 6 = Saturday */
export function weekday(dateISO: string): number {
  const { y, m, d } = parseISODate(dateISO);
  return new Date(y, m - 1, d).getDay();
}

export function formatTime(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function minutesFromTime(t: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Combine business date + 'HH:MM' wall clock into a real Date. */
export function combineDateTime(dateISO: string, hhmm: string, addDaysOffset = 0): Date {
  const { y, m, d } = parseISODate(dateISO);
  const [hh, mm, ss] = hhmm.split(':').map(Number);
  return new Date(y, m - 1, d + addDaysOffset, hh || 0, mm || 0, ss || 0);
}

export function parseLocalDateTime(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (!m) return new Date(s);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
}

export function adToBs(dateISO: string): string {
  try {
    const nd = new NepaliDate(new Date(`${dateISO}T00:00:00`));
    return nd.format('YYYY-MM-DD');
  } catch {
    return '';
  }
}

export function bsToAd(bs: string): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(bs.trim());
  if (!m) return '';
  try {
    const nd = new NepaliDate(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return todayISO(nd.toJsDate());
  } catch {
    return '';
  }
}

const BS_MONTHS = [
  'Baishakh',
  'Jestha',
  'Ashadh',
  'Shrawan',
  'Bhadra',
  'Ashwin',
  'Kartik',
  'Mangsir',
  'Poush',
  'Magh',
  'Falgun',
  'Chaitra',
];

export function bsMonthLabel(dateISO: string): string {
  try {
    const nd = new NepaliDate(new Date(`${dateISO}T00:00:00`));
    return `${BS_MONTHS[nd.getMonth()]} ${nd.getYear()}`;
  } catch {
    return '';
  }
}

export function formatBsDate(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return dateISO;
  const [y, m, d] = bs.split('-');
  return `${BS_MONTHS[Number(m) - 1]} ${Number(d)}, ${y}`;
}

export function hoursLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.abs(Math.round(minutes % 60));
  return `${h}:${pad(m)}`;
}
