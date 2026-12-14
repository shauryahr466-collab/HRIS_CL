import { all, get } from '../db';
import { HttpError } from './http';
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
  if (!user || user.isSuperAdmin) return { sql: '', params: [] };
  // Data scope 'all' means every employee, even when the user is also linked to
  // one employee record (an HR Administrator usually is). Only the narrower
  // scopes below limit the rows.
  if (user.dataScope === 'all') return { sql: '', params: [] };
  const me = get<{ department_id: number | null }>('SELECT department_id FROM employees WHERE id = ?', user.employeeId as number);
  if (user.dataScope === 'own_team') {
    return { sql: ` AND (${alias}.supervisor_id = ? OR ${alias}.id = ?)`, params: [user.employeeId as number, user.employeeId as number] };
  }
  if (user.dataScope === 'own_department' && me?.department_id) {
    return { sql: ` AND (${alias}.department_id = ? OR ${alias}.hod_id = ?)`, params: [me.department_id, user.employeeId as number] };
  }
  return { sql: '', params: [] };
}

export function hasScope(user: AuthUser | undefined): boolean {
  if (!user) return false;
  const c = user.scopeContractors ?? [];
  const l = user.scopeLocations ?? [];
  const d = user.scopeDepartments ?? [];
  return c.length > 0 || l.length > 0 || d.length > 0;
}

export function assertContractorInScope(user: AuthUser | undefined, contractorId: number) {
  if (!user || user.isSuperAdmin) return;
  const sc = user.scopeContractors ?? [];
  if (sc.length && !sc.includes(contractorId)) throw new HttpError(403, 'Outside your scope');
}

export function assertEmployeeInScope(user: AuthUser | undefined, employee: { contractor_id?: number | null; work_location?: string | null; department_id?: number | null }) {
  if (!user || user.isSuperAdmin) return;
  const c = user.scopeContractors ?? [];
  const l = user.scopeLocations ?? [];
  const d = user.scopeDepartments ?? [];
  if (c.length && employee.contractor_id != null && !c.includes(employee.contractor_id)) throw new HttpError(403, 'Outside your scope');
  if (l.length && l.length && !l.includes('All') && employee.work_location && !l.includes(employee.work_location)) throw new HttpError(403, 'Outside your scope');
  if (d.length && employee.department_id != null && !d.includes(employee.department_id)) throw new HttpError(403, 'Outside your scope');
}

export function scopedEmployeeIds(user: AuthUser | undefined): number[] | null {
  const scope = employeeScope(user, 'e');
  if (!scope.sql) return null;
  return all<{ id: number }>(`SELECT e.id FROM employees e WHERE 1=1 ${scope.sql}`, ...scope.params).map((r) => r.id);
}
