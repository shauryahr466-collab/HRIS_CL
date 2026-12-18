/**
 * Versioned schema migrations. Each entry is applied once inside a transaction
 * and recorded in schema_migrations. Never edit an applied migration - add a new one.
 */
export interface Migration {
  id: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    id: 1,
    name: 'core_schema',
    sql: `
CREATE TABLE roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT,
  is_system INTEGER NOT NULL DEFAULT 0,
  is_super_admin INTEGER NOT NULL DEFAULT 0,
  data_scope TEXT NOT NULL DEFAULT 'all',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE modules (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module_key TEXT NOT NULL,
  action TEXT NOT NULL,
  UNIQUE (module_key, action)
);

CREATE TABLE role_permissions (
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  module_key TEXT NOT NULL,
  action TEXT NOT NULL,
  PRIMARY KEY (role_id, module_key, action)
);

CREATE TABLE role_modules (
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  module_key TEXT NOT NULL,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (role_id, module_key)
);

CREATE TABLE branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  location TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  branch_id INTEGER REFERENCES branches(id),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  break_minutes INTEGER NOT NULL DEFAULT 0,
  min_hours REAL NOT NULL DEFAULT 8,
  half_day_hours REAL NOT NULL DEFAULT 4,
  grace_late_min INTEGER NOT NULL DEFAULT 15,
  grace_early_min INTEGER NOT NULL DEFAULT 0,
  is_overnight INTEGER NOT NULL DEFAULT 0,
  ot_after_minutes INTEGER NOT NULL DEFAULT 30,
  ot_eligible INTEGER NOT NULL DEFAULT 1,
  weekly_offs TEXT NOT NULL DEFAULT '6',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  emp_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  biometric_id TEXT,
  name TEXT NOT NULL,
  branch_id INTEGER REFERENCES branches(id),
  department_id INTEGER REFERENCES departments(id),
  section TEXT,
  designation TEXT,
  grade TEXT,
  category TEXT NOT NULL DEFAULT 'Permanent',
  status TEXT NOT NULL DEFAULT 'active',
  doj TEXT,
  dol TEXT,
  supervisor_id INTEGER REFERENCES employees(id),
  hod_id INTEGER REFERENCES employees(id),
  shift_id INTEGER REFERENCES shifts(id),
  phone TEXT,
  email TEXT,
  address TEXT,
  remarks TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX ux_employees_biometric ON employees(biometric_id) WHERE biometric_id IS NOT NULL AND biometric_id <> '';
CREATE INDEX ix_employees_dept ON employees(department_id);
CREATE INDEX ix_employees_status ON employees(status);
CREATE INDEX ix_employees_name ON employees(name);

CREATE TABLE employee_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  kind TEXT NOT NULL,
  from_department_id INTEGER REFERENCES departments(id),
  to_department_id INTEGER REFERENCES departments(id),
  effective_date TEXT NOT NULL,
  reason TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE holidays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'public',
  is_paid INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE leave_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  is_paid INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE leaves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id),
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  days REAL NOT NULL DEFAULT 1,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  applied_by INTEGER,
  approved_by INTEGER,
  approved_at TEXT,
  remarks TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_leaves_emp_dates ON leaves(employee_id, from_date, to_date);

CREATE TABLE roster (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  date TEXT NOT NULL,
  shift_id INTEGER REFERENCES shifts(id),
  is_week_off INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_by INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (employee_id, date)
);
CREATE INDEX ix_roster_date ON roster(date);

CREATE TABLE attendance_codes (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',
  is_present INTEGER NOT NULL DEFAULT 0,
  is_paid INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#64748b',
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  serial_number TEXT NOT NULL UNIQUE,
  ip TEXT,
  port INTEGER NOT NULL DEFAULT 4370,
  comm_key TEXT NOT NULL DEFAULT '0',
  location TEXT,
  model TEXT,
  protocol TEXT NOT NULL DEFAULT 'pull',
  branch_id INTEGER REFERENCES branches(id),
  sync_interval_minutes INTEGER NOT NULL DEFAULT 5,
  overlap_minutes INTEGER NOT NULL DEFAULT 120,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  connection_status TEXT NOT NULL DEFAULT 'unknown',
  last_status_at TEXT,
  last_sync_at TEXT,
  last_error TEXT,
  total_downloaded INTEGER NOT NULL DEFAULT 0,
  next_sync_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE device_sync_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  fetched INTEGER NOT NULL DEFAULT 0,
  inserted INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  unmatched INTEGER NOT NULL DEFAULT 0,
  message TEXT
);
CREATE INDEX ix_sync_logs_device ON device_sync_logs(device_id, started_at);

CREATE TABLE raw_punches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER REFERENCES devices(id),
  device_user_id TEXT NOT NULL,
  biometric_id TEXT,
  employee_id INTEGER REFERENCES employees(id),
  punch_time TEXT NOT NULL,
  punch_date TEXT NOT NULL,
  punch_type TEXT,
  verify_type TEXT,
  status_code TEXT,
  fingerprint TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'device',
  import_batch_id INTEGER,
  raw_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_punch_date ON raw_punches(punch_date);
CREATE INDEX ix_punch_emp_date ON raw_punches(employee_id, punch_date);
CREATE INDEX ix_punch_bio_date ON raw_punches(biometric_id, punch_date);
CREATE INDEX ix_punch_device ON raw_punches(device_id);

CREATE TABLE attendance_daily (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  work_date TEXT NOT NULL,
  shift_id INTEGER REFERENCES shifts(id),
  status_code TEXT NOT NULL DEFAULT 'A',
  first_in TEXT,
  last_out TEXT,
  worked_minutes INTEGER NOT NULL DEFAULT 0,
  ot_minutes INTEGER NOT NULL DEFAULT 0,
  late_minutes INTEGER NOT NULL DEFAULT 0,
  early_minutes INTEGER NOT NULL DEFAULT 0,
  punch_count INTEGER NOT NULL DEFAULT 0,
  is_manual INTEGER NOT NULL DEFAULT 0,
  is_force INTEGER NOT NULL DEFAULT 0,
  is_locked INTEGER NOT NULL DEFAULT 0,
  remarks TEXT,
  source TEXT NOT NULL DEFAULT 'auto',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX ix_att_date ON attendance_daily(work_date);
CREATE INDEX ix_att_status ON attendance_daily(status_code);

CREATE TABLE recon_daily (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  work_date TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'draft',
  supervisor_by INTEGER,
  supervisor_at TEXT,
  hod_by INTEGER,
  hod_at TEXT,
  hr_by INTEGER,
  hr_at TEXT,
  finalized_by INTEGER,
  finalized_at TEXT,
  is_locked INTEGER NOT NULL DEFAULT 0,
  reopen_reason TEXT,
  remarks TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX ix_recon_date_stage ON recon_daily(work_date, stage);

CREATE TABLE attendance_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  work_date TEXT NOT NULL,
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  reason TEXT NOT NULL,
  user_id INTEGER,
  username TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE force_attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  work_date TEXT NOT NULL,
  in_time TEXT,
  out_time TEXT,
  status_code TEXT NOT NULL DEFAULT 'FA',
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  requested_by INTEGER,
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_by INTEGER,
  decided_at TEXT,
  decision_remarks TEXT
);
CREATE INDEX ix_force_emp_date ON force_attendance(employee_id, work_date);

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  employee_id INTEGER REFERENCES employees(id),
  is_active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT
);
CREATE INDEX ix_sessions_user ON sessions(user_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by INTEGER
);

CREATE TABLE import_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL,
  mapping_json TEXT NOT NULL,
  options_json TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  stored_path TEXT,
  mapping_json TEXT,
  template_id INTEGER,
  total_rows INTEGER NOT NULL DEFAULT 0,
  inserted INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'preview',
  error_json TEXT,
  result_json TEXT,
  created_by INTEGER,
  username TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);
CREATE INDEX ix_import_hash ON import_batches(file_hash);

CREATE TABLE export_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  format TEXT NOT NULL,
  filters_json TEXT,
  row_count INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER,
  username TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  username TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  record_type TEXT,
  record_id TEXT,
  before_json TEXT,
  after_json TEXT,
  remarks TEXT,
  ip TEXT
);
CREATE INDEX ix_audit_created ON audit_logs(created_at);
CREATE INDEX ix_audit_module ON audit_logs(module);
CREATE INDEX ix_audit_user ON audit_logs(user_id);

CREATE TABLE backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'manual',
  integrity TEXT,
  status TEXT NOT NULL DEFAULT 'ok',
  created_by INTEGER,
  username TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE device_push_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_serial TEXT NOT NULL,
  command TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  delivered_at TEXT
);
`,
  },
  {
    id: 3,
    name: 'company_policy_codes_and_buffers',
    sql: `
ALTER TABLE shifts ADD COLUMN in_buffer_minutes INTEGER NOT NULL DEFAULT 360;
ALTER TABLE shifts ADD COLUMN out_buffer_minutes INTEGER NOT NULL DEFAULT 240;
ALTER TABLE employees ADD COLUMN ot_eligible INTEGER;
UPDATE settings SET value = 'PWO' WHERE key = 'work_on_weekly_off_status' AND value = 'P';
UPDATE settings SET value = 'PPH' WHERE key = 'holiday_work_status' AND value = 'PH';
`,
  },
  {
    id: 4,
    name: 'overtime_reconciliation',
    sql: `
CREATE TABLE overtime_recon (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  work_date TEXT NOT NULL,
  bio_ot_minutes INTEGER NOT NULL DEFAULT 0,
  supervisor_ot_minutes INTEGER NOT NULL DEFAULT 0,
  gate_pass_minutes INTEGER NOT NULL DEFAULT 0,
  final_ot_minutes INTEGER NOT NULL DEFAULT 0,
  saving_minutes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  remarks TEXT,
  approval_remarks TEXT,
  reopen_reason TEXT,
  approved_by INTEGER REFERENCES users(id),
  approved_at TEXT,
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX ix_ot_recon_date ON overtime_recon(work_date, status);

-- Grant the new module to roles that already exist on upgraded databases. New
-- databases receive these from SEED_ROLES when the roles are created.
INSERT OR IGNORE INTO role_permissions (role_id, module_key, action)
SELECT r.id, 'ot_reconciliation', g.action
  FROM roles r
  JOIN (
    SELECT 'HR Administrator' AS role_name, 'view' AS action UNION ALL
    SELECT 'HR Administrator', 'edit' UNION ALL
    SELECT 'HR Administrator', 'export' UNION ALL
    SELECT 'HR Administrator', 'approve' UNION ALL
    SELECT 'HR Administrator', 'reject' UNION ALL
    SELECT 'HR Officer', 'view' UNION ALL
    SELECT 'HR Officer', 'edit' UNION ALL
    SELECT 'HR Officer', 'export' UNION ALL
    SELECT 'Supervisor', 'view' UNION ALL
    SELECT 'Supervisor', 'edit' UNION ALL
    SELECT 'Department HOD', 'view' UNION ALL
    SELECT 'Department HOD', 'edit' UNION ALL
    SELECT 'Department HOD', 'approve' UNION ALL
    SELECT 'Department HOD', 'reject' UNION ALL
    SELECT 'Payroll User', 'view' UNION ALL
    SELECT 'Payroll User', 'export' UNION ALL
    SELECT 'Management Viewer', 'view' UNION ALL
    SELECT 'Auditor / Read Only', 'view' UNION ALL
    SELECT 'Auditor / Read Only', 'export'
  ) g ON g.role_name = r.name;
`,
  },
  {
    id: 2,
    name: 'adms_heartbeats',
    sql: `
ALTER TABLE attendance_codes ADD COLUMN paid_factor REAL NOT NULL DEFAULT 1;

CREATE TABLE adms_heartbeats (
  device_serial TEXT PRIMARY KEY,
  last_seen_at TEXT NOT NULL,
  ip TEXT,
  firmware TEXT,
  push_version TEXT,
  last_table TEXT
);
`,
  },
  {
    id: 5,
    name: 'leave_entitlements_and_balances',
    sql: `
-- Annual entitlement per leave type. 0 means the type is not balance-tracked
-- (for example leave without pay). Values are defaults and stay editable.
ALTER TABLE leave_types ADD COLUMN entitlement_days REAL NOT NULL DEFAULT 0;

UPDATE leave_types SET entitlement_days = 12 WHERE code IN ('CL', 'SL');
UPDATE leave_types SET entitlement_days = 30 WHERE code = 'AL';
UPDATE leave_types SET entitlement_days = 98 WHERE code = 'ML';

-- Per-employee, per-BS-year ledger. Taken and pending days are derived from
-- leaves, so only the entitlement, carry forward and manual adjustment live here.
CREATE TABLE leave_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id),
  bs_year INTEGER NOT NULL,
  entitlement_days REAL NOT NULL DEFAULT 0,
  carry_forward_days REAL NOT NULL DEFAULT 0,
  adjustment_days REAL NOT NULL DEFAULT 0,
  remarks TEXT,
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (employee_id, leave_type_id, bs_year)
);
CREATE INDEX ix_leave_balances_year ON leave_balances(bs_year, leave_type_id);
`,
  },
  {
    id: 6,
    name: 'employee_master_references',
    sql: `
-- Designations, grades, employment categories and employee statuses become
-- list-driven masters. The legacy text columns on employees are kept as the
-- display/search value and are backfilled from these rows, so every existing
-- screen, report and export shows exactly what it showed before.
CREATE TABLE designations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE grades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE employee_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE employee_statuses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The code is the value stored in employees.status and compared by the
  -- attendance and payroll logic; the name is only the label shown in the UI.
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The two hard-coded lists that lived in the employee route/UI.
INSERT OR IGNORE INTO employee_categories (code, name, sort_order) VALUES
  ('PERMANENT', 'Permanent', 1),
  ('CONTRACT', 'Contract', 2),
  ('TRAINEE', 'Trainee', 3),
  ('APPRENTICE', 'Apprentice', 4),
  ('PART-TIME', 'Part Time', 5),
  ('CONSULTANT', 'Consultant', 6);

INSERT OR IGNORE INTO employee_statuses (code, name, sort_order) VALUES
  ('active', 'Active', 1),
  ('inactive', 'Inactive', 2),
  ('separated', 'Separated', 3);

-- Every distinct value already stored on an employee becomes a master row.
INSERT OR IGNORE INTO designations (code, name)
SELECT UPPER(REPLACE(TRIM(designation), ' ', '-')), TRIM(designation)
  FROM employees
 WHERE TRIM(COALESCE(designation, '')) <> ''
 GROUP BY TRIM(designation) COLLATE NOCASE;

INSERT OR IGNORE INTO grades (code, name)
SELECT UPPER(REPLACE(TRIM(grade), ' ', '-')), TRIM(grade)
  FROM employees
 WHERE TRIM(COALESCE(grade, '')) <> ''
 GROUP BY TRIM(grade) COLLATE NOCASE;

INSERT OR IGNORE INTO employee_categories (code, name)
SELECT UPPER(REPLACE(TRIM(category), ' ', '-')), TRIM(category)
  FROM employees
 WHERE TRIM(COALESCE(category, '')) <> ''
 GROUP BY TRIM(category) COLLATE NOCASE;

INSERT OR IGNORE INTO employee_statuses (code, name)
SELECT LOWER(TRIM(status)), TRIM(status)
  FROM employees
 WHERE TRIM(COALESCE(status, '')) <> ''
 GROUP BY LOWER(TRIM(status));

ALTER TABLE employees ADD COLUMN designation_id INTEGER REFERENCES designations(id);
ALTER TABLE employees ADD COLUMN grade_id INTEGER REFERENCES grades(id);
ALTER TABLE employees ADD COLUMN category_id INTEGER REFERENCES employee_categories(id);
ALTER TABLE employees ADD COLUMN status_id INTEGER REFERENCES employee_statuses(id);

UPDATE employees
   SET designation_id = (SELECT d.id FROM designations d WHERE d.name = employees.designation COLLATE NOCASE)
 WHERE designation_id IS NULL AND TRIM(COALESCE(designation, '')) <> '';

UPDATE employees
   SET grade_id = (SELECT g.id FROM grades g WHERE g.name = employees.grade COLLATE NOCASE)
 WHERE grade_id IS NULL AND TRIM(COALESCE(grade, '')) <> '';

UPDATE employees
   SET category_id = (SELECT c.id FROM employee_categories c WHERE c.name = employees.category COLLATE NOCASE)
 WHERE category_id IS NULL AND TRIM(COALESCE(category, '')) <> '';

UPDATE employees
   SET status_id = (SELECT s.id FROM employee_statuses s
                     WHERE s.code = employees.status COLLATE NOCASE OR s.name = employees.status COLLATE NOCASE)
 WHERE status_id IS NULL AND TRIM(COALESCE(status, '')) <> '';

CREATE INDEX ix_employees_designation ON employees(designation_id);
CREATE INDEX ix_employees_grade ON employees(grade_id);
CREATE INDEX ix_employees_category ON employees(category_id);
`,
  },
  {
    id: 7,
    name: 'device_integration_details',
    sql: `
-- On-site details that decide which ZKTeco SDK/protocol to use. They are
-- filled in per terminal from the device menu (or captured automatically from
-- an ADMS heartbeat) before a placeholder is enabled.
ALTER TABLE devices ADD COLUMN firmware_version TEXT;
ALTER TABLE devices ADD COLUMN push_version TEXT;
ALTER TABLE devices ADD COLUMN protocol_confirmed INTEGER NOT NULL DEFAULT 0;
-- Superseded by audit_logs; migration 8 drops them again.
ALTER TABLE devices ADD COLUMN confirmed_at TEXT;
ALTER TABLE devices ADD COLUMN confirmed_by TEXT;
`,
  },
  {
    id: 8,
    name: 'enforce_site_details_before_enabling',
    sql: `
-- Who confirmed a terminal on site is already recorded in audit_logs, so the
-- device row keeps only the flag instead of a second copy of time and user.
ALTER TABLE devices DROP COLUMN confirmed_at;
ALTER TABLE devices DROP COLUMN confirmed_by;

-- A real terminal may only be enabled once its exact model, firmware and
-- on-site protocol confirmation are filled in. Turn off any terminal that was
-- enabled before this rule existed so the state matches the rule.
UPDATE devices
   SET is_enabled = 0, updated_at = datetime('now')
 WHERE protocol <> 'simulator' AND is_enabled = 1
   AND (TRIM(COALESCE(model, '')) = ''
        OR TRIM(COALESCE(firmware_version, '')) = ''
        OR protocol_confirmed = 0
        OR (protocol = 'push' AND TRIM(COALESCE(push_version, '')) = ''));
`,
  },
  {
    id: 9,
    name: 'shifts_inherit_grace_policy',
    sql: `
-- The late/early-out grace is a plant-wide policy (Settings → default_grace_late
-- / default_grace_early). A shift stores -1 to mean "follow that policy"; a
-- non-negative value is an explicit per-shift override. Shifts that still carry
-- the original 15/0 defaults are switched to inherit, so changing the policy
-- setting really changes every day's late/early-out calculation.
UPDATE shifts
   SET grace_late_min = -1, grace_early_min = -1
 WHERE grace_late_min = 15 AND grace_early_min = 0;
`,
  },
  {
    id: 10,
    name: 'employee_documents',
    sql: `
-- Documents attached to an employee profile (joining letter, contract, ID
-- proof, certificates). Only the metadata lives in SQLite; the file itself is
-- written to <DATA_DIR>/uploads/employee-docs under a generated name, so the
-- client never controls a path. The original name is kept for download.
CREATE TABLE employee_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT,
  file_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  mime_type TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX ix_employee_documents_employee ON employee_documents(employee_id);
`,
  },
  {
    id: 11,
    name: 'contractors',
    sql: `
-- The three outsource contractors that supply workers to the plant. A worker
-- is linked to one contractor in the next step; own staff stay unlinked. Rules
-- such as present hours, OT and bill components live per contractor in later
-- migrations, so changing one contractor never changes another.
CREATE TABLE contractors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  contact_person TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_contractors_active ON contractors(is_active);

-- Grant the new module to roles that already exist on upgraded databases. New
-- databases receive the same grants from SEED_ROLES when the roles are created.
INSERT OR IGNORE INTO modules (key, name, sort_order) VALUES ('contractors', 'Contractor Master', 21);
INSERT OR IGNORE INTO permissions (module_key, action) VALUES
  ('contractors', 'view'),
  ('contractors', 'create'),
  ('contractors', 'edit'),
  ('contractors', 'delete'),
  ('contractors', 'export');
INSERT OR IGNORE INTO role_modules (role_id, module_key, is_enabled)
SELECT id, 'contractors', 1 FROM roles;
INSERT OR IGNORE INTO role_permissions (role_id, module_key, action)
SELECT r.id, 'contractors', g.action
  FROM roles r
  JOIN (
    SELECT 'HR Administrator' AS role_name, 'view' AS action UNION ALL
    SELECT 'HR Administrator', 'create' UNION ALL
    SELECT 'HR Administrator', 'edit' UNION ALL
    SELECT 'HR Administrator', 'delete' UNION ALL
    SELECT 'HR Administrator', 'export' UNION ALL
    SELECT 'HR Officer', 'view' UNION ALL
    SELECT 'Management Viewer', 'view' UNION ALL
    SELECT 'Auditor / Read Only', 'view'
  ) g ON g.role_name = r.name;
`,
  },
  {
    id: 12,
    name: 'employee_master_contractor_fields',
    sql: `
-- Every worker in this system is a contractor employee. Existing rows are
-- kept and backfilled where the old data allows it; nothing is dropped or
-- rewritten. New columns are nullable so old rows stay valid until HR edits
-- them.
ALTER TABLE employees ADD COLUMN contractor_id INTEGER REFERENCES contractors(id);
ALTER TABLE employees ADD COLUMN work_location TEXT;
ALTER TABLE employees ADD COLUMN skill_category TEXT;
ALTER TABLE employees ADD COLUMN father_name TEXT;
ALTER TABLE employees ADD COLUMN id_document_type TEXT;
ALTER TABLE employees ADD COLUMN id_number TEXT;
ALTER TABLE employees ADD COLUMN bank_account TEXT;
ALTER TABLE employees ADD COLUMN pf_number TEXT;
ALTER TABLE employees ADD COLUMN esi_number TEXT;
ALTER TABLE employees ADD COLUMN daily_wage_rate REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE employees ADD COLUMN verification_remarks TEXT;
ALTER TABLE employees ADD COLUMN verified_by INTEGER REFERENCES users(id);
ALTER TABLE employees ADD COLUMN verified_at TEXT;
ALTER TABLE employees ADD COLUMN biometric_device_id INTEGER REFERENCES devices(id);

CREATE INDEX ix_employees_contractor ON employees(contractor_id);
CREATE INDEX ix_employees_work_location ON employees(work_location);
CREATE INDEX ix_employees_verification ON employees(verification_status);

-- One row per Verify or Reject action, so the full verification history is
-- kept even when the current status changes again.
CREATE TABLE employee_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  remarks TEXT,
  user_id INTEGER REFERENCES users(id),
  username TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_employee_verifications_employee ON employee_verifications(employee_id, created_at);

-- Backfill the new Work Location from the old branch where it is unambiguous.
-- Head Office rows stay NULL and are shown as "Not set" for HR to correct.
UPDATE employees
   SET work_location = (
     SELECT CASE b.code WHEN 'FAC' THEN 'Factory' WHEN 'MINE' THEN 'Mines' END
       FROM branches b WHERE b.id = employees.branch_id
   )
 WHERE work_location IS NULL;

-- Verification is a separate permission from editing the employee record.
INSERT OR IGNORE INTO permissions (module_key, action) VALUES ('employees', 'approve');
INSERT OR IGNORE INTO role_permissions (role_id, module_key, action)
SELECT r.id, 'employees', 'approve'
  FROM roles r
	 WHERE r.name IN ('HR Administrator', 'HR Officer');
`,
  },
  {
    id: 13,
    name: 'contractor_rules_and_official_attendance_codes',
    sql: `
-- Attendance codes are exactly P, A, H, WO, PH, L and FP. Old codes stay in
-- the table and in every stored attendance row; they are shown through the
-- alias map in shared/attendanceCodes.json. Do not rewrite attendance_daily.
INSERT OR IGNORE INTO attendance_codes (code, name, category, is_present, is_paid, paid_factor, color, sort_order)
VALUES
  ('H', 'Half Day', 'present', 1, 1, 0.5, '#ca8a04', 3),
  ('FP', 'Force Present', 'duty', 1, 1, 1, '#c026d3', 7);

UPDATE attendance_codes SET is_active = 1
 WHERE code IN ('P', 'A', 'H', 'WO', 'PH', 'L', 'FP');
UPDATE attendance_codes SET is_active = 0
 WHERE code NOT IN ('P', 'A', 'H', 'WO', 'PH', 'L', 'FP');

-- One rules record per contractor and work location. 'All' is the fallback
-- when the contractor has no rule for Factory or Mines. Nothing is calculated
-- from these values in this step; they are stored for the later bill step.
CREATE TABLE contractor_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contractor_id INTEGER NOT NULL REFERENCES contractors(id) ON DELETE CASCADE,
  work_location TEXT NOT NULL DEFAULT 'All' CHECK (work_location IN ('All','Factory','Mines')),
  attendance_method TEXT NOT NULL DEFAULT 'biometric' CHECK (attendance_method IN ('biometric','sheet','both')),
  present_min_hours REAL NOT NULL DEFAULT 8,
  half_day_min_hours REAL NOT NULL DEFAULT 4,
  grace_minutes INTEGER NOT NULL DEFAULT 15,
  weekly_off_pay REAL NOT NULL DEFAULT 1,
  holiday_pay REAL NOT NULL DEFAULT 1,
  allowed_shift_ids TEXT NOT NULL DEFAULT '[]',
  ot_allowed INTEGER NOT NULL DEFAULT 1,
  ot_min_minutes INTEGER NOT NULL DEFAULT 30,
  ot_rounding INTEGER NOT NULL DEFAULT 15 CHECK (ot_rounding IN (15, 30)),
  ot_rate REAL NOT NULL DEFAULT 1,
  monthly_ot_limit_hours REAL NOT NULL DEFAULT 0,
  wage_basis_json TEXT NOT NULL DEFAULT '{}',
  bill_components_json TEXT NOT NULL DEFAULT '[]',
  pf_percent REAL NOT NULL DEFAULT 0,
  esi_percent REAL NOT NULL DEFAULT 0,
  bonus_percent REAL NOT NULL DEFAULT 0,
  service_charge_percent REAL NOT NULL DEFAULT 0,
  gst_percent REAL NOT NULL DEFAULT 0,
  pf_on TEXT NOT NULL DEFAULT 'basic' CHECK (pf_on IN ('basic','basic_ot')),
  esi_on TEXT NOT NULL DEFAULT 'basic' CHECK (esi_on IN ('basic','basic_ot')),
  bonus_on TEXT NOT NULL DEFAULT 'basic' CHECK (bonus_on IN ('basic','basic_ot')),
  service_charge_on TEXT NOT NULL DEFAULT 'basic' CHECK (service_charge_on IN ('basic','basic_ot')),
  gst_on TEXT NOT NULL DEFAULT 'basic' CHECK (gst_on IN ('basic','basic_ot')),
  leave_paid_json TEXT NOT NULL DEFAULT '[]',
  created_by INTEGER REFERENCES users(id),
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (contractor_id, work_location)
);
CREATE INDEX ix_contractor_rules_contractor ON contractor_rules(contractor_id);
`,
  },
  {
    id: 14,
    name: 'attendance_rule_provenance',
    sql: `
-- Which rule produced each calculated day, and the values that were used. Old
-- rows keep NULL and are shown as "not calculated with rules". No attendance
-- punch or old status is rewritten by this migration.
ALTER TABLE attendance_daily ADD COLUMN rule_id INTEGER REFERENCES contractor_rules(id);
ALTER TABLE attendance_daily ADD COLUMN rule_source TEXT;
ALTER TABLE attendance_daily ADD COLUMN rule_snapshot_json TEXT;
ALTER TABLE attendance_daily ADD COLUMN paid_factor REAL;
ALTER TABLE attendance_daily ADD COLUMN rule_warning TEXT;
`,
  },
  {
    id: 15,
    name: 'attendance_month_locks',
    sql: `
-- One lock per AD year and month. While status is 'locked', no correction,
-- bulk force attendance or reprocessing may change a day in that month.
-- Unlocking keeps who and when in the row and in the audit trail.
CREATE TABLE attendance_month_locks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  status TEXT NOT NULL DEFAULT 'locked' CHECK (status IN ('locked','unlocked')),
  locked_by INTEGER REFERENCES users(id),
  locked_at TEXT,
  unlock_reason TEXT,
  unlocked_by INTEGER REFERENCES users(id),
  unlocked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (year, month)
);
CREATE INDEX ix_attendance_month_locks_period ON attendance_month_locks(year, month, status);
`,
  },
  {
    id: 16,
    name: 'contractor_claims_and_mappings',
    sql: `
-- The contractor's own monthly attendance sheet. One latest claim per
-- contractor and AD month; a new upload replaces the rows of that claim after
-- full validation. The saved mapping means the next upload needs no mapping.
CREATE TABLE contractor_claim_mappings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contractor_id INTEGER NOT NULL UNIQUE REFERENCES contractors(id) ON DELETE CASCADE,
  mapping_json TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE contractor_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contractor_id INTEGER NOT NULL REFERENCES contractors(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  file_name TEXT NOT NULL,
  sheet_name TEXT,
  row_count INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER REFERENCES users(id),
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (contractor_id, year, month)
);
CREATE INDEX ix_contractor_claims_period ON contractor_claims(year, month, contractor_id);

CREATE TABLE contractor_claim_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id INTEGER NOT NULL REFERENCES contractor_claims(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  emp_code_raw TEXT NOT NULL,
  employee_name_raw TEXT,
  work_date TEXT NOT NULL,
  status_code TEXT NOT NULL,
  first_in TEXT,
  last_out TEXT,
  ot_minutes INTEGER,
  paid_days REAL,
  raw_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (claim_id, employee_id, work_date)
);
CREATE INDEX ix_contractor_claim_rows_date ON contractor_claim_rows(claim_id, work_date);
CREATE INDEX ix_contractor_claim_rows_emp ON contractor_claim_rows(employee_id, work_date);
`,
  },
  {
    id: 17,
    name: 'module3_shift_master_and_contractor_settings',
    sql: `
-- Guide shifts: General 08:00-17:00 plus A, B and C. Existing shifts are kept.
INSERT OR IGNORE INTO shifts (code, name, start_time, end_time, break_minutes, min_hours, grace_late_min, grace_early_min, is_overnight, ot_after_minutes, weekly_offs, in_buffer_minutes, out_buffer_minutes)
VALUES ('GENERAL', 'General Shift', '08:00', '17:00', 60, 8, 15, 0, 0, 30, '6', 60, 60);

-- Contractor settings: new fields for Module 3. Old columns stay in place and
-- keep their values. New fields get safe defaults. Nothing is recalculated here.
ALTER TABLE contractor_rules ADD COLUMN weekly_off_days TEXT NOT NULL DEFAULT '[]';
ALTER TABLE contractor_rules ADD COLUMN holiday_calendar TEXT;
ALTER TABLE contractor_rules ADD COLUMN ot_rate_basis TEXT NOT NULL DEFAULT 'basic' CHECK (ot_rate_basis IN ('basic','gross','daily_wage'));
ALTER TABLE contractor_rules ADD COLUMN ot_daily_limit_hours REAL NOT NULL DEFAULT 0;
ALTER TABLE contractor_rules ADD COLUMN ot_approval_role TEXT NOT NULL DEFAULT 'hr';
ALTER TABLE contractor_rules ADD COLUMN daily_wage_rate REAL NOT NULL DEFAULT 0;
ALTER TABLE contractor_rules ADD COLUMN wage_basis TEXT NOT NULL DEFAULT 'calendar' CHECK (wage_basis IN ('calendar','paid_days'));
ALTER TABLE contractor_rules ADD COLUMN bill_includes_pf INTEGER NOT NULL DEFAULT 1;
ALTER TABLE contractor_rules ADD COLUMN bill_includes_esi INTEGER NOT NULL DEFAULT 1;
ALTER TABLE contractor_rules ADD COLUMN bill_includes_bonus INTEGER NOT NULL DEFAULT 1;
ALTER TABLE contractor_rules ADD COLUMN bill_includes_service_charge INTEGER NOT NULL DEFAULT 1;
ALTER TABLE contractor_rules ADD COLUMN bill_includes_gst INTEGER NOT NULL DEFAULT 1;
ALTER TABLE contractor_rules ADD COLUMN paid_leave_days_per_year INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contractor_rules ADD COLUMN sick_leave_days_per_year INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contractor_rules ADD COLUMN leave_allowed_before_unpaid INTEGER NOT NULL DEFAULT 0;

-- Map old weekly off pay into the new day list as a safe default (Saturday).
UPDATE contractor_rules SET weekly_off_days = '[6]' WHERE weekly_off_days = '[]' OR weekly_off_days IS NULL;
`,
  },
  {
    id: 18,
    name: 'module3_holiday_calendar',
    sql: `
ALTER TABLE holidays ADD COLUMN name_np TEXT;
ALTER TABLE holidays ADD COLUMN name_en TEXT;
ALTER TABLE holidays ADD COLUMN locations TEXT NOT NULL DEFAULT 'All';
UPDATE holidays SET name_en = name WHERE name_en IS NULL;
UPDATE holidays SET locations = 'All' WHERE locations IS NULL OR locations = '';
`,
  },
  {
    id: 19,
    name: 'module3_weekly_off',
    sql: `
ALTER TABLE employees ADD COLUMN weekly_off_days TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    id: 20,
    name: 'ot_approver_level',
    sql: `
ALTER TABLE contractor_rules ADD COLUMN ot_approver_level TEXT NOT NULL DEFAULT 'HR Administrator';
`,
  },
  {
    id: 21,
    name: 'module4_users_scope',
    sql: `
ALTER TABLE users ADD COLUMN scope_contractors TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN scope_locations TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN scope_departments TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN failed_login_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_until TEXT;
CREATE TABLE IF NOT EXISTS login_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  user_id INTEGER,
  ip TEXT,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS employee_change_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  requested_by INTEGER NOT NULL,
  field_name TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by INTEGER,
  reviewed_at TEXT,
  remarks TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`,
  },
  {
    id: 22,
    name: 'module5_contractor_bills',
    sql: `
CREATE TABLE IF NOT EXISTS contractor_bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contractor_id INTEGER NOT NULL,
  bs_year INTEGER NOT NULL,
  bs_month INTEGER NOT NULL,
  ad_from TEXT NOT NULL,
  ad_to TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Draft',
  worker_count INTEGER NOT NULL DEFAULT 0,
  total_days REAL NOT NULL DEFAULT 0,
  total_ot_hours REAL NOT NULL DEFAULT 0,
  grand_total REAL NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS contractor_bill_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  changed_by INTEGER,
  changed_at TEXT NOT NULL DEFAULT (datetime('now')),
  remarks TEXT
);
CREATE TABLE IF NOT EXISTS contractor_bill_workers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL,
  employee_id INTEGER NOT NULL,
  paid_days REAL NOT NULL DEFAULT 0,
  ot_hours REAL NOT NULL DEFAULT 0,
  basic REAL NOT NULL DEFAULT 0,
  ot_amount REAL NOT NULL DEFAULT 0,
  pf REAL NOT NULL DEFAULT 0,
  esi REAL NOT NULL DEFAULT 0,
  bonus REAL NOT NULL DEFAULT 0,
  service_charge REAL NOT NULL DEFAULT 0,
  gst REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  biometric_days REAL,
  hr_days REAL,
  claim_days REAL
);
`,
    },
  {
    id: 23,
    name: 'ssf_instead_of_pf_esi',
    sql: `
