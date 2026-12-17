import { all, get, run, tx } from './index';
import {
  ACTIONS,
  DEFAULT_SETTINGS,
  MODULES,
  SEED_ATTENDANCE_CODES,
  SEED_ROLES,
  moduleActions,
} from '../catalog';
import { hashPassword } from '../auth';

export const DEFAULT_ADMIN_USERNAME = 'admin';

/**
 * Ready-made column mappings for the Excel layouts the plant already produces, so
 * HR imports without mapping columns by hand. Indexes follow each layout's fixed
 * column order (see docs/ADMIN_GUIDE.md); a column the layout does not carry is
 * left out of the mapping, which the importer reads as "not imported".
 *
 *   bio export / analysis workbook tbl_Bio: Department | Name | No. | Date/Time
 *   analysis workbook tbl_Master:          Emp ID | Name | Department | Shift | Biometric ID
 *
 * Inserted only when that name is missing, so a template edited in the UI is never
 * overwritten and restarts never duplicate it.
 */
const PUNCH_LAYOUT = { biometricId: 2, punchDateTime: 3 };

export const BUILTIN_IMPORT_TEMPLATES: Array<{ name: string; kind: string; mapping: Record<string, number> }> = [
  { name: 'Bio export (Department | Name | No. | Date/Time)', kind: 'punches', mapping: PUNCH_LAYOUT },
  {
    name: 'Analysis workbook - tbl_Master (employee master)',
    kind: 'employees',
    mapping: { empCode: 0, name: 1, department: 2, shift: 3, biometricId: 4 },
  },
  { name: 'Analysis workbook - tbl_Bio (biometric punches)', kind: 'punches', mapping: PUNCH_LAYOUT },
];
export const DEFAULT_ADMIN_PASSWORD = process.env.INITIAL_ADMIN_PASSWORD || 'Admin@12345';

