import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { UPLOAD_DIR } from '../config';
import { all, get, run, tx } from '../db';
import { audit } from '../lib/audit';
import { badRequest, optStr, str } from '../lib/http';
import { assertDateUnlocked } from './monthLock';
import type { AuthUser } from '../types';
import { insertPunches } from './punches';
import { processAttendance } from './attendance';
import { isDateString, todayISO } from '../lib/dates';
import { resolveEmployeeRefs } from './masters';

export interface FieldDef {
  key: string;
  label: string;
  required?: boolean;
  type?: 'text' | 'date' | 'datetime' | 'number' | 'boolean';
  aliases?: string[];
}

export interface ImportKindDef {
  key: string;
  label: string;
  fields: FieldDef[];
  description: string;
}

export const IMPORT_KINDS: Record<string, ImportKindDef> = {
  employees: {
    key: 'employees',
    label: 'Employee Master',
    description: 'Create or update employees. Existing employees are matched by Employee Code.',
    fields: [
      { key: 'empCode', label: 'Employee Code', required: true, aliases: ['emp code', 'employee code', 'code', 'employee id', 'emp id', 'staff id'] },
      { key: 'name', label: 'Employee Name', required: true, aliases: ['name', 'employee name', 'full name'] },
      { key: 'biometricId', label: 'Biometric ID', aliases: ['biometric', 'biometric id', 'device id', 'enrollment', 'machine id', 'punch id'] },
      { key: 'branch', label: 'Branch', aliases: ['branch', 'location', 'unit', 'site'] },
      { key: 'department', label: 'Department', aliases: ['department', 'dept'] },
      { key: 'section', label: 'Section', aliases: ['section', 'subsection'] },
      { key: 'designation', label: 'Designation', aliases: ['designation', 'position', 'post'] },
      { key: 'grade', label: 'Grade', aliases: ['grade', 'level'] },
      { key: 'category', label: 'Employment Category', aliases: ['category', 'employment type', 'type'] },
      { key: 'status', label: 'Status', aliases: ['status', 'active', 'employment status'] },
      { key: 'doj', label: 'Date of Joining', type: 'date', aliases: ['doj', 'joining', 'join date', 'date of joining'] },
      { key: 'dol', label: 'Date of Leaving', type: 'date', aliases: ['dol', 'leaving', 'date of leaving', 'separation'] },
      { key: 'supervisor', label: 'Reporting Supervisor (Code)', aliases: ['supervisor', 'reporting to', 'reporting supervisor'] },
      { key: 'hod', label: 'HOD (Code)', aliases: ['hod', 'head of department', 'hod code'] },
      { key: 'shift', label: 'Shift', aliases: ['shift', 'shift code', 'roster shift'] },
      { key: 'phone', label: 'Phone', aliases: ['phone', 'mobile', 'contact', 'contact no'] },
      { key: 'email', label: 'Email', aliases: ['email', 'e-mail'] },
      { key: 'address', label: 'Address', aliases: ['address'] },
      { key: 'remarks', label: 'Remarks', aliases: ['remarks', 'note', 'notes'] },
      { key: 'monthlyGross', label: 'M.Gross', aliases: ['m.gross', 'm gross', 'monthly gross', 'gross salary base', 'basic salary'] },
      { key: 'basicWage', label: 'Basic Wage', aliases: ['basic wage', 'basic salary wage'] },
      { key: 'weeklyOffDay', label: 'Weekly Off', aliases: ['weekly off', 'weekly off day', 'off day'] },
      { key: 'otEligible', label: 'OT Eligible', type: 'boolean', aliases: ['ot eligible', 'overtime eligible'] },
      { key: 'asl', label: 'ASL', type: 'number', aliases: ['asl'] },
      { key: 'daysInMonth', label: 'Days In Months', type: 'number', aliases: ['days in months', 'days in month', 'days in months'] },
      { key: 'workingHours', label: 'Working Hours', type: 'number', aliases: ['working hours', 'work hours', 'hrs'] },
      { key: 'payableDays', label: 'Payable Days', type: 'number', aliases: ['payable days', 'payble days', 'paid days'] },
      { key: 'otHours', label: 'OT Hours', type: 'number', aliases: ['ot hours', 'o.t. hours', 'overtime hours'] },
      { key: 'adjHours', label: 'Adj. Hours', type: 'number', aliases: ['adj. hours', 'adj hours', 'adjustment hours'] },
      { key: 'adjAmount', label: 'Adj. Amount', type: 'number', aliases: ['adj. amount', 'adj amount', 'adjustment amount'] },
      { key: 'gatePassHours', label: 'Gate Pass Hours', type: 'number', aliases: ['gate pass hours', 'gatepass hours'] },
      { key: 'allowances', label: 'Allowances', type: 'number', aliases: ['allowances', 'allownces', 'allowance'] },
      { key: 'advance', label: 'Advance', type: 'number', aliases: ['advance'] },
      { key: 'bankName', label: 'Bank Name', aliases: ['bank name'] },
      { key: 'accountName', label: 'A/C Name', aliases: ['a/c name', 'account name', 'ac name'] },
      { key: 'accountNumber', label: 'A/c. No.', aliases: ['a/c. no.', 'a/c no', 'account number', 'ac no'] },
      { key: 'panNumber', label: 'Pan No', aliases: ['pan no', 'pan number'] },
      { key: 'ssfName', label: 'SSF Name', aliases: ['ssf name'] },
      { key: 'ssfNumber', label: 'SSF No', aliases: ['ssf no', 'ssf number'] },
      { key: 'nationality', label: 'Nationality', aliases: ['nationality'] },
      { key: 'maritalStatus', label: 'Marital Status', aliases: ['marital status', 'maritalstatus'] },
      { key: 'ssfImplemented', label: 'SSF Implemented', type: 'boolean', aliases: ['ssf implemented', 'ssfimplemented'] },
      { key: 'centreCode', label: 'Centre Code', aliases: ['centre code', 'center code'] },
      { key: 'centreName', label: 'Centre Name', aliases: ['centre name', 'center name'] },
      { key: 'fieldDepartment', label: 'Field Department', aliases: ['field department'] },
      { key: 'department', label: 'Department', aliases: ['department', 'dept'] },
      { key: 'section', label: 'Section', aliases: ['section'] },
      { key: 'designation', label: 'Designation', aliases: ['designation'] },
    ],
  },
  punches: {
    key: 'punches',
    label: 'Biometric Attendance',
    description: 'Import raw punches from Excel/CSV. Identical punches are skipped automatically.',
    fields: [
      { key: 'empCode', label: 'Employee Code', aliases: ['emp code', 'employee code', 'code', 'employee id'] },
      { key: 'biometricId', label: 'Biometric / Device ID', aliases: ['biometric id', 'device user id', 'user id', 'pin', 'enrollment', 'no.', 'no', 'emp no', 'employee no', 'employee number'] },
      { key: 'punchDateTime', label: 'Punch Date & Time', required: true, type: 'datetime', aliases: ['datetime', 'punch time', 'date time', 'date/time', 'timestamp', 'recordtime', 'punch', 'date and time'] },
      { key: 'punchType', label: 'Punch Type', aliases: ['punch type', 'state', 'status'] },
      { key: 'verifyType', label: 'Verify Type', aliases: ['verify', 'verify type', 'mode'] },
    ],
  },
  roster: {
    key: 'roster',
    label: 'Shift Roster',
    description: 'Assign shifts per employee and date. Existing different assignments are flagged.',
    fields: [
      { key: 'empCode', label: 'Employee Code', required: true, aliases: ['emp code', 'employee code', 'code'] },
      { key: 'date', label: 'Date', required: true, type: 'date', aliases: ['date', 'duty date', 'roster date'] },
      { key: 'shift', label: 'Shift Code', required: true, aliases: ['shift', 'shift code'] },
      { key: 'weekOff', label: 'Week Off', type: 'boolean', aliases: ['week off', 'weekly off', 'off'] },
      { key: 'note', label: 'Note', aliases: ['note', 'remarks'] },
    ],
  },
};