-- Company uses SSF only. PF and ESI switches default off for every contractor.
-- Existing rules that had PF or ESI on are switched off here; the columns stay
-- in the database for old data but the app no longer uses them.
UPDATE contractor_rules SET bill_includes_pf = 0, bill_includes_esi = 0;

-- SSF and gratuity settings per contractor.
ALTER TABLE contractor_rules ADD COLUMN bill_includes_ssf_employee INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contractor_rules ADD COLUMN bill_includes_ssf_employer INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contractor_rules ADD COLUMN bill_includes_gratuity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contractor_rules ADD COLUMN ssf_employee_percent REAL NOT NULL DEFAULT 11;
ALTER TABLE contractor_rules ADD COLUMN ssf_employer_percent REAL NOT NULL DEFAULT 20;
ALTER TABLE contractor_rules ADD COLUMN gratuity_percent REAL NOT NULL DEFAULT 8.33;

-- SSF and gratuity amounts per bill worker.
ALTER TABLE contractor_bill_workers ADD COLUMN ssf_employee REAL NOT NULL DEFAULT 0;
ALTER TABLE contractor_bill_workers ADD COLUMN ssf_employer REAL NOT NULL DEFAULT 0;
ALTER TABLE contractor_bill_workers ADD COLUMN gratuity REAL NOT NULL DEFAULT 0;
`,
  },
  {
    id: 25,
    name: 'employee_required_hours_and_sandwich',
    sql: `
