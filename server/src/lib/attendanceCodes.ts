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

const data = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'shared', 'attendanceCodes.json'), 'utf8')) as {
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

export function legendText(): string {
  return OFFICIAL_CODES.map((c) => `${c.code} ${c.name}`).join(' | ');
}

export function officialCodeList(): string[] {
  return OFFICIAL_CODES.map((c) => c.code);
}
