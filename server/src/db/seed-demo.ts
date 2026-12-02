import { all, get, run, tx } from './index';
import { hashPassword } from '../auth';
import { addDays, eachDate, todayISO } from '../lib/dates';
import { syncDevice } from '../services/sync';
import { processAttendance } from '../services/attendance';
import { ensureEmployeeMasterRefs } from '../services/masters';

/**
 * Realistic sample plant data for demonstration and testing.
 * Never run this on a production database - use `npm run seed` (without --demo).
 */
const DEPARTMENTS = ['PROD', 'MAINT', 'QC', 'PACK', 'MINE', 'HR', 'FIN', 'SFTY'];

const PEOPLE: Array<[string, string, string, string]> = [
  ['Bikash Shrestha', 'PROD', 'Shift Supervisor', 'A'],
  ['Ram Bahadur Thapa', 'PROD', 'Kiln Operator', 'A'],
  ['Suman Gurung', 'PROD', 'Raw Mill Operator', 'B'],
  ['Hari Prasad Adhikari', 'PROD', 'Cement Mill Operator', 'C'],
  ['Nabin Rai', 'PROD', 'Packing Machine Operator', 'B'],
  ['Kiran Lama', 'PROD', 'Helper', 'C'],
  ['Dipesh Tamang', 'PROD', 'Helper', 'A'],
  ['Prakash Karki', 'PROD', 'Control Room Operator', 'B'],
  ['Santosh Bhandari', 'PROD', 'Helper', 'C'],
  ['Anil Yadav', 'PROD', 'Helper', 'A'],
  ['Rajesh Maharjan', 'MAINT', 'Maintenance Supervisor', 'GN'],
  ['Bishnu Chaudhary', 'MAINT', 'Mechanical Technician', 'GN'],
  ['Gopal Neupane', 'MAINT', 'Electrician', 'GN'],
  ['Manoj Sah', 'MAINT', 'Welder', 'GN'],
  ['Suresh Poudel', 'MAINT', 'Fitter', 'GN'],
  ['Deepak Bista', 'MAINT', 'Lubrication Technician', 'GN'],
  ['Sabina Shakya', 'QC', 'QC Supervisor', 'GN'],
  ['Nirmala Basnet', 'QC', 'Lab Analyst', 'GN'],
  ['Puja Sharma', 'QC', 'Lab Assistant', 'GN'],
  ['Rakesh Gupta', 'QC', 'Chemist', 'GN'],
  ['Bimala Devi', 'PACK', 'Packing Supervisor', 'A'],
  ['Arjun Magar', 'PACK', 'Loader', 'B'],
  ['Tek Bahadur', 'PACK', 'Loader', 'C'],
  ['Sita Kumari', 'PACK', 'Weighbridge Operator', 'A'],
  ['Ramesh Ghimire', 'MINE', 'Mine Supervisor', 'GSD'],
  ['Dhan Bahadur', 'MINE', 'Drill Operator', 'GSD'],
  ['Lalit Chaudhary', 'MINE', 'Dumper Driver', 'GSD'],
  ['Kamal Tharu', 'MINE', 'Loader Operator', 'GSD'],
  ['Sunita Karki', 'HR', 'HR Manager', 'GN'],
  ['Anita Pradhan', 'HR', 'HR Officer', 'GN'],
  ['Bharat Joshi', 'HR', 'Time Keeper', 'GN'],
  ['Shyam Prasad', 'FIN', 'Finance Manager', 'GN'],
  ['Mina Shrestha', 'FIN', 'Accountant', 'GN'],
  ['Rita Adhikari', 'FIN', 'Payroll Assistant', 'GN'],
  ['Krishna Bahadur', 'SFTY', 'Safety Officer', 'GSD'],
  ['Ganesh Thapa', 'SFTY', 'Safety Assistant', 'GSD'],
  ['Pratima Rai', 'PROD', 'Packing Helper', 'A'],
  ['Mohan Lal', 'MAINT', 'Helper', 'GN'],
  ['Sarita Gurung', 'QC', 'Sampling Assistant', 'GN'],
  ['Umesh Yadav', 'PROD', 'Cooler Operator', 'B'],
  ['Dinesh Mandal', 'PROD', 'Helper', 'C'],
];

