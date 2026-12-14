import { Link } from 'react-router-dom';
import { useFetch } from '../hooks';
import { Button, PageHeader } from '../ui';
import { today } from '../api';

/** One figure. A missing value shows a retry card instead of a blank or a 0. */
function DashCard({
  label,
  value,
  to,
  tone,
  hint,
  onRetry,
}: {
  label: string;
  value: React.ReactNode;
  to: string;
  tone?: string;
  hint?: string;
  onRetry: () => void;
}) {
  if (value === null || value === undefined) {
    return (
      <div className="stat-card tone-red">
        <div className="stat-label">{label}</div>
        <div className="stat-value" style={{ fontSize: '0.95rem' }}>could not load - retry</div>
        <Button size="sm" onClick={onRetry}>Retry</Button>
      </div>
    );
  }
  return (
    <Link to={to} className={`stat-card tone-${tone ?? 'default'}`} style={{ textDecoration: 'none', color: 'inherit' }}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint ? <div className="stat-hint">{hint}</div> : null}
    </Link>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="stack">
      <div>
        <h3 style={{ margin: 0 }}>{title}</h3>
        {note ? <div className="small muted">{note}</div> : null}
      </div>
      <div className="grid grid-stats">{children}</div>
    </section>
  );
}

export default function Dashboard() {
  const { data, loading, error, reload } = useFetch<any>('/dashboard');
  const fallbackToday = today();

  if (loading && !data) {
    return (
      <div className="stack">
        <PageHeader title="Dashboard" subtitle="Live summary from the central database. Every card opens the matching filtered list." />
        <div className="grid grid-stats">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="stat-card">
              <div className="stat-label">Loading…</div>
              <div className="stat-value">—</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const cards = data?.cards ?? {};
  const month = data?.month ?? {};
  const bills = data?.bills ?? {};
  const attention = data?.attention ?? {};
  const date: string = data?.date ?? fallbackToday;
  const failed = !!error;
  const num = (v: any) => (failed ? null : v === undefined || v === null ? null : v);
  const billRows: Array<{ status: string; count: number }> = Array.isArray(bills.byStatus) ? bills.byStatus : [];

  return (
    <div className="stack">
      <PageHeader
        title="Dashboard"
        subtitle="Live summary from the central database. Every card opens the matching filtered list."
        actions={<Button onClick={reload} loading={loading}>Refresh</Button>}
      />

      {failed ? (
        <div className="notice notice-danger">
          The dashboard summary did not load: {error}. Use Retry on a card to try again.
        </div>
      ) : null}

      <Section
        title="Today"
        note={
          data?.dateFallback
            ? `No attendance marked for ${fallbackToday} yet — showing ${date}, the latest marked day.`
            : date
        }
      >
        <DashCard label="Present" value={num(cards.present)} to={`/reconciliation?date=${date}&status=P`} tone="green" onRetry={reload} />
        <DashCard label="Absent" value={num(cards.absent)} to={`/reconciliation?date=${date}&status=A`} tone="red" onRetry={reload} />
        <DashCard label="Paid leave" value={num(cards.paidLeave)} to={`/reconciliation?date=${date}&status=L`} tone="blue" onRetry={reload} />
        <DashCard label="Weekly off" value={num(cards.weeklyOff)} to={`/reconciliation?date=${date}&status=WO`} tone="slate" onRetry={reload} />
        <DashCard label="Holiday" value={num(cards.holiday)} to={`/reconciliation?date=${date}&status=PH`} tone="purple" onRetry={reload} />
        <DashCard label="Late" value={num(cards.late)} to={`/late-early?from=${date}&to=${date}&mode=late`} tone="amber" onRetry={reload} />
        <DashCard label="Early out" value={num(cards.early)} to={`/late-early?from=${date}&to=${date}&mode=early`} tone="orange" onRetry={reload} />
        <DashCard label="Missing punch" value={num(cards.missing)} to={`/reconciliation?date=${date}&missingOnly=1`} tone="amber" onRetry={reload} />
        <DashCard label="Force attendance" value={num(cards.forceAttendance)} to="/force-attendance" tone="purple" onRetry={reload} />
        <DashCard
          label="Punches today"
          value={num(cards.biometricToday)}
          hint={cards.totalBiometricRecords !== undefined ? `${cards.totalBiometricRecords} records in total` : undefined}
          to="/biometric"
          tone="teal"
          onRetry={reload}
        />
      </Section>

      <Section title="This month" note={date.slice(0, 7)}>
        <DashCard label="Active workers" value={num(month.activeWorkers ?? cards.activeEmployees)} to="/employees" tone="blue" onRetry={reload} />
        <DashCard label="Contractors" value={num(month.contractors)} to="/contractors" tone="indigo" onRetry={reload} />
        <DashCard label="Days worked" value={num(month.daysWorked)} to="/muster" tone="green" onRetry={reload} />
        <DashCard label="OT hours" value={num(month.otHours)} to="/ot-grid" tone="amber" onRetry={reload} />
        <DashCard label="Open months" value={num(month.openMonths)} to="/reconciliation" tone="slate" onRetry={reload} />
      </Section>

      <Section title="Bills" note={bills.total !== undefined ? `${bills.total} bill(s) in total` : undefined}>
        {billRows.length ? (
          billRows.map((b) => (
            <DashCard
              key={b.status}
              label={b.status}
              value={num(b.count)}
              to={`/contractor-bill?status=${encodeURIComponent(b.status)}`}
              tone={b.status === 'Draft' ? 'slate' : b.status === 'Paid' ? 'green' : 'blue'}
              onRetry={reload}
            />
          ))
        ) : (
          <DashCard label="Bills" value={num(bills.total ?? 0)} to="/contractor-bill" tone="blue" onRetry={reload} />
        )}
      </Section>

      <Section title="Needs attention">
        <DashCard label="Pending supervisor" value={num(attention.pendingSupervisor)} to="/reconciliation?stage=draft" tone="amber" onRetry={reload} />
        <DashCard label="Pending HOD" value={num(attention.pendingHod)} to="/reconciliation?stage=supervisor" tone="amber" onRetry={reload} />
        <DashCard label="Pending HR" value={num(attention.pendingHr)} to="/reconciliation?stage=hod" tone="amber" onRetry={reload} />
        <DashCard label="Finalized" value={num(attention.finalized)} to="/reconciliation?stage=finalized" tone="green" onRetry={reload} />
        <DashCard label="Pending changes" value={num(attention.pendingChanges)} to="/employees" tone="blue" onRetry={reload} />
        <DashCard label="Pending OT" value={num(attention.pendingOt)} to="/ot-reconciliation" tone="amber" onRetry={reload} />
        <DashCard label="Locked accounts" value={num(attention.lockedAccounts)} to="/users" tone="red" onRetry={reload} />
        <DashCard label="Failed punches" value={num(attention.failedPunches)} to="/biometric" tone="red" onRetry={reload} />
      </Section>

      {Array.isArray(data?.devices) && data.devices.length ? (
        <p className="small muted">
          Devices: {data.devices.length} · Last sync: {data.lastSync?.name ?? '—'}
        </p>
      ) : null}
    </div>
  );
}