function roundHalfEven(n: number): number {
  const f = Math.floor(n);
  const frac = n - f;
  if (frac < 0.5) return f;
  if (frac > 0.5) return f + 1;
  return (f % 2 === 0) ? f : f + 1;
}
export function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const HEADER_TOKENS: string[] = (() => {
  const set = new Set<string>();
  for (const def of Object.values(IMPORT_KINDS)) {
    for (const f of def.fields) {
      set.add(normalizeHeader(f.label));
      for (const a of f.aliases ?? []) set.add(normalizeHeader(a));
    }
  }
  return [...set].filter((t) => t.length > 1);
})();

/**
 * How many distinct cells of a row read like a known import column header.
 * Distinct matters: a merged banner cell is reported once per column span and
 * would otherwise look like a nine-column header row.
 */
function headerScore(row: any[]): number {
  const seen = new Set<string>();
  let score = 0;
  for (const value of row) {
    const cell = normalizeHeader(String(value ?? ''));
    if (!cell || seen.has(cell)) continue;
    seen.add(cell);
    if (HEADER_TOKENS.some((token) => cell === token || cell.includes(token))) score++;
  }
  return score;
}

/**
 * Find the real header row: application exports put a title, subtitle and meta
 * lines above the table, while HR workbooks start with the header on row 1.
 * The first row in the first 20 that carries two or more known column labels
 * wins; when nothing matches, row 1 is used as before.
 */
function findHeaderRow(rows: any[][]): number {
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    if (headerScore(rows[i]) >= 2) return i;
  }
  return 0;
}

