import { useState } from 'react';
import { api, download, fmtDateTime } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Field, Input, Modal, Notice, PageHeader, StatCard, useToast } from '../ui';

export default function Backup() {
  const toast = useToast();
  const { has } = useAuth();
  const { data, loading, reload } = useFetch<any>('/backups');
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState<any>(null);
  const [confirmText, setConfirmText] = useState('');
  const [integrity, setIntegrity] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    try {
      const res = await api.post('/backups');
      toast.success(`Backup created: ${res.fileName} (integrity: ${res.integrity})`);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Backup failed'); }
    finally { setBusy(false); }
  }

  async function doRestore() {
    if (!restore) return;
    setBusy(true);
    try {
      const res = await api.post(`/backups/${restore.id}/restore`, { confirm: true });
      toast.success(`Database restored. Safety copy: ${res.safetyCopy}. Integrity: ${res.integrity}`);
      setRestore(null);
      setConfirmText('');
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Restore failed'); }
    finally { setBusy(false); }
  }

  async function checkIntegrity() {
    setBusy(true);
    try {
      const res = await api.post('/system/integrity-check');
      setIntegrity(res.result);
      toast[res.ok ? 'success' : 'error'](`Integrity check: ${res.result}`);
    } catch (err: any) { toast.error(err?.message ?? 'Integrity check failed'); }
    finally { setBusy(false); }
  }

  const health = data?.health;

  return (
    <div className="stack">
      <PageHeader
        title="Database Backup & Restore"
        subtitle="SQLite is the single source of truth. Automatic and manual backups are verified before they are recorded."
        actions={<>
          {has('backup', 'create') ? <Button loading={busy} onClick={checkIntegrity}>Integrity Check</Button> : null}
          {has('backup', 'create') ? <Button variant="primary" loading={busy} onClick={create}>Create Backup Now</Button> : null}
        </>}
      />

      <div className="grid grid-stats">
        <StatCard label="Database" value={health?.database?.ok ? 'OK' : 'DEGRADED'} tone={health?.database?.ok ? 'green' : 'red'} />
        <StatCard label="Database Size" value={`${((health?.database?.sizeBytes ?? 0) / 1048576).toFixed(2)} MB`} tone="blue" />
        <StatCard label="Integrity" value={health?.integrity ?? '—'} tone={health?.integrity === 'ok' ? 'green' : 'red'} />
        <StatCard label="Backups Stored" value={data?.rows?.length ?? 0} tone="slate" />
        <StatCard label="Last Backup" value={data?.last ? fmtDateTime(data.last.created_at) : 'Never'} tone="teal" hint={data?.last?.kind ? `${data.last.kind} · ${data.last.file_name}` : undefined} />
        <StatCard label="Server Uptime" value={`${Math.round((health?.uptimeSeconds ?? 0) / 60)} min`} tone="slate" />
      </div>

      {health?.database?.wal ? <Notice tone="info">SQLite WAL mode is active — concurrent readers are served safely while writes are serialized through the backend.</Notice> : null}
      {integrity && integrity !== 'ok' ? <Notice tone="danger">Integrity check reported: {integrity}</Notice> : null}

      <Card pad={false}>
        <div className="card-header">
          <h2>Backup history</h2>
          <span className="small muted">Directory: {data?.directory ?? '—'}</span>
        </div>
        <div className="table-wrap" style={{ maxHeight: '55vh' }}>
          <table className="data-table">
            <thead><tr><th>Created</th><th>File</th><th>Type</th><th>Size</th><th>Integrity</th><th>By</th><th /></tr></thead>
            <tbody>
              {loading ? <tr><td colSpan={7} className="table-state">Loading…</td></tr> : null}
              {(data?.rows ?? []).map((b: any) => (
                <tr key={b.id}>
                  <td className="nowrap">{fmtDateTime(b.created_at)}</td>
                  <td className="small">{b.file_name}</td>
                  <td><span className={`badge tone-${b.kind === 'auto' ? 'blue' : b.kind === 'pre-restore' ? 'amber' : 'slate'}`}>{b.kind}</span></td>
                  <td>{(b.size_bytes / 1048576).toFixed(2)} MB</td>
                  <td><span className={`badge tone-${b.integrity === 'ok' ? 'green' : 'red'}`}>{b.integrity}</span></td>
                  <td>{b.username}</td>
                  <td>
                    <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                      <Button size="sm" onClick={() => download(`/backups/${b.id}/download`, b.file_name)}>Download</Button>
                      {has('backup', 'restore') ? <Button size="sm" variant="ghost" onClick={() => setRestore(b)}>Restore</Button> : null}
                      {has('backup', 'create') ? <Button size="sm" variant="ghost" onClick={async () => {
                        if (!window.confirm(`Delete backup ${b.file_name}?`)) return;
                        try { await api.del(`/backups/${b.id}`); toast.success('Backup deleted'); reload(); } catch (err: any) { toast.error(err?.message ?? 'Failed'); }
                      }}>Delete</Button> : null}
                    </div>
                  </td>
                </tr>
              ))}
              {!loading && (data?.rows ?? []).length === 0 ? <tr><td colSpan={7} className="table-state">No backups yet — create one now</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <h2>Backup policy</h2>
        <p className="small muted mt8">
          Automatic backups run in the background according to <strong>System Configuration → Backup settings</strong>. Each backup is
          written with <code>VACUUM INTO</code>, verified with <code>PRAGMA integrity_check</code>, and timestamped. Restores create a
          pre-restore safety copy first and never overwrite the live database with an unverified file.
        </p>
      </Card>

      <Modal open={!!restore} title="Restore database from backup" onClose={() => setRestore(null)}
        footer={<><Button onClick={() => setRestore(null)}>Cancel</Button><Button variant="danger" loading={busy} disabled={confirmText !== 'RESTORE'} onClick={doRestore}>Restore database</Button></>}>
        <div className="stack">
          <Notice tone="danger">
            Restoring replaces the live database with the selected backup. A safety copy of the current database is created first. All
            users are logged out of the current data state and should refresh the application.
          </Notice>
          <dl className="kv">
            <dt>Backup file</dt><dd>{restore?.file_name}</dd>
            <dt>Created</dt><dd>{fmtDateTime(restore?.created_at)}</dd>
            <dt>Integrity</dt><dd>{restore?.integrity}</dd>
          </dl>
          <Field label="Type RESTORE to confirm" required>
            <Input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="RESTORE" />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
