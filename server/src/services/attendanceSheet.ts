import { all, get, run, tx } from '../db';
import { badRequest } from '../lib/http';
import { audit } from '../lib/audit';
import { adToBs, bsToAd, bsMonthRange, formatNepalDateTime } from '../lib/dates';
import { normalizeHeader, parseWorkbook, storeUploadedFile } from './importEngine';
import type { AuthUser } from '../types';

/**
 * Attendance sheet upload: one sheet for the whole factory, per BS month and
 * contractor. The department is only a column, so the sheet is never split.
 */

export interface SheetField {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
}

export const SHEET_FIELDS: SheetField[] = [
  { key: 'empCode', label: 'Employee Code', required: true, aliases: ['emp code', 'employee code', 'code', 'employee id', 'emp id', 'staff id', 'pin'] },
  { key: 'date', label: 'Date', required: true, aliases: ['date', 'attendance date', 'duty date', 'bs date', 'ad date', 'work date', 'day'] },
  { key: 'shift', label: 'Shift', aliases: ['shift', 'shift code', 'shift name', 'duty shift'] },
  { key: 'inTime', label: 'In Time', aliases: ['in time', 'in', 'time in', 'check in', 'checkin', 'in punch', 'punch in'] },
  { key: 'outTime', label: 'Out Time', aliases: ['out time', 'out', 'time out', 'check out', 'checkout', 'out punch', 'punch out'] },
  { key: 'ot', label: 'OT Hours', aliases: ['ot', 'o.t.', 'ot hours', 'overtime', 'overtime hours', 'ot hrs'] },
  { key: 'remarks', label: 'Remarks / Leave Type', aliases: ['remarks', 'remark', 'leave', 'leave type', 'note', 'notes', 'status', 'comment'] },
];

export interface SheetMapping {
  [key: string]: number | null;
}

const pad = (n: number | string) => String(n).padStart(2, '0');

/** BS first, AD second, for every date on the page. */
export function sheetDateLabel(adDate: string | null): { bs: string; ad: string } {
  if (!adDate) return { bs: '', ad: '' };
  return { bs: adToBs(adDate), ad: adDate };
}

/**
 * A sheet date may be BS (2083-08-27) or AD (2026-12-13). Years from 2070 on
 * are read as BS, because an AD year that large is not in use.
 */
