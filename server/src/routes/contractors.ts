import { Router } from 'express';
import { all, get, run } from '../db';
import { requirePermission } from '../auth';
import { ah, badRequest, notFound, optStr, paging, str } from '../lib/http';
import { audit } from '../lib/audit';
import { sendWorkbook } from '../services/export';
import { settingsMap } from '../db/seed';

const router = Router();

const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,19}$/;

function listWhere(query: any) {
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  const search = str(query?.search, 120);
  if (search) {
    where.push('(c.code LIKE ? OR c.name LIKE ? OR c.contact_person LIKE ? OR c.phone LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q);
  }
  const status = str(query?.status, 10).toLowerCase();
  if (status === 'active') where.push('c.is_active = 1');
  if (status === 'inactive') where.push('c.is_active = 0');
  return { sql: where.join(' AND '), params };
}

function validate(body: any, id = 0) {
  const code = str(body?.code, 20).toUpperCase();
  const name = str(body?.name, 120);
  if (!code) throw badRequest('Contractor code is required');
  if (!CODE_RE.test(code)) throw badRequest('Contractor code must be 2 to 20 letters, numbers, dash or underscore');
  if (!name) throw badRequest('Contractor name is required');
  const sameCode = get<{ id: number }>('SELECT id FROM contractors WHERE code = ? COLLATE NOCASE AND id <> ?', code, id);
  if (sameCode) throw badRequest(`Contractor code "${code}" already exists`);
  const sameName = get<{ id: number }>('SELECT id FROM contractors WHERE name = ? COLLATE NOCASE AND id <> ?', name, id);
  if (sameName) throw badRequest(`Contractor "${name}" already exists`);
  return {
    code,
    name,
    contactPerson: optStr(body?.contactPerson, 120),
    phone: optStr(body?.phone, 40),
    email: optStr(body?.email, 120),
    address: optStr(body?.address, 300),
  };
}

function activeFlag(value: unknown, fallback = 1): number {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase()) ? 1 : 0;
}

