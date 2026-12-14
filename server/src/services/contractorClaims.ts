import { all, get, run, tx } from '../db';
import { badRequest, HttpError } from '../lib/http';
import { bsMonthRange, eachDate, isDateString, monthRange } from '../lib/dates';
import { audit } from '../lib/audit';
import type { AuthUser } from '../types';
import { parseWorkbook } from './importEngine';
import { assertMonthUnlocked } from './monthLock';

/**
 * Contractor claim upload.
 *
 * The contractor's own sheet is parsed and matched to employees by code. Every
 * row is validated before the transaction starts, so a bad file or a wrong
 * column changes nothing. The column mapping is saved per contractor, so the
 * next month of the same layout needs no mapping step.
 */

export interface ClaimField {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
}

export const CLAIM_FIELDS: ClaimField[] = [
  { key: 'empCode', label: 'Employee Code', required: true, aliases: ['emp code', 'employee code', 'code', 'emp id', 'employee id', 'worker code', 'labour code', 'labor code'] },
  { key: 'employeeName', label: 'Employee Name', aliases: ['name', 'employee name', 'worker name', 'labour name', 'labor name'] },
  { key: 'workDate', label: 'Work Date', required: true, aliases: ['date', 'work date', 'attendance date', 'duty date', 'day'] },
  { key: 'statusCode', label: 'Attendance Status', required: true, aliases: ['status', 'attendance', 'attendance status', 'code', 'att code', 'mark', 'present absent'] },
  { key: 'firstIn', label: 'IN Time', aliases: ['in', 'in time', 'first in', 'check in', 'time in'] },
  { key: 'lastOut', label: 'OUT Time', aliases: ['out', 'out time', 'last out', 'check out', 'time out'] },
  { key: 'otHours', label: 'OT Hours', aliases: ['ot', 'ot hours', 'overtime', 'overtime hours', 'ot hrs'] },
  { key: 'paidDays', label: 'Paid Days', aliases: ['paid days', 'pay days', 'days paid', 'wage days'] },
];

export type ClaimMapping = Record<string, number | null>;

interface ValidatedClaimRow {
  rowNumber: number;
  employeeId: number;
  empCodeRaw: string;
  employeeNameRaw: string | null;
  workDate: string;
  statusCode: string;
  firstIn: string | null;
  lastOut: string | null;
  otMinutes: number | null;
  paidDays: number | null;
  raw: any[];
}

interface ClaimIssue {
  row: number;
  field?: string;
  message: string;
}

const normalizeHeader = (value: unknown) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const normCode = (value: unknown) => {
  let s = String(value ?? '').trim().toUpperCase();
  if (/^\d+\.0$/.test(s)) s = s.slice(0, -2);
  return s;
};

const STATUS_ALIASES: Record<string, string> = {
  P: 'P',
  PRESENT: 'P',
  PWO: 'P',
  PPH: 'P',
  'P OT': 'P',
  A: 'A',
  ABSENT: 'A',
  H: 'H',
  HD: 'H',
  HALF: 'H',
  HALFDAY: 'H',
  WO: 'WO',
  WEEKOFF: 'WO',
  WEEKLYOFF: 'WO',
  OFF: 'WO',
  PH: 'PH',
  HOLIDAY: 'PH',
  PUBLICHOLIDAY: 'PH',
  PAIDHOLIDAY: 'PH',
  L: 'L',
  LEAVE: 'L',
  PL: 'L',
  PAIDLEAVE: 'L',
  FP: 'FP',
  FA: 'FP',
  FORCE: 'FP',
  FORCEPRESENT: 'FP',
  FORCEATTENDANCE: 'FP',
};

function normalizeClaimStatus(value: unknown): string | null {
  const key = String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return STATUS_ALIASES[key] ?? null;
}

function toISODate(value: unknown): string {
  if (value instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}`;
  }
  if (typeof value === 'number' && value > 20000 && value < 80000) {
    const d = new Date(Math.round((value - 25569) * 86400000));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  const text = String(value ?? '').trim();
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a > 12 ? `${m[3]}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}` : `${m[3]}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const d = new Date(text);
  if (!Number.isNaN(d.getTime())) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  return '';
}

function toHHMM(value: unknown): string | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  if (value instanceof Date) {
    return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    let fractions = value < 1 ? value : value % 1;
    if (fractions <= 0) fractions = Math.abs(value % 1);
    const total = Math.round(fractions * 1440);
    return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }
  const text = String(value).trim();
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i.exec(text);
  if (!m) return text || null;
  let hour = Number(m[1]);
  const ampm = (m[3] || '').toUpperCase();
  if (ampm === 'PM' && hour < 12) hour += 12;
  if (ampm === 'AM' && hour === 12) hour = 0;
  if (hour > 23 || Number(m[2]) > 59) return text;
  return `${String(hour).padStart(2, '0')}:${m[2]}`;
}