ALTER TABLE employees ADD COLUMN required_hours_per_day REAL;
ALTER TABLE contractor_rules ADD COLUMN sandwich_weekly_off INTEGER NOT NULL DEFAULT 1;
`,
  },
  {
    id: 26,
    name: 'contractor_worker_sheet_fields',
    sql: `
ALTER TABLE employees ADD COLUMN monthly_gross REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN weekly_off_day TEXT;
ALTER TABLE employees ADD COLUMN asl REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN days_in_month INTEGER NOT NULL DEFAULT 30;
ALTER TABLE employees ADD COLUMN working_hours REAL NOT NULL DEFAULT 8;
ALTER TABLE employees ADD COLUMN payable_days REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN ot_hours REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN adj_hours REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN adj_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN gate_pass_hours REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN allowances REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN advance REAL NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN bank_name TEXT;
ALTER TABLE employees ADD COLUMN account_name TEXT;
ALTER TABLE employees ADD COLUMN account_number TEXT;
ALTER TABLE employees ADD COLUMN pan_number TEXT;
ALTER TABLE employees ADD COLUMN ssf_name TEXT;
ALTER TABLE employees ADD COLUMN ssf_number TEXT;
ALTER TABLE employees ADD COLUMN nationality TEXT;
ALTER TABLE employees ADD COLUMN marital_status TEXT;
ALTER TABLE employees ADD COLUMN ssf_implemented INTEGER NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN centre_code TEXT;
ALTER TABLE employees ADD COLUMN centre_name TEXT;
ALTER TABLE employees ADD COLUMN field_department TEXT;
`,
  },
  {
    id: 27,
    name: 'expanded_attendance_codes',
    sql: `