router.get('/contractors', requirePermission('contractors', 'view'), ah((req, res) => {
  const pg = paging(req, 50);
  const { sql, params } = listWhere(req.query);
  const rows = all(
    `SELECT c.* FROM contractors c WHERE ${sql}
      ORDER BY c.is_active DESC, c.name COLLATE NOCASE LIMIT ? OFFSET ?`,
    ...params,
    pg.limit,
    pg.offset,
  );
  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM contractors c WHERE ${sql}`, ...params)?.c ?? 0;
  res.json({ rows, total, page: pg.page, pageSize: pg.pageSize });
}));

/** Active contractors only, for the employee dropdown in the next step. */
router.get('/contractors/options', requirePermission('contractors', 'view'), ah((_req, res) => {
  res.json({ rows: all('SELECT id, code, name FROM contractors WHERE is_active = 1 ORDER BY name COLLATE NOCASE') });
}));

router.get('/contractors/export', requirePermission('contractors', 'export'), ah(async (req, res) => {
  const { sql, params } = listWhere(req.query);
  const rows = all<any>(`SELECT * FROM contractors c WHERE ${sql} ORDER BY c.is_active DESC, c.name COLLATE NOCASE`, ...params);
  await sendWorkbook(res, 'contractors.xlsx', {
    sheetName: 'Contractors',
    title: 'Contractor Master',
    subtitle: 'Outsource contractors that supply workers to the plant',
    meta: [`Contractors: ${rows.length}`, `Exported by: ${req.user!.fullName}`],
    columns: [
      { key: 'code', header: 'Code', width: 12 },
      { key: 'name', header: 'Contractor', width: 34 },
      { key: 'contact_person', header: 'Contact Person', width: 22 },
      { key: 'phone', header: 'Phone', width: 18 },
      { key: 'email', header: 'Email', width: 26 },
      { key: 'address', header: 'Address', width: 34 },
      { key: 'status', header: 'Status', width: 12 },
    ],
    rows: rows.map((r) => ({
      code: r.code,
      name: r.name,
      contact_person: r.contact_person ?? '',
      phone: r.phone ?? '',
      email: r.email ?? '',
      address: r.address ?? '',
      status: r.is_active ? 'Active' : 'Inactive',
    })),
    company: settingsMap().company_name,
  });
  audit(req, { module: 'contractors', action: 'export', after: { rows: rows.length } });
}));

router.get('/contractors/:id', requirePermission('contractors', 'view'), ah((req, res) => {
  const id = Number(req.params.id);
  const contractor = get<any>('SELECT * FROM contractors WHERE id = ?', id);
  if (!contractor) throw notFound('Contractor not found');
  const counts = get<any>(
    `SELECT COUNT(*) AS employees,
            SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
            SUM(CASE WHEN verification_status = 'pending' THEN 1 ELSE 0 END) AS pending_verification,
            SUM(CASE WHEN verification_status = 'verified' THEN 1 ELSE 0 END) AS verified,
            SUM(CASE WHEN verification_status = 'rejected' THEN 1 ELSE 0 END) AS rejected
       FROM employees WHERE contractor_id = ?`,
    id,
  );
  res.json({ contractor, counts });
}));

router.post('/contractors', requirePermission('contractors', 'create'), ah((req, res) => {
  const v = validate(req.body);
  const isActive = activeFlag(req.body?.isActive, 0);
  const result = run(
    `INSERT INTO contractors (code, name, contact_person, phone, email, address, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    v.code,
    v.name,
    v.contactPerson,
    v.phone,
    v.email,
    v.address,
    isActive,
  );
  audit(req, {
    module: 'contractors',
    action: 'create',
    recordType: 'contractor',
    recordId: result.lastInsertRowid,
    after: { ...v, isActive },
  });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/contractors/:id', requirePermission('contractors', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const before = get<any>('SELECT * FROM contractors WHERE id = ?', id);
  if (!before) throw notFound('Contractor not found');
  const v = validate(
    {
      ...before,
      code: req.body?.code ?? before.code,
      name: req.body?.name ?? before.name,
      contactPerson: req.body?.contactPerson ?? before.contact_person,
      phone: req.body?.phone ?? before.phone,
      email: req.body?.email ?? before.email,
      address: req.body?.address ?? before.address,
    },
    id,
  );
  const isActive = activeFlag(req.body?.isActive, before.is_active);
  run(
    `UPDATE contractors
        SET code = ?, name = ?, contact_person = ?, phone = ?, email = ?, address = ?,
            is_active = ?, updated_at = datetime('now')
      WHERE id = ?`,
    v.code,
    v.name,
    v.contactPerson,
    v.phone,
    v.email,
    v.address,
    isActive,
    id,
  );
  audit(req, {
    module: 'contractors',
    action: 'edit',
    recordType: 'contractor',
    recordId: id,
    before: {
      code: before.code,
      name: before.name,
      contactPerson: before.contact_person,
      phone: before.phone,
      email: before.email,
      address: before.address,
      isActive: before.is_active,
    },
    after: { ...v, isActive },
  });
  res.json({ ok: true });
}));

/**
 * Deactivate, never delete. A contractor will be referenced by employees and
 * bills, so the row stays for history. Reactivate with the Edit form.
 */
router.delete('/contractors/:id', requirePermission('contractors', 'delete'), ah((req, res) => {
  const id = Number(req.params.id);
  const before = get<any>('SELECT * FROM contractors WHERE id = ?', id);
  if (!before) throw notFound('Contractor not found');
  run(`UPDATE contractors SET is_active = 0, updated_at = datetime('now') WHERE id = ?`, id);
  audit(req, {
    module: 'contractors',
    action: 'deactivate',
    recordType: 'contractor',
    recordId: id,
    before: { isActive: before.is_active },
    after: { isActive: 0 },
  });
  res.json({ ok: true });
}));

export default router;
