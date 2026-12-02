import { all, get, run } from '../db';
import { badRequest, notFound, optStr, str } from '../lib/http';

/**
 * Master data (departments, branches, leave types and attendance codes) managed
 * from the Super Admin screen. Every list and delete guard lives here so the
 * same rules apply to the HTTP routes and to the automated tests.
 *
 * Referenced masters are never hard-deleted: the guard explains which records
 * still use them and the administrator deactivates the row instead. This keeps
 * historical attendance, leave and payroll data intact.
 */

export const MASTER_KINDS = [
  'departments',
  'branches',
  'leave-types',
  'attendance-codes',
  'designations',
  'grades',
  'employee-categories',
  'employee-statuses',
] as const;
export type MasterKind = (typeof MASTER_KINDS)[number];

export type EmployeeMasterKind = 'designations' | 'grades' | 'employee-categories' | 'employee-statuses';

interface EmployeeMasterSpec {
  table: string;
  idColumn: string;
  textColumn: string;
  label: string;
  /** The value stored on the employee row (statuses store their code, not their label). */
  display: (row: any) => string;
}

const EMPLOYEE_MASTER_SPECS: Record<EmployeeMasterKind, EmployeeMasterSpec> = {
  designations: { table: 'designations', idColumn: 'designation_id', textColumn: 'designation', label: 'designation', display: (row) => row.name },
  grades: { table: 'grades', idColumn: 'grade_id', textColumn: 'grade', label: 'grade', display: (row) => row.name },
  'employee-categories': { table: 'employee_categories', idColumn: 'category_id', textColumn: 'category', label: 'employment category', display: (row) => row.name },
  'employee-statuses': { table: 'employee_statuses', idColumn: 'status_id', textColumn: 'status', label: 'employee status', display: (row) => row.code },
};

export function isEmployeeMasterKind(kind: MasterKind): kind is EmployeeMasterKind {
  return kind in EMPLOYEE_MASTER_SPECS;
}

function employeeSpec(kind: EmployeeMasterKind): EmployeeMasterSpec {
  return EMPLOYEE_MASTER_SPECS[kind];
}

function slugCode(value: string): string {
  return (
    value
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'VALUE'
  );
}

function uniqueMasterCode(spec: EmployeeMasterSpec, value: string): string {
  const base = slugCode(value);
  let code = base;
  let suffix = 2;
  while (get(`SELECT id FROM ${spec.table} WHERE code = ? COLLATE NOCASE`, code)) {
    code = `${base}-${suffix++}`;
  }
  return code;
}

function sortOrderValue(value: unknown, fallback = 100): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw badRequest('Sort order must be a number');
  return Math.trunc(n);
}

// --------------------------------------------------- employee master helpers
/** Find or create a designation/grade/category/status from a label already in use. */
export function ensureMasterValue(kind: EmployeeMasterKind, value: string): any {
  const spec = employeeSpec(kind);
  const text = String(value ?? '').trim();
  if (!text) return null;
  const found = get(
    `SELECT * FROM ${spec.table} WHERE name = ? COLLATE NOCASE OR code = ? COLLATE NOCASE`,
    text,
    text,
  );
  if (found) return found;
  const result = run(
    `INSERT INTO ${spec.table} (code, name, sort_order, is_active) VALUES (?, ?, ?, 1)`,
    uniqueMasterCode(spec, text),
    text,
    500,
  );
  return getMaster(kind, result.lastInsertRowid);
}

function resolveEmployeeMaster(
  kind: EmployeeMasterKind,
  idValue: unknown,
  textValue: unknown,
  createMissing: boolean,
): { id: number | null; text: string | null } {
  const spec = employeeSpec(kind);
  const hasId = idValue !== undefined && idValue !== null && idValue !== '';
  if (hasId) {
    const row = get(`SELECT * FROM ${spec.table} WHERE id = ?`, Number(idValue));
    if (!row) throw badRequest(`Selected ${spec.label} no longer exists`);
    return { id: row.id, text: spec.display(row) };
  }
  const text = String(textValue ?? '').trim();
  if (!text) return { id: null, text: null };
  const row = get(
    `SELECT * FROM ${spec.table} WHERE name = ? COLLATE NOCASE OR code = ? COLLATE NOCASE`,
    text,
    text,
  );
  if (row) return { id: row.id, text: spec.display(row) };
  if (createMissing) {
    const created = ensureMasterValue(kind, text);
    return { id: created.id, text: spec.display(created) };
  }
  return { id: null, text };
}

