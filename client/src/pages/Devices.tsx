import { useState } from 'react';
import { api, fmtDateTime, today } from '../api';
import { useFetch, useRealtime } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, DataTable, Field, Input, Modal, Notice, PageHeader, Select, StatCard, useToast, Column } from '../ui';

const emptyDevice = {
  name: '', serialNumber: '', ip: '', port: 4370, commKey: '0', location: '', model: '',
  firmwareVersion: '', pushVersion: '', protocolConfirmed: false,
  protocol: 'pull', syncIntervalMinutes: 5, overlapMinutes: 120, isEnabled: true, branchId: '',
};

const PROTOCOL_LABEL: Record<string, string> = {
  pull: 'Pull over LAN (port 4370)',
  push: 'ADMS / PUSH',
  simulator: 'Simulator (test)',
};

export default function Devices() {
  const toast = useToast();
  const { has } = useAuth();
  const { data, loading, reload } = useFetch<any>('/devices');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<any>(emptyDevice);
  const [busy, setBusy] = useState(false);
  const [logsFor, setLogsFor] = useState<any>(null);
  const [testResult, setTestResult] = useState<any>(null);
  const [testing, setTesting] = useState<number | null>(null);
  const [syncing, setSyncing] = useState<number | null>(null);
  const [deviceUsers, setDeviceUsers] = useState<any>(null);

  const logs = useFetch<any>(logsFor ? `/devices/${logsFor.id}` : null, [logsFor]);

  useRealtime((event) => {
    if (event === 'device.sync' || event === 'dashboard.refresh') reload();
  });

  function openCreate() {
    setEditing(null);
    setForm(emptyDevice);
    setTestResult(null);
    setFormOpen(true);
  }
  function openEdit(d: any) {
    setEditing(d);
    setForm({
      name: d.name, serialNumber: d.serial_number, ip: d.ip ?? '', port: d.port, commKey: d.comm_key,
      location: d.location ?? '', model: d.model ?? '', protocol: d.protocol,
      firmwareVersion: d.firmware_version ?? '', pushVersion: d.push_version ?? '',
      protocolConfirmed: !!d.protocol_confirmed,
      syncIntervalMinutes: d.sync_interval_minutes, overlapMinutes: d.overlap_minutes, isEnabled: !!d.is_enabled, branchId: d.branch_id ?? '',
    });
    setTestResult(null);
    setFormOpen(true);
  }

  async function save() {
    setBusy(true);
    try {
      if (editing) await api.put(`/devices/${editing.id}`, form);
      else await api.post('/devices', form);
      toast.success(editing ? 'Device updated' : 'Device added');
      setFormOpen(false);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save device');
    } finally {
      setBusy(false);
    }
  }

  async function test(d: any) {
    setTesting(d.id);
    setTestResult(null);
    try {
      const res = await api.post(`/devices/${d.id}/test`);
      setTestResult({ device: d.name, ...res });
      toast[res.ok ? 'success' : 'error'](res.ok ? `${d.name} is reachable` : `${d.name}: ${res.error}`);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Connection test failed');
    } finally {
      setTesting(null);
    }
  }

  async function sync(d: any) {
    setSyncing(d.id);
    try {
      const res = await api.post(`/devices/${d.id}/sync`);
      toast.success(`${d.name}: ${res.inserted} new record(s), ${res.duplicates} duplicate(s) skipped`);
      reload();
      if (logsFor?.id === d.id) logs.reload();
    } catch (err: any) {
      toast.error(`${d.name}: ${err?.message ?? 'Synchronisation failed'}`);
      reload();
    } finally {
      setSyncing(null);
    }
  }

  async function remove(d: any) {
    if (!window.confirm(`Delete device "${d.name}"? Devices with stored punches cannot be deleted.`)) return;
    try {
      await api.del(`/devices/${d.id}`);
      toast.success('Device deleted');
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Delete failed');
    }
  }

  async function loadDeviceUsers(d: any) {
    try {
      const res = await api.get(`/devices/${d.id}/device-users`);
      setDeviceUsers({ device: d.name, ...res });
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not read enrolled users');
    }
  }

  const columns: Column<any>[] = [
    { key: 'name', header: 'Device', render: (r) => <div><strong>{r.name}</strong><div className="small muted">{r.location || '—'}</div></div> },
    { key: 'serial_number', header: 'Serial No.' },
    { key: 'protocol', header: 'Mode', render: (r) => (
      <span className={`badge tone-${r.protocol === 'simulator' ? 'amber' : r.protocol === 'push' ? 'purple' : 'blue'}`}>
        {PROTOCOL_LABEL[r.protocol]}
      </span>
    ) },
    { key: 'ip', header: 'IP / Port', render: (r) => (r.protocol === 'push' ? 'Device → server' : `${r.ip || '—'}:${r.port}`) },
    {
      key: 'computedStatus',
      header: 'Connection',
      render: (r) => (
        <div>
          <span className="chip"><span className={`dot ${r.testMode ? 'dot-amber' : r.computedStatus === 'connected' ? 'dot-green' : r.computedStatus === 'failed' ? 'dot-red' : 'dot-slate'}`} />
            {r.testMode ? 'Test mode' : r.computedStatus}
          </span>
          {r.statusDetail ? <div className="small muted" style={{ maxWidth: 240 }}>{r.statusDetail}</div> : null}
        </div>
      ),
    },
    {
      key: 'integration',
      header: 'Site Details',
      render: (r) => {
        const integration = r.integration ?? { applicable: r.protocol !== 'simulator', ready: false, missing: [] };
        if (!integration.applicable) return <span className="muted small">Test mode</span>;
        return (
          <div>
            <span className={`badge tone-${integration.ready ? 'green' : 'amber'}`}>
              {integration.ready ? 'Verified' : `${integration.missing.length} detail(s) needed`}
            </span>
            {!integration.ready && integration.missing.length ? (
              <div className="small muted" style={{ maxWidth: 220 }}>{integration.missing.join(', ')}</div>
            ) : null}
          </div>
        );
      },
    },
    { key: 'last_sync_at', header: 'Last Sync', render: (r) => (r.last_sync_at ? fmtDateTime(r.last_sync_at) : 'Never') },
    { key: 'total_downloaded', header: 'Downloaded', align: 'right', render: (r) => Number(r.total_downloaded || 0).toLocaleString() },
    {
      key: 'lastRun', header: 'Last Run', render: (r) => r.lastRun ? (
        <div className="small">
          <div>New: <strong>{r.lastRun.inserted}</strong> · Dup: {r.lastRun.duplicates}</div>
          <div className="muted">{r.lastRun.status}</div>
        </div>
      ) : <span className="muted small">—</span>,
    },
    {
      key: 'actions',
      header: '',
      render: (r) => (
        <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
          <Button size="sm" loading={testing === r.id} onClick={() => test(r)}>Test</Button>
          {has('devices', 'edit') ? <Button size="sm" variant="primary" loading={syncing === r.id} onClick={() => sync(r)}>Sync</Button> : null}
          <Button size="sm" variant="ghost" onClick={() => setLogsFor(r)}>Logs</Button>
          {has('devices', 'edit') ? <Button size="sm" variant="ghost" onClick={() => openEdit(r)}>Edit</Button> : null}
          {has('devices', 'delete') ? <Button size="sm" variant="ghost" onClick={() => remove(r)}>Delete</Button> : null}
        </div>
      ),
    },
  ];

  return (
    <div className="stack">
      <PageHeader
        title="ZKTeco Device Management"
        subtitle="Manage biometric terminals, verify real connectivity, synchronise attendance and review every sync log."
        actions={<>
          {has('devices', 'edit') ? <Button onClick={async () => {
            try {
              const res = await api.post('/devices/sync-all');
              const inserted = res.results.reduce((a: number, r: any) => a + r.inserted, 0);
              toast.success(`Synchronised ${res.results.length} device(s), ${inserted} new record(s)`);
              reload();
            } catch (err: any) { toast.error(err?.message ?? 'Sync failed'); }
          }}>Sync All Devices</Button> : null}
          {has('devices', 'create') ? <Button variant="primary" onClick={openCreate}>+ Add Device</Button> : null}
        </>}
      />

      <div className="grid grid-stats">
        <StatCard label="Devices" value={data?.summary?.total ?? 0} tone="blue" />
        <StatCard label="Connected" value={data?.summary?.connected ?? 0} tone="green" />
        <StatCard label="Connection Failed" value={data?.summary?.failed ?? 0} tone="red" />
        <StatCard label="Disabled" value={data?.summary?.disabled ?? 0} tone="slate" />
        <StatCard label="Records Downloaded" value={Number(data?.summary?.totalRecords ?? 0).toLocaleString()} tone="teal" />
      </div>

      {(data?.rows ?? []).some((d: any) => d.integration?.applicable && !d.integration.ready) ? (
        <Notice tone="warn">
          <strong>Real ZKTeco communication is disabled until each terminal's site details are supplied.</strong> Every real terminal
          needs its exact model, firmware version and (for ADMS/PUSH units) the push protocol version, plus an on-site protocol
          confirmation, before it can be enabled or synchronised. The device list shows what is still missing on each one.
        </Notice>
      ) : null}

      {data?.summary?.testMode ? (
        <Notice tone="warn">
          <strong>Test mode in use:</strong> {data.summary.testMode} device(s) are simulators. They generate sample punches and are
          clearly labelled. Real ZKTeco connectivity still requires testing with your actual terminal model and firmware.
        </Notice>
      ) : null}

      {testResult ? (
        <Notice tone={testResult.ok ? 'success' : 'danger'}>
          <strong>{testResult.device}:</strong> {testResult.ok ? 'reachable and responding' : testResult.error}
          {testResult.info ? <span className="small"> · {JSON.stringify(testResult.info).slice(0, 220)}</span> : null}
        </Notice>
      ) : null}

      <Card pad={false}>
        <DataTable columns={columns} rows={data?.rows ?? []} loading={loading} empty="No devices configured yet" rowKey={(r) => String(r.id)} />
      </Card>

      <Card>
        <div className="stack">
          <h3>Connecting a real device</h3>
          <div className="small muted" style={{ lineHeight: 1.7 }}>
            <strong>Pull mode:</strong> give the device a fixed LAN IP, keep port 4370 open and make sure this server can reach it. The
            server downloads the log each interval; records already stored are skipped by fingerprint.
            <br />
            <strong>ADMS / PUSH mode:</strong> point the terminal's “Cloud Server / ADMS” settings to this server IP on port 3000 and
            enable domain name = off. The first contact auto-registers the device (disabled) so you can verify its serial number, then
            enable it.
            <br />
            <strong>Simulator:</strong> test mode only — never treat it as proof that a physical device works.
          </div>
          <div className="row">
            <span className="chip">PUSH endpoint: http://SERVER-IP:3000/iclock/cdata</span>
            <span className="chip">Pull port: 4370/tcp</span>
          </div>
        </div>
      </Card>

      <Modal open={formOpen} title={editing ? `Edit device · ${editing.name}` : 'Add ZKTeco device'} onClose={() => setFormOpen(false)} wide
        footer={<><Button onClick={() => setFormOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={save} disabled={!form.name || !form.serialNumber}>Save device</Button></>}>
        <div className="form-grid">
          <Field label="Device name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Factory Main Gate" /></Field>
          <Field label="Serial number" required hint="Must match the serial shown on the device menu">
            <Input value={form.serialNumber} onChange={(e) => setForm({ ...form, serialNumber: e.target.value })} />
          </Field>
          <Field label="Connection mode">
            <Select value={form.protocol} onChange={(e) => setForm({ ...form, protocol: e.target.value })}>
              <option value="pull">Pull over LAN (ZK protocol)</option>
              <option value="push">ADMS / PUSH</option>
              <option value="simulator">Simulator (test mode)</option>
            </Select>
          </Field>
          <Field label="Exact model" hint="From the device label or Menu → Info"><Input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="e.g. ZKTeco MB2000/ID" /></Field>
          <Field label="Firmware version" hint="Menu → Info / Firmware Version, e.g. 6.60.1.0"><Input value={form.firmwareVersion} onChange={(e) => setForm({ ...form, firmwareVersion: e.target.value })} placeholder="6.60.1.0" /></Field>
          {form.protocol === 'push' ? (
            <Field label="ADMS / PUSH version" hint="Reported in the device's Cloud Server/ADMS screen; also captured from the first heartbeat">
              <Input value={form.pushVersion} onChange={(e) => setForm({ ...form, pushVersion: e.target.value })} placeholder="e.g. 2.2.14" />
            </Field>
          ) : null}
          <Field label="IP address" hint={form.protocol === 'push' ? 'Not required for PUSH devices' : 'LAN address of the terminal'}>
            <Input value={form.ip} onChange={(e) => setForm({ ...form, ip: e.target.value })} disabled={form.protocol === 'push'} placeholder="192.168.10.201" />
          </Field>
          <Field label="Communication port"><Input type="number" value={form.port} onChange={(e) => setForm({ ...form, port: Number(e.target.value) })} disabled={form.protocol === 'push'} /></Field>
          <Field label="Communication key" hint="0 for most devices"><Input value={form.commKey} onChange={(e) => setForm({ ...form, commKey: e.target.value })} /></Field>
          <Field label="Location"><Input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="Factory / Mines / Office" /></Field>
          <Field label="Sync interval (minutes)"><Input type="number" min={1} max={1440} value={form.syncIntervalMinutes} onChange={(e) => setForm({ ...form, syncIntervalMinutes: Number(e.target.value) })} /></Field>
          <Field label="Overlap window (minutes)" hint="Re-reads this much before the last checkpoint to catch delayed uploads">
            <Input type="number" min={0} max={1440} value={form.overlapMinutes} onChange={(e) => setForm({ ...form, overlapMinutes: Number(e.target.value) })} />
          </Field>
          <Field label="Device enabled">
            <Select value={form.isEnabled ? '1' : '0'} onChange={(e) => setForm({ ...form, isEnabled: e.target.value === '1' })}>
              <option value="1">Enabled (auto + manual sync)</option>
              <option value="0">Disabled</option>
            </Select>
          </Field>
          <Field label="On-site verification" hint="Confirm model, firmware and protocol from the device itself">
            <Select value={form.protocolConfirmed ? '1' : '0'} onChange={(e) => setForm({ ...form, protocolConfirmed: e.target.value === '1' })}>
              <option value="0">Not yet verified</option>
              <option value="1">Model, firmware and protocol verified on site</option>
            </Select>
          </Field>
          {form.isEnabled && form.protocol !== 'simulator' && (!form.model || !form.firmwareVersion || !form.protocolConfirmed || (form.protocol === 'push' && !form.pushVersion)) ? (
            <Notice tone="warn">
              This terminal cannot be enabled until the exact model, firmware version{form.protocol === 'push' ? ', ADMS/PUSH version' : ''} and
              on-site protocol confirmation are filled in. Leave it disabled and save the details first.
            </Notice>
          ) : null}
        </div>
        {form.protocol === 'simulator' ? (
          <Notice tone="warn">
            Simulator devices generate synthetic punches for workflow testing. They are always labelled “test mode” and must not be
            used to claim real device integration.
          </Notice>
        ) : null}
      </Modal>

      <Modal open={logsFor !== null} title={`Synchronisation log · ${logsFor?.name ?? ''}`} onClose={() => setLogsFor(null)} wide
        footer={<><Button onClick={() => logsFor && loadDeviceUsers(logsFor)}>Read enrolled users</Button><Button variant="primary" onClick={() => setLogsFor(null)}>Close</Button></>}>
        {logs.loading && !logs.data ? <p className="muted">Loading…</p> : null}
        {logs.data ? (
          <div className="stack">
            <div className="row">
              <span className="chip">Status: {logs.data.device.computedStatus}</span>
              <span className="chip">Stored punches: {logs.data.pending}</span>
              <span className="chip">Total downloaded: {logs.data.device.total_downloaded}</span>
            </div>
            <div className="table-wrap" style={{ maxHeight: 340 }}>
              <table className="data-table">
                <thead><tr><th>Started</th><th>Trigger</th><th>Status</th><th>Fetched</th><th>New</th><th>Duplicate</th><th>Unmatched</th><th>Message</th></tr></thead>
                <tbody>
                  {logs.data.logs.map((l: any) => (
                    <tr key={l.id}>
                      <td className="nowrap">{fmtDateTime(l.started_at)}</td>
                      <td>{l.trigger_type}</td>
                      <td><span className={`badge tone-${l.status === 'success' ? 'green' : l.status === 'failed' ? 'red' : 'amber'}`}>{l.status}</span></td>
                      <td>{l.fetched}</td>
                      <td>{l.inserted}</td>
                      <td>{l.duplicates}</td>
                      <td>{l.unmatched}</td>
                      <td className="small muted" style={{ maxWidth: 260 }}>{l.message}</td>
                    </tr>
                  ))}
                  {logs.data.logs.length === 0 ? <tr><td colSpan={8} className="table-state">No sync runs recorded yet</td></tr> : null}
                </tbody>
              </table>
            </div>
            {deviceUsers ? (
              <div>
                <h3>Users enrolled on {deviceUsers.device}</h3>
                {!deviceUsers.ok ? <p className="small" style={{ color: '#b91c1c' }}>{deviceUsers.error}</p> : (
                  <div className="table-wrap" style={{ maxHeight: 200 }}>
                    <table className="data-table">
                      <thead><tr><th>Device User ID</th><th>Name on device</th><th>UID</th><th>Mapped</th></tr></thead>
                      <tbody>
                        {(deviceUsers.users ?? []).map((u: any) => (
                          <tr key={String(u.userId)}>
                            <td>{u.userId}</td><td>{u.name}</td><td>{u.uid}</td>
                            <td><span className={`badge tone-${u.mapped ? 'green' : 'amber'}`}>{u.mapped ? 'mapped' : 'unmapped'}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
