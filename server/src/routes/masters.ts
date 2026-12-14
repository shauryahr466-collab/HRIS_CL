import { Router } from 'express';
import { requireSuperAdmin } from '../auth';
import { ah, notFound } from '../lib/http';
import { audit } from '../lib/audit';
import { broadcast } from '../realtime';
import { createMaster, deleteMaster, getMaster, listMaster, masterKind, updateMaster } from '../services/masters';

/**
 * Master data administration, available only to a Super Admin. Kept separate
 * from the operational routes so a role with the employees or leaves permission
 * cannot delete a department or a status code.
 */
/**
 * The guard is scoped to /masters paths. Mounted at /api, an unscoped
 * router.use() also answered every route registered after this router, so an
 * HR user got 403 on the payroll sheet and the missed-punch list.
 */
const router = Router();
router.use('/masters', requireSuperAdmin);

router.get('/masters/:kind', ah((req, res) => {
  const kind = masterKind(req.params.kind);
  res.json({ kind, rows: listMaster(kind) });
}));

router.post('/masters/:kind', ah((req, res) => {
  const kind = masterKind(req.params.kind);
  const row = createMaster(kind, req.body);
  audit(req, {
    module: 'masters',
    action: 'create',
    recordType: kind,
    recordId: row.id ?? row.code,
    after: row,
  });
  broadcast('masters.updated', { kind });
  res.status(201).json({ row });
}));

router.put('/masters/:kind/:id', ah((req, res) => {
  const kind = masterKind(req.params.kind);
  const before = getMaster(kind, req.params.id);
  if (!before) throw notFound('This master record no longer exists');
  const row = updateMaster(kind, req.params.id, req.body);
  audit(req, {
    module: 'masters',
    action: 'update',
    recordType: kind,
    recordId: (row.id ?? row.code) as string | number,
    before,
    after: row,
  });
  broadcast('masters.updated', { kind });
  res.json({ row });
}));

router.delete('/masters/:kind/:id', ah((req, res) => {
  const kind = masterKind(req.params.kind);
  const before = deleteMaster(kind, req.params.id);
  audit(req, {
    module: 'masters',
    action: 'delete',
    recordType: kind,
    recordId: (before.id ?? before.code) as string | number,
    before,
  });
  broadcast('masters.updated', { kind });
  res.json({ ok: true });
}));

export default router;
