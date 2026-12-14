import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, download, fmtDateTime, qs, today } from '../api';
import { useDebounced, useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, DateField, Field, Input, Modal, Notice, PageHeader, Pagination, Select, StatCard, Tabs, useToast } from '../ui';
import { bsDateLabel } from '../bs';
import DashboardStrip from '../components/DashboardStrip';

export default function Biometric() {
  const toast = useToast();
  const { has } = useAuth();
  const [tab, setTab] = useState('records');
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [deviceId, setDeviceId] = useState('');
  const [source, setSource] = useState('');
  const [matched, setMatched] = useState('');
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [page, setPage] = useState(1);
  const pageSize = 50;

  const devices = useFetch<any>('/devices');
  const path = useMemo(() => `/biometric${qs({ from, to, deviceId, source, matched, search: debounced, page, pageSize })}`, [from, to, deviceId, source, matched, debounced, page]);
  const { data, loading, reload } = useFetch<any>(path);
  const unmatched = useFetch<any>(tab === 'unmatched' ? '/biometric/unmatched' : null, [tab]);
  const options = useFetch<any>('/employees/options');
  const { data: strip } = useFetch<any>('/biometric/strip');
  const [mapRow, setMapRow] = useState<any>(null);
  const [mapEmployee, setMapEmployee] = useState('');
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => setPage(1), [from, to, deviceId, source, matched, debounced]);

  async function saveMapping() {
    if (!mapEmployee || !mapRow) return;
    setBusy(true);
    try {
      await api.put(`/employees/${mapEmployee}`, { biometricId: mapRow.device_user_id });
      await api.post('/biometric/remap', {});
      toast.success(`Biometric ID ${mapRow.device_user_id} mapped and punches re-linked`);
      setMapRow(null);
      setMapEmployee('');
      reload();
      unmatched.reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not map biometric ID');
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<any>[] = [
    { key: 'punch_time', header: 'Punch Date & Time (BS / AD)', render: (r) => (<span className="nowrap"><span className="mono">{bsDateLabel(String(r.punch_time).slice(0, 10))}</span><br /><span className="small muted">{r.punch_time}</span></span>) },
    { key: 'device_user_id', header: 'Device User ID' },
    { key: 'emp_code', header: 'Employee Code', render: (r) => r.emp_code ?? <span className="badge tone-amber">unmatched</span> },
    { key: 'employee_name', header: 'Employee Name', render: (r) => (r.employee_id && r.employee_name ? <Link to={`/employees/${r.employee_id}`}>{r.employee_name}</Link> : r.employee_name ?? '—') },
    { key: 'device_name', header: 'Device', render: (r) => r.device_name ?? 'Excel import' },
    { key: 'punch_type', header: 'Punch Type' },
    { key: 'verify_type', header: 'Verify' },
    { key: 'source', header: 'Source', render: (r) => <span className={`badge tone-${r.source === 'push' ? 'purple' : r.source === 'device' ? 'blue' : r.source === 'simulator' ? 'amber' : 'teal'}`}>{r.source}</span> },
    { key: 'created_at', header: 'Stored', render: (r) => fmtDateTime(r.created_at) },
  ];

  return (
    <div className="stack">
      
    <DashboardStrip items={strip ? [
        { label: 'Punches today', value: strip.punchesToday, to: '/biometric' },
        { label: 'No punch', value: strip.noPunch, to: '/biometric' },
      ] : []} />

      <PageHeader
        title="Biometric Attendance Records"
        subtitle="Immutable raw punch data as received from devices. Corrections are made in Daily Reconciliation, never here."
        actions={
          <>
            {has('devices', 'edit') ? (
              <Button
                loading={syncing}
                onClick={async () => {
                  setSyncing(true);
                  try {
                    const res = await api.post<any>('/devices/sync-all');
                    const inserted = (res.results ?? []).reduce((a: number, r: any) => a + (r.inserted ?? 0), 0);
                    const failed = (res.results ?? []).filter((r: any) => r.status === 'failed');
                    if (failed.length) {
                      toast.error(`Synced ${res.results.length} device(s), ${inserted} new record(s). Failed: ${failed.map((f: any) => f.deviceName).join(', ')}`);
                    } else {
                      toast.success(`Synced ${res.results.length} device(s), ${inserted} new record(s)`);
                    }
                    reload();
                    devices.reload();
                  } catch (err: any) {
                    toast.error(err?.message ?? 'Sync failed');
                  } finally {
                    setSyncing(false);
                  }
                }}
              >
                Sync now
              </Button>
            ) : null}
            <Button onClick={() => download(`/export/raw-punches${qs({ from, to })}`, 'raw-punches.xlsx')}>Export</Button>
            {has('biometric', 'edit') ? (
              <Button onClick={async () => {
                try {
                  const res = await api.post('/biometric/remap', {});
                  toast.success(`${res.updated} punch(es) re-linked to employees`);
                  reload();
                  unmatched.reload();
                } catch (err: any) { toast.error(err?.message ?? 'Remap failed'); }
              }}>Re-link Unmapped</Button>
            ) : null}
          </>
        }
      />

      <div className="grid grid-stats">
        <StatCard label="Records In Filter" value={Number(data?.total ?? 0).toLocaleString()} tone="blue" />
        <StatCard label="Device Users" value={data?.summary?.device_users ?? 0} tone="slate" />
        <StatCard label="Unmatched In Filter" value={data?.summary?.unmatched ?? 0} tone="amber" />
        <StatCard label="Unmapped Device Users" value={unmatched.data?.rows?.length ?? 0} tone="orange" hint="Across all stored punches" />
      </div>

      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { key: 'records', label: 'Punch Records' },
          { key: 'unmatched', label: 'Unmapped Device Users', count: unmatched.data?.rows?.length ?? 0 },
        ]}
      />

      {tab === 'records' ? (
        <>
          <div className="filters">
            <DateField label="From" compact value={from} onChange={setFrom} />
            <DateField label="To" compact value={to} onChange={setTo} />
            <label className="field">
              <span className="field-label">Device</span>
              <Select value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                <option value="">All devices</option>
                {(devices.data?.rows ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </label>
            <label className="field">
              <span className="field-label">Source</span>
              <Select value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="">All</option>
                <option value="device">Device (pull)</option>
                <option value="push">ADMS push</option>
                <option value="excel">Excel import</option>
                <option value="simulator">Simulator (test)</option>
              </Select>
            </label>
            <label className="field">
              <span className="field-label">Mapping</span>
              <Select value={matched} onChange={(e) => setMatched(e.target.value)}>
                <option value="">All</option>
                <option value="yes">Matched employee</option>
                <option value="no">Unmatched</option>
              </Select>
            </label>
            <label className="field grow"><span className="field-label">Search</span><Input placeholder="Employee code, name or device user ID" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
          </div>

          <Card pad={false}>
            <DataTable columns={columns} rows={data?.rows ?? []} loading={loading} empty="No punch records for the selected filters" rowKey={(r) => String(r.id)} />
            <div style={{ padding: '0 12px' }}>
              <Pagination page={data?.page ?? 1} pageSize={data?.pageSize ?? pageSize} total={data?.total ?? 0} onPage={setPage} />
            </div>
          </Card>
        </>
      ) : (
        <Card pad={false}>
          <div className="card-header">
            <h2>Device users without an employee mapping</h2>
            <span className="small muted">Map the device ID to an employee so punches reach attendance.</span>
          </div>
          <DataTable
            rows={unmatched.data?.rows ?? []}
            loading={unmatched.loading}
            empty="All device users are mapped to employees"
            rowKey={(r: any) => r.device_user_id}
            columns={[
              { key: 'device_user_id', header: 'Device User ID' },
              { key: 'punches', header: 'Punches', align: 'right' },
              { key: 'first_seen', header: 'First Seen' },
              { key: 'last_seen', header: 'Last Seen' },
              {
                key: 'map',
                header: '',
                render: (r: any) => (has('employees', 'edit') ? <Button size="sm" onClick={() => setMapRow(r)}>Map to employee</Button> : null),
              },
            ]}
          />
        </Card>
      )}

      <Notice tone="info">
        Raw punches are permanent. Duplicate prevention uses a SHA-256 fingerprint of device serial, device user ID, timestamp, punch
        type, verification type and status — re-syncing or re-importing the same event never creates a second row.
      </Notice>

      <Modal open={mapRow !== null} title={`Map device user ${mapRow?.device_user_id ?? ''}`} onClose={() => setMapRow(null)}
        footer={<><Button onClick={() => setMapRow(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={saveMapping} disabled={!mapEmployee}>Map and re-link</Button></>}>
        <div className="stack">
          <p className="small muted">
            Choose the employee who owns device user <strong>{mapRow?.device_user_id}</strong>. Existing punches for this device user
            will be linked immediately.
          </p>
          <Field label="Employee" required>
            <Select value={mapEmployee} onChange={(e) => setMapEmployee(e.target.value)}>
              <option value="">Select employee</option>
              {(options.data?.supervisors ?? []).map((e: any) => (
                <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>
              ))}
            </Select>
          </Field>
        </div>
      </Modal>
    </div>
  );
}
