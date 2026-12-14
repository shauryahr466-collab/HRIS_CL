import { all, get } from '../db';

let cache: { key: string; data: any; at: number } | null = null;
const TTL = 30000;

export function dashboardData(user: any, filters: any) {
  const key = JSON.stringify({ u: user?.id, f: filters });
  if (cache && cache.key === key && Date.now() - cache.at < TTL) return cache.data;

  const sc = user?.scopeContractors ?? [];
  const sl = user?.scopeLocations ?? [];
  const sd = user?.scopeDepartments ?? [];
  const contractorFilter = sc.length ? `AND e.contractor_id IN (${sc.join(',')})` : '';
  const locationFilter = sl.length && !sl.includes('All') ? `AND e.work_location IN (${sl.map((x: string) => `'${x}'`).join(',')})` : '';
  const deptFilter = sd.length ? `AND e.department_id IN (${sd.join(',')})` : '';

  const today = new Date().toISOString().slice(0, 10);

  const present = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.status_code='P' ${contractorFilter} ${locationFilter} ${deptFilter}`, today)?.c ?? 0;
  const absent = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.status_code='A' ${contractorFilter} ${locationFilter} ${deptFilter}`, today)?.c ?? 0;
  const onLeave = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.status_code='L' ${contractorFilter} ${locationFilter} ${deptFilter}`, today)?.c ?? 0;
  const weeklyOff = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.status_code='WO' ${contractorFilter} ${locationFilter} ${deptFilter}`, today)?.c ?? 0;
  const holiday = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.status_code='PH' ${contractorFilter} ${locationFilter} ${deptFilter}`, today)?.c ?? 0;
  const missing = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.status_code IN ('MD','MI','SPF','MP') ${contractorFilter} ${locationFilter} ${deptFilter}`, today)?.c ?? 0;
  const late = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.late_minutes>0 ${contractorFilter} ${locationFilter} ${deptFilter}`, today)?.c ?? 0;
  const early = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.early_minutes>0 ${contractorFilter} ${locationFilter} ${deptFilter}`, today)?.c ?? 0;
  const forceAttendance = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND (a.status_code='FA' OR a.is_force=1) ${contractorFilter} ${locationFilter} ${deptFilter}`, today)?.c ?? 0;
  const punchesToday = get<{ c: number }>(`SELECT COUNT(*) AS c FROM raw_punches r LEFT JOIN employees e ON e.id=r.employee_id WHERE date(r.punch_time)=? ${sc.length ? 'AND e.contractor_id IN (' + sc.join(',') + ')' : ''}`, today)?.c ?? 0;

  const totalWorkers = get<{ c: number }>(`SELECT COUNT(*) AS c FROM employees e WHERE e.status='active' ${contractorFilter} ${locationFilter} ${deptFilter}`)?.c ?? 0;
  const contractors = get<{ c: number }>(`SELECT COUNT(*) AS c FROM contractors WHERE is_active=1`)?.c ?? 0;
  const daysWorked = get<{ c: number }>(`SELECT COALESCE(SUM(paid),0) AS c FROM (SELECT COUNT(*) AS paid FROM attendance_daily a JOIN employees e ON e.id=a.employee_id WHERE a.status_code IN ('P','H') ${contractorFilter} ${locationFilter} ${deptFilter})`)?.c ?? 0;
  const otWhere = [contractorFilter, locationFilter, deptFilter].map((x) => x.trim()).filter(Boolean).join(' ').replace(/^AND/, '').trim();
  const otHours = get<{ c: number }>(`SELECT COALESCE(SUM(ot_minutes),0)/60.0 AS c FROM attendance_daily a JOIN employees e ON e.id=a.employee_id ${otWhere ? 'WHERE ' + otWhere : ''}`)?.c ?? 0;
  const openMonths = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_month_locks WHERE status='unlocked'`)?.c ?? 0;

  const billsByStatus = all<any>(`SELECT status, COUNT(*) AS c FROM contractor_bills GROUP BY status`);
  const pendingBills = all<any>(`SELECT b.id, c.name AS contractor, b.bs_year, b.bs_month FROM contractor_bills b JOIN contractors c ON c.id=b.contractor_id WHERE b.status IN ('Draft','Under Verification') ORDER BY b.id DESC LIMIT 10`);

  const pendingChanges = get<{ c: number }>(`SELECT COUNT(*) AS c FROM employee_change_requests WHERE status='pending'`)?.c ?? 0;
  const pendingOt = get<{ c: number }>(`SELECT COUNT(*) AS c FROM overtime_recon WHERE status='pending'`)?.c ?? 0;
  const lockedAccounts = get<{ c: number }>(`SELECT COUNT(*) AS c FROM users WHERE locked_until IS NOT NULL`)?.c ?? 0;
  const failedPunches = get<{ c: number }>(`SELECT COUNT(*) AS c FROM raw_punches WHERE employee_id IS NULL`)?.c ?? 0;
  const pendingSupervisor = get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily WHERE stage='draft'`)?.c ?? 0;
  const pendingHod = get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily WHERE stage='supervisor'`)?.c ?? 0;
  const pendingHr = get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily WHERE stage='hod'`)?.c ?? 0;
  const finalized = get<{ c: number }>(`SELECT COUNT(*) AS c FROM recon_daily WHERE stage='finalized'`)?.c ?? 0;

  const data = {
    today: { present, absent, onLeave, weeklyOff, holiday, missing, late, early, forceAttendance, punchesToday, expected: totalWorkers },
    month: { totalWorkers, contractors, daysWorked, otHours: Math.round(otHours * 100) / 100, openMonths },
    bills: { byStatus: billsByStatus, pending: pendingBills },
    actions: { pendingChanges, pendingOt, lockedAccounts, failedPunches, pendingSupervisor, pendingHod, pendingHr, finalized },
  };
  cache = { key, data, at: Date.now() };
  return data;
}