/**
 * Resolve the four list-driven employee fields from either a master id or the
 * legacy text. The text columns stay on the employee row as the display value,
 * while the ids are the authoritative reference used by Master Data.
 */
export function resolveEmployeeRefs(
  input: any,
  opts: { createMissing?: boolean } = {},
): {
  designationId: number | null;
  designation: string | null;
  gradeId: number | null;
  grade: string | null;
  categoryId: number | null;
  category: string;
  statusId: number | null;
  status: string;
} {
  const createMissing = opts.createMissing === true;
  const designation = resolveEmployeeMaster(
    'designations',
    input?.designationId ?? input?.designation_id,
    input?.designation,
    createMissing,
  );
  const grade = resolveEmployeeMaster('grades', input?.gradeId ?? input?.grade_id, input?.grade, createMissing);
  const category = resolveEmployeeMaster(
    'employee-categories',
    input?.categoryId ?? input?.category_id,
    input?.category ?? 'Permanent',
    createMissing,
  );
  const status = resolveEmployeeMaster(
    'employee-statuses',
    input?.statusId ?? input?.status_id,
    input?.status ?? 'active',
    createMissing,
  );
  return {
    designationId: designation.id,
    designation: designation.text,
    gradeId: grade.id,
    grade: grade.text,
    categoryId: category.id,
    category: category.text ?? 'Permanent',
    statusId: status.id,
    status: status.text ?? 'active',
  };
}

/**
 * Create a master row for every designation/grade/category/status text already
 * stored on an employee and fill the reference columns that are still empty.
 * Used after a demo seed, a backup restore, or any legacy write.
 */
export function ensureEmployeeMasterRefs(): void {
  for (const kind of Object.keys(EMPLOYEE_MASTER_SPECS) as EmployeeMasterKind[]) {
    const spec = employeeSpec(kind);
    const values = all<{ value: string }>(
      `SELECT DISTINCT TRIM(${spec.textColumn}) AS value FROM employees WHERE TRIM(COALESCE(${spec.textColumn}, '')) <> ''`,
    );
    for (const row of values) ensureMasterValue(kind, row.value);
    run(
      `UPDATE employees
          SET ${spec.idColumn} = (SELECT m.id FROM ${spec.table} m
                                   WHERE m.name = employees.${spec.textColumn} COLLATE NOCASE
                                      OR m.code = employees.${spec.textColumn} COLLATE NOCASE)
        WHERE ${spec.idColumn} IS NULL AND TRIM(COALESCE(${spec.textColumn}, '')) <> ''`,
    );
  }
}

export const ATTENDANCE_CODE_CATEGORIES = [
  'present',
  'absent',
  'off',
  'holiday',
  'leave',
  'exception',
  'duty',
  'other',
] as const;

export function masterKind(value: string): MasterKind {
  const kind = String(value ?? '').trim().toLowerCase();
  if (!(MASTER_KINDS as readonly string[]).includes(kind)) throw notFound('Unknown master data type');
  return kind as MasterKind;
}

const flag = (value: unknown, fallback: number): number => {
  if (value === undefined || value === null || value === '') return fallback;
  return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
};

const dayValue = (value: unknown, label: string, fallback = 0): number => {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1000) throw badRequest(`${label} must be a number of days between 0 and 1000`);
  return Math.round(n * 100) / 100;
};

const countValue = (sql: string, ...params: Array<string | number>): number =>
  get<{ c: number }>(sql, ...params)?.c ?? 0;