INSERT OR IGNORE INTO attendance_codes (code, name, category, is_present, is_paid, paid_factor, color, sort_order) VALUES
  ('PPH', 'Present on Paid Holiday', 'present', 1, 1, 1, '#0ea5e9', 8),
  ('P+OT', 'Present with OT', 'present', 1, 1, 1, '#22c55e', 9),
  ('PWO', 'Present on Weekly Off', 'present', 1, 1, 1, '#16a34a', 10),
  ('HD', 'Half Day', 'present', 1, 1, 0.5, '#ca8a04', 11),
  ('A.WO', 'Absent on Weekly Off', 'absent', 0, 0, 0, '#ef4444', 12),
  ('G.WO', 'Granted Weekly Off', 'off', 1, 1, 1, '#64748b', 13),
  ('FW', 'Festival / Weekly Off', 'off', 1, 1, 1, '#64748b', 14),
  ('OT', 'Overtime Only', 'duty', 0, 0, 0, '#f59e0b', 15),
  ('OD', 'On Duty', 'duty', 1, 1, 1, '#3b82f6', 16),
  ('OSBL', 'Off Site Business Leave', 'duty', 1, 1, 1, '#3b82f6', 17),
  ('TMSBL', 'Time Missed Business Leave', 'duty', 1, 1, 1, '#3b82f6', 18),
  ('SBL', 'Sick Business Leave', 'leave', 1, 1, 1, '#06b6d4', 19),
  ('ASL', 'Absent Sick Leave', 'leave', 0, 0, 0, '#ef4444', 20),
  ('NPD', 'No Pay Day', 'absent', 0, 0, 0, '#ef4444', 21),
  ('TDM', 'Time Deduction Missed', 'absent', 0, 0, 0, '#ef4444', 22),
  ('CSL', 'Casual Sick Leave', 'leave', 1, 1, 1, '#06b6d4', 23),
  ('WH', 'Weekly Holiday', 'off', 1, 1, 1, '#64748b', 24),
  ('R', 'Replacement Day', 'present', 1, 1, 1, '#22c55e', 25);
