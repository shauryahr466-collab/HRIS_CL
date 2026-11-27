import NepaliDate from 'nepali-date-converter';

const MONTHS = ['Baishakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
const MONTHS_NP = ['बैशाख', 'जेठ', 'असार', 'साउन', 'भदौ', 'असोज', 'कार्तिक', 'मंसिर', 'पुष', 'माघ', 'फाल्गुन', 'चैत'];
const NE_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

const pad = (n: number) => String(n).padStart(2, '0');

function localISO(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function toNepaliDigits(value: string | number): string {
  return String(value).replace(/\d/g, (d) => NE_DIGITS[Number(d)]);
}

/**
 * Nepal Time is UTC+05:45 with no daylight saving. Database timestamps from
 * SQLite `datetime('now')` and ISO fields are UTC, so they are converted here
 * for display. Keep in sync with TIMEZONE_OFFSET_MINUTES on the server.
 */
export const BUSINESS_OFFSET_MINUTES = 345;

function shiftedParts(value?: string | null): { day: string; time: string } | null {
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

/** UTC-stored timestamp shown in Nepal time, e.g. "2026-11-27 13:08". */
export function businessDateTime(value?: string | null): string {
  const parts = shiftedParts(value);
  if (!parts) return value ? String(value) : '';
  return parts.time ? `${parts.day} ${parts.time}` : parts.day;
}

/** Nepal calendar date of a UTC timestamp (for BS conversion). */
export function businessDate(value?: string | null): string {
  const parts = shiftedParts(value);
  return parts?.day ?? String(value ?? '').slice(0, 10);
}

/** AD calendar date (YYYY-MM-DD, or the date part of a timestamp) to BS (YYYY-MM-DD). */
export function adToBs(dateISO: string): string {
  const day = String(dateISO ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  try {
    return new NepaliDate(new Date(`${day}T00:00:00`)).format('YYYY-MM-DD');
  } catch {
    return '';
  }
}

/** BS date (YYYY-M-D or YYYY-MM-DD) to an AD calendar date; empty when invalid. */
export function bsToAd(bs: string): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(bs ?? '').trim());
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 32) return '';
  try {
    const nd = new NepaliDate(y, mo - 1, d);
    const js = nd.toJsDate();
    const check = new NepaliDate(js);
    if (check.getYear() !== y || check.getMonth() !== mo - 1 || check.getDate() !== d) return '';
    return localISO(js);
  } catch {
    return '';
  }
}

/** English BS label, e.g. "Mangsir 11, 2083". */
export function bsDateLabel(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return '';
  const [y, m, d] = bs.split('-');
  return `${MONTHS[Number(m) - 1]} ${Number(d)}, ${y}`;
}

/** Nepali BS label, e.g. "२०८३ मंसिर ११". */
export function bsDateLabelNepali(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return '';
  const [y, m, d] = bs.split('-');
  return `${toNepaliDigits(y)} ${MONTHS_NP[Number(m) - 1]} ${toNepaliDigits(Number(d))}`;
}

export function bsDateShort(dateISO: string): string {
  return adToBs(dateISO);
}

/** "Mangsir 2083" for the BS month containing an AD date. */
export function bsMonthLabel(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return '';
  return `${MONTHS[Number(bs.slice(5, 7)) - 1]} ${bs.slice(0, 4)}`;
}

/** "Mangsir" (index 0-based) in English or Nepali. */
export function bsMonthName(monthIndex: number, script: 'en' | 'ne' = 'en'): string {
  const idx = Math.min(11, Math.max(0, monthIndex));
  return script === 'ne' ? MONTHS_NP[idx] : MONTHS[idx];
}

/** Current BS year and month (1-based) for pickers. */
export function currentBsYearMonth(): { year: number; month: number } {
  try {
    const nd = new NepaliDate(new Date());
    return { year: nd.getYear(), month: nd.getMonth() + 1 };
  } catch {
    return { year: new Date().getFullYear() + 56, month: new Date().getMonth() + 1 };
  }
}

/** AD date with the BS equivalent, e.g. "2026-11-27 (Mangsir 11, 2083)". */
export function dualDate(dateISO: string): string {
  if (!dateISO) return '—';
  const day = String(dateISO).slice(0, 10);
  const label = bsDateLabel(day);
  return label ? `${day} (${label})` : day;
}

/** Timestamp (ISO or "YYYY-MM-DD HH:MM:SS") with time and BS date. */
export function dualDateTime(value?: string | null): string {
  if (!value) return '—';
  const parts = shiftedParts(value);
  if (!parts) return String(value);
  const label = bsDateLabel(parts.day);
  if (!label) return parts.time ? `${parts.day} ${parts.time}` : parts.day;
  return parts.time ? `${parts.day} ${parts.time} (${label})` : `${parts.day} (${label})`;
}

export { MONTHS as BS_MONTHS, MONTHS_NP as BS_MONTHS_NP };