export function autoMap(headers: string[], kind: string): Record<string, number | null> {
  const def = IMPORT_KINDS[kind];
  const mapping: Record<string, number | null> = {};
  if (!def) return mapping;
  const normalized = headers.map(normalizeHeader);
  for (const f of def.fields) {
    const candidates = [normalizeHeader(f.label), ...(f.aliases ?? []).map(normalizeHeader)];
    let idx = normalized.findIndex((h) => candidates.includes(h));
    // Loose match for decorated headers ("Employee Code (Old)"). The header must
    // contain a whole alias, never the other way round, so "Department" cannot
    // match "head of department" and land on HOD.
    if (idx < 0) idx = normalized.findIndex((h) => h && candidates.some((c) => h.includes(c)));
    mapping[f.key] = idx >= 0 ? idx : null;
  }
  return mapping;
}

function cellToValue(v: any): any {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((r: any) => r.text).join('');
    if (v.text !== undefined) return v.text;
    if (v.result !== undefined) return v.result;
    if (v.hyperlink !== undefined) return v.text ?? v.hyperlink;
    if (v.error) return null;
  }
  return v;
}

function dateToISO(v: any): string {
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    // Excel serial date
    const ms = Math.round((v - 25569) * 86400000);
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  const s = String(v ?? '').trim();
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) {
    const [, a, b, y] = m;
    if (Number(a) > 12) return `${y}-${b.padStart(2, '0')}-${a.padStart(2, '0')}`;
    return `${y}-${a.padStart(2, '0')}-${b.padStart(2, '0')}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (!isNaN(d.getTime())) return todayISO(d);
  return '';
}

export function datetimeToLocal(v: any): string {
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())} ${p(v.getHours())}:${p(v.getMinutes())}:${p(v.getSeconds())}`;
  }
  const s = String(v ?? '').trim();
  // Company bio export format: 11/15/2026 11:37:19 AM (US month/day/year, 12-hour clock)
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(s);
  if (us) {
    let hour = Number(us[4]);
    const ampm = (us[7] || '').toUpperCase();
    if (ampm === 'PM' && hour < 12) hour += 12;
    if (ampm === 'AM' && hour === 12) hour = 0;
    const p2 = (n: string | undefined) => String(n ?? '0').padStart(2, '0');
    return `${us[3]}-${p2(us[1])}-${p2(us[2])} ${String(hour).padStart(2, '0')}:${p2(us[5])}:${p2(us[6])}`;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4].padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`;
  const dm = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})[ ]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (dm) return `${dm[3]}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')} ${dm[4].padStart(2, '0')}:${dm[5]}:${dm[6] ?? '00'}`;
  const t = new Date(s);
  if (!isNaN(t.getTime())) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`;
  }
  return '';
}

export interface ParsedWorkbook {
  sheets: string[];
  sheetName: string;
  headers: string[];
  rows: any[][];
}

function csvRows(text: string): any[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n') {
      row.push(cur.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}

export async function parseWorkbook(buffer: Buffer, fileName: string, sheetName?: string): Promise<ParsedWorkbook> {
  const ext = path.extname(fileName).toLowerCase();
  let rows: any[][] = [];
  let sheets: string[] = [];
  let used = sheetName ?? '';

  if (ext === '.csv' || ext === '.txt') {
    rows = csvRows(buffer.toString('utf8'));
    sheets = ['CSV'];
    used = 'CSV';
  } else if (ext === '.xlsx' || ext === '.xlsm') {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    sheets = wb.worksheets.map((w) => w.name);
    const ws = sheetName ? wb.getWorksheet(sheetName) : wb.worksheets[0];
    if (!ws) throw badRequest(`Sheet "${sheetName}" not found in workbook`);
    used = ws.name;
    ws.eachRow({ includeEmpty: false }, (row) => {
      const values: any[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        values[col - 1] = cellToValue(cell.value);
      });
      rows.push(values);
    });
  } else if (ext === '.xls') {
    throw badRequest('Legacy .xls files are not supported. Open the file in Excel and save it as .xlsx (or .csv), then upload again.');
  } else {
    throw badRequest(`Unsupported file type "${ext}". Use .xlsx or .csv.`);
  }

  // drop fully empty leading rows
  while (rows.length && rows[0].every((v) => v === null || v === undefined || String(v).trim() === '')) rows.shift();
  if (!rows.length) throw badRequest('The uploaded file contains no data');
  // App exports carry a title/subtitle/meta block above the table. Skip those
  // banner rows so an exported workbook can be re-imported unchanged (and HR
  // workbooks that start with a header still read row 1 as the header).
  const headerIndex = findHeaderRow(rows);
  const headerRow = rows[headerIndex].map((h) => String(h ?? '').trim());
  const headers = headerRow.map((h, i) => h || `Column ${i + 1}`);
  const dataRows = rows.slice(headerIndex + 1).filter((r) => r.some((v) => v !== null && v !== undefined && String(v).trim() !== ''));
  return { sheets, sheetName: used, headers, rows: dataRows };
}

export function storeUploadedFile(buffer: Buffer, fileName: string): { hash: string; storedPath: string } {
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const ext = path.extname(fileName).toLowerCase() || '.xlsx';
  const storedPath = path.join(UPLOAD_DIR, `${hash}${ext}`);
  if (!fs.existsSync(storedPath)) fs.writeFileSync(storedPath, buffer);
  return { hash, storedPath };
}

export function findUploadedFile(hash: string): string | null {
  if (!/^[a-f0-9]{64}$/.test(hash)) return null;
  const hit = fs.readdirSync(UPLOAD_DIR).find((f) => f.startsWith(hash));
  return hit ? path.join(UPLOAD_DIR, hit) : null;
}

export interface ImportPreviewResult {
  fileHash: string;
  fileName: string;
  kind: string;
  sheets: string[];
  sheetName: string;
  headers: string[];
  sampleRows: any[][];
  mapping: Record<string, number | null>;
  fields: FieldDef[];
  totalRows: number;
  ready: number;
  warnings: number;
  rejected: number;
  issues: Array<{ row: number; field?: string; message: string }>;
  duplicateFile: boolean;
  previousImport?: { id: number; createdAt: string; inserted: number; skipped: number; rejected: number; username: string } | null;
  rowPreview: Array<Record<string, unknown>>;
}

interface ResolvedRow {
  rowNumber: number;
  values: Record<string, any>;
  errors: string[];
  key?: string;
}

function resolveRows(kind: string, rows: any[][], mapping: Record<string, number | null>): ResolvedRow[] {
  const def = IMPORT_KINDS[kind];
  if (!def) throw badRequest(`Unknown import type: ${kind}`);
  const required = def.fields.filter((f) => f.required);
  const out: ResolvedRow[] = [];
  rows.forEach((raw, i) => {
    const values: Record<string, any> = {};
    for (const f of def.fields) {
      const col = mapping[f.key];
      if (col === null || col === undefined) continue;
      const v = raw[col];
      if (f.type === 'date') values[f.key] = v ? dateToISO(v) : '';
      else if (f.type === 'datetime') values[f.key] = v ? datetimeToLocal(v) : '';
      else if (f.type === 'boolean') values[f.key] = ['1', 'yes', 'y', 'true', 'wo', 'off'].includes(String(v ?? '').trim().toLowerCase());
      else values[f.key] = v === null || v === undefined ? '' : String(v).trim();
    }
    const errors: string[] = [];
    for (const r of required) {
      if (mapping[r.key] === null || mapping[r.key] === undefined) errors.push(`Column for ${r.label} is not mapped`);
      else if (!values[r.key]) errors.push(`${r.label} is required`);
    }
    for (const f of def.fields) {
      if (f.type === 'date' && values[f.key] && !isDateString(values[f.key])) errors.push(`Invalid date in ${f.label}`);
      if (f.type === 'datetime' && values[f.key] && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(values[f.key]))
        errors.push(`Invalid date/time in ${f.label}`);
    }
    out.push({ rowNumber: i + 2, values, errors });
  });
  return out;
}

const cache = new Map<string, ParsedWorkbook>();

export async function previewImport(
  buffer: Buffer,
  fileName: string,
  kind: string,
  mappingInput?: Record<string, number | null>,
  sheetName?: string,
): Promise<ImportPreviewResult> {
  const parsed = await parseWorkbook(buffer, fileName, sheetName);
  const { hash } = storeUploadedFile(buffer, fileName);
  cache.set(hash, parsed);
  const mapping = mappingInput && Object.keys(mappingInput).length ? mappingInput : autoMap(parsed.headers, kind);
  const resolved = resolveRows(kind, parsed.rows, mapping);
  const issues: Array<{ row: number; field?: string; message: string }> = [];
  let ready = 0;
  let rejected = 0;
  for (const r of resolved) {
    if (r.errors.length) {
      rejected++;
      for (const e of r.errors) issues.push({ row: r.rowNumber, message: e });
    } else ready++;
  }
  const seen = new Map<string, number>();
  for (const r of resolved) {
    if (r.errors.length) continue;
    const key = kind === 'roster' ? `${r.values.empCode}|${r.values.date}` : kind === 'punches' ? `${r.values.biometricId || r.values.empCode}|${r.values.punchDateTime}` : String(r.values.empCode).toLowerCase();
    if (seen.has(key)) {
      issues.push({ row: r.rowNumber, message: `Duplicate row in file (same as row ${seen.get(key)})` });
      rejected++;
      ready = Math.max(0, ready - 1);
    } else seen.set(key, r.rowNumber);
  }

  const previous = get<any>(
    `SELECT id, created_at, inserted, skipped, rejected, username FROM import_batches
      WHERE file_hash = ? AND kind = ? AND status = 'committed' ORDER BY id DESC LIMIT 1`,
    hash,
    kind,
  );

  return {
    fileHash: hash,
    fileName,
    kind,
    sheets: parsed.sheets,
    sheetName: parsed.sheetName,
    headers: parsed.headers,
    sampleRows: parsed.rows.slice(0, 15),
    mapping,
    fields: IMPORT_KINDS[kind].fields,
    totalRows: parsed.rows.length,
    ready,
    warnings: 0,
    rejected,
    issues: issues.slice(0, 300),
    duplicateFile: !!previous,
    previousImport: previous
      ? {
          id: previous.id,
          createdAt: previous.created_at,
          inserted: previous.inserted,
          skipped: previous.skipped,
          rejected: previous.rejected,
          username: previous.username ?? '',
        }
      : null,
    rowPreview: resolved.slice(0, 15).map((r) => ({ row: r.rowNumber, ...r.values, _errors: r.errors })),
  };
}

function lookupId(table: 'departments' | 'branches' | 'shifts', value: string): number | null {
  const v = String(value ?? '').trim();
  if (!v) return null;
  const row = get<any>(`SELECT id FROM ${table} WHERE code = ? COLLATE NOCASE OR name = ? COLLATE NOCASE`, v, v);
  return row?.id ?? null;
}

export interface CommitResult {
  batchId: number;
  inserted: number;
  updated: number;
  skipped: number;
  rejected: number;
  issues: Array<{ row: number; message: string }>;
  dateFrom?: string;
  dateTo?: string;
}

export function commitImport(
  input: {
    fileHash: string;
    kind: string;
    mapping: Record<string, number | null>;
    options?: { policy?: 'update' | 'skip_existing'; templateId?: number; fileName?: string };
  },
  user: AuthUser,
  ip?: string,
): CommitResult {
  if (!IMPORT_KINDS[input.kind]) throw badRequest('Unknown import type');
  const parsed = cache.get(input.fileHash);
  const filePath = findUploadedFile(input.fileHash);
  if (!parsed && !filePath) throw badRequest('Uploaded file is no longer available. Please upload it again.');
  const data = parsed ?? null;
  if (!data) throw badRequest('Please preview the file again before importing');

  const resolved = resolveRows(input.kind, data.rows, input.mapping);
  if (input.kind === 'roster') {
    for (const r of resolved) {
      if (r.errors.length) continue;
      if (r.values.date) assertDateUnlocked(String(r.values.date));
    }
  }
  const result: CommitResult = { batchId: 0, inserted: 0, updated: 0, skipped: 0, rejected: 0, issues: [] };
  const policy = input.options?.policy ?? 'update';
  const batch = run(
    `INSERT INTO import_batches (kind, file_name, file_hash, stored_path, mapping_json, template_id, total_rows, status, created_by, username)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?)`,
    input.kind,
    input.options?.fileName ?? `${input.kind}.xlsx`,
    input.fileHash,
    filePath,
    JSON.stringify(input.mapping),
    input.options?.templateId ?? null,
    data.rows.length,
    user.id,
    user.username,
  );
  result.batchId = batch.lastInsertRowid;

  const importedDates = new Set<string>();

  try {
    tx(() => {
      const seenEmpCodes = new Set<string>();
      for (const r of resolved) {
        if (r.errors.length) {
          result.rejected++;
          result.issues.push({ row: r.rowNumber, message: r.errors.join('; ') });
          continue;
        }
        if (input.kind === 'employees') {
          const empCode = str(r.values.empCode, 60);
          if (seenEmpCodes.has(empCode.toLowerCase())) {
            result.rejected++;
            result.issues.push({ row: r.rowNumber, message: `Duplicate employee code in file: ${empCode}` });
            continue;
          }
          seenEmpCodes.add(empCode.toLowerCase());
          const existing = get<any>('SELECT * FROM employees WHERE emp_code = ? COLLATE NOCASE', empCode);
          const bio = optStr(r.values.biometricId, 60);
          if (bio) {
            const bioOwner = get<{ emp_code: string }>('SELECT emp_code FROM employees WHERE biometric_id = ?', bio);
            if (bioOwner && (!existing || bioOwner.emp_code.toLowerCase() !== existing.emp_code.toLowerCase())) {
              result.rejected++;
              result.issues.push({ row: r.rowNumber, message: `Biometric ID ${bio} already belongs to ${bioOwner.emp_code}` });
              continue;
            }
          }
          const deptId = r.values.department ? lookupId('departments', r.values.department) : null;
          if (r.values.department && !deptId) {
            result.rejected++;
            result.issues.push({ row: r.rowNumber, message: `Unknown department: ${r.values.department}` });
            continue;
          }
          const branchId = r.values.branch ? lookupId('branches', r.values.branch) : null;
          if (r.values.branch && !branchId) {
            result.rejected++;
            result.issues.push({ row: r.rowNumber, message: `Unknown branch: ${r.values.branch}` });
            continue;
          }
          const shiftId = r.values.shift ? lookupId('shifts', r.values.shift) : null;
          if (r.values.shift && !shiftId) {
            result.rejected++;
            result.issues.push({ row: r.rowNumber, message: `Unknown shift: ${r.values.shift}` });
            continue;
          }
          const sup = r.values.supervisor ? get<{ id: number }>('SELECT id FROM employees WHERE emp_code = ? COLLATE NOCASE', r.values.supervisor) : null;
          const hod = r.values.hod ? get<{ id: number }>('SELECT id FROM employees WHERE emp_code = ? COLLATE NOCASE', r.values.hod) : null;
          // Imported labels become master rows when they are new, so an HR
          // workbook never has to be re-formatted before it can be imported.
          const fullRefs = resolveEmployeeRefs(
            {
              designation: r.values.designation,
              grade: r.values.grade,
              category: r.values.category || 'Permanent',
              status: r.values.status || 'active',
            },
            { createMissing: true },
          );
          const designationRef = r.values.designation ? fullRefs.designationId : existing?.designation_id ?? null;
          const designation = r.values.designation ? fullRefs.designation : existing?.designation ?? null;
          const gradeRef = r.values.grade ? fullRefs.gradeId : existing?.grade_id ?? null;
          const grade = r.values.grade ? fullRefs.grade : existing?.grade ?? null;
          const categoryRef = r.values.category ? fullRefs.categoryId : existing?.category_id ?? null;
          const category = r.values.category ? fullRefs.category : existing?.category ?? 'Permanent';
          const statusRef = r.values.status ? fullRefs.statusId : existing?.status_id ?? null;
          const status = r.values.status ? fullRefs.status : existing?.status ?? 'active';
          if (existing) {
            if (policy === 'skip_existing') {
              result.skipped++;
              continue;
            }
            const before = { ...existing };
            run(
              `UPDATE employees SET name = ?, biometric_id = ?, branch_id = ?, department_id = ?, section = ?, designation = ?, grade = ?,
                 category = ?, status = ?, doj = ?, dol = ?, supervisor_id = ?, hod_id = ?, shift_id = ?, phone = ?, email = ?, address = ?, remarks = ?,
                 designation_id = ?, grade_id = ?, category_id = ?, status_id = ?,
                 monthly_gross = ?, basic_wage = ?, weekly_off_day = ?, asl = ?, days_in_month = ?, working_hours = ?, payable_days = ?, ot_hours = ?, adj_hours = ?, adj_amount = ?, gate_pass_hours = ?, allowances = ?, advance = ?, bank_name = ?, account_name = ?, account_number = ?, pan_number = ?, ssf_name = ?, ssf_number = ?, nationality = ?, marital_status = ?, ssf_implemented = ?, centre_code = ?, centre_name = ?, field_department = ?, ot_eligible = ?,
                 updated_at = datetime('now')
               WHERE id = ?`,
              r.values.name || existing.name,
              bio ?? existing.biometric_id,
              branchId ?? existing.branch_id,
              deptId ?? existing.department_id,
              r.values.section ?? existing.section,
              designation,
              grade,
              category,
              status,
              r.values.doj || existing.doj,
              r.values.dol || existing.dol,
              sup?.id ?? existing.supervisor_id,
              hod?.id ?? existing.hod_id,
              shiftId ?? existing.shift_id,
              r.values.phone ?? existing.phone,
              r.values.email ?? existing.email,
              r.values.address ?? existing.address,
              r.values.remarks ?? existing.remarks,
              designationRef,
              gradeRef,
              categoryRef,
              statusRef,
              r.values.monthlyGross != null && r.values.monthlyGross !== '' ? roundHalfEven(Number(r.values.monthlyGross)) : existing.monthly_gross,
              r.values.basicWage != null && r.values.basicWage !== '' ? Number(r.values.basicWage) : existing.basic_wage,
              r.values.weeklyOffDay || existing.weekly_off_day,
              r.values.asl != null && r.values.asl !== '' ? Number(r.values.asl) : existing.asl,
              r.values.daysInMonth != null && r.values.daysInMonth !== '' ? Number(r.values.daysInMonth) : existing.days_in_month,
              r.values.workingHours != null && r.values.workingHours !== '' ? Number(r.values.workingHours) : existing.working_hours,
              r.values.payableDays != null && r.values.payableDays !== '' ? Number(r.values.payableDays) : existing.payable_days,
              r.values.otHours != null && r.values.otHours !== '' ? Number(r.values.otHours) : existing.ot_hours,
              r.values.adjHours != null && r.values.adjHours !== '' ? Number(r.values.adjHours) : existing.adj_hours,
              r.values.adjAmount != null && r.values.adjAmount !== '' ? Number(r.values.adjAmount) : existing.adj_amount,
              r.values.gatePassHours != null && r.values.gatePassHours !== '' ? Number(r.values.gatePassHours) : existing.gate_pass_hours,
              r.values.allowances != null && r.values.allowances !== '' ? Number(r.values.allowances) : existing.allowances,
              r.values.advance != null && r.values.advance !== '' ? Number(r.values.advance) : existing.advance,
              r.values.bankName || existing.bank_name,
              r.values.accountName || existing.account_name,
              r.values.accountNumber || existing.account_number,
              r.values.panNumber || existing.pan_number,
              r.values.ssfName || existing.ssf_name,
              r.values.ssfNumber || existing.ssf_number,
              r.values.nationality || existing.nationality,
              r.values.maritalStatus || existing.marital_status,
              r.values.ssfImplemented != null && r.values.ssfImplemented !== '' ? (['1','yes','y','true'].includes(String(r.values.ssfImplemented).toLowerCase()) ? 1 : 0) : existing.ssf_implemented,
              r.values.centreCode || existing.centre_code,
              r.values.centreName || existing.centre_name,
              r.values.fieldDepartment || existing.field_department,
              (r.values.otEligible == null || r.values.otEligible === '') ? existing.ot_eligible : (r.values.otEligible ? 1 : 0),
              existing.id,
            );
            result.updated++;
            audit({ user, ip } as any, {
              module: 'employees',
              action: 'import_update',
              recordType: 'employee',
              recordId: existing.id,
              before,
              after: r.values,
              remarks: `Excel import batch ${result.batchId}`,
            });
          } else {
            run(
              `INSERT INTO employees (emp_code, biometric_id, name, branch_id, department_id, section, designation, grade, category, status, doj, dol, supervisor_id, hod_id, shift_id, phone, email, address, remarks, created_by, designation_id, grade_id, category_id, status_id,
                 monthly_gross, basic_wage, weekly_off_day, asl, days_in_month, working_hours, payable_days, ot_hours, adj_hours, adj_amount, gate_pass_hours, allowances, advance, bank_name, account_name, account_number, pan_number, ssf_name, ssf_number, nationality, marital_status, ssf_implemented, centre_code, centre_name, field_department, ot_eligible)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              empCode,
              bio,
              r.values.name,
              branchId,
              deptId,
              optStr(r.values.section),
              fullRefs.designation,
              fullRefs.grade,
              fullRefs.category,
              fullRefs.status,
              r.values.doj || null,
              r.values.dol || null,
              sup?.id ?? null,
              hod?.id ?? null,
              shiftId,
              optStr(r.values.phone),
              optStr(r.values.email),
              optStr(r.values.address),
              optStr(r.values.remarks),
              user.id,
              fullRefs.designationId,
              fullRefs.gradeId,
              fullRefs.categoryId,
              fullRefs.statusId,
              r.values.monthlyGross != null && r.values.monthlyGross !== '' ? roundHalfEven(Number(r.values.monthlyGross)) : 0,
              r.values.basicWage != null && r.values.basicWage !== '' ? Number(r.values.basicWage) : 12170,
              r.values.weeklyOffDay || null,
              r.values.asl != null && r.values.asl !== '' ? Number(r.values.asl) : 0,
              r.values.daysInMonth != null && r.values.daysInMonth !== '' ? Number(r.values.daysInMonth) : 30,
              r.values.workingHours != null && r.values.workingHours !== '' ? Number(r.values.workingHours) : 8,
              r.values.payableDays != null && r.values.payableDays !== '' ? Number(r.values.payableDays) : 0,
              r.values.otHours != null && r.values.otHours !== '' ? Number(r.values.otHours) : 0,
              r.values.adjHours != null && r.values.adjHours !== '' ? Number(r.values.adjHours) : 0,
              r.values.adjAmount != null && r.values.adjAmount !== '' ? Number(r.values.adjAmount) : 0,
              r.values.gatePassHours != null && r.values.gatePassHours !== '' ? Number(r.values.gatePassHours) : 0,
              r.values.allowances != null && r.values.allowances !== '' ? Number(r.values.allowances) : 0,
              r.values.advance != null && r.values.advance !== '' ? Number(r.values.advance) : 0,
              r.values.bankName || null,
              r.values.accountName || null,
              r.values.accountNumber || null,
              r.values.panNumber || null,
              r.values.ssfName || null,
              r.values.ssfNumber || null,
              r.values.nationality || null,
              r.values.maritalStatus || null,
              r.values.ssfImplemented != null && r.values.ssfImplemented !== '' ? (['1','yes','y','true'].includes(String(r.values.ssfImplemented).toLowerCase()) ? 1 : 0) : 0,
              r.values.centreCode || null,
              r.values.centreName || null,
              r.values.fieldDepartment || null,
              r.values.otEligible ? 1 : 0,
            );
            result.inserted++;
          }
        } else if (input.kind === 'punches') {
          let biometric = str(r.values.biometricId, 60);
          if (!biometric && r.values.empCode) {
            const emp = get<{ biometric_id: string | null }>('SELECT biometric_id FROM employees WHERE emp_code = ? COLLATE NOCASE', r.values.empCode);
            biometric = emp?.biometric_id || str(r.values.empCode, 60);
          }
          if (!biometric) {
            result.rejected++;
            result.issues.push({ row: r.rowNumber, message: 'Either Biometric ID or Employee Code is required' });
            continue;
          }
          const ins = insertPunches(
            [
              {
                deviceUserId: biometric,
                punchTime: r.values.punchDateTime,
                punchType: r.values.punchType || '',
                verifyType: r.values.verifyType || '',
              },
            ],
            { deviceId: null, scope: 'excel', source: 'excel', importBatchId: result.batchId },
          );
          if (ins.inserted) {
            result.inserted++;
            for (const d of ins.dates) importedDates.add(d);
          } else if (ins.duplicates) result.skipped++;
          else {
            result.rejected++;
            result.issues.push({ row: r.rowNumber, message: 'Invalid punch row' });
          }
        } else if (input.kind === 'roster') {
          const emp = get<{ id: number }>('SELECT id FROM employees WHERE emp_code = ? COLLATE NOCASE', r.values.empCode);
          if (!emp) {
            result.rejected++;
            result.issues.push({ row: r.rowNumber, message: `Unknown employee code: ${r.values.empCode}` });
            continue;
          }
          const shiftId = lookupId('shifts', r.values.shift);
          if (!shiftId) {
            result.rejected++;
            result.issues.push({ row: r.rowNumber, message: `Unknown shift code: ${r.values.shift}` });
            continue;
          }
          const empFull = get<any>('SELECT contractor_id, work_location FROM employees WHERE id = ?', emp.id);
          if (empFull?.contractor_id) {
            const rule = get<any>('SELECT allowed_shift_ids FROM contractor_rules WHERE contractor_id = ? AND (work_location = ? OR work_location = \'All\') ORDER BY CASE work_location WHEN ? THEN 0 ELSE 1 END LIMIT 1', empFull.contractor_id, empFull.work_location ?? 'All', empFull.work_location ?? 'All');
            if (rule) {
              const allowed = JSON.parse(rule.allowed_shift_ids || '[]');
              if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(shiftId)) {
                result.rejected++;
                result.issues.push({ row: r.rowNumber, message: `Shift ${r.values.shift} is not allowed for this employee's contractor` });
                continue;
              }
            }
          }
          const existing = get<any>('SELECT * FROM roster WHERE employee_id = ? AND date = ?', emp.id, r.values.date);
          const weekOff = r.values.weekOff ? 1 : 0;
          if (existing) {
            if (existing.shift_id === shiftId && existing.is_week_off === weekOff) {
              result.skipped++;
              continue;
            }
            if (policy === 'skip_existing') {
              result.skipped++;
              continue;
            }
            run('UPDATE roster SET shift_id = ?, is_week_off = ?, note = ?, updated_at = datetime(\'now\') WHERE id = ?', shiftId, weekOff, optStr(r.values.note), existing.id);
            result.updated++;
          } else {
            run('INSERT INTO roster (employee_id, date, shift_id, is_week_off, note, created_by) VALUES (?, ?, ?, ?, ?, ?)', emp.id, r.values.date, shiftId, weekOff, optStr(r.values.note), user.id);
            result.inserted++;
          }
          importedDates.add(r.values.date);
        }
      }

      run(
        `UPDATE import_batches SET inserted = ?, updated = ?, skipped = ?, rejected = ?, status = 'committed',
           error_json = ?, result_json = ?, finished_at = datetime('now') WHERE id = ?`,
        result.inserted,
        result.updated,
        result.skipped,
        result.rejected,
        JSON.stringify(result.issues.slice(0, 200)),
        JSON.stringify({ dateFrom: [...importedDates].sort()[0], dateTo: [...importedDates].sort().slice(-1)[0] }),
        result.batchId,
      );
    });
  } catch (err: any) {
    run(`UPDATE import_batches SET status = 'failed', error_json = ?, finished_at = datetime('now') WHERE id = ?`, JSON.stringify([{ message: err.message }]), result.batchId);
    throw err;
  }

  const dates = [...importedDates].sort();
  if (dates.length && input.kind === 'punches') {
    processAttendance({ from: dates[0], to: dates[dates.length - 1] });
  }
  result.dateFrom = dates[0];
  result.dateTo = dates[dates.length - 1];
  audit({ user, ip } as any, {
    module: 'import_export',
    action: 'import',
    recordType: input.kind,
    recordId: result.batchId,
    after: result,
    remarks: `Imported ${input.kind} from ${input.options?.fileName ?? 'file'}`,
  });
  return result;
}
