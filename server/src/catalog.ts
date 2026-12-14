export interface ModuleDef {
  key: string;
  name: string;
  sort: number;
}

/** Module registry. New HR modules can be added here and in the UI navigation. */
export const MODULES: ModuleDef[] = [
  { key: 'dashboard', name: 'Dashboard', sort: 1 },
  { key: 'employees', name: 'Employee Master', sort: 2 },
  { key: 'contractors', name: 'Contractor Master', sort: 21 },
  { key: 'devices', name: 'ZKTeco Device Management', sort: 3 },
  { key: 'biometric', name: 'Biometric Attendance', sort: 4 },
  { key: 'processing', name: 'Attendance Processing', sort: 5 },
  { key: 'reconciliation', name: 'Daily Attendance Reconciliation', sort: 6 },
  { key: 'ot_reconciliation', name: 'Overtime Reconciliation', sort: 20 },
  { key: 'late_early', name: 'Late-In / Early-Out Analysis', sort: 7 },
  { key: 'shifts', name: 'Shift Master', sort: 8 },
  { key: 'roster', name: 'Shift Roster', sort: 9 },
  { key: 'leaves', name: 'Leave Management', sort: 10 },
  { key: 'force_attendance', name: 'Force Attendance Management', sort: 11 },
  { key: 'muster', name: 'Monthly Muster Roll', sort: 12 },
  { key: 'reports', name: 'Attendance Reports', sort: 13 },
  { key: 'import_export', name: 'Excel Import / Export', sort: 14 },
  { key: 'users', name: 'User Management', sort: 15 },
  { key: 'roles', name: 'Role & Permission Management', sort: 16 },
  { key: 'audit', name: 'Audit Trail', sort: 17 },
  { key: 'backup', name: 'Database Backup & Restore', sort: 18 },
  { key: 'settings', name: 'System Configuration', sort: 19 },
];

export const ACTIONS = [
  'view',
  'create',
  'edit',
  'delete',
  'import',
  'export',
  'approve',
  'reject',
  'reopen',
  'finalize',
  'restore',
  'configure',
  'manage_users',
] as const;

export type Action = (typeof ACTIONS)[number];

const ACTIONS_BY_MODULE: Record<string, Action[]> = {
  dashboard: ['view'],
  employees: ['view', 'create', 'edit', 'delete', 'import', 'export', 'approve'],
  contractors: ['view', 'create', 'edit', 'delete', 'export'],
  devices: ['view', 'create', 'edit', 'delete', 'configure'],
  biometric: ['view', 'import', 'export', 'delete'],
  processing: ['view', 'edit', 'configure'],
  reconciliation: ['view', 'edit', 'import', 'export', 'approve', 'reject', 'reopen', 'finalize'],
  ot_reconciliation: ['view', 'edit', 'export', 'approve', 'reject'],
  late_early: ['view', 'export'],
  shifts: ['view', 'create', 'edit', 'delete', 'configure'],
  roster: ['view', 'create', 'edit', 'delete', 'import', 'export', 'approve'],
  leaves: ['view', 'create', 'edit', 'delete', 'approve', 'reject'],
  force_attendance: ['view', 'create', 'edit', 'delete', 'approve', 'reject'],
  muster: ['view', 'edit', 'import', 'export', 'finalize'],
  reports: ['view', 'export'],
  import_export: ['view', 'import', 'export', 'configure'],
  users: ['view', 'create', 'edit', 'delete', 'manage_users'],
  roles: ['view', 'create', 'edit', 'delete', 'configure'],
  audit: ['view', 'export'],
  backup: ['view', 'create', 'restore', 'configure'],
  settings: ['view', 'configure'],
};

export function moduleActions(moduleKey: string): Action[] {
  return ACTIONS_BY_MODULE[moduleKey] ?? ['view'];
}

export interface SeedRole {
  name: string;
  description: string;
  isSystem: boolean;
  isSuperAdmin: boolean;
  dataScope: 'all' | 'own_department' | 'own_team';
  /** module key -> actions, or "*" for every permission */
  permissions: Record<string, Action[]> | '*';
}

const hrAdminModules: Record<string, Action[]> = {
  dashboard: ['view'],
  employees: ['view', 'create', 'edit', 'delete', 'import', 'export', 'approve'],
  contractors: ['view', 'create', 'edit', 'delete', 'export'],
  devices: ['view', 'create', 'edit', 'delete', 'configure'],
  biometric: ['view', 'import', 'export', 'delete'],
  processing: ['view', 'edit', 'configure'],
  reconciliation: ['view', 'edit', 'import', 'export', 'approve', 'reject', 'reopen', 'finalize'],
  ot_reconciliation: ['view', 'edit', 'export', 'approve', 'reject'],
  late_early: ['view', 'export'],
  shifts: ['view', 'create', 'edit', 'delete', 'configure'],
  roster: ['view', 'create', 'edit', 'delete', 'import', 'export', 'approve'],
  leaves: ['view', 'create', 'edit', 'delete', 'approve', 'reject'],
  force_attendance: ['view', 'create', 'edit', 'delete', 'approve', 'reject'],
  muster: ['view', 'edit', 'import', 'export', 'finalize'],
  reports: ['view', 'export'],
  import_export: ['view', 'import', 'export', 'configure'],
  users: ['view'],
  audit: ['view', 'export'],
  backup: ['view', 'create'],
  settings: ['view'],
};

