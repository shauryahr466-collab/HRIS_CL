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

const BS_CALENDAR: Record<number, { start: string; months: number[] }> = {
  2070: { start: '2013-04-14', months: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30] },
  2071: { start: '2014-04-14', months: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30] },
  2072: { start: '2015-04-14', months: [31, 32, 31, 32, 31, 30, 30, 29, 30, 29, 30, 30] },
  2073: { start: '2016-04-13', months: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31] },
  2074: { start: '2017-04-14', months: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30] },
  2075: { start: '2018-04-14', months: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30] },
  2076: { start: '2019-04-14', months: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30] },
  2077: { start: '2020-04-13', months: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31] },
  2078: { start: '2021-04-14', months: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30] },
  2079: { start: '2022-04-14', months: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30] },
  2080: { start: '2023-04-14', months: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30] },
  2081: { start: '2024-04-13', months: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31] },
  2082: { start: '2025-04-14', months: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30] },
  2083: { start: '2026-04-14', months: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30] },
  2084: { start: '2027-04-14', months: [31, 31, 32, 31, 31, 30, 30, 30, 29, 30, 30, 30] },
  2085: { start: '2028-04-13', months: [31, 32, 31, 32, 30, 31, 30, 30, 29, 30, 30, 30] },
  2086: { start: '2029-04-14', months: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 30, 30] },
  2087: { start: '2030-04-14', months: [31, 31, 32, 31, 31, 31, 30, 30, 29, 30, 30, 30] },
  2088: { start: '2031-04-15', months: [30, 31, 32, 32, 30, 31, 30, 30, 29, 30, 30, 30] },
  2089: { start: '2032-04-14', months: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 30, 30] },
  2090: { start: '2033-04-14', months: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 30, 30] },
};

const BS_MONTHS = [
  'Baisakh',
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

const BS_MONTHS_NP = ['बैशाख', 'जेठ', 'असार', 'साउन', 'भदौ', 'असोज', 'कार्तिक', 'मंसिर', 'पुष', 'माघ', 'फाल्गुन', 'चैत'];
const NE_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

export function toNepaliDigits(value: string | number): string {
  return String(value).replace(/\d/g, (d) => NE_DIGITS[Number(d)]);
}

function bsYearStartAD(bsYear: number): string {
  return BS_CALENDAR[bsYear]?.start ?? '';
}

function bsCumulativeDays(bsYear: number, bsMonth: number): number {
  const months = BS_CALENDAR[bsYear]?.months;
  if (!months) return 0;
  let total = 0;
  for (let i = 0; i < bsMonth - 1; i++) total += months[i] ?? 0;
  return total;
}

export function adToBs(dateISO: string): string {
  const day = String(dateISO ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const [y, m, d] = day.split('-').map(Number);
  const ad = new Date(y, m - 1, d);
  if (Number.isNaN(ad.getTime())) return '';
  for (const bsYear of Object.keys(BS_CALENDAR).map(Number).sort((a, b) => a - b)) {
    const start = bsYearStartAD(bsYear);
    const [sy, sm, sd] = start.split('-').map(Number);
    const startDate = new Date(sy, sm - 1, sd);
    const nextYear = bsYear + 1;
    const endDate = BS_CALENDAR[nextYear]
      ? (() => { const [ey, em, ed] = BS_CALENDAR[nextYear].start.split('-').map(Number); return new Date(ey, em - 1, ed); })()
      : new Date(sy + 1, sm - 1, sd);
    if (ad >= startDate && ad < endDate) {
      const diff = Math.round((ad.getTime() - startDate.getTime()) / 86400000);
      const months = BS_CALENDAR[bsYear].months;
      let remaining = diff;
      let monthIndex = 0;
      while (monthIndex < 11 && remaining >= (months[monthIndex] ?? 0)) {
        remaining -= months[monthIndex] ?? 0;
        monthIndex++;
      }
      const bsDay = remaining + 1;
      if (bsDay < 1 || bsDay > (months[monthIndex] ?? 0)) return '';
      return `${bsYear}-${String(monthIndex + 1).padStart(2, '0')}-${String(bsDay).padStart(2, '0')}`;
    }
  }
  return '';
}

export function bsToAd(bs: string): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(bs ?? '').trim());
  if (!m) return '';
  const bsYear = Number(m[1]);
  const bsMonth = Number(m[2]);
  const bsDay = Number(m[3]);
  const yearData = BS_CALENDAR[bsYear];
  if (!yearData) return '';
  if (bsMonth < 1 || bsMonth > 12) return '';
  if (bsDay < 1 || bsDay > yearData.months[bsMonth - 1]) return '';
  const offset = bsCumulativeDays(bsYear, bsMonth) + (bsDay - 1);
  const [sy, sm, sd] = yearData.start.split('-').map(Number);
  const ad = new Date(sy, sm - 1, sd + offset);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return `${ad.getFullYear()}-${pad2(ad.getMonth() + 1)}-${pad2(ad.getDate())}`;
}

const BS_MONTHS_EXPORT = BS_MONTHS;

export function bsMonthLabel(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return '';
  const [y, m] = bs.split('-');
  return `${BS_MONTHS[Number(m) - 1]} ${y}`;
}

export function formatBsDate(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return dateISO;
  const [y, m, d] = bs.split('-');
  return `${y} ${BS_MONTHS[Number(m) - 1]} ${Number(d)}`;
}

