const pad = (n: number) => String(n).padStart(2, '0');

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

export const MONTHS = ['Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
export const MONTHS_NP = ['बैशाख', 'जेठ', 'असार', 'साउन', 'भदौ', 'असोज', 'कार्तिक', 'मंसिर', 'पुष', 'माघ', 'फाल्गुन', 'चैत'];
export const BS_MONTHS = MONTHS;
export const BS_MONTHS_NP = MONTHS_NP;
const NE_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

export function toNepaliDigits(value: string | number): string {
  return String(value).replace(/\d/g, (d) => NE_DIGITS[Number(d)]);
}

export const BUSINESS_OFFSET_MINUTES = 345;

function localISO(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function shiftedParts(value?: string | null): { day: string; time: string } | null {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { day: raw, time: '' };
  let date: Date | null = null;
  if (/([zZ]|[+-]\d{2}:?\d{2})$/.test(raw)) date = new Date(raw);
  else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(raw)) {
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

export function businessDateTime(value?: string | null): string {
  const parts = shiftedParts(value);
  if (!parts) return value ? String(value) : '';
  return parts.time ? `${parts.day} ${parts.time}` : parts.day;
}

export function businessDate(value?: string | null): string {
  const parts = shiftedParts(value);
  return parts?.day ?? String(value ?? '').slice(0, 10);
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
  return `${ad.getFullYear()}-${pad(ad.getMonth() + 1)}-${pad(ad.getDate())}`;
}

export function bsDateLabel(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return '';
  const [y, m, d] = bs.split('-');
  return `${y} ${MONTHS[Number(m) - 1]} ${Number(d)}`;
}

export function bsDateLabelNepali(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return '';
  const [y, m, d] = bs.split('-');
  return `${toNepaliDigits(y)} ${MONTHS_NP[Number(m) - 1]} ${toNepaliDigits(Number(d))}`;
}

export function bsDateShort(dateISO: string): string {
  return adToBs(dateISO);
}

export function bsMonthLabel(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return '';
  return `${MONTHS[Number(bs.slice(5, 7)) - 1]} ${bs.slice(0, 4)}`;
}

export function bsMonthName(monthIndex: number, script: 'en' | 'ne' = 'en'): string {
  const idx = Math.min(11, Math.max(0, monthIndex));
  return script === 'ne' ? MONTHS_NP[idx] : MONTHS[idx];
}

export function currentBsYearMonth(): { year: number; month: number } {
  const bs = adToBs(localISO(new Date()));
  if (!bs) return { year: new Date().getFullYear() + 56, month: new Date().getMonth() + 1 };
  const [y, m] = bs.split('-').map(Number);
  return { year: y, month: m };
}

export function dualDate(dateISO: string): string {
  if (!dateISO) return '—';
  const day = String(dateISO).slice(0, 10);
  const label = bsDateLabel(day);
  return label ? `${label} (${day})` : day;
}

export function dualDateTime(value?: string | null): string {
  if (!value) return '—';
  const parts = shiftedParts(value);
  if (!parts) return String(value);
  const label = bsDateLabel(parts.day);
  if (!label) return parts.time ? `${parts.day} ${parts.time}` : parts.day;
  return parts.time ? `${label} (${parts.day}) ${parts.time}` : `${label} (${parts.day})`;
}

export function bsMonthRange(bsYear: number, bsMonth: number): { from: string; to: string; days: number } {
  const y = Math.trunc(bsYear);
  const m = Math.trunc(bsMonth);
  if (m < 1 || m > 12) throw new Error(`Invalid BS month: ${bsMonth}`);
  const yearData = BS_CALENDAR[y];
  if (!yearData) return { from: '', to: '', days: 0 };
  const from = bsToAd(`${y}-${String(m).padStart(2, '0')}-01`);
  const lastDay = yearData.months[m - 1];
  const to = bsToAd(`${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`);
  return { from, to, days: lastDay };
}

export function bsYearMonthLabel(bsYear: number, bsMonth: number, script: 'en' | 'ne' = 'en'): string {
  const idx = Math.min(11, Math.max(0, Math.trunc(bsMonth) - 1));
  return script === 'ne' ? `${toNepaliDigits(bsYear)} ${MONTHS_NP[idx]}` : `${MONTHS[idx]} ${bsYear}`;
}

export { MONTHS as BS_MONTHS_EXPORT };
