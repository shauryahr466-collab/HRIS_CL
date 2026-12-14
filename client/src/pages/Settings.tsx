import { useEffect, useState } from 'react';
import { api } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Field, Input, Notice, PageHeader, Select, TextArea, useToast } from '../ui';

const GROUPS: Array<{ title: string; description: string; fields: Array<{ key: string; label: string; type?: 'text' | 'number' | 'select' | 'boolean' | 'textarea'; options?: Array<[string, string]>; hint?: string }> }> = [
  {
    title: 'Company',
    description: 'Shown on the login screen, reports and muster roll headings.',
    fields: [
      { key: 'company_name', label: 'Company name' },
      { key: 'company_address', label: 'Address' },
      { key: 'company_phone', label: 'Phone' },
    ],
  },
  {
    title: 'Attendance policy',
    description: 'Defaults are used when a shift does not override them. Late-in and early-out are always calculated separately.',
    fields: [
      { key: 'default_grace_late', label: 'Late-in grace (minutes)', type: 'number', hint: 'Current company policy: 15 minutes' },
      { key: 'default_grace_early', label: 'Early-out grace (minutes)', type: 'number', hint: 'Current company policy: 0 minutes' },
      { key: 'work_on_weekly_off_status', label: 'Status when working on a weekly off', type: 'select', options: [['PWO', 'PWO — Present in Weekly Off'], ['P', 'P — Present'], ['OD', 'OD — Official Duty']] },
      { key: 'holiday_work_status', label: 'Status when working on a public holiday', type: 'select', options: [['PPH', 'PPH — Present in Public Holiday'], ['PH', 'PH — Public Holiday'], ['OD', 'OD — Official Duty']] },
      { key: 'attendance_processing_days', label: 'Default processing window (days)', type: 'number' },
      { key: 'initial_sync_days', label: 'First device sync history (days)', type: 'number', hint: 'How far back the first download goes' },
      { key: 'time_tolerance_minutes', label: 'Cross verification time tolerance (minutes)', type: 'number', hint: 'In or out times closer than this are not flagged. Default 15' },
    ],
  },
  {
    title: 'Device sync',
    description: 'How often the server pulls new punches from the devices. Off stops the automatic pull; Sync now still works.',
    fields: [
      {
        key: 'device_sync_interval_minutes',
        label: 'Sync interval',
        type: 'select',
        options: [['15', 'Every 15 minutes'], ['5', 'Every 5 minutes'], ['60', 'Every 60 minutes'], ['0', 'Off']],
      },
    ],
  },
  {
    title: 'Approval workflow',
    description: 'Disable a stage to skip it. Draft → Supervisor → HOD → HR → Finalized.',
    fields: [
      { key: 'workflow_supervisor', label: 'Supervisor review', type: 'boolean' },
      { key: 'workflow_hod', label: 'HOD approval', type: 'boolean' },
      { key: 'workflow_hr', label: 'HR verification', type: 'boolean' },
    ],
  },
  {
    title: 'Backup & sessions',
    description: 'Automatic backups run in the background. Backups are verified before being recorded.',
    fields: [
      { key: 'backup_auto_enabled', label: 'Automatic backups', type: 'boolean' },
      { key: 'backup_interval_hours', label: 'Backup interval (hours)', type: 'number' },
      { key: 'backup_retention', label: 'Keep automatic backups', type: 'number', hint: 'Number of auto backups to retain' },
      { key: 'session_hours', label: 'Session timeout (hours)', type: 'number' },
    ],
  },
];

