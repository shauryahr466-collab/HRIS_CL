import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDateTime, hours, today } from '../api';
import { useFetch, useRealtime } from '../hooks';
import { Card, DateField, PageHeader, StatCard, Button, Spinner, Notice, StatusBadge } from '../ui';
import { dualDate } from '../bs';

const CARD_DEFS: Array<{ key: string; label: string; tone: string; hint?: string }> = [
  { key: 'activeEmployees', label: 'Active Employees', tone: 'blue' },
  { key: 'present', label: 'Present Today', tone: 'green' },
  { key: 'absent', label: 'Absent Today', tone: 'red' },
  { key: 'weeklyOff', label: 'Weekly Off', tone: 'slate' },
  { key: 'holiday', label: 'Public Holiday', tone: 'purple' },
  { key: 'late', label: 'Late-In Employees', tone: 'amber' },
  { key: 'early', label: 'Early-Out Employees', tone: 'orange' },
  { key: 'missing', label: 'Missing Punches', tone: 'orange' },
  { key: 'pendingSupervisor', label: 'Pending Supervisor', tone: 'blue' },
  { key: 'pendingHod', label: 'Pending HOD', tone: 'blue' },
  { key: 'pendingHr', label: 'Pending HR Verification', tone: 'teal' },
  { key: 'totalBiometricRecords', label: 'Total Biometric Records', tone: 'slate' },
];