// ------------------------------------------------------------------ lists
export function listMaster(kind: MasterKind): any[] {
  switch (kind) {
    case 'departments':
      return all(
        `SELECT d.id, d.code, d.name, d.branch_id, b.name AS branch_name, d.is_active, d.created_at,
                (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id) AS employee_count
           FROM departments d
           LEFT JOIN branches b ON b.id = d.branch_id
          ORDER BY d.name COLLATE NOCASE`,
      );
    case 'branches':
      return all(
        `SELECT b.id, b.code, b.name, b.location, b.is_active, b.created_at,
                (SELECT COUNT(*) FROM departments d WHERE d.branch_id = b.id) AS department_count,
                (SELECT COUNT(*) FROM employees e WHERE e.branch_id = b.id) AS employee_count
           FROM branches b
          ORDER BY b.name COLLATE NOCASE`,
      );
    case 'leave-types':
      return all(
        `SELECT lt.id, lt.code, lt.name, lt.is_paid, lt.entitlement_days, lt.is_active,
                (SELECT COUNT(*) FROM leaves l WHERE l.leave_type_id = lt.id) AS request_count,
                (SELECT COUNT(*) FROM leave_balances b WHERE b.leave_type_id = lt.id) AS balance_count
           FROM leave_types lt
          ORDER BY lt.name COLLATE NOCASE`,
      );
    case 'attendance-codes':
      return all(
        `SELECT c.code, c.name, c.category, c.is_present, c.is_paid, c.paid_factor, c.color, c.sort_order, c.is_active,
                (SELECT COUNT(*) FROM attendance_daily a WHERE a.status_code = c.code) AS usage_count
           FROM attendance_codes c
          ORDER BY c.sort_order, c.code`,
      );
    default: {
      const spec = employeeSpec(kind);
      return all(
        `SELECT m.*, (SELECT COUNT(*) FROM employees e WHERE e.${spec.idColumn} = m.id) AS employee_count
           FROM ${spec.table} m
          ORDER BY m.sort_order, m.name COLLATE NOCASE`,
      );
    }
  }
}

export function getMaster(kind: MasterKind, id: string | number): any {
  switch (kind) {
    case 'departments':
      return get('SELECT * FROM departments WHERE id = ?', Number(id));
    case 'branches':
      return get('SELECT * FROM branches WHERE id = ?', Number(id));
    case 'leave-types':
      return get('SELECT * FROM leave_types WHERE id = ?', Number(id));
    case 'attendance-codes':
      return get('SELECT * FROM attendance_codes WHERE code = ? COLLATE NOCASE', String(id));
    default: {
      const spec = employeeSpec(kind);
      return get(`SELECT * FROM ${spec.table} WHERE id = ?`, Number(id));
    }
  }
}