const HOLIDAYS: Array<[string, string]> = [
  ['2026-01-01', "New Year's Day"],
  ['2026-01-11', 'Prithvi Jayanti'],
  ['2026-03-04', 'Holi (Fagu Purnima)'],
  ['2026-04-14', 'Nepali New Year'],
  ['2026-05-01', 'International Labour Day'],
  ['2026-10-20', 'Vijaya Dashami'],
  ['2026-11-10', 'Laxmi Puja'],
  ['2026-12-25', 'Christmas Day'],
];

export async function seedDemo(log: (msg: string) => void = () => {}) {
  const existing = get<{ c: number }>("SELECT COUNT(*) AS c FROM employees WHERE emp_code LIKE 'EMP%'")?.c ?? 0;
  if (existing === 0) {
    tx(() => {
      const shifts = new Map<string, number>();
      for (const s of all<{ id: number; code: string }>('SELECT id, code FROM shifts')) shifts.set(s.code, s.id);
      const depts = new Map<string, number>();
      for (const d of all<{ id: number; code: string }>('SELECT id, code FROM departments')) depts.set(d.code, d.id);
      const branches = new Map<string, number>();
      for (const b of all<{ id: number; code: string }>('SELECT id, code FROM branches')) branches.set(b.code, b.id);

      // Department heads / supervisors first
      const heads = new Map<string, number>();
      let seq = 0;
      for (const dept of DEPARTMENTS) {
        seq++;
        const empCode = `EMP${String(seq).padStart(3, '0')}`;
        const name =
          dept === 'PROD'
            ? 'Rabin Shakya'
            : dept === 'MAINT'
              ? 'Birendra Singh'
              : dept === 'QC'
                ? 'Sarita Vaidya'
                : dept === 'PACK'
                  ? 'Mohan Tamang'
                  : dept === 'MINE'
                    ? 'Dawa Sherpa'
                    : dept === 'HR'
                      ? 'Sunita Karki'
                      : dept === 'FIN'
                        ? 'Shyam Prasad'
                        : 'Krishna Bahadur';
        const shift = dept === 'HR' || dept === 'FIN' || dept === 'QC' ? 'GN' : 'GSD';
        const res = run(
          `INSERT INTO employees (emp_code, biometric_id, name, branch_id, department_id, section, designation, grade, category, status, doj, shift_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Permanent', 'active', '2018-04-01', ?)`,
          empCode,
          String(1000 + seq),
          name,
          branches.get(['HR', 'FIN'].includes(dept) ? 'HQ' : dept === 'MINE' ? 'MINE' : 'FAC') ?? null,
          depts.get(dept) ?? null,
          'Department Head',
          'Department Manager',
          'M-1',
          shifts.get(shift) ?? null,
        );
        heads.set(dept, res.lastInsertRowid);
      }

      for (const [name, dept, designation, shiftCode] of PEOPLE) {
        seq++;
        const empCode = `EMP${String(seq).padStart(3, '0')}`;
        const category = seq % 9 === 0 ? 'Contract' : 'Permanent';
        const doj = `20${20 + (seq % 5)}-0${(seq % 9) + 1}-1${seq % 9}`;
        run(
          `INSERT INTO employees (emp_code, biometric_id, name, branch_id, department_id, section, designation, grade, category, status, doj, supervisor_id, hod_id, shift_id, phone)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
          empCode,
          String(1000 + seq),
          name,
          branches.get(dept === 'MINE' ? 'MINE' : ['HR', 'FIN'].includes(dept) ? 'HQ' : 'FAC') ?? null,
          depts.get(dept) ?? null,
          dept === 'PROD' ? (seq % 2 ? 'Kiln Line' : 'Mill Section') : 'Main',
          designation,
          seq % 3 === 0 ? 'W-3' : seq % 2 === 0 ? 'W-2' : 'W-1',
          category,
          doj,
          heads.get(dept) ?? null,
          heads.get(dept) ?? null,
          shifts.get(shiftCode) ?? null,
          `98${String(10000000 + seq * 137).slice(0, 8)}`,
        );
      }
      // Turn every designation/grade/category used above into a master row and
      // fill the new reference columns, so the demo starts fully linked.
      ensureEmployeeMasterRefs();
      log(`Created ${seq} demo employees (including ${heads.size} department heads)`);

      for (const [date, name] of HOLIDAYS) {
        run('INSERT OR IGNORE INTO holidays (date, name) VALUES (?, ?)', date, name);
      }
      log('Created public holidays');

      // Rotational roster for production/packing for 45 days back and 10 days forward.
      const rotating = all<{ id: number; department_id: number | null }>(
        `SELECT id, department_id FROM employees WHERE department_id IN (?, ?)`,
        depts.get('PROD') ?? -1,
        depts.get('PACK') ?? -1,
      );
      const shiftCycle = [shifts.get('A'), shifts.get('B'), shifts.get('C')].filter(Boolean) as number[];
      const from = addDays(todayISO(), -45);
      const to = addDays(todayISO(), 10);
      eachDate(from, to).forEach((date, dayIdx) => {
        rotating.forEach((emp, idx) => {
          const shiftId = shiftCycle[Math.floor((dayIdx + idx) / 7) % shiftCycle.length];
          run(
            `INSERT OR IGNORE INTO roster (employee_id, date, shift_id, is_week_off) VALUES (?, ?, ?, 0)`,
            emp.id,
            date,
            shiftId,
          );
        });
      });
      log(`Created rotating roster for ${rotating.length} employees (${from} to ${to})`);

      // Devices - a clearly labelled test device plus real-device placeholders (disabled).
      run(
        `INSERT INTO devices (name, serial_number, ip, port, location, model, protocol, sync_interval_minutes, overlap_minutes, is_enabled, connection_status)
         VALUES ('Plant Gate Simulator', 'SIM-DEMO-001', '127.0.0.1', 4370, 'Demo / Test mode', 'Simulated terminal', 'simulator', 5, 180, 1, 'unknown')`,
      );
      // The plant's actual terminals (from the device dashboard). Disabled until verified from this server.
      run(
        `INSERT INTO devices (name, serial_number, ip, port, location, model, protocol, sync_interval_minutes, overlap_minutes, is_enabled, connection_status, last_error)
         VALUES ('Time Office 1', 'BRC7233360027', '192.168.117.201', 4370, 'Time Office 1', 'ZKTeco MB2000/ID', 'pull', 5, 120, 0, 'unknown', 'Placeholder from existing device list - verify reachability and enable')`,
      );
      run(
        `INSERT INTO devices (name, serial_number, ip, port, location, model, protocol, sync_interval_minutes, overlap_minutes, is_enabled, connection_status, last_error)
         VALUES ('Time Office 2', 'BRC7233360063', '192.168.117.200', 4370, 'Time Office 2', 'ZKTeco MB2000/ID', 'pull', 5, 120, 0, 'unknown', 'Placeholder from existing device list - verify reachability and enable')`,
      );
      run(
        `INSERT INTO devices (name, serial_number, ip, port, location, model, protocol, sync_interval_minutes, overlap_minutes, is_enabled, connection_status, last_error)
         VALUES ('ISTS Office', 'MFP3241900135', '192.168.13.103', 4370, 'ISTS Office', 'ZKTeco MB2000', 'pull', 5, 120, 0, 'unknown', 'Placeholder from existing device list - verify reachability and enable')`,
      );
      log('Created 4 devices (1 simulator + the 3 plant terminals, disabled until verified)');

      // Demo users for each role
      const roleUsers: Array<[string, string, string, string | null]> = [
        ['hr', 'HR Administrator', 'Anita Pradhan', 'EMP030'],
        ['supervisor', 'Supervisor', 'Bikash Shrestha', 'EMP009'],
        ['hod', 'Department HOD', 'Rabin Shakya', 'EMP001'],
        ['payroll', 'Payroll User', 'Rita Adhikari', 'EMP042'],
        ['viewer', 'Management Viewer', 'Shyam Prasad', 'EMP040'],
        ['auditor', 'Auditor / Read Only', 'Bharat Joshi', 'EMP039'],
      ];
      for (const [username, roleName, fullName, empCode] of roleUsers) {
        if (get('SELECT id FROM users WHERE username = ?', username)) continue;
        const role = get<{ id: number }>('SELECT id FROM roles WHERE name = ?', roleName);
        if (!role) continue;
        const emp = empCode ? get<{ id: number }>('SELECT id FROM employees WHERE emp_code = ?', empCode) : undefined;
        run(
          `INSERT INTO users (username, password_hash, full_name, role_id, employee_id, is_active, must_change_password)
           VALUES (?, ?, ?, ?, ?, 1, 0)`,
          username,
          hashPassword('Demo@12345'),
          fullName,
          role.id,
          emp?.id ?? null,
        );
      }
      log('Created demo users (hr, supervisor, hod, payroll, viewer, auditor / password Demo@12345)');

      // Leaves and force attendance examples
      const leaveType = get<{ id: number }>("SELECT id FROM leave_types WHERE code = 'CL'");
      const empWithLeave = get<{ id: number }>('SELECT id FROM employees WHERE emp_code = ?', 'EMP025');
      if (leaveType && empWithLeave) {
        run(
          `INSERT INTO leaves (employee_id, leave_type_id, from_date, to_date, days, reason, status, applied_by, approved_by, approved_at)
           VALUES (?, ?, ?, ?, 2, 'Family function', 'approved', 2, 1, datetime('now'))`,
          empWithLeave.id,
          leaveType.id,
          addDays(todayISO(), -3),
          addDays(todayISO(), -2),
        );
      }
      const forceEmp = get<{ id: number }>('SELECT id FROM employees WHERE emp_code = ?', 'EMP015');
      if (forceEmp) {
        run(
          `INSERT INTO force_attendance (employee_id, work_date, in_time, out_time, reason, status, requested_by, requested_at, decided_by, decided_at)
           VALUES (?, ?, '08:00', '17:00', 'Biometric device was under maintenance', 'approved', 2, datetime('now'), 1, datetime('now'))`,
          forceEmp.id,
          addDays(todayISO(), -1),
        );
      }
      log('Created sample leave and force-attendance records');
    });
  } else {
    log('Demo employees already exist - skipping employee/roster creation');
  }

  const sim = get<{ id: number }>("SELECT id FROM devices WHERE serial_number = 'SIM-DEMO-001'");
  if (sim) {
    const firstSync = !get('SELECT id FROM raw_punches LIMIT 1');
    if (firstSync) {
      log('Running initial test-mode device synchronisation (this creates raw punches)...');
      const result = await syncDevice(sim.id, 'manual');
      log(`Simulator sync: ${result.status} - fetched ${result.fetched}, inserted ${result.inserted}, duplicates ${result.duplicates}`);
      // Run again to prove duplicate prevention
      const again = await syncDevice(sim.id, 'manual');
      log(`Second sync (duplicate check): fetched ${again.fetched}, inserted ${again.inserted}, duplicates ${again.duplicates}`);
    } else {
      log('Raw punches already present - skipping initial device sync');
    }
  }

  const counts = {
    employees: get<{ c: number }>('SELECT COUNT(*) AS c FROM employees')?.c ?? 0,
    punches: get<{ c: number }>('SELECT COUNT(*) AS c FROM raw_punches')?.c ?? 0,
    attendance: get<{ c: number }>('SELECT COUNT(*) AS c FROM attendance_daily')?.c ?? 0,
  };
  log(`Demo data ready: ${counts.employees} employees, ${counts.punches} raw punches, ${counts.attendance} attendance rows`);
  processAttendance({ from: addDays(todayISO(), -1), to: todayISO() });
}