export default function Settings() {
  const toast = useToast();
  const { has } = useAuth();
  const { data, loading, reload } = useFetch<any>('/settings');
  const info = useFetch<any>('/system/info');
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [signatories, setSignatories] = useState({ preparedBy: '', checkedBy: '', approvedBy: '' });

  useEffect(() => {
    if (data?.settings) {
      setForm(data.settings);
      try {
        setSignatories({ preparedBy: '', checkedBy: '', approvedBy: '', ...JSON.parse(data.settings.muster_signatories ?? '{}') });
      } catch { /* ignore */ }
    }
  }, [data]);

  async function save() {
    setBusy(true);
    try {
      await api.put('/settings', { settings: { ...form, muster_signatories: JSON.stringify(signatories) } });
      toast.success('Settings saved');
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save settings'); }
    finally { setBusy(false); }
  }

  const editable = has('settings', 'configure');

  return (
    <div className="stack">
      <PageHeader
        title="System Configuration"
        subtitle="Company details, attendance policy, approval workflow, backups and muster signatories."
        actions={editable ? <Button variant="primary" loading={busy} onClick={save}>Save configuration</Button> : <Notice tone="warn">Read-only: your role cannot change system settings.</Notice>}
      />

      {GROUPS.map((group) => (
        <Card key={group.title}>
          <h2>{group.title}</h2>
          <p className="small muted mt8">{group.description}</p>
          <div className="form-grid mt16">
            {group.fields.map((f) => (
              <Field key={f.key} label={f.label} hint={f.hint}>
                {f.type === 'boolean' ? (
                  <Select value={form[f.key] === '1' ? '1' : '0'} disabled={!editable} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}>
                    <option value="1">Enabled</option>
                    <option value="0">Disabled</option>
                  </Select>
                ) : f.type === 'select' ? (
                  <Select value={form[f.key] ?? ''} disabled={!editable} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}>
                    {(f.options ?? []).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                ) : f.type === 'number' ? (
                  <Input type="number" value={form[f.key] ?? ''} disabled={!editable} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
                ) : (
                  <Input value={form[f.key] ?? ''} disabled={!editable} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
                )}
              </Field>
            ))}
          </div>
        </Card>
      ))}

      <Card>
        <h2>Muster roll signatories</h2>
        <p className="small muted mt8">Printed on the Excel and PDF muster roll.</p>
        <div className="form-grid mt16">
          <Field label="Prepared By"><Input value={signatories.preparedBy} disabled={!editable} onChange={(e) => setSignatories({ ...signatories, preparedBy: e.target.value })} /></Field>
          <Field label="Checked By"><Input value={signatories.checkedBy} disabled={!editable} onChange={(e) => setSignatories({ ...signatories, checkedBy: e.target.value })} /></Field>
          <Field label="Approved By"><Input value={signatories.approvedBy} disabled={!editable} onChange={(e) => setSignatories({ ...signatories, approvedBy: e.target.value })} /></Field>
        </div>
      </Card>

      <Card>
        <h2>System information</h2>
        {info.data ? (
          <div className="grid grid-2 mt16">
            <dl className="kv">
              <dt>Version</dt><dd>{info.data.version}</dd>
              <dt>Node.js</dt><dd>{info.data.node}</dd>
              <dt>Platform</dt><dd>{info.data.platform}</dd>
              <dt>Data directory</dt><dd className="mono small">{info.data.dataDirectory}</dd>
              <dt>Database file</dt><dd className="mono small">{info.data.databaseFile}</dd>
              <dt>Path set by</dt><dd className="mono small">{info.data.dataDirectorySource}</dd>
              <dt>Database integrity</dt><dd>{info.data.health.integrity}</dd>
              <dt>Real-time clients</dt><dd>{info.data.realtime.connectedClients}</dd>
            </dl>
            <div className="table-wrap" style={{ maxHeight: 260 }}>
              <table className="data-table">
                <thead><tr><th>Table</th><th>Rows</th></tr></thead>
                <tbody>
                  {info.data.tableCounts.map((t: any) => <tr key={t.table}><td>{t.table}</td><td>{Number(t.rows).toLocaleString()}</td></tr>)}
                </tbody>
              </table>
            </div>
          </div>
        ) : loading ? <p className="muted small mt8">Loading…</p> : null}
      </Card>
    </div>
  );
}