// ------------------------------------------------------------------ create
export function createMaster(kind: MasterKind, body: any): any {
  switch (kind) {
    case 'departments': {
      const code = str(body?.code, 20).toUpperCase();
      const name = str(body?.name, 100);
      if (!code || !name) throw badRequest('Department code and name are required');
      if (get('SELECT id FROM departments WHERE code = ? COLLATE NOCASE', code)) throw badRequest('Department code already exists');
      const branchId = body?.branchId ? Number(body.branchId) : null;
      if (branchId && !get('SELECT id FROM branches WHERE id = ?', branchId)) throw badRequest('Select a valid branch');
      const result = run(
        'INSERT INTO departments (code, name, branch_id, is_active) VALUES (?, ?, ?, ?)',
        code,
        name,
        branchId,
        flag(body?.isActive, 1),
      );
      return getMaster(kind, result.lastInsertRowid);
    }
    case 'branches': {
      const code = str(body?.code, 20).toUpperCase();
      const name = str(body?.name, 100);
      if (!code || !name) throw badRequest('Branch code and name are required');
      if (get('SELECT id FROM branches WHERE code = ? COLLATE NOCASE', code)) throw badRequest('Branch code already exists');
      const result = run(
        'INSERT INTO branches (code, name, location, is_active) VALUES (?, ?, ?, ?)',
        code,
        name,
        optStr(body?.location, 200),
        flag(body?.isActive, 1),
      );
      return getMaster(kind, result.lastInsertRowid);
    }
    case 'leave-types': {
      const code = str(body?.code, 10).toUpperCase();
      const name = str(body?.name, 80);
      if (!code || !name) throw badRequest('Leave type code and name are required');
      if (get('SELECT id FROM leave_types WHERE code = ? COLLATE NOCASE', code)) throw badRequest('Leave type code already exists');
      const result = run(
        'INSERT INTO leave_types (code, name, is_paid, entitlement_days, is_active) VALUES (?, ?, ?, ?, ?)',
        code,
        name,
        flag(body?.isPaid, 1),
        dayValue(body?.entitlementDays, 'Annual entitlement'),
        flag(body?.isActive, 1),
      );
      return getMaster(kind, result.lastInsertRowid);
    }
    case 'attendance-codes': {
      const code = str(body?.code, 10).toUpperCase();
      const name = str(body?.name, 80);
      if (!code || !name) throw badRequest('Attendance code and name are required');
      if (get('SELECT code FROM attendance_codes WHERE code = ? COLLATE NOCASE', code)) throw badRequest('Attendance code already exists');
      const category = String(body?.category ?? 'other').trim().toLowerCase();
      if (!(ATTENDANCE_CODE_CATEGORIES as readonly string[]).includes(category)) throw badRequest('Select a valid attendance category');
      const paidFactor = Number(body?.paidFactor ?? 1);
      if (!Number.isFinite(paidFactor) || paidFactor < 0 || paidFactor > 10) throw badRequest('Paid factor must be between 0 and 10');
      run(
        `INSERT INTO attendance_codes (code, name, category, is_present, is_paid, paid_factor, color, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        code,
        name,
        category,
        flag(body?.isPresent, 0),
        flag(body?.isPaid, 0),
        Math.round(paidFactor * 100) / 100,
        optStr(body?.color, 20) ?? '#64748b',
        Number.isFinite(Number(body?.sortOrder)) ? Math.trunc(Number(body.sortOrder)) : 100,
        flag(body?.isActive, 1),
      );
      return getMaster(kind, code);
    }
    default: {
      const spec = employeeSpec(kind);
      const name = str(body?.name, 100);
      if (!name) throw badRequest(`The ${spec.label} name is required`);
      if (get(`SELECT id FROM ${spec.table} WHERE name = ? COLLATE NOCASE`, name)) {
        throw badRequest(`A ${spec.label} with this name already exists`);
      }
      const code = body?.code ? uniqueMasterCode(spec, str(body.code, 40)) : uniqueMasterCode(spec, name);
      const result = run(
        `INSERT INTO ${spec.table} (code, name, is_active, sort_order) VALUES (?, ?, ?, ?)`,
        code,
        name,
        flag(body?.isActive, 1),
        sortOrderValue(body?.sortOrder),
      );
      return getMaster(kind, result.lastInsertRowid);
    }
  }
}

// ------------------------------------------------------------------ update
export function updateMaster(kind: MasterKind, id: string | number, body: any): any {
  const before = getMaster(kind, id);
  if (!before) throw notFound('This master record no longer exists');

  switch (kind) {
    case 'departments': {
      const code = body?.code === undefined ? before.code : str(body.code, 20).toUpperCase();
      const name = body?.name === undefined ? before.name : str(body.name, 100);
      if (!code || !name) throw badRequest('Department code and name are required');
      if (get('SELECT id FROM departments WHERE code = ? COLLATE NOCASE AND id <> ?', code, before.id)) throw badRequest('Department code already exists');
      const branchId = body?.branchId === undefined ? before.branch_id : body.branchId ? Number(body.branchId) : null;
      if (branchId && !get('SELECT id FROM branches WHERE id = ?', branchId)) throw badRequest('Select a valid branch');
      run(
        'UPDATE departments SET code = ?, name = ?, branch_id = ?, is_active = ? WHERE id = ?',
        code,
        name,
        branchId,
        flag(body?.isActive, before.is_active),
        before.id,
      );
      return getMaster(kind, before.id);
    }
    case 'branches': {
      const code = body?.code === undefined ? before.code : str(body.code, 20).toUpperCase();
      const name = body?.name === undefined ? before.name : str(body.name, 100);
      if (!code || !name) throw badRequest('Branch code and name are required');
      if (get('SELECT id FROM branches WHERE code = ? COLLATE NOCASE AND id <> ?', code, before.id)) throw badRequest('Branch code already exists');
      run(
        'UPDATE branches SET code = ?, name = ?, location = ?, is_active = ? WHERE id = ?',
        code,
        name,
        body?.location === undefined ? before.location : optStr(body.location, 200),
        flag(body?.isActive, before.is_active),
        before.id,
      );
      return getMaster(kind, before.id);
    }
    case 'leave-types': {
      const name = body?.name === undefined ? before.name : str(body.name, 80);
      if (!name) throw badRequest('Leave type name is required');
      run(
        'UPDATE leave_types SET name = ?, is_paid = ?, entitlement_days = ?, is_active = ? WHERE id = ?',
        name,
        flag(body?.isPaid, before.is_paid),
        dayValue(body?.entitlementDays, 'Annual entitlement', Number(before.entitlement_days)),
        flag(body?.isActive, before.is_active),
        before.id,
      );
      return getMaster(kind, before.id);
    }
    case 'attendance-codes': {
      const name = body?.name === undefined ? before.name : str(body.name, 80);
      if (!name) throw badRequest('Attendance code name is required');
      let category = before.category;
      if (body?.category !== undefined) {
        category = String(body.category).trim().toLowerCase();
        if (!(ATTENDANCE_CODE_CATEGORIES as readonly string[]).includes(category)) throw badRequest('Select a valid attendance category');
      }
      const paidFactor = body?.paidFactor === undefined ? Number(before.paid_factor) : Number(body.paidFactor);
      if (!Number.isFinite(paidFactor) || paidFactor < 0 || paidFactor > 10) throw badRequest('Paid factor must be between 0 and 10');
      run(
        `UPDATE attendance_codes
            SET name = ?, category = ?, is_present = ?, is_paid = ?, paid_factor = ?, color = ?, sort_order = ?, is_active = ?
          WHERE code = ?`,
        name,
        category,
        flag(body?.isPresent, before.is_present),
        flag(body?.isPaid, before.is_paid),
        Math.round(paidFactor * 100) / 100,
        body?.color === undefined ? before.color : optStr(body.color, 20) ?? before.color,
        body?.sortOrder === undefined || !Number.isFinite(Number(body.sortOrder))
          ? before.sort_order
          : Math.trunc(Number(body.sortOrder)),
        flag(body?.isActive, before.is_active),
        before.code,
      );
      return getMaster(kind, before.code);
    }
    default: {
      const spec = employeeSpec(kind);
      const name = body?.name === undefined ? before.name : str(body.name, 100);
      if (!name) throw badRequest(`The ${spec.label} name is required`);
      if (get(`SELECT id FROM ${spec.table} WHERE name = ? COLLATE NOCASE AND id <> ?`, name, before.id)) {
        throw badRequest(`A ${spec.label} with this name already exists`);
      }
      run(
        `UPDATE ${spec.table} SET name = ?, is_active = ?, sort_order = ? WHERE id = ?`,
        name,
        flag(body?.isActive, before.is_active),
        sortOrderValue(body?.sortOrder, Number(before.sort_order)),
        before.id,
      );
      // Keep the display value on existing employees in step with the new
      // label. Statuses store their stable code, so they are left untouched.
      if (kind !== 'employee-statuses' && name !== before.name) {
        run(`UPDATE employees SET ${spec.textColumn} = ? WHERE ${spec.idColumn} = ?`, name, before.id);
      }
      return getMaster(kind, before.id);
    }
  }
}

// ------------------------------------------------------------------ delete
/**
 * Hard delete, allowed only when nothing references the row. The thrown message
 * tells the administrator to deactivate the row instead.
 */
export function deleteMaster(kind: MasterKind, id: string | number): any {
  const before = getMaster(kind, id);
  if (!before) throw notFound('This master record no longer exists');

  switch (kind) {
    case 'departments': {
      const employees = countValue('SELECT COUNT(*) AS c FROM employees WHERE department_id = ?', before.id);
      const movements = countValue(
        'SELECT COUNT(*) AS c FROM employee_movements WHERE from_department_id = ? OR to_department_id = ?',
        before.id,
        before.id,
      );
      if (employees > 0) {
        throw badRequest(`${employees} employee(s) are assigned to this department. Deactivate it instead of deleting it.`);
      }
      if (movements > 0) {
        throw badRequest('This department appears in employee transfer history. Deactivate it instead of deleting it.');
      }
      run('DELETE FROM departments WHERE id = ?', before.id);
      return before;
    }
    case 'branches': {
      const departments = countValue('SELECT COUNT(*) AS c FROM departments WHERE branch_id = ?', before.id);
      const employees = countValue('SELECT COUNT(*) AS c FROM employees WHERE branch_id = ?', before.id);
      if (departments > 0) throw badRequest(`${departments} department(s) belong to this branch. Move them or deactivate the branch instead.`);
      if (employees > 0) throw badRequest(`${employees} employee(s) are assigned to this branch. Deactivate it instead of deleting it.`);
      run('DELETE FROM branches WHERE id = ?', before.id);
      return before;
    }
    case 'leave-types': {
      const requests = countValue('SELECT COUNT(*) AS c FROM leaves WHERE leave_type_id = ?', before.id);
      const balances = countValue('SELECT COUNT(*) AS c FROM leave_balances WHERE leave_type_id = ?', before.id);
      if (requests > 0) throw badRequest(`${requests} leave request(s) use this type. Deactivate it instead of deleting it.`);
      if (balances > 0) throw badRequest('This leave type has employee balance entries. Deactivate it instead of deleting it.');
      run('DELETE FROM leave_types WHERE id = ?', before.id);
      return before;
    }
    case 'attendance-codes': {
      const attendance = countValue('SELECT COUNT(*) AS c FROM attendance_daily WHERE status_code = ? COLLATE NOCASE', before.code);
      const requests = countValue('SELECT COUNT(*) AS c FROM force_attendance WHERE status_code = ? COLLATE NOCASE', before.code);
      const configured = get<{ key: string }>(
        `SELECT key FROM settings WHERE value = ? COLLATE NOCASE AND key IN ('work_on_weekly_off_status', 'holiday_work_status')`,
        before.code,
      );
      if (attendance > 0) throw badRequest(`${attendance} attendance day(s) use this code. Deactivate it instead of deleting it.`);
      if (requests > 0) throw badRequest('Force attendance requests use this code. Deactivate it instead of deleting it.');
      if (configured) throw badRequest(`This code is used by the "${configured.key}" system setting. Choose another code there first, or deactivate it.`);
      run('DELETE FROM attendance_codes WHERE code = ?', before.code);
      return before;
    }
    default: {
      const spec = employeeSpec(kind);
      const stored = spec.display(before);
      const employees = countValue(
        `SELECT COUNT(*) AS c FROM employees WHERE ${spec.idColumn} = ? OR ${spec.textColumn} = ? COLLATE NOCASE`,
        before.id,
        stored,
      );
      if (employees > 0) {
        throw badRequest(`${employees} employee(s) use this ${spec.label}. Deactivate it instead of deleting it.`);
      }
      if (kind === 'employee-statuses' && ['active', 'inactive', 'separated'].includes(String(before.code).toLowerCase())) {
        throw badRequest('This is a built-in employee status used by attendance and employee records. Deactivate it instead of deleting it.');
      }
      run(`DELETE FROM ${spec.table} WHERE id = ?`, before.id);
      return before;
    }
  }
}
