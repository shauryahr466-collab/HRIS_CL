import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, DateField, Notice, PageHeader, StatCard, useToast } from '../ui';

function addDays(date: string, days: number) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export default function Processing() {
  const toast = useToast();
  const { has } = useAuth();
  const [from, setFrom] = useState(addDays(today(), -7));
  const [to, setTo] = useState(today());
  const [includeManual, setIncludeManual] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [lastRunAt, setLastRunAt] = useState<string | null>(null);
  const devices = useFetch<any>('/devices');
  const codes = useFetch<any>('/attendance/codes');

  async function run() {
    if (!window.confirm(`Recalculate attendance from raw punches for ${from} to ${to}? Manual corrections are preserved unless you tick the override.`)) return;
    setBusy(true);
    try {
      const res = await api.post('/processing/run', { from, to, includeManual });
      setResult(res);
      setLastRunAt(new Date().toLocaleString());
      toast.success(`Processed ${res.employees} employee(s) across ${res.dates.length} day(s)`);
    } catch (err: any) {
      toast.error(err?.message ?? 'Attendance processing failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageHeader
        title="Attendance Processing"
        subtitle="Convert raw biometric punches into daily attendance using shift, roster, holiday and leave rules."
        actions={<Link className="btn" to="/reconciliation">Go to Reconciliation</Link>}
      />

      <div className="grid grid-2">
        <Card>
          <div className="stack">
            <h2>Run attendance calculation</h2>
            <p className="small muted">
              Reads immutable biometric punches, applies the assigned shift (roster override first), break time, grace periods,
              overnight handling and overtime rules, then writes one daily attendance row per employee per date.
            </p>
            <div className="form-grid">
              <DateField label="From date" required value={from} onChange={setFrom} />
              <DateField label="To date" required value={to} onChange={setTo} />
            </div>
            <label className="row small" style={{ gap: 7 }}>
              <input type="checkbox" checked={includeManual} onChange={(e) => setIncludeManual(e.target.checked)} />
              Recalculate manually corrected rows (only for fixing a processing mistake — every correction stays in the audit trail)
            </label>
            <div className="row">
              {has('processing', 'edit') ? (
                <Button variant="primary" loading={busy} onClick={run} disabled={!from || !to || from > to}>
                  Process Attendance
                </Button>
              ) : (
                <span className="notice notice-warn small">Your role can view processing but not run it.</span>
              )}
              <Button onClick={() => { setFrom(addDays(today(), -30)); setTo(today()); }}>Last 30 days</Button>
              <Button onClick={() => { setFrom(today()); setTo(today()); }}>Today only</Button>
            </div>
            {lastRunAt ? <p className="small muted">Last run in this session: {lastRunAt}</p> : null}
          </div>
        </Card>

        <Card>
          <div className="stack">
            <h2>Calculation rules in force</h2>
            <ul className="small muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
              <li>First IN and last OUT are detected inside each shift window; punches near midnight are assigned to the correct shift.</li>
              <li>Weekly off, public holidays and approved leave override absence — a punch on a holiday is kept with overtime.</li>
              <li>Late-in and early-out use each shift's own grace periods, calculated separately.</li>
              <li>Overtime is worked minutes beyond the shift's expected hours, subject to the OT threshold and eligibility.</li>
              <li>Manual corrections are never overwritten by processing unless explicitly forced.</li>
              <li>Finalized (locked) days are never recalculated.</li>
            </ul>
            <div className="row">
              <Link className="btn btn-sm" to="/shifts">Shift settings</Link>
              <Link className="btn btn-sm" to="/settings">Attendance policy</Link>
            </div>
          </div>
        </Card>
      </div>

      {result ? (
        <Card pad={false}>
          <div className="card-header"><h2>Processing result</h2></div>
          <div className="card-body">
            <div className="grid grid-stats">
              <StatCard label="Employees" value={result.employees} tone="blue" />
              <StatCard label="Days" value={result.dates.length} tone="slate" />
              <StatCard label="Created" value={result.created} tone="green" />
              <StatCard label="Updated" value={result.updated} tone="teal" />
              <StatCard label="Skipped (manual)" value={result.skippedManual} tone="amber" />
              <StatCard label="Skipped (locked)" value={result.skippedLocked} tone="red" />
            </div>
            <p className="small muted mt8">Processed dates: {result.dates[0]} → {result.dates[result.dates.length - 1]}</p>
          </div>
        </Card>
      ) : null}

      <div className="grid grid-2">
        <Card>
          <h2>Biometric source</h2>
          <p className="small muted mt8">Punches available for processing must first be downloaded from a device or imported from Excel.</p>
          <div className="row mt8">
            {(devices.data?.rows ?? []).map((d: any) => (
              <span className="chip" key={d.id}>
                <span className={`dot ${d.testMode ? 'dot-amber' : d.computedStatus === 'connected' ? 'dot-green' : 'dot-slate'}`} />
                {d.name}
              </span>
            ))}
            {(devices.data?.rows ?? []).length === 0 ? <span className="small muted">No devices configured.</span> : null}
          </div>
          <div className="row mt16">
            <Link className="btn btn-sm" to="/devices">Devices</Link>
            <Link className="btn btn-sm" to="/biometric">Punch records</Link>
            <Link className="btn btn-sm" to="/import-export?kind=punches">Import punches</Link>
          </div>
        </Card>
        <Card>
          <h2>Attendance status codes</h2>
          <div className="row mt8">
            {(codes.data?.rows ?? []).map((c: any) => (
              <span className="chip" key={c.code} title={c.name}>
                <span className="dot" style={{ background: c.color }} /> <strong>{c.code}</strong> {c.name}
              </span>
            ))}
          </div>
          <p className="small muted mt16">Status codes are configurable in System Configuration and used by muster roll totals and payroll exports.</p>
        </Card>
      </div>

      <Notice tone="info">
        Processing is also triggered automatically after every successful device synchronisation and after attendance imports, so the
        dashboards stay current without manual intervention.
      </Notice>
    </div>
  );
}