function toOtMinutes(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  if (value instanceof Date) return value.getHours() * 60 + value.getMinutes();
  const text = String(value).trim();
  const hm = /^(\d{1,3}):([0-5]\d)$/.exec(text);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return null;
  // A claim OT column is normally hours. A number above 24 is read as minutes.
  return Math.round(n > 24 ? n : n * 60);
}

function toPaidDays(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

function completeMapping(mapping: ClaimMapping, headerCount: number): boolean {
  return CLAIM_FIELDS.filter((f) => f.required).every((f) => {
    const idx = mapping[f.key];
    return Number.isInteger(idx) && Number(idx) >= 0 && Number(idx) < headerCount;
  });
}

export function suggestedClaimMapping(headers: string[]): ClaimMapping {
  const mapping: ClaimMapping = {};
  const used = new Set<number>();
  for (const field of CLAIM_FIELDS) {
    const aliases = [field.label, ...field.aliases].map(normalizeHeader);
    const exact = headers.findIndex((h, i) => !used.has(i) && aliases.includes(normalizeHeader(h)));
    const loose = exact >= 0 ? exact : headers.findIndex((h, i) => !used.has(i) && aliases.some((a) => normalizeHeader(h).includes(a)));
    mapping[field.key] = loose >= 0 ? loose : null;
    if (loose >= 0) used.add(loose);
  }
  return mapping;
}

async function readClaimWorkbook(buffer: Buffer, fileName: string, sheet?: string) {
  try {
    return await parseWorkbook(buffer, fileName, sheet);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw badRequest('Could not read this file. Open it in Excel, save it as .xlsx or .csv, and upload it again.');
  }
}

function savedMapping(contractorId: number): ClaimMapping | null {
  const row = get<{ mapping_json: string }>('SELECT mapping_json FROM contractor_claim_mappings WHERE contractor_id = ?', contractorId);
  if (!row) return null;
  try {
    return JSON.parse(row.mapping_json) as ClaimMapping;
  } catch {
    return null;
  }
}

function saveMapping(contractorId: number, mapping: ClaimMapping, userId: number) {
  run(
    `INSERT INTO contractor_claim_mappings (contractor_id, mapping_json, created_by, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(contractor_id) DO UPDATE SET mapping_json = excluded.mapping_json,
       updated_by = excluded.updated_by, updated_at = datetime('now')`,
    contractorId,
    JSON.stringify(mapping),
    userId,
    userId,
  );
}

function employeesFor(contractorId: number) {
  const rows = all<any>('SELECT id, emp_code, name FROM employees WHERE contractor_id = ?', contractorId);
  const map = new Map<string, { id: number; name: string }>();
  for (const row of rows) map.set(normCode(row.emp_code), { id: row.id, name: row.name });
  return map;
}

function validateRows(
  contractorId: number,
  from: string,
  to: string,
  headers: string[],
  rows: any[][],
  mapping: ClaimMapping,
): { valid: ValidatedClaimRow[]; issues: ClaimIssue[]; rejected: number } {
  // from/to already computed from the selected period.
  const employees = employeesFor(contractorId);
  const valid: ValidatedClaimRow[] = [];
  const issues: ClaimIssue[] = [];
  const seen = new Set<string>();

  rows.forEach((raw, index) => {
    const rowNumber = index + 2;
    if (!raw.some((v) => v !== null && v !== undefined && String(v).trim() !== '')) return;
    const cell = (key: string) => {
      const col = mapping[key];
      return col === null || col === undefined ? undefined : raw[Number(col)];
    };
    const codeText = String(cell('empCode') ?? '').trim();
    const nameText = String(cell('employeeName') ?? '').trim();
    const dateText = toISODate(cell('workDate'));
    const status = normalizeClaimStatus(cell('statusCode'));

    // A summary or footer line ("Total", blank code and blank date) is not a
    // worker day. Skip it; every real row with either a code or a date is still
    // validated strictly below.
    if (!dateText && (!codeText || /^(grand\s*)?total$/i.test(codeText))) return;

    if (!codeText) {
      issues.push({ row: rowNumber, field: 'empCode', message: 'Employee code is empty' });
      return;
    }
    if (!dateText) {
      issues.push({ row: rowNumber, field: 'workDate', message: 'Work date is empty or not a valid date' });
      return;
    }
    if (!isDateString(dateText) || dateText < from || dateText > to) {
      issues.push({ row: rowNumber, field: 'workDate', message: `Work date ${dateText || '(blank)'} is outside ${from} to ${to}` });
      return;
    }
    if (!status) {
      issues.push({ row: rowNumber, field: 'statusCode', message: `Unknown attendance status "${String(cell('statusCode') ?? '').trim()}"` });
      return;
    }
    const employee = employees.get(normCode(codeText));
    if (!employee) {
      issues.push({ row: rowNumber, field: 'empCode', message: `Employee code ${codeText} is not in this contractor's employee master` });
      return;
    }
    const key = `${employee.id}:${dateText}`;
    if (seen.has(key)) {
      issues.push({ row: rowNumber, field: 'empCode', message: `Duplicate row for ${codeText} on ${dateText}` });
      return;
    }
    seen.add(key);
    valid.push({
      rowNumber,
      employeeId: employee.id,
      empCodeRaw: codeText.slice(0, 60),
      employeeNameRaw: nameText ? nameText.slice(0, 160) : null,
      workDate: dateText,
      statusCode: status,
      firstIn: toHHMM(cell('firstIn')),
      lastOut: toHHMM(cell('lastOut')),
      otMinutes: toOtMinutes(cell('otHours')),
      paidDays: toPaidDays(cell('paidDays')),
      raw,
    });
  });

  // Required columns must be present and must point inside the header.
  for (const field of CLAIM_FIELDS.filter((f) => f.required)) {
    const col = mapping[field.key];
    if (!Number.isInteger(col) || Number(col) < 0 || Number(col) >= headers.length) {
      issues.unshift({ row: 1, field: field.key, message: `Choose the column for ${field.label}` });
    }
  }
  return { valid, issues, rejected: issues.length };
}

export async function previewContractorClaim(input: {
  buffer: Buffer;
  fileName: string;
  contractorId: number;
  year?: number;
  month?: number;
  bsYear?: number;
  bsMonth?: number;
  mapping?: ClaimMapping;
  sheet?: string;
}) {
  const period = claimMonth({ year: input.year, month: input.month, bsYear: input.bsYear, bsMonth: input.bsMonth });
  const contractor = get<any>('SELECT id, name FROM contractors WHERE id = ?', input.contractorId);
  if (!contractor) throw badRequest('Select a valid contractor');
  const parsed = await readClaimWorkbook(input.buffer, input.fileName, input.sheet);
  const saved = savedMapping(input.contractorId);
  const mapping = input.mapping ?? saved ?? suggestedClaimMapping(parsed.headers);
  const complete = completeMapping(mapping, parsed.headers.length);
  const validation = complete
    ? validateRows(input.contractorId, period.from, period.to, parsed.headers, parsed.rows, mapping)
    : { valid: [], issues: [], rejected: 0 };

  return {
    fileName: input.fileName,
    sheetName: parsed.sheetName,
    sheets: parsed.sheets,
    headers: parsed.headers,
    totalRows: parsed.rows.filter((r) => r.some((v) => v !== null && v !== undefined && String(v).trim() !== '')).length,
    sampleRows: parsed.rows.slice(0, 12),
    mapping,
    fields: CLAIM_FIELDS,
    savedMapping: !!saved,
    complete,
    ready: validation.valid.length,
    rejected: validation.rejected,
    issues: validation.issues.slice(0, 100),
    issuesTotal: validation.issues.length,
    rowPreview: validation.valid.slice(0, 10).map((r) => ({
      row: r.rowNumber,
      empCode: r.empCodeRaw,
      name: r.employeeNameRaw,
      workDate: r.workDate,
      statusCode: r.statusCode,
      firstIn: r.firstIn,
      lastOut: r.lastOut,
      otMinutes: r.otMinutes,
    })),
    contractorName: contractor.name,
  };
}

export async function importContractorClaim(input: {
  buffer: Buffer;
  fileName: string;
  contractorId: number;
  year?: number;
  month?: number;
  bsYear?: number;
  bsMonth?: number;
  mapping: ClaimMapping;
  sheet?: string;
  user: AuthUser;
  ip?: string;
}) {
  const period = claimMonth({ year: input.year, month: input.month, bsYear: input.bsYear, bsMonth: input.bsMonth });
  const contractor = get<any>('SELECT id, name FROM contractors WHERE id = ?', input.contractorId);
  if (!contractor) throw badRequest('Select a valid contractor');
  const parsed = await readClaimWorkbook(input.buffer, input.fileName, input.sheet);
  if (!completeMapping(input.mapping, parsed.headers.length)) {
    throw badRequest('Choose a column for Employee Code, Work Date and Attendance Status');
  }
  const result = validateRows(input.contractorId, period.from, period.to, parsed.headers, parsed.rows, input.mapping);
  if (result.issues.length) {
    const first = result.issues.slice(0, 5).map((i) => `Row ${i.row}: ${i.message}`).join('; ');
    throw badRequest(
      `${result.issues.length} row(s) have errors. Nothing was saved. ${first}`,
      { issues: result.issues.slice(0, 100) },
    );
  }
  if (!result.valid.length) throw badRequest('No attendance rows were found for the selected month. Nothing was saved.');

  // Re-check inside the transaction: a lock that arrived during the upload must
  // stop every write.
  const saved = tx(() => {
    for (const ym of new Set(eachDate(period.from, period.to).map((d) => d.slice(0, 7)))) {
      assertMonthUnlocked(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)));
    }
    const existing = get<any>(
      'SELECT id, file_name, row_count FROM contractor_claims WHERE contractor_id = ? AND year = ? AND month = ?',
      input.contractorId,
      period.year,
      period.month,
    );
    let claimId: number;
    if (existing) {
      run('DELETE FROM contractor_claim_rows WHERE claim_id = ?', existing.id);
      run(
        `UPDATE contractor_claims SET file_name = ?, sheet_name = ?, row_count = ?, uploaded_by = ?,
           uploaded_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`,
        input.fileName.slice(0, 200),
        parsed.sheetName,
        result.valid.length,
        input.user.id,
        existing.id,
      );
      claimId = existing.id;
    } else {
      claimId = Number(
        run(
          `INSERT INTO contractor_claims (contractor_id, year, month, file_name, sheet_name, row_count, uploaded_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          input.contractorId,
          period.year,
          period.month,
          input.fileName.slice(0, 200),
          parsed.sheetName,
          result.valid.length,
          input.user.id,
        ).lastInsertRowid,
      );
    }
    for (const row of result.valid) {
      run(
        `INSERT INTO contractor_claim_rows
           (claim_id, employee_id, emp_code_raw, employee_name_raw, work_date, status_code,
            first_in, last_out, ot_minutes, paid_days, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        claimId,
        row.employeeId,
        row.empCodeRaw,
        row.employeeNameRaw,
        row.workDate,
        row.statusCode,
        row.firstIn,
        row.lastOut,
        row.otMinutes,
        row.paidDays,
        JSON.stringify(row.raw).slice(0, 4000),
      );
    }
    saveMapping(input.contractorId, input.mapping, input.user.id);
    return { claimId, replaced: !!existing, previous: existing ?? null };
  });

  audit({ user: input.user, ip: input.ip } as any, {
    module: 'reconciliation',
    action: saved.replaced ? 'replace_contractor_claim' : 'import_contractor_claim',
    recordType: 'contractor_claim',
    recordId: saved.claimId,
    before: saved.previous,
    after: {
      contractorId: input.contractorId,
      year: period.year,
      month: period.month,
      bsYear: period.bsYear,
      bsMonth: period.bsMonth,
      fileName: input.fileName,
      rows: result.valid.length,
      mapping: input.mapping,
    },
  });

  return {
    claimId: saved.claimId,
    contractorName: contractor.name,
    year: period.year,
    month: period.month,
    bsYear: period.bsYear,
    bsMonth: period.bsMonth,
    rows: result.valid.length,
    replaced: saved.replaced,
  };
}

export function listContractorClaims(year: number, month: number, contractorId?: number) {
  const where = ['c.year = ?', 'c.month = ?'];
  const params: Array<string | number> = [year, month];
  if (contractorId) {
    where.push('c.contractor_id = ?');
    params.push(contractorId);
  }
  return all<any>(
    `SELECT c.id, c.contractor_id, c.year, c.month, c.file_name, c.sheet_name, c.row_count,
            c.uploaded_at, u.full_name AS uploaded_by_name, co.name AS contractor_name
       FROM contractor_claims c
       JOIN contractors co ON co.id = c.contractor_id
       LEFT JOIN users u ON u.id = c.uploaded_by
      WHERE ${where.join(' AND ')}
      ORDER BY co.name`,
    ...params,
  );
}

export function claimMonth(input: { year?: number; month?: number; bsYear?: number; bsMonth?: number }) {
  if (input.bsYear && input.bsMonth) {
    const { from, to, days } = bsMonthRange(input.bsYear, input.bsMonth);
    if (!from || !to) throw badRequest('Choose a valid BS month');
    return { from, to, days, bsYear: input.bsYear, bsMonth: input.bsMonth, year: Number(from.slice(0, 4)), month: Number(from.slice(5, 7)) };
  }
  if (!Number.isInteger(input.year) || (input.year ?? 0) < 2000 || (input.year ?? 0) > 2100) throw badRequest('Choose a valid year');
  if (!Number.isInteger(input.month) || (input.month ?? 0) < 1 || (input.month ?? 0) > 12) throw badRequest('Choose a valid month');
  const { from, to, days } = monthRange(input.year!, input.month!);
  return { from, to, days, year: input.year!, month: input.month!, bsYear: null, bsMonth: null };
}
