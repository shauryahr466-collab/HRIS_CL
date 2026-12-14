import { Router } from 'express';
import { requirePermission } from '../auth';
import { ah } from '../lib/http';
import { all, get } from '../db';

const router = Router();

router.get('/missed-punches/count', requirePermission('muster', 'view'), ah((_req, res) => {
  const row = get<{ c: number }>(`SELECT COUNT(*) AS c FROM attendance_daily WHERE (punch_count % 2 = 1 OR status_code IN ('MD','MI','SPF')) AND work_date <= date('now')`);
  res.json({ count: row?.c ?? 0 });
}));

router.get('/missed-punches', requirePermission('muster', 'view'), ah((_req, res) => {
  const rows = all<any>(`
    SELECT a.employee_id, a.work_date, a.status_code, a.first_in, a.last_out, a.punch_count, a.remarks,
           e.emp_code, e.name, d.name AS department
      FROM attendance_daily a
      JOIN employees e ON e.id = a.employee_id
      LEFT JOIN departments d ON d.id = e.department_id
     WHERE (a.punch_count % 2 = 1 OR a.status_code IN ('MD','MI','SPF'))
       AND a.work_date <= date('now')
     ORDER BY a.work_date DESC, e.name
     LIMIT 200
  `);
  res.json({ rows });
}));

export default router;