export function parseSheetDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const text = String(value).trim();
  if (!text) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month < 1 || month > 12 || day < 1 || day > 32) return null;
    if (year >= 2070) {
      const ad = bsToAd(`${year}-${pad(month)}-${pad(day)}`);
      return ad || null;
    }
    return `${year}-${pad(month)}-${pad(day)}`;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    const year = Number(m[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${year}-${pad(month)}-${pad(day)}`;
  }
  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) {
    return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
  }
  return null;
}

/** HH:MM or HH:MM:SS. Excel stores a time as a fraction of a day. */
export function parseSheetTime(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return `${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
  }
  const text = String(value).trim();
  if (!text) return null;
  let m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (m) {
    const h = Number(m[1]);
    const mi = Number(m[2]);
    const s = Number(m[3] ?? 0);
    if (h > 23 || mi > 59 || s > 59) return null;
    return `${pad(h)}:${pad(mi)}:${pad(s)}`;
  }
  m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(text);
  if (m) {
    let h = Number(m[1]) % 12;
    if (m[3].toLowerCase() === 'pm') h += 12;
    return `${pad(h)}:${pad(m[2] ?? 0)}:00`;
  }
  const fraction = Number(text);
  if (Number.isFinite(fraction) && fraction >= 0 && fraction < 1) {
    const minutes = Math.round(fraction * 1440);
    return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00`;
  }
  return null;
}

/** OT hours as minutes. Accepts 2, 2.5 or 2:30. */
export function parseSheetHours(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  if (!text) return null;
  const hm = /^(\d{1,3}):([0-5]\d)$/.exec(text);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 60);
}

/** Column mapping from the header names, so HR can accept it or change it. */
export function autoMapSheet(headers: string[]): SheetMapping {
  const normalized = headers.map(normalizeHeader);
  const mapping: SheetMapping = {};
  for (const field of SHEET_FIELDS) {
    const candidates = [normalizeHeader(field.label), ...field.aliases.map(normalizeHeader)];
    let index = normalized.findIndex((h) => candidates.includes(h));
    if (index < 0) index = normalized.findIndex((h) => candidates.some((c) => h.startsWith(c) || h.includes(c)));
    mapping[field.key] = index >= 0 ? index : null;
  }
  return mapping;
}

/** The mapping saved for this contractor and month, else the latest one. */
export function savedMapping(contractorId: number, bsYear: number, bsMonth: number): SheetMapping | null {
  const row =
    get<any>(
      `SELECT mapping_json FROM attendance_sheets
        WHERE contractor_id = ? AND bs_year = ? AND bs_month = ? AND mapping_json IS NOT NULL
        ORDER BY id DESC LIMIT 1`,
      contractorId, bsYear, bsMonth,
    ) ??
    get<any>(
      `SELECT mapping_json FROM attendance_sheets
        WHERE contractor_id = ? AND mapping_json IS NOT NULL ORDER BY id DESC LIMIT 1`,
      contractorId,
    );
  if (!row?.mapping_json) return null;
  try {
    return JSON.parse(row.mapping_json);
  } catch {
    return null;
  }
}

export interface SheetRowPreview {
  rowNo: number;
  empCode: string;
  employeeId: number | null;
  employeeName: string;
  workDate: string | null;
  bsDate: string;
  shift: string;
  inTime: string;
  outTime: string;
  otMinutes: number | null;
  remarks: string;
  status: 'matched' | 'unmatched' | 'bad_date';
  problem: string;
}

export interface SheetPreview {
  headers: string[];
  sheetName: string;
  sheets: string[];
  mapping: SheetMapping;
  totalRows: number;
  matched: number;
  unmatched: number;
  badDates: number;
  rows: SheetRowPreview[];
  unmatchedList: Array<{ rowNo: number; empCode: string; problem: string }>;
  badDateList: Array<{ rowNo: number; value: string }>;
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function buildPreview(
  parsed: { headers: string[]; rows: any[][]; sheetName: string; sheets: string[] },
  mapping: SheetMapping,
  contractorId: number,
): SheetPreview {
  const employees = all<any>('SELECT id, emp_code, name, contractor_id FROM employees');
  const byCode = new Map<string, any>();
  for (const e of employees) byCode.set(String(e.emp_code ?? '').trim().toLowerCase(), e);

  const rows: SheetRowPreview[] = [];
  const unmatchedList: SheetPreview['unmatchedList'] = [];
  const badDateList: SheetPreview['badDateList'] = [];
  let matched = 0;
  let unmatched = 0;
  let badDates = 0;

  parsed.rows.forEach((raw, index) => {
    const rowNo = index + 2; // header is row 1
    const pick = (key: string) => {
      const col = mapping[key];
      return col === null || col === undefined ? '' : raw[col];
    };
    const empCode = cellText(pick('empCode'));
    const dateValue = pick('date');
    const workDate = parseSheetDate(dateValue);
    const employee = empCode ? byCode.get(empCode.toLowerCase()) : undefined;
    let status: SheetRowPreview['status'] = 'matched';
    let problem = '';
    if (!workDate) {
      status = 'bad_date';
      problem = `Date "${cellText(dateValue)}" is not a BS or AD date`;
      badDates++;
      badDateList.push({ rowNo, value: cellText(dateValue) });
    } else if (!employee) {
      status = 'unmatched';
      problem = 'Employee code not found';
      unmatched++;
      unmatchedList.push({ rowNo, empCode, problem });
    } else if (
      contractorId &&
      employee.contractor_id !== null &&
      employee.contractor_id !== undefined &&
      Number(employee.contractor_id) !== Number(contractorId)
    ) {
      status = 'unmatched';
      problem = 'Employee belongs to another contractor';
      unmatched++;
      unmatchedList.push({ rowNo, empCode, problem });
    } else {
      matched++;
    }
    rows.push({
      rowNo,
      empCode,
      employeeId: employee?.id ?? null,
      employeeName: employee?.name ?? '',
      workDate,
      bsDate: workDate ? adToBs(workDate) : '',
      shift: cellText(pick('shift')),
      inTime: parseSheetTime(pick('inTime')) ?? '',
      outTime: parseSheetTime(pick('outTime')) ?? '',
      otMinutes: parseSheetHours(pick('ot')),
      remarks: cellText(pick('remarks')),
      status,
      problem,
    });
  });

  return {
    headers: parsed.headers,
    sheetName: parsed.sheetName,
    sheets: parsed.sheets,
    mapping,
    totalRows: rows.length,
    matched,
    unmatched,
    badDates,
    rows,
    unmatchedList,
    badDateList,
  };
}

function requireMapping(mapping: SheetMapping | undefined): SheetMapping {
  if (!mapping || typeof mapping !== 'object') throw badRequest('Column mapping is required');
  if (mapping.empCode === null || mapping.empCode === undefined) throw badRequest('Map the Employee Code column');
  if (mapping.date === null || mapping.date === undefined) throw badRequest('Map the Date column');
  return mapping;
}

export async function previewAttendanceSheet(input: {
  buffer: Buffer;
  fileName: string;
  sheetName?: string;
  contractorId: number;
  bsYear: number;
  bsMonth: number;
  mapping?: SheetMapping;
}): Promise<SheetPreview & { mappingSource: 'given' | 'saved' | 'auto' }> {
  if (!input.contractorId) throw badRequest('Select a contractor');
  const parsed = await parseWorkbook(input.buffer, input.fileName, input.sheetName);
  const saved = savedMapping(input.contractorId, input.bsYear, input.bsMonth);
  const mapping = input.mapping ?? saved ?? autoMapSheet(parsed.headers);
  const source: 'given' | 'saved' | 'auto' = input.mapping ? 'given' : saved ? 'saved' : 'auto';
  return { ...buildPreview(parsed, mapping, input.contractorId), mappingSource: source };
}

export async function commitAttendanceSheet(
  input: {
    buffer: Buffer;
    fileName: string;
    sheetName?: string;
    contractorId: number;
    bsYear: number;
    bsMonth: number;
    mapping?: SheetMapping;
  },
  user: AuthUser,
  ip?: string,
) {
  const contractorId = Number(input.contractorId);
  const bsYear = Number(input.bsYear);
  const bsMonth = Number(input.bsMonth);
  if (!contractorId) throw badRequest('Select a contractor');
  if (!Number.isInteger(bsYear) || bsYear < 2000 || bsYear > 2200) throw badRequest('Select a valid BS year');
  if (!Number.isInteger(bsMonth) || bsMonth < 1 || bsMonth > 12) throw badRequest('Select a valid BS month');
  const mapping = requireMapping(input.mapping);
  const parsed = await parseWorkbook(input.buffer, input.fileName, input.sheetName);
  const preview = buildPreview(parsed, mapping, contractorId);
  if (!preview.totalRows) throw badRequest('The sheet has no data rows');
  if (!preview.matched) throw badRequest('No row matched an employee code. Check the mapping and the codes.');

  const stored = storeUploadedFile(input.buffer, input.fileName);
  let sheetId = 0;
  tx(() => {
    const previous = get<{ id: number }>(
      `SELECT id FROM attendance_sheets WHERE contractor_id = ? AND bs_year = ? AND bs_month = ? AND is_current = 1 ORDER BY id DESC LIMIT 1`,
      contractorId, bsYear, bsMonth,
    );
    const result = run(
      `INSERT INTO attendance_sheets
         (contractor_id, bs_year, bs_month, file_name, sheet_name, stored_path, uploaded_by, username, uploaded_at,
          row_count, matched, unmatched, bad_dates, is_current, mapping_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, 1, ?)`,
      contractorId, bsYear, bsMonth, input.fileName, parsed.sheetName, stored.storedPath,
      user.id, user.username, preview.totalRows, preview.matched, preview.unmatched, preview.badDates,
      JSON.stringify(mapping),
    );
    sheetId = Number(result.lastInsertRowid);
    if (previous?.id) {
      run(`UPDATE attendance_sheets SET is_current = 0, replaced_by = ? WHERE id = ?`, sheetId, previous.id);
    }
    for (const row of preview.rows) {
      run(
        `INSERT INTO attendance_sheet_rows
           (sheet_id, row_no, emp_code, employee_id, employee_name, work_date, shift, in_time, out_time, ot_minutes, remarks, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        sheetId, row.rowNo, row.empCode, row.employeeId, row.employeeName, row.workDate,
        row.shift, row.inTime, row.outTime, row.otMinutes, row.remarks, row.status,
      );
    }
  });

  audit({ user, ip } as any, {
    module: 'attendance_sheet',
    action: 'upload',
    recordType: 'attendance_sheet',
    recordId: sheetId,
    after: {
      contractorId, bsYear, bsMonth, fileName: input.fileName,
      rows: preview.totalRows, matched: preview.matched, unmatched: preview.unmatched, badDates: preview.badDates,
    },
  });

  return {
    id: sheetId,
    contractorId,
    bsYear,
    bsMonth,
    fileName: input.fileName,
    totalRows: preview.totalRows,
    matched: preview.matched,
    unmatched: preview.unmatched,
    badDates: preview.badDates,
  };
}