UPDATE attendance_codes SET is_active = 1 WHERE code IN ('P','A','WO','PH','PPH','P+OT','PWO','HD','A.WO','G.WO','FW','OT','OD','OSBL','TMSBL','SBL','ASL','NPD','TDM','CSL','WH','R','H','L','FP');
`,
  },
  {
    id: 28,
    name: 'bill_divisor_and_vat',
    sql: `
ALTER TABLE contractor_rules ADD COLUMN bill_divisor TEXT NOT NULL DEFAULT '30' CHECK (bill_divisor IN ('30','month'));
ALTER TABLE contractor_rules ADD COLUMN bill_includes_vat INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contractor_rules ADD COLUMN vat_percent REAL NOT NULL DEFAULT 13;
ALTER TABLE contractor_bills ADD COLUMN subtotal REAL NOT NULL DEFAULT 0;
ALTER TABLE contractor_bills ADD COLUMN vat REAL NOT NULL DEFAULT 0;
ALTER TABLE contractor_bills ADD COLUMN vat_percent REAL NOT NULL DEFAULT 0;
`,
  },
  {
    id: 29,
    name: 'employee_pay_basis',
    sql: `
ALTER TABLE employees ADD COLUMN pay_basis TEXT NOT NULL DEFAULT 'punch' CHECK (pay_basis IN ('punch','fixed_monthly'));
ALTER TABLE employees ADD COLUMN fixed_pay_days REAL NOT NULL DEFAULT 30;
`,
  },
  {
    id: 30,
    name: 'basic_wage_and_arrears',
    sql: `