const hrOfficerModules: Record<string, Action[]> = {
  dashboard: ['view'],
  employees: ['view', 'create', 'edit', 'import', 'export', 'approve'],
  contractors: ['view'],
  biometric: ['view', 'export'],
  processing: ['view'],
  reconciliation: ['view', 'edit', 'import', 'export'],
  ot_reconciliation: ['view', 'edit', 'export'],
  late_early: ['view', 'export'],
  shifts: ['view'],
  roster: ['view', 'create', 'edit', 'import', 'export'],
  leaves: ['view', 'create', 'edit'],
  force_attendance: ['view', 'create'],
  muster: ['view', 'edit', 'import', 'export'],
  reports: ['view', 'export'],
  import_export: ['view', 'import', 'export'],
  audit: ['view'],
};

const supervisorModules: Record<string, Action[]> = {
  dashboard: ['view'],
  employees: ['view'],
  reconciliation: ['view', 'edit', 'approve'],
  ot_reconciliation: ['view', 'edit'],
  late_early: ['view', 'export'],
  roster: ['view'],
  leaves: ['view', 'approve', 'reject'],
  force_attendance: ['view', 'create'],
  muster: ['view'],
  reports: ['view'],
};

const hodModules: Record<string, Action[]> = {
  ...supervisorModules,
  reconciliation: ['view', 'edit', 'approve', 'reject', 'finalize'],
  ot_reconciliation: ['view', 'edit', 'approve', 'reject'],
  force_attendance: ['view', 'create', 'approve', 'reject'],
};

export const SEED_ROLES: SeedRole[] = [
  {
    name: 'Super Admin',
    description: 'Unrestricted access to every module, permission and system setting.',
    isSystem: true,
    isSuperAdmin: true,
    dataScope: 'all',
    permissions: '*',
  },
  {
    name: 'HR Administrator',
    description: 'Full HR operations including masters, reconciliation, muster and devices.',
    isSystem: true,
    isSuperAdmin: false,
    dataScope: 'all',
    permissions: hrAdminModules,
  },
  {
    name: 'HR Officer',
    description: 'Day to day attendance entry, imports and reconciliation preparation.',
    isSystem: true,
    isSuperAdmin: false,
    dataScope: 'all',
    permissions: hrOfficerModules,
  },
  {
    name: 'Supervisor',
    description: 'Reviews and approves attendance for employees reporting to them.',
    isSystem: true,
    isSuperAdmin: false,
    dataScope: 'own_team',
    permissions: supervisorModules,
  },
  {
    name: 'Department HOD',
    description: 'Approves attendance for their department.',
    isSystem: true,
    isSuperAdmin: false,
    dataScope: 'own_department',
    permissions: hodModules,
  },
  {
    name: 'Payroll User',
    description: 'Reads approved attendance and muster data for payroll processing.',
    isSystem: true,
    isSuperAdmin: false,
    dataScope: 'all',
    permissions: {
      dashboard: ['view'],
      employees: ['view', 'export'],
      reconciliation: ['view', 'export'],
      ot_reconciliation: ['view', 'export'],
      muster: ['view', 'export'],
      reports: ['view', 'export'],
      late_early: ['view', 'export'],
      leaves: ['view'],
    },
  },
  {
    name: 'Management Viewer',
    description: 'View-only dashboards, muster rolls and reports.',
    isSystem: true,
    isSuperAdmin: false,
    dataScope: 'all',
    permissions: {
      dashboard: ['view'],
      contractors: ['view'],
      muster: ['view', 'export'],
      reports: ['view', 'export'],
      late_early: ['view'],
      reconciliation: ['view'],
      ot_reconciliation: ['view'],
    },
  },
  {
    name: 'Security Head',
    description: 'Views devices, punches and muster. No wages, salary, contractor rules, settings or bills.',
    isSystem: true,
    isSuperAdmin: false,
    dataScope: 'all',
    permissions: {
      dashboard: ['view'],
      devices: ['view'],
      biometric: ['view'],
      muster: ['view'],
    },
  },
  {
    name: 'Auditor / Read Only',
    description: 'Read-only access to all records plus audit history visibility.',
    isSystem: true,
    isSuperAdmin: false,
    dataScope: 'all',
    permissions: Object.fromEntries(
      MODULES.map((m) => [m.key, ['view', ...(m.key === 'audit' ? ['export'] : [])] as Action[]]),
    ),
  },
];

