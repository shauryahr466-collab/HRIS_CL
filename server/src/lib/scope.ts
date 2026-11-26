import { all, get } from '../db';
import type { AuthUser } from '../types';

export interface ScopeClause {
  sql: string;
  params: Array<string | number>;
}

/**
 * Row-level data scope for employee-linked tables.
 * Super Admin / HR users see everything; supervisors see their team; HODs see their department.
 */
export function employeeScope(user: AuthUser | undefined, alias = 'e'): ScopeClause {
  if (!user || user.isSuperAdmin || user.dataScope === 'all' || !user.employeeId) return { sql: '', params: [] };
  const me = get<{ department_id: number | null }>('SELECT department_id FROM employees WHERE id = ?', user.employeeId);
  if (user.dataScope === 'own_team') {
    return { sql: ` AND (${alias}.supervisor_id = ? OR ${alias}.id = ?)`, params: [user.employeeId, user.employeeId] };
  }
  if (user.dataScope === 'own_department' && me?.department_id) {
    return { sql: ` AND (${alias}.department_id = ? OR ${alias}.hod_id = ?)`, params: [me.department_id, user.employeeId] };
  }
  return { sql: '', params: [] };
}

export function scopedEmployeeIds(user: AuthUser | undefined): number[] | null {
  const scope = employeeScope(user, 'e');
  if (!scope.sql) return null;
  return all<{ id: number }>(`SELECT e.id FROM employees e WHERE 1=1 ${scope.sql}`, ...scope.params).map((r) => r.id);
}