/** BS date with Devanagari month and digits, e.g. "२०८३ मंसिर ११". */
export function formatBsDateNepali(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return '';
  const [y, m, d] = bs.split('-');
  return `${toNepaliDigits(y)} ${BS_MONTHS_NP[Number(m) - 1]} ${toNepaliDigits(Number(d))}`;
}

/** English BS date from a BS string such as "2083-08-11". */
export function formatBsString(bs: string): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(bs.trim());
  if (!m) return bs;
  return `${m[1]} ${BS_MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
}

/** AD date with the Bikram Sambat equivalent, for on-screen and exported dates. */
export function formatDualDate(dateISO: string): string {
  if (!dateISO) return '';
  const day = String(dateISO).slice(0, 10);
  if (!isDateString(day)) return dateISO;
  return `${formatBsDate(day)} (${day})`;
}

/** Timestamp with time plus the BS date, e.g. "2026-11-27 07:23 (Mangsir 11, 2083)" -> now "2083 Mangsir 11 (2026-11-27) 07:23"? */
export function formatDualDateTime(value: string | null | undefined): string {
  if (!value) return '';
  let day = String(value).slice(0, 10);
  let time = String(value).replace('T', ' ').slice(11, 16);
  if (/([zZ]|[+-]\d{2}:?\d{2})$/.test(String(value))) {
    const d = new Date(String(value));
    if (!Number.isNaN(d.getTime())) {
      day = todayISO(d);
      time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
  }
  if (!isDateString(day)) return String(value);
  return time ? `${formatBsDate(day)} (${day}) ${time}` : formatDualDate(day);
}

/** "Mangsir 2083" / "२०८३ मंसिर" label for a BS year and 1-based month. */
export function bsYearMonthLabel(bsYear: number, bsMonth: number, script: 'en' | 'ne' = 'en'): string {
  const idx = Math.min(11, Math.max(0, Math.trunc(bsMonth) - 1));
  return script === 'ne' ? `${toNepaliDigits(bsYear)} ${BS_MONTHS_NP[idx]}` : `${BS_MONTHS[idx]} ${bsYear}`;
}

/** Dimensions of a Bikram Sambat month expressed as AD dates. */
export function bsMonthRange(bsYear: number, bsMonth: number): { from: string; to: string; days: number } {
  const y = Math.trunc(bsYear);
  const m = Math.trunc(bsMonth);
  if (m < 1 || m > 12) throw new Error(`Invalid BS month: ${bsMonth}`);
  const yearData = BS_CALENDAR[y];
  if (!yearData) {
    // Fallback for years outside the table.
    return monthRange(y, m);
  }
  const from = bsToAd(`${y}-${String(m).padStart(2, '0')}-01`);
  const lastDay = yearData.months[m - 1];
  const to = bsToAd(`${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`);
  return { from, to, days: lastDay };
}

/** Current BS year and 1-based month for defaults. */
export function currentBsYearMonth(d: Date = new Date()): { year: number; month: number } {
  const iso = todayISO(d);
  const bs = adToBs(iso);
  if (!bs) return { year: d.getFullYear() + 56, month: d.getMonth() + 1 };
  const [y, m] = bs.split('-').map(Number);
  return { year: y, month: m };
}

/**
 * Nepal Time is UTC+05:45 with no daylight saving. SQLite `datetime('now')` and
 * ISO fields store UTC, so presentation and export convert to this offset.
 * Override with TIMEZONE_OFFSET_MINUTES for a deployment outside Nepal.
 */
const BUSINESS_OFFSET_MINUTES = Number(process.env.TIMEZONE_OFFSET_MINUTES ?? 345);

function businessParts(value?: string | null): { day: string; time: string } | null {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { day: raw, time: '' };
  let date: Date | null = null;
  if (/([zZ]|[+-]\d{2}:?\d{2})$/.test(raw)) {
    date = new Date(raw);
  } else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(raw)) {
    const normalized = raw.replace(' ', 'T');
    date = new Date(/T\d{2}:\d{2}$/.test(normalized) ? `${normalized}:00Z` : `${normalized}Z`);
  }
  if (!date || Number.isNaN(date.getTime())) return null;
  const shifted = new Date(date.getTime() + BUSINESS_OFFSET_MINUTES * 60_000);
  return {
    day: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
    time: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`,
  };
}

/** UTC-stored timestamp in Nepal time, e.g. "2026-11-27 13:08". */
export function formatNepalDateTime(value?: string | null): string {
  const parts = businessParts(value);
  if (!parts) return value ? String(value) : '';
  return parts.time ? `${parts.day} ${parts.time}` : parts.day;
}

/** Nepal calendar date of a UTC timestamp (for BS conversion). */
export function nepalDateISO(value?: string | null): string {
  return businessParts(value)?.day ?? String(value ?? '').slice(0, 10);
}

/** Today's date in Nepal, independent of the server's timezone. */
export function todayNepalISO(): string {
  return nepalDateISO(new Date().toISOString());
}

export function periodLabel(from: string, to: string): string {
  if (!from || !to || from === to) return formatDualDate(from || to);
  return `${from} – ${to} (${formatBsDate(from)} – ${formatBsDate(to)})`;
}

export function hoursLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.abs(Math.round(minutes % 60));
  return `${h}:${pad(m)}`;
}

/**
 * Minutes from an hours entry in h:mm form, e.g. "2:30" is 150. Returns null
 * when the text is not h:mm, so callers can report the field that was wrong.
 */
export function hmToMinutes(value: string): number | null {
  const m = /^(\d{1,3}):([0-5]\d)$/.exec(String(value ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