export interface SheetFilters {
  contractorId?: number;
  bsYear?: number;
  bsMonth?: number;
  search?: string;
  page?: number;
  pageSize?: number;
}

export function listAttendanceSheets(filters: SheetFilters) {
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (filters.contractorId) {
    where.push('s.contractor_id = ?');
    params.push(filters.contractorId);
  }
  if (filters.bsYear) {
    where.push('s.bs_year = ?');
    params.push(filters.bsYear);
  }
  if (filters.bsMonth) {
    where.push('s.bs_month = ?');
    params.push(filters.bsMonth);
  }
  const search = String(filters.search ?? '').trim();
  if (search) {
    where.push('(s.file_name LIKE ? OR s.username LIKE ? OR c.name LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  const pageSize = Math.max(1, Math.min(200, Number(filters.pageSize) || 25));
  const page = Math.max(1, Number(filters.page) || 1);
  const total = get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM attendance_sheets s JOIN contractors c ON c.id = s.contractor_id WHERE ${where.join(' AND ')}`,
    ...params,
  )?.c ?? 0;
  const rows = all<any>(
    `SELECT s.*, c.name AS contractor_name, c.code AS contractor_code
       FROM attendance_sheets s JOIN contractors c ON c.id = s.contractor_id
      WHERE ${where.join(' AND ')}
      ORDER BY s.bs_year DESC, s.bs_month DESC, s.id DESC
      LIMIT ? OFFSET ?`,
    ...params, pageSize, (page - 1) * pageSize,
  );
  return { rows, total, page, pageSize };
}

export function getAttendanceSheet(id: number) {
  const sheet = get<any>(
    `SELECT s.*, c.name AS contractor_name, c.code AS contractor_code
       FROM attendance_sheets s JOIN contractors c ON c.id = s.contractor_id WHERE s.id = ?`,
    id,
  );
  if (!sheet) throw badRequest('Attendance sheet not found');
  const rows = all<any>('SELECT * FROM attendance_sheet_rows WHERE sheet_id = ? ORDER BY row_no', id);
  return { sheet, rows };
}

export function sheetPeriodLabel(bsYear: number, bsMonth: number): string {
  const range = bsMonthRange(bsYear, bsMonth);
  return `${bsYear}-${pad(bsMonth)} (${range.from} to ${range.to})`;
}

export function sheetUploadedLabel(value: string): string {
  return formatNepalDateTime(value);
}
