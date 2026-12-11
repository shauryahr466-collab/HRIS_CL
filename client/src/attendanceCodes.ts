import data from '../../shared/attendanceCodes.json';

/**
 * One source of truth for attendance code display. Stored codes are never
 * rewritten; every screen shows the official code through this mapping.
 * Change shared/attendanceCodes.json only.
 */
export interface OfficialCode {
  code: string;
  name: string;
  color: string;
}

export const OFFICIAL_CODES: OfficialCode[] = data.official;
const BY_CODE = new Map(OFFICIAL_CODES.map((c) => [c.code, c]));

export function displayCode(value: unknown): string {
  const key = String(value ?? '').trim().toUpperCase();
  const mapped = (data.aliases as Record<string, string>)[key];
  return mapped && BY_CODE.has(mapped) ? mapped : 'A';
}

export function codeInfo(value: unknown): OfficialCode {
  return BY_CODE.get(displayCode(value)) ?? OFFICIAL_CODES[1];
}

export function displayLabel(value: unknown): string {
  return codeInfo(value).name;
}

export function codeColor(value: unknown): string {
  return codeInfo(value).color;
}