ALTER TABLE employees ADD COLUMN basic_wage REAL NOT NULL DEFAULT 12170;
CREATE TABLE IF NOT EXISTS contractor_bill_arrears (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL REFERENCES contractor_bills(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  amount REAL NOT NULL DEFAULT 0,
  source_bs_year INTEGER,
  source_bs_month INTEGER,
  carried_by INTEGER REFERENCES users(id),
  carried_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_contractor_bill_arrears_bill ON contractor_bill_arrears(bill_id, employee_id);
`,
  },
  {
    id: 24,
    name: 'supervisor_ot_and_bio_ot',
    sql: `
-- Keep the biometric OT when a supervisor overrides it.
ALTER TABLE attendance_daily ADD COLUMN bio_ot_minutes INTEGER;
UPDATE attendance_daily SET bio_ot_minutes = ot_minutes WHERE bio_ot_minutes IS NULL;
`,
  },
  {
    id: 31,
    name: 'invoice_service_charge',
    sql: `
ALTER TABLE contractor_rules ADD COLUMN invoice_service_charge_percent REAL NOT NULL DEFAULT 6.5;
ALTER TABLE contractor_bills ADD COLUMN service_charge REAL NOT NULL DEFAULT 0;
ALTER TABLE contractor_bills ADD COLUMN service_charge_percent REAL NOT NULL DEFAULT 0;
`,
  },
  {
    id: 32,
    name: 'per_employee_unit_price_and_global_service_charge',
    sql: `
-- Global Security bills one line per employee at that employee's own monthly unit price.
ALTER TABLE employees ADD COLUMN unit_price REAL NOT NULL DEFAULT 0;
ALTER TABLE contractor_rules ADD COLUMN unit_price REAL NOT NULL DEFAULT 0;
ALTER TABLE contractor_bill_workers ADD COLUMN unit_price REAL NOT NULL DEFAULT 0;
-- The invoice service charge is per contractor: 6.5% for ISTS, 0 for Global Security.
UPDATE contractor_rules SET invoice_service_charge_percent = 0
 WHERE contractor_id IN (SELECT id FROM contractors WHERE code = 'GSS');
`,
  },
  {
    id: 33,
    name: 'contractor_designation_rates',
    sql: `
-- One rate per designation for each contractor. Global Security uses Commander,
-- Shift Commander and Guard. Two of the three share an amount, but each stays
-- a separate editable row.
CREATE TABLE contractor_designation_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contractor_id INTEGER NOT NULL REFERENCES contractors(id) ON DELETE CASCADE,
  designation TEXT NOT NULL,
  rate REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (contractor_id, designation)
);
INSERT OR IGNORE INTO contractor_designation_rates (contractor_id, designation, rate)
  SELECT id, 'Commander', 41753.23 FROM contractors WHERE code = 'GSS';
INSERT OR IGNORE INTO contractor_designation_rates (contractor_id, designation, rate)
  SELECT id, 'Shift Commander', 39653.23 FROM contractors WHERE code = 'GSS';
INSERT OR IGNORE INTO contractor_designation_rates (contractor_id, designation, rate)
  SELECT id, 'Guard', 39653.23 FROM contractors WHERE code = 'GSS';
-- Keep the designation on each stored bill line for the print and export.
ALTER TABLE contractor_bill_workers ADD COLUMN designation TEXT;
`,
  },
  {
    id: 34,
    name: 'overtime_supervisor_entered',
    sql: `
-- A supervisor OT figure exists only when a person entered one. Rows approved
-- without that entry keep bio OT as the final figure and show no sup' figure.
ALTER TABLE overtime_recon ADD COLUMN supervisor_entered INTEGER NOT NULL DEFAULT 1;
`,
  },
  {
    id: 35,
    name: 'sync_log_user',
    sql: `
-- Who started a sync run: a user, or the schedule when nobody is named.
ALTER TABLE device_sync_logs ADD COLUMN user_id INTEGER;
ALTER TABLE device_sync_logs ADD COLUMN username TEXT;
`,
  },
  {
    id: 36,
    name: 'attendance_sheets',
    sql: `
-- One attendance sheet for the whole factory per BS month and contractor.
-- A second upload of the same month replaces the current sheet; the earlier
-- one stays in this table as history (is_current = 0).
CREATE TABLE attendance_sheets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contractor_id INTEGER NOT NULL REFERENCES contractors(id),
  bs_year INTEGER NOT NULL,
  bs_month INTEGER NOT NULL,
  file_name TEXT,
  sheet_name TEXT,
  stored_path TEXT,
  uploaded_by INTEGER REFERENCES users(id),
  username TEXT,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  row_count INTEGER NOT NULL DEFAULT 0,
  matched INTEGER NOT NULL DEFAULT 0,
  unmatched INTEGER NOT NULL DEFAULT 0,
  bad_dates INTEGER NOT NULL DEFAULT 0,
  is_current INTEGER NOT NULL DEFAULT 1,
  replaced_by INTEGER,
  mapping_json TEXT
);
CREATE INDEX ix_attendance_sheets_period ON attendance_sheets(contractor_id, bs_year, bs_month, is_current);

