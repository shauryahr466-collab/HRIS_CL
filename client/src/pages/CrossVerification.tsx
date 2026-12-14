import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, download, hours, qs } from '../api';
import { useDebounced, useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, Field, Input, Modal, Notice, PageHeader, Pagination, Select, StatCard, TextArea, useToast } from '../ui';
import { BS_MONTHS, currentBsYearMonth } from '../bs';

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'new', label: 'New' },
  { value: 'under_review', label: 'Under review' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'ignored', label: 'Ignored' },
];

function statusBadge(status: string) {
  const map: Record<string, { label: string; tone: string }> = {
    new: { label: 'New', tone: 'amber' },
    under_review: { label: 'Under review', tone: 'blue' },
    resolved: { label: 'Resolved', tone: 'green' },
    ignored: { label: 'Ignored', tone: 'slate' },
  };
  const item = map[status] ?? map.new;
  return <span className={`badge tone-${item.tone}`}>{item.label}</span>;
}

export default function CrossVerification() {
  const toast = useToast();
  const { has } = useAuth();
  const { year: bsYearNow, month: bsMonthNow } = currentBsYearMonth();
  const [params] = useSearchParams();
  const [contractorId, setContractorId] = useState(params.get('contractorId') ?? '');
  const [bsYear, setBsYear] = useState(params.get('bsYear') ?? String(bsYearNow));
  const [bsMonth, setBsMonth] = useState(params.get('bsMonth') ?? String(bsMonthNow));
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [flag, setFlag] = useState('');
  const [status, setStatus] = useState(params.get('status') ?? '');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<any>(null);
  const [remark, setRemark] = useState('');
  const [busy, setBusy] = useState(false);

  const contractors = useFetch<any>('/contractors?pageSize=200');
  const path = contractorId
    ? `/cross-verification${qs({ contractorId, bsYear, bsMonth, search: debounced, flag, status, page, pageSize: 50 })}`
    : null;
  const { data, loading, reload } = useFetch<any>(path);
  const summary = data?.summary ?? {};
  const rows: any[] = data?.rows ?? [];

  const monthText = useMemo(() => {
    const name = BS_MONTHS[Number(bsMonth) - 1] ?? '';
    return `${name} ${bsYear}${data?.from ? ` · AD ${data.from} to ${data.to}` : ''}`;
  }, [bsMonth, bsYear, data?.from, data?.to]);

  async function resolve(action: 'machine' | 'sheet' | 'ignore' | 'review') {
    if (!detail) return;
    if (action !== 'review' && !remark.trim()) {
      toast.error('Type the reason for this choice');
      return;
    }
    setBusy(true);
    try {
      await api.post('/cross-verification/resolve', {
        employeeId: detail.employee_id,
        workDate: detail.work_date,
        action,
        remark: remark.trim(),
      });
      toast.success(
        action === 'machine'
          ? 'Machine times saved as the attendance for this day'
          : action === 'sheet'
            ? 'Sheet times saved as the attendance for this day'
            : action === 'ignore'
              ? 'Flag ignored'
              : 'Marked under review',
      );
      setDetail(null);
      setRemark('');
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save the decision');
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<any>[] = [
    {
      key: 'bs_date',
      header: 'Date (BS / AD)',
      render: (r) => (
        <span className="nowrap">
          {r.bs_date}
          <br />
          <span className="small muted">{r.work_date}</span>
        </span>
      ),
    },
    { key: 'emp_code', header: 'Code' },
    { key: 'employee_name', header: 'Name' },
    { key: 'department', header: 'Department' },
    { key: 'shift', header: 'Shift' },
    { key: 'machine_in', header: 'Machine In', render: (r) => (r.machine_in ? <span className="nowrap">{r.machine_in}</span> : <span className="muted">—</span>) },
    { key: 'machine_out', header: 'Machine Out', render: (r) => (r.machine_out ? <span className="nowrap">{r.machine_out}</span> : <span className="muted">—</span>) },
    { key: 'sheet_in', header: 'Sheet In', render: (r) => (r.sheet_in ? <span className="nowrap">{r.sheet_in}</span> : <span className="muted">—</span>) },
    { key: 'sheet_out', header: 'Sheet Out', render: (r) => (r.sheet_out ? <span className="nowrap">{r.sheet_out}</span> : <span className="muted">—</span>) },
    { key: 'machine_ot_minutes', header: 'Machine OT', align: 'right', render: (r) => hours(r.machine_ot_minutes) },
    {
      key: 'sheet_ot_minutes',
      header: 'Sheet OT',
      align: 'right',
      render: (r) => (r.sheet_ot_minutes === null || r.sheet_ot_minutes === undefined ? <span className="muted">—</span> : hours(r.sheet_ot_minutes)),
    },
    { key: 'sheet_status', header: 'Sheet Status', render: (r) => r.sheet_status || <span className="muted">—</span> },
    {
      key: 'flags',
      header: 'Flags',
      render: (r) => (
        <div className="stack" style={{ gap: 3 }}>
          {r.flags.map((f: any) => (
            <span key={f.code} className="badge tone-amber" title={`${f.label}: ${f.detail}`}>{f.label}</span>
          ))}
        </div>
      ),
    },
    { key: 'status', header: 'Status', render: (r) => statusBadge(r.status) },
    {
      key: 'resolved_by_name',
      header: 'Resolved by',
      render: (r) => (r.resolved_by_name ? <span className="small">{r.resolved_by_name}</span> : <span className="muted">—</span>),
    },
    { key: 'remark', header: 'Remark', render: (r) => <span className="small">{r.remark || '—'}</span> },
    {
      key: 'actions',
      header: '',
      render: (r) =>
        has('reconciliation', 'edit') ? (
          <Button size="sm" onClick={() => { setDetail(r); setRemark(r.remark ?? ''); }}>Review</Button>
        ) : null,
    },
  ];

  return (
    <div className="stack">
      <PageHeader
        title="Cross Verification"
        subtitle="Machine punches, the saved attendance sheet and the bill row, compared for one BS month. Every mismatch waits for a person to decide."
        actions={
          <>
            <Button onClick={() => data && download(`/cross-verification/export${qs({ format: 'xlsx', contractorId, bsYear, bsMonth, search: debounced, flag, status })}`, 'cross-verification.xlsx')}>Excel</Button>
            <Button onClick={() => data && download(`/cross-verification/export${qs({ format: 'pdf', contractorId, bsYear, bsMonth, search: debounced, flag, status })}`, 'cross-verification.pdf')}>PDF</Button>
          </>
        }
      />

      <div className="filters">
        <label className="field">
          <span className="field-label">Contractor</span>
          <Select value={contractorId} onChange={(e) => { setContractorId(e.target.value); setPage(1); }}>
            <option value="">Select contractor</option>
            {(contractors.data?.rows ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">BS year</span>
          <Select value={bsYear} onChange={(e) => { setBsYear(e.target.value); setPage(1); }}>
            {[bsYearNow - 1, bsYearNow, bsYearNow + 1].map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">BS month</span>
          <Select value={bsMonth} onChange={(e) => { setBsMonth(e.target.value); setPage(1); }}>
            {BS_MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Flag</span>
          <Select value={flag} onChange={(e) => { setFlag(e.target.value); setPage(1); }}>
            <option value="">All flags</option>
            {(data?.flags ?? []).map((f: any) => <option key={f.code} value={f.code}>{f.label}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Status</span>
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            {STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </Select>
        </label>
        <label className="field grow">
          <span className="field-label">Search</span>
          <Input placeholder="Employee code or name" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </label>
      </div>

      {!contractorId ? (
        <Notice tone="info">Select a contractor and a BS month to compare the machine punches with the attendance sheet.</Notice>
      ) : (
        <>
          <div className="small muted">
            {monthText} · time tolerance {summary.toleranceMinutes ?? 15} min
          </div>

          <div className="grid grid-stats">
            <StatCard label="Days checked" value={summary.daysChecked ?? 0} tone="blue" hint="machine or sheet data" />
            <StatCard label="Days agreed" value={summary.agreed ?? 0} tone="green" hint="no flag" />
            <div role="button" tabIndex={0} onClick={() => { setStatus(''); setFlag(''); }} onKeyDown={(e) => e.key === 'Enter' && setStatus('')}>
              <StatCard label="Days flagged" value={summary.flagged ?? 0} tone="amber" hint="in the exception queue" />
            </div>
            <div role="button" tabIndex={0} onClick={() => setStatus('new')} onKeyDown={(e) => e.key === 'Enter' && setStatus('new')}>
              <StatCard label="Not yet resolved" value={summary.open ?? 0} tone="orange" hint="new or under review" />
            </div>
            <div role="button" tabIndex={0} onClick={() => setStatus('resolved')} onKeyDown={(e) => e.key === 'Enter' && setStatus('resolved')}>
              <StatCard label="Resolved" value={summary.resolved ?? 0} tone="teal" hint="left the open queue" />
            </div>
            <StatCard label="Unmatched sheet rows" value={summary.unmatchedSheetRows ?? 0} tone="red" hint="employee code not found" />
            <StatCard label="No punches all month" value={summary.employeesNoPunches ?? 0} tone="slate" hint="employees with no machine punch" />
          </div>

          <Card pad={false}>
            <DataTable
              columns={columns}
              rows={rows}
              loading={loading}
              rowKey={(r) => `${r.employee_id}:${r.work_date}`}
              compact
              empty="No flagged day for this filter"
            />
            <div style={{ padding: '0 12px' }}>
              <Pagination page={data?.page ?? 1} pageSize={data?.pageSize ?? 50} total={data?.total ?? 0} onPage={setPage} />
            </div>
          </Card>
        </>
      )}

      <Modal
        open={!!detail}
        title={detail ? `Cross verification — ${detail.emp_code} · ${detail.bs_date}` : 'Cross verification'}
        onClose={() => setDetail(null)}
        wide
        footer={
          <>
            <Button variant="secondary" onClick={() => setDetail(null)}>Close</Button>
            <Button variant="secondary" loading={busy} onClick={() => resolve('review')}>Mark under review</Button>
            <Button variant="secondary" loading={busy} onClick={() => resolve('ignore')}>Ignore</Button>
            <Button loading={busy} onClick={() => resolve('machine')}>Accept machine</Button>
            <Button variant="primary" loading={busy} onClick={() => resolve('sheet')}>Accept sheet</Button>
          </>
        }
      >
        {detail ? (
          <div className="stack">
            <div className="small muted">
              {detail.employee_name} · {detail.department || 'No department'} · {detail.work_date} · tolerance {summary.toleranceMinutes ?? 15} min
            </div>
            <div className="grid grid-stats">
              <StatCard label="Machine" value={`${detail.machine_in || '—'} – ${detail.machine_out || '—'}`} hint={`OT ${hours(detail.machine_ot_minutes)}`} tone="blue" />
              <StatCard label="Sheet" value={`${detail.sheet_in || '—'} – ${detail.sheet_out || '—'}`} hint={detail.sheet_ot_minutes === null || detail.sheet_ot_minutes === undefined ? 'no sheet OT' : `OT ${hours(detail.sheet_ot_minutes)}`} tone="indigo" />
              <StatCard label="Status" value={statusBadge(detail.status)} hint={detail.resolved_by_name || 'not reviewed'} tone="teal" />
            </div>
            <div className="stack" style={{ gap: 4 }}>
              {detail.flags.map((f: any) => (
                <div key={f.code} className="small">
                  <span className="badge tone-amber">{f.label}</span> <span className="muted">{f.detail}</span>
                </div>
              ))}
            </div>
            <Field label="Reason" hint="Saved with your name and the time. Required for accept and ignore." required>
              <TextArea rows={2} maxLength={400} value={remark} onChange={(e) => setRemark(e.target.value)} />
            </Field>
            <div className="small muted">
              Accept machine or Accept sheet writes the attendance through the normal correction path, so the punch is kept and a locked month refuses the change.
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
