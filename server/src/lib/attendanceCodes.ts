import fs from 'node:fs';
import path from 'node:path';

/**
 * One source of truth for attendance code display. Stored codes are never
 * rewritten; every screen, report and export shows the official code through
 * this mapping. Change shared/attendanceCodes.json only.
 */
interface CodeRow {
  code: string;
  name: string;
  color: string;
}

function findAttendanceCodesFile(): string {
  const candidates = [
    path.join(process.cwd(), 'shared', 'attendanceCodes.json'),
    path.resolve(__dirname, '..', '..', 'shared', 'attendanceCodes.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* ignore */
    }
  }
  throw new Error(`attendanceCodes.json not found. Tried: ${candidates.join(', ')}`);
}

const data = JSON.parse(fs.readFileSync(findAttendanceCodesFile(), 'utf8')) as {
  official: CodeRow[];
  aliases: Record<string, string>;
};

export const OFFICIAL_CODES: CodeRow[] = data.official;
const BY_CODE = new Map(OFFICIAL_CODES.map((c) => [c.code, c]));

/** Official display code for any stored value. Unknown values show as Absent. */
export function displayCode(value: unknown): string {
  const key = String(value ?? '').trim().toUpperCase();
  const mapped = data.aliases[key];
  return mapped && BY_CODE.has(mapped) ? mapped : 'A';
}

export function codeInfo(value: unknown): CodeRow {
  return BY_CODE.get(displayCode(value)) ?? OFFICIAL_CODES[1];
}

export interface LegendCode {
  code: string;
  name: string;
  color: string;
}

/**
 * One legend for every screen. Active codes that show the same name and colour
 * (for example H and HD "Half Day") collapse to a single entry, so the legend
 * never lists the same day label twice.
 */
export function uniqueCodeLegend<T extends LegendCode>(codes: T[]): T[] {
  const seen = new Set<string>();
  return codes.filter((c) => {
    const key = `${c.name}|${c.color}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function legendText(): string {
  return OFFICIAL_CODES.map((c) => `${c.code} ${c.name}`).join(' | ');
}

export function officialCodeList(): string[] {
  return OFFICIAL_CODES.map((c) => c.code);
}