CREATE TABLE attendance_sheet_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id INTEGER NOT NULL REFERENCES attendance_sheets(id) ON DELETE CASCADE,
  row_no INTEGER NOT NULL,
  emp_code TEXT,
  employee_id INTEGER REFERENCES employees(id),
  employee_name TEXT,
  work_date TEXT,
  shift TEXT,
  in_time TEXT,
  out_time TEXT,
  remarks TEXT,
  status TEXT NOT NULL DEFAULT 'matched'
);
CREATE INDEX ix_attendance_sheet_rows_sheet ON attendance_sheet_rows(sheet_id, row_no);
`,
  },
  {
    id: 37,
    name: 'cross_verification',
    sql: `
-- The sheet may carry an OT figure per row, so it can be compared with the machine.
ALTER TABLE attendance_sheet_rows ADD COLUMN ot_minutes INTEGER;

-- One review per employee-day. A flagged day is never fixed automatically; a
-- person accepts the machine, accepts the sheet, or ignores it, with a reason.
CREATE TABLE cross_verification_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contractor_id INTEGER NOT NULL REFERENCES contractors(id),
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  work_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','under_review','resolved','ignored')),
  resolution TEXT,
  flags TEXT,
  remark TEXT,
  resolved_by INTEGER REFERENCES users(id),
  resolved_by_name TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX ix_cross_verification_period ON cross_verification_reviews(contractor_id, work_date, status);
