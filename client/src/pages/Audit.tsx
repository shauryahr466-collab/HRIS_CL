import { useMemo, useState } from 'react';
import { download, fmtDateTime, qs, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Modal, PageHeader, Pagination, Input, Select, Spinner } from '../ui';

export default function Audit() {
  const { has } = useAuth();
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [module, setModule] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<any>(null);
  const detailFetch = useFetch<any>(detail ? `/audit/${detail.id}` : null, [detail?.id]);
  const path = useMemo(() => `/audit${qs({ from, to, module, search, page, pageSize: 50 })}`, [from, to, module, search, page]);
  const { data, loading } = useFetch<any>(path);

  const modules = ['devices', 'employees', 'reconciliation', 'import_export', 'users', 'roles', 'shifts', 'roster', 'leaves', 'force_attendance', 'muster', 'backup', 'settings', 'processing', 'biometric'];

  return (
    <div className="stack">
      <PageHeader
        title="Audit Trail"
        subtitle="Append-only activity history. Ordinary users cannot modify or delete audit records."
        actions={has('audit', 'export') ? <Button onClick={() => download(`/audit/export${qs({ from, to })}`, 'audit.xlsx')}>Export Excel</Button> : null}
      />
      <div className="filters">
        <label className="field"><span className="field-label">From</span><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></label>
        <label className="field"><span className="field-label">To</span><Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></label>
        <label className="field">
          <span className="field-label">Module</span>
          <Select value={module} onChange={(e) => { setModule(e.target.value); setPage(1); }}>
            <option value="">All modules</option>
            {modules.map((m) => <option key={m}>{m}</option>)}
          </Select>
        </label>
        <label className="field grow"><span className="field-label">Search</span><Input placeholder="User, remarks, record" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></label>
      </div>
      <Card pad={false}>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Date/Time</th><th>User</th><th>Module</th><th>Action</th><th>Record</th><th>Remarks</th><th>IP</th><th /></tr></thead>
            <tbody>
              {loading ? <tr><td colSpan={8} className="table-state"><Spinner /> Loading…</td></tr> : null}
              {(data?.rows ?? []).map((r: any) => (
                <tr key={r.id}>
                  <td className="nowrap">{fmtDateTime(r.created_at)}</td>
                  <td>{r.username}</td>
                  <td>{r.module}</td>
                  <td><span className="badge tone-slate">{r.action}</span></td>
                  <td className="small">{r.record_type ? `${r.record_type} ${r.record_id ?? ''}` : '—'}</td>
                  <td className="small" style={{ maxWidth: 320 }}>{r.remarks ?? ''}</td>
                  <td className="small muted">{r.ip ?? ''}</td>
                  <td><Button size="sm" onClick={() => setDetail(r)}>View</Button></td>
                </tr>
              ))}
              {!loading && (data?.rows ?? []).length === 0 ? <tr><td colSpan={8} className="table-state">No audit entries for these filters</td></tr> : null}
            </tbody>
          </table>
        </div>
        <div style={{ padding: '0 12px' }}>
          <Pagination page={data?.page ?? 1} pageSize={data?.pageSize ?? 50} total={data?.total ?? 0} onPage={setPage} />
        </div>
      </Card>

      <Modal open={!!detail} title="Audit entry" onClose={() => setDetail(null)} wide footer={<Button variant="primary" onClick={() => setDetail(null)}>Close</Button>}>
        {detailFetch.data ? (
          <div className="stack">
            <dl className="kv">
              <dt>When</dt><dd>{fmtDateTime(detailFetch.data.row.created_at)}</dd>
              <dt>User</dt><dd>{detailFetch.data.row.username} (#{detailFetch.data.row.user_id})</dd>
              <dt>Module / action</dt><dd>{detailFetch.data.row.module} · {detailFetch.data.row.action}</dd>
              <dt>Record</dt><dd>{detailFetch.data.row.record_type} {detailFetch.data.row.record_id}</dd>
              <dt>IP</dt><dd>{detailFetch.data.row.ip ?? '—'}</dd>
              <dt>Remarks</dt><dd>{detailFetch.data.row.remarks ?? '—'}</dd>
            </dl>
            <div className="grid grid-2">
              <div>
                <h3>Before</h3>
                <pre className="sync-log" style={{ background: '#f8fafc', padding: 10, borderRadius: 6, overflow: 'auto', maxHeight: 300 }}>{pretty(detailFetch.data.row.before_json)}</pre>
              </div>
              <div>
                <h3>After</h3>
                <pre className="sync-log" style={{ background: '#f8fafc', padding: 10, borderRadius: 6, overflow: 'auto', maxHeight: 300 }}>{pretty(detailFetch.data.row.after_json)}</pre>
              </div>
            </div>
          </div>
        ) : <Spinner />}
      </Modal>
    </div>
  );
}

function pretty(value: string | null) {
  if (!value) return '—';
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}