/**
 * Attendance codes used by the plant's existing muster sheet.
 * P, PWO, P+OT, PPH, A, WO, PH, L, MI, MD, SPF and REVIEW are the company's own codes;
 * OD/FD/FA/HD/UL remain available for other HR cases. All codes are configurable.
 */
export const SEED_ATTENDANCE_CODES = [
  // The seven official codes shown everywhere.
  { code: 'P', name: 'Present', category: 'present', is_present: 1, is_paid: 1, paid_factor: 1, color: '#16a34a', sort: 1 },
  { code: 'A', name: 'Absent', category: 'absent', is_present: 0, is_paid: 0, paid_factor: 0, color: '#dc2626', sort: 2 },
  { code: 'H', name: 'Half Day', category: 'present', is_present: 1, is_paid: 1, paid_factor: 0.5, color: '#ca8a04', sort: 3 },
  { code: 'WO', name: 'Weekly Off', category: 'off', is_present: 0, is_paid: 1, paid_factor: 1, color: '#64748b', sort: 4 },
  { code: 'PH', name: 'Paid Holiday', category: 'holiday', is_present: 0, is_paid: 1, paid_factor: 1, color: '#9333ea', sort: 5 },
  { code: 'L', name: 'Leave', category: 'leave', is_present: 0, is_paid: 1, paid_factor: 1, color: '#2563eb', sort: 6 },
  { code: 'FP', name: 'Force Present', category: 'duty', is_present: 1, is_paid: 1, paid_factor: 1, color: '#c026d3', sort: 7 },
  // Older stored values stay in the table for pay factors and joins, but are
  // inactive. shared/attendanceCodes.json shows them as the official code.
  // MI and MD are the exception: the automatic status sets them when a punch is
  // missing, so HR must find them in the active code master.
  { code: 'PWO', name: 'Present in Weekly Off', category: 'present', is_present: 1, is_paid: 1, paid_factor: 1, color: '#0d9488', sort: 8, is_active: 0 },
  { code: 'P+OT', name: 'Present + Overtime', category: 'present', is_present: 1, is_paid: 1, paid_factor: 1, color: '#0f766e', sort: 9, is_active: 0 },
  { code: 'PPH', name: 'Present in Public Holiday', category: 'present', is_present: 1, is_paid: 1, paid_factor: 1, color: '#7c3aed', sort: 10, is_active: 0 },
  { code: 'UL', name: 'Unpaid Leave', category: 'leave', is_present: 0, is_paid: 0, paid_factor: 0, color: '#b45309', sort: 11, is_active: 0 },
  { code: 'MI', name: 'Miss In', category: 'exception', is_present: 0, is_paid: 0, paid_factor: 0, color: '#ea580c', sort: 12 },
  { code: 'MD', name: 'Miss Out', category: 'exception', is_present: 0, is_paid: 0, paid_factor: 0, color: '#f97316', sort: 13 },
  { code: 'SPF', name: 'Single Punch', category: 'exception', is_present: 0, is_paid: 0, paid_factor: 0, color: '#c2410c', sort: 14, is_active: 0 },
  { code: 'REVIEW', name: 'Requires HR Verification', category: 'exception', is_present: 0, is_paid: 0, paid_factor: 0, color: '#b91c1c', sort: 15, is_active: 0 },
  { code: 'OD', name: 'Official Duty', category: 'duty', is_present: 1, is_paid: 1, paid_factor: 1, color: '#0891b2', sort: 16, is_active: 0 },
  { code: 'FD', name: 'Field Duty', category: 'duty', is_present: 1, is_paid: 1, paid_factor: 1, color: '#059669', sort: 17, is_active: 0 },
  { code: 'FA', name: 'Approved Force Attendance', category: 'duty', is_present: 1, is_paid: 1, paid_factor: 1, color: '#c026d3', sort: 18, is_active: 0 },
  { code: 'HD', name: 'Half Day', category: 'present', is_present: 1, is_paid: 1, paid_factor: 0.5, color: '#ca8a04', sort: 19, is_active: 0 },
];

export const DEFAULT_SETTINGS: Record<string, string> = {
  company_name: 'Cement Manufacturing Plant',
  company_address: '',
  company_phone: '',
  default_grace_late: '15',
  default_grace_early: '0',
  work_on_weekly_off_status: 'PWO',
  holiday_work_status: 'PPH',
  attendance_processing_days: '45',
  workflow_supervisor: '1',
  workflow_hod: '1',
  workflow_hr: '1',
  backup_auto_enabled: '1',
  backup_interval_hours: '24',
  backup_retention: '30',
  backup_time: '23:30',
  session_hours: '12',
  muster_signatories: JSON.stringify({ preparedBy: 'HR Officer', checkedBy: 'HR Manager', approvedBy: 'Plant Head' }),
  late_early_report_threshold: '0',
  device_sync_interval_minutes: '15',
  time_tolerance_minutes: '15',
};
