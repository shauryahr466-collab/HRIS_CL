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
];