/** Idempotent base seed: modules, permissions, roles, codes, settings, masters, admin user. */
export function seedBase(log: (msg: string) => void = () => {}) {
  tx(() => {
    for (const m of MODULES) {
      run(
        `INSERT INTO modules (key, name, sort_order) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order`,
        m.key,
        m.name,
        m.sort,
      );
      for (const action of moduleActions(m.key)) {
        run('INSERT OR IGNORE INTO permissions (module_key, action) VALUES (?, ?)', m.key, action);
      }
    }

    for (const role of SEED_ROLES) {
      let existing = get<{ id: number }>('SELECT id FROM roles WHERE name = ?', role.name);
      if (!existing) {
        const res = run(
          'INSERT INTO roles (name, description, is_system, is_super_admin, data_scope) VALUES (?, ?, ?, ?, ?)',
          role.name,
          role.description,
          role.isSystem ? 1 : 0,
          role.isSuperAdmin ? 1 : 0,
          role.dataScope,
        );
        existing = { id: res.lastInsertRowid };
        log(`Created role ${role.name}`);
      }
      const roleId = existing.id;
      for (const m of MODULES) {
        run('INSERT OR IGNORE INTO role_modules (role_id, module_key, is_enabled) VALUES (?, ?, 1)', roleId, m.key);
      }
      const permCount = get<{ c: number }>('SELECT COUNT(*) AS c FROM role_permissions WHERE role_id = ?', roleId)?.c ?? 0;
      if (permCount === 0) {
        if (role.permissions === '*') {
          for (const p of all<{ module_key: string; action: string }>('SELECT module_key, action FROM permissions')) {
            run('INSERT OR IGNORE INTO role_permissions (role_id, module_key, action) VALUES (?, ?, ?)', roleId, p.module_key, p.action);
          }
        } else {
          for (const [moduleKey, actions] of Object.entries(role.permissions)) {
            for (const action of actions as string[]) {
              run('INSERT OR IGNORE INTO role_permissions (role_id, module_key, action) VALUES (?, ?, ?)', roleId, moduleKey, action);
            }
          }
        }
      }
    }

    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', key, value);
    }

    for (const c of SEED_ATTENDANCE_CODES) {
      run(
        `INSERT OR IGNORE INTO attendance_codes (code, name, category, is_present, is_paid, paid_factor, color, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c.code,
        c.name,
        c.category,
        c.is_present,
        c.is_paid,
        c.paid_factor,
        c.color,
        c.sort,
        (c as any).is_active ?? 1,
      );
    }

    // Entitlements are annual defaults in days; HR edits them on the Leave
    // Management screen. 0 (LWP) means the type is not balance-tracked.
    for (const lt of [
      { code: 'CL', name: 'Casual Leave', paid: 1, entitlement: 12 },
      { code: 'SL', name: 'Sick Leave', paid: 1, entitlement: 12 },
      { code: 'AL', name: 'Annual Leave', paid: 1, entitlement: 30 },
      { code: 'ML', name: 'Maternity Leave', paid: 1, entitlement: 98 },
      { code: 'LWP', name: 'Leave Without Pay', paid: 0, entitlement: 0 },
    ]) {
      run(
        'INSERT OR IGNORE INTO leave_types (code, name, is_paid, entitlement_days) VALUES (?, ?, ?, ?)',
        lt.code,
        lt.name,
        lt.paid,
        lt.entitlement,
      );
    }

    // The three contractors named in the requirement guide. They start as
    // inactive drafts so HR can confirm the name and contact details before any
    // worker is linked. INSERT OR IGNORE keeps later HR edits and never
    // duplicates a row on restart.
    for (const c of [
      { code: 'ISTS', name: 'Indra Sarovar Talent Square' },
      { code: 'GSS', name: 'Global Security Service' },
      { code: 'RAE', name: 'RA Energy' },
    ]) {
      run(
        `INSERT OR IGNORE INTO contractors (code, name, is_active) VALUES (?, ?, 0)`,
        c.code,
        c.name,
      );
    }

    // Global Security pays each employee at the rate of his designation. The
    // three rows are editable on the Contractor Rules screen.
    const gss = get<{ id: number }>("SELECT id FROM contractors WHERE code = 'GSS'");
    if (gss) {
      for (const [designation, rate] of [
        ['Commander', 41753.23],
        ['Shift Commander', 39653.23],
        ['Guard', 39653.23],
      ] as Array<[string, number]>) {
        run(
          'INSERT OR IGNORE INTO contractor_designation_rates (contractor_id, designation, rate) VALUES (?, ?, ?)',
          gss.id,
          designation,
          rate,
        );
      }
    }

    if (!get('SELECT id FROM branches LIMIT 1')) {
      run("INSERT INTO branches (code, name, location) VALUES ('HQ', 'Head Office', 'Corporate Office')");
      run("INSERT INTO branches (code, name, location) VALUES ('FAC', 'Factory', 'Plant Site')");
      run("INSERT INTO branches (code, name, location) VALUES ('MINE', 'Mines', 'Limestone Mine')");
    }
    if (!get('SELECT id FROM departments LIMIT 1')) {
      const fac = get<{ id: number }>("SELECT id FROM branches WHERE code = 'FAC'")!;
      const hq = get<{ id: number }>("SELECT id FROM branches WHERE code = 'HQ'")!;
      const depts = [
        ['PROD', 'Production', fac.id],
        ['MAINT', 'Maintenance', fac.id],
        ['QC', 'Quality Control', fac.id],
        ['PACK', 'Packing & Dispatch', fac.id],
        ['MINE', 'Mining', fac.id],
        ['HR', 'Human Resources', hq.id],
        ['FIN', 'Finance & Accounts', hq.id],
        ['SFTY', 'Safety & Environment', fac.id],
      ];
      for (const [code, name, branchId] of depts) {
        run('INSERT INTO departments (code, name, branch_id) VALUES (?, ?, ?)', code, name, branchId);
      }
    }
    if (!get("SELECT id FROM shifts WHERE code = 'DAY'")) {
      // Shift master matching the plant's existing shift sheet, including in/out punch buffers.
      const shifts: Array<[string, string, string, string, number, number, number, number, number, number, string, number, number]> = [
        // 12-hour shifts: 8 duty hours + overtime after 8 h, so a late arrival does not
        // turn a full 11h40m day into a half day. OT is calculated beyond 8 hours.
        ['DAY', 'Day Shift (12 hrs)', '08:00', '20:00', 0, 8, 15, 0, 0, 30, '6', 120, 240],
        ['NIGHT', 'Night Shift (12 hrs)', '20:00', '08:00', 0, 8, 15, 0, 1, 30, '6', 120, 240],
        ['A', 'A Shift', '06:00', '14:00', 30, 8, 15, 0, 0, 30, '0', 120, 180],
        ['B', 'B Shift', '14:00', '22:00', 30, 8, 15, 0, 0, 30, '0', 120, 180],
        ['C', 'C Shift', '22:00', '06:00', 30, 8, 15, 0, 1, 30, '0', 120, 420],
        ['GN', 'General Shift', '08:00', '18:00', 60, 8, 15, 0, 0, 30, '6', 60, 60],
        ['CS', 'Continuous Shift', '04:00', '23:00', 60, 8, 15, 0, 0, 30, '0', 0, 0],
        ['GSD', 'General Security Day (12 hrs)', '06:00', '18:00', 0, 12, 15, 0, 0, 30, '6', 240, 240],
        ['GSN', 'General Security Night (12 hrs)', '18:00', '06:00', 0, 12, 15, 0, 1, 30, '6', 240, 240],
      ];
      for (const s of shifts) {
        run(
          `INSERT INTO shifts (code, name, start_time, end_time, break_minutes, min_hours, grace_late_min, grace_early_min, is_overnight, ot_after_minutes, weekly_offs, in_buffer_minutes, out_buffer_minutes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ...s,
        );
      }
      run('UPDATE shifts SET half_day_hours = min_hours / 2.0 WHERE half_day_hours <> min_hours / 2.0');
    }

    if (!get('SELECT id FROM designations LIMIT 1')) {
      for (const d of ['Operator', 'Technician', 'Supervisor', 'Engineer', 'Helper']) {
        run('INSERT INTO designations (code, name) VALUES (?, ?)', d.toUpperCase().slice(0, 4), d);
      }
    }
    if (!get('SELECT id FROM grades LIMIT 1')) {
      for (const g of ['A', 'B', 'C', 'D']) {
        run('INSERT INTO grades (code, name) VALUES (?, ?)', g, g);
      }
    }
    if (!get('SELECT id FROM holidays LIMIT 1')) {
      const holidays = [
        ['2026-10-20', 'Dashain', 'Dashain (Vijaya Dashami)'],
        ['2026-11-08', 'Tihar', 'Tihar (Deepawali)'],
        ['2027-03-02', 'Holi', 'Holi (Fagu Purnima)'],
        ['2027-04-14', 'Nepali New Year', 'Nepali New Year (Baisakh 1)'],
      ];
      for (const [date, name, nameEn] of holidays) {
        run("INSERT OR IGNORE INTO holidays (date, name, name_en, name_np, type, is_paid, locations) VALUES (?, ?, ?, ?, 'public', 1, 'All')", date, name, nameEn, name);
      }
    }

    if (!get('SELECT id FROM users LIMIT 1')) {
      const role = get<{ id: number }>("SELECT id FROM roles WHERE name = 'Super Admin'")!;
      run(
        `INSERT INTO users (username, password_hash, full_name, role_id, is_active, must_change_password)
         VALUES (?, ?, ?, ?, 1, 1)`,
        DEFAULT_ADMIN_USERNAME,
        hashPassword(DEFAULT_ADMIN_PASSWORD),
        'System Administrator',
        role.id,
      );
      log(`Created initial Super Admin user '${DEFAULT_ADMIN_USERNAME}' (password change required on first login)`);
    }
  });
}

export function settingsMap(): Record<string, string> {
  const out: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of all<{ key: string; value: string }>('SELECT key, value FROM settings')) out[row.key] = row.value;
  return out;
}

export function permissionCatalogue() {
  return {
    actions: ACTIONS,
    modules: MODULES,
  };
}