export default function Dashboard() {
  const [date, setDate] = useState(today());
  const { data, loading, error, reload } = useFetch<any>(`/dashboard?date=${date}`, [date]);

  useRealtime((event) => {
    if (['dashboard.refresh', 'attendance.processed', 'device.sync', 'attendance.approved', 'leaves.updated', 'overtime.updated'].includes(event)) {
      reload();
    }
  });

  if (loading && !data) return <div className="card card-pad"><Spinner /> Loading dashboard…</div>;
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return null;

  const cards = data.cards;
  const maxTrend = Math.max(1, ...data.trend.map((t: any) => Math.max(t.present, t.absent)));
  const devicesWithIssues = data.devices.filter((d: any) => d.connection_status === 'failed' || d.last_error);

  return (
    <div className="stack">
      <PageHeader
        title="Operations Dashboard"
        subtitle={`Live attendance position for ${dualDate(date)} · ${data.system.today === date ? 'today' : 'selected date'}`}
        actions={
          <>
            <DateField label="Date" compact value={date} onChange={setDate} />
            <Button onClick={reload}>Refresh</Button>
            <Link className="btn btn-primary" to="/reconciliation">Open Reconciliation</Link>
          </>
        }
      />

      {devicesWithIssues.length > 0 ? (
        <Notice tone="warn">
          <strong>Device attention required:</strong>{' '}
          {devicesWithIssues.map((d: any) => d.name).join(', ')}. Open ZKTeco Devices to review connection errors.
        </Notice>
      ) : null}

      <div className="grid grid-stats">
        {CARD_DEFS.map((c) => (
          <StatCard
            key={c.key}
            label={c.label}
            value={c.key === 'totalBiometricRecords' ? Number(cards[c.key]).toLocaleString() : (cards[c.key] ?? 0)}
            tone={c.tone}
            hint={c.key === 'totalBiometricRecords' ? `${cards.biometricToday} punch(es) on ${date}` : undefined}
          />
        ))}
        <StatCard
          label="Final OT Today"
          value={hours(cards.otMinutes)}
          tone="teal"
          hint={`After OT reconciliation · bio\u00A0OT\u00A0${hours(cards.bioOtMinutes)}${cards.otReconciled ? ` · ${cards.otReconciled} approved` : ''}`}
        />
        <StatCard label="Finalized Today" value={cards.finalized} tone="green" hint="Locked records" />
      </div>

      <div className="grid grid-2">
        <Card pad={false}>
          <div className="card-header">
            <h2>Last 7 Days Trend</h2>
            <span className="toolbar-note">
              <span className="dot dot-green" /> Present &nbsp; <span className="dot dot-red" /> Absent
            </span>
          </div>
          <div className="card-body">
            {data.trend.length === 0 ? (
              <p className="muted small">No attendance processed yet. Run attendance processing after your first device sync.</p>
            ) : (
              <div className="trend-bars">
                {data.trend.map((t: any) => (
                  <div className="trend-bar" key={t.date} title={`${t.date}: ${t.present} present, ${t.absent} absent`}>
                    <div className="bars">
                      <span className="bar present" style={{ height: `${(t.present / maxTrend) * 100}%` }} />
                      <span className="bar absent" style={{ height: `${(t.absent / maxTrend) * 100}%` }} />
                    </div>
                    <span className="trend-label">{t.date.slice(5)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>

        <Card pad={false}>
          <div className="card-header">
            <h2>Biometric Devices</h2>
            <Link className="btn btn-sm" to="/devices">Manage devices</Link>
          </div>
          <div className="card-body stack" style={{ gap: 10 }}>
            {data.devices.length === 0 ? <p className="muted small">No devices configured.</p> : null}
            {data.devices.map((d: any) => (
              <div className="row-between" key={d.id} style={{ borderBottom: '1px solid #eef2f7', paddingBottom: 8 }}>
                <div>
                  <div className="strong">{d.name}</div>
                  <div className="small muted">
                    {d.location || '—'} · {d.protocol === 'pull' ? 'Pull (LAN)' : d.protocol === 'push' ? 'ADMS / PUSH' : 'Simulator (test)'}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span className={`chip`}>
                    <span className={`dot ${d.protocol === 'simulator' ? 'dot-amber' : d.connection_status === 'connected' ? 'dot-green' : d.connection_status === 'failed' ? 'dot-red' : 'dot-slate'}`} />
                    {d.protocol === 'simulator' ? 'Test mode' : d.connection_status}
                  </span>
                  <div className="small muted mt8">{d.last_sync_at ? fmtDateTime(d.last_sync_at) : 'Never synced'}</div>
                </div>
              </div>
            ))}
            <div className="small muted">
              Last successful sync:{' '}
              <strong>{data.lastSync?.last_sync_at ? fmtDateTime(data.lastSync.last_sync_at) : 'none recorded'}</strong>
            </div>
          </div>
        </Card>
      </div>

      <div className="grid grid-2">
        <Card pad={false}>
          <div className="card-header">
            <h2>Department Attendance ({date})</h2>
            <Link className="btn btn-sm" to="/reports">All reports</Link>
          </div>
          <div className="card-body">
            {data.departments.length === 0 ? (
              <p className="muted small">No attendance marked for this date yet.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr><th>Department</th><th>Present</th><th>Absent</th><th>Marked</th></tr>
                </thead>
                <tbody>
                  {data.departments.map((d: any) => (
                    <tr key={d.department}>
                      <td>{d.department}</td>
                      <td>{d.present}</td>
                      <td>{d.absent}</td>
                      <td>{d.marked}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>

        <Card pad={false}>
          <div className="card-header">
            <h2>Workflow &amp; System Health</h2>
          </div>
          <div className="card-body stack">
            <div className="row" style={{ gap: 8 }}>
              {[
                ['Supervisor review', data.workflow.supervisor, cards.pendingSupervisor],
                ['HOD approval', data.workflow.hod, cards.pendingHod],
                ['HR verification', data.workflow.hr, cards.pendingHr],
              ].map(([label, enabled, pending]: any) => (
                <span className={`chip`} key={label}>
                  <span className={`dot ${enabled ? 'dot-green' : 'dot-slate'}`} />
                  {label}: {enabled ? `${pending} pending` : 'disabled'}
                </span>
              ))}
            </div>
            <dl className="kv">
              <dt>Attendance marked</dt>
              <dd>{cards.marked} record(s)</dd>
              <dt>Paid leave</dt>
              <dd>{cards.paidLeave}</dd>
              <dt>Unpaid leave</dt>
              <dd>{cards.unpaidLeave}</dd>
              <dt>Force attendance</dt>
              <dd>{cards.forceAttendance}</dd>
              <dt>Last backup</dt>
              <dd>{data.system.lastBackup ? `${fmtDateTime(data.system.lastBackup.created_at)} (${data.system.lastBackup.kind})` : 'No backup yet'}</dd>
              <dt>Real-time clients</dt>
              <dd>{data.system.realtime.connectedClients} connected</dd>
            </dl>
            <div className="row">
              <Link className="btn btn-sm" to="/backup">Backup</Link>
              <Link className="btn btn-sm" to="/settings">Configuration</Link>
              <Link className="btn btn-sm" to="/audit">Audit trail</Link>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