`,
  },
  {
    id: 39,
    name: 'active_missed_punch_codes',
    sql: `
-- The automatic status sets MI (missed IN) and MD (missed OUT) when only one
-- punch exists. HR must see both in the active code master, so turn them on.
UPDATE attendance_codes SET is_active = 1 WHERE code IN ('MI', 'MD');
`,
  },
  {
    id: 38,
    name: 'bill_conclusions',
    sql: `
-- One conclusion per contractor and BS month: what the check changed in the
-- bill. Sign-off order is Draft -> Reviewed -> Locked; Disputed is also allowed.
CREATE TABLE bill_conclusions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contractor_id INTEGER NOT NULL REFERENCES contractors(id),
  bs_year INTEGER NOT NULL,
  bs_month INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Reviewed','Locked','Disputed')),
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_by_name TEXT,
  reviewed_at TEXT,
  reviewed_remark TEXT,
  locked_by INTEGER REFERENCES users(id),
  locked_by_name TEXT,
  locked_at TEXT,
  locked_remark TEXT,
  disputed_by INTEGER REFERENCES users(id),
  disputed_by_name TEXT,
  disputed_at TEXT,
  disputed_remark TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (contractor_id, bs_year, bs_month)
);
`,
  },
  {
    id: 40,
    name: 'half_day_is_half_required_and_gss_12h',
    sql: `
-- Half day means working half of the required hours. The half-day columns
-- stay for old data and are kept equal to half of the required hours.
UPDATE shifts SET half_day_hours = min_hours / 2.0 WHERE half_day_hours <> min_hours / 2.0;
UPDATE contractor_rules SET half_day_min_hours = present_min_hours / 2.0 WHERE half_day_min_hours <> present_min_hours / 2.0;

-- Global Security required hours are 12, so its half day is 6 hours.
UPDATE shifts SET min_hours = 12, half_day_hours = 6 WHERE code IN ('GSD', 'GSN');
UPDATE contractor_rules
   SET present_min_hours = 12, half_day_min_hours = 6
 WHERE contractor_id IN (SELECT id FROM contractors WHERE code = 'GSS');

-- If Global Security has no rule row yet, add an All-location rule with 12
-- required hours and no overtime. Existing Global Security rules stay in place.
INSERT INTO contractor_rules (contractor_id, work_location, present_min_hours, half_day_min_hours, ot_allowed)
SELECT c.id, 'All', 12, 6, 0
  FROM contractors c
 WHERE c.code = 'GSS'
   AND NOT EXISTS (SELECT 1 FROM contractor_rules r WHERE r.contractor_id = c.id);

UPDATE employees
   SET required_hours_per_day = 12
 WHERE contractor_id IN (SELECT id FROM contractors WHERE code = 'GSS')
   AND (required_hours_per_day IS NULL OR required_hours_per_day <> 12);
`,
  },
  {
    id: 41,
    name: 'daily_reconciliation_module',
    sql: `
-- Daily Reconciliation extends the existing daily summary table (attendance_daily)
-- instead of creating a second attendance store. One row per (employee_id, work_date)
-- already exists; the new columns hold the reconciliation fields.
ALTER TABLE attendance_daily ADD COLUMN shift_code TEXT;
ALTER TABLE attendance_daily ADD COLUMN reason_code TEXT;
ALTER TABLE attendance_daily ADD COLUMN action_state TEXT NOT NULL DEFAULT 'Pending';
ALTER TABLE attendance_daily ADD COLUMN hr_note TEXT;

-- Rows already locked by the approval workflow show as Locked in the module.
UPDATE attendance_daily SET action_state = 'Locked' WHERE is_locked = 1;

CREATE INDEX IF NOT EXISTS idx_da_date_status_action ON attendance_daily (work_date, status_code, action_state);
CREATE INDEX IF NOT EXISTS idx_da_date_action ON attendance_daily (work_date, action_state);

-- Status codes used only by the daily reconciliation screen. They stay inactive
-- so other screens keep showing only the official attendance codes.
INSERT OR IGNORE INTO attendance_codes (code, name, category, is_present, is_paid, paid_factor, color, sort_order, is_active) VALUES
  ('LATE', 'Late', 'present', 1, 1, 1, '#f59e0b', 110, 0),
  ('WFH', 'Work From Home', 'present', 1, 1, 1, '#0ea5e9', 111, 0),
  ('CO', 'Comp Off', 'present', 1, 1, 1, '#8b5cf6', 112, 0);

-- Configurable defaults for the daily reconciliation rules. 9 hours matches the
-- standard 09:00-18:00 preset shifts; half day is half of the full shift.
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('recon_grace_minutes', '15'),
  ('recon_full_shift_hours', '9'),
  ('recon_half_day_hours', '4.5');
`,
  },
];
