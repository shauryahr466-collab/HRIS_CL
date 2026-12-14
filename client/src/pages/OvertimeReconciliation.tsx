import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, download, hours, qs, today } from '../api';
import { useDebounced, useFetch, useRealtime } from '../hooks';
import { useAuth } from '../auth';
import {
  Button, Card, Column, DataTable, DateField, Field, Input, Modal, Notice, PageHeader, Pagination, Select, StatCard, TextArea, useToast,
} from '../ui';
import { bsDateLabel, dualDateTime } from '../bs';

const DASH = '—';
/** Hours, or a dash when there is no figure. A missing figure is never 0. */
function hoursOrDash(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return DASH;
  return hours(minutes);
}
/** HH:MM from a stored timestamp; a dash when the punch is missing. */
function clockTime(value: string | null | undefined): string {
  const text = String(value ?? '');
  if (!text || text.startsWith('0000')) return DASH;
  const m = /(\d{2}):(\d{2})/.exec(text.slice(10));
  return m ? `${m[1]}:${m[2]}` : DASH;
}
import DashboardStrip from '../components/DashboardStrip';

type DecisionAction = 'approve' | 'reject' | 'reopen';

interface DecisionState {
  action: DecisionAction;
  items?: Array<{ employeeId: number; workDate: string }>;
}

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
];

/** Minutes from an h:mm entry such as "2:30"; null when the text is not h:mm. */
function toMinutes(text: string): number | null {
  const m = /^(\d{1,3}):([0-5]\d)$/.exec(text.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function statusBadge(status: string) {
  const map: Record<string, { label: string; tone: string }> = {
    pending: { label: 'Pending', tone: 'amber' },
    approved: { label: 'Approved', tone: 'green' },
    rejected: { label: 'Rejected', tone: 'red' },
  };
  const item = map[status] ?? map.pending;
  return <span className={`badge tone-${item.tone}`}>{item.label}</span>;
}

export default function OvertimeReconciliation() {
  const toast = useToast();
  const { has } = useAuth();
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today());
  const [departmentId, setDepartmentId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [page, setPage] = useState(1);
  const pageSize = 100;

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<any>(null);
  const [supervisorOt, setSupervisorOt] = useState('0:00');
  const [gatePass, setGatePass] = useState('0:00');
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState<DecisionState | null>(null);
  const [decisionRemarks, setDecisionRemarks] = useState('');

  const meta = useFetch<any>('/employees/options');
  const path = useMemo(
    () =>
      `/overtime/recon${qs({
        from,
        to,
        departmentId,
        status,
        search: debounced,
        page,
        pageSize,
      })}`,
    [from, to, departmentId, status, debounced, page],
  );
  const { data, loading, reload } = useFetch<any>(path);

  useEffect(() => setPage(1), [from, to, departmentId, status, debounced]);
  useRealtime((event) => {
    if (['overtime.updated', 'attendance.processed', 'attendance.approved', 'attendance.corrected', 'dashboard.refresh'].includes(event)) reload();
  });

  const summary = data?.summary ?? {};
  const rows: any[] = data?.rows ?? [];
  const selectedItems = rows
    .filter((r) => selected.has(`${r.employee_id}:${r.work_date}`))
    .map((r) => ({ employeeId: r.employee_id, workDate: r.work_date }));

  const preview = useMemo(() => {
    const bio = detail ? Number(detail.bio_ot_minutes ?? 0) : 0;
    const supervisorTyped = toMinutes(supervisorOt);
    const supervisor = supervisorTyped === null ? null : Math.max(0, supervisorTyped);
    const gate = Math.max(0, toMinutes(gatePass) ?? 0);
    const compared = supervisor === null ? bio : Math.min(bio, supervisor);
    const deduction = Math.min(gate, compared);
    const final = Math.max(0, compared - deduction);
    const supervisorCut = supervisor === null ? 0 : Math.max(0, bio - supervisor);
    return { compared, deduction, final, saving: supervisorCut, supervisorCut, hasSupervisor: supervisor !== null };
  }, [detail, supervisorOt, gatePass]);

  function openDetail(row: any) {
    setDetail(row);
    // No supervisor figure yet? Leave the field empty, so a save can never
    // record a silent zero claim against the biometric OT.
    setSupervisorOt(row.has_supervisor_ot && row.supervisor_ot_minutes !== null ? hours(row.supervisor_ot_minutes) : '');
    setGatePass(hours(row.gate_pass_minutes ?? 0));
    setRemarks(row.remarks ?? '');
  }

  async function save() {
    if (!detail) return;
    if (toMinutes(supervisorOt) === null) {
      toast.error('Supervisor OT must be in h:mm form, for example 2:30');
      return;
    }
    if (toMinutes(gatePass) === null) {
      toast.error('Gate pass must be in h:mm form, for example 0:45');
      return;
    }
    if (!remarks.trim()) {
      toast.error('Remarks are required');
      return;
    }
    setBusy(true);
    try {
      await api.put('/overtime/recon', {
        employeeId: detail.employee_id,
        workDate: detail.work_date,
        supervisorOtMinutes: supervisorOt.trim(),
        gatePassMinutes: gatePass.trim(),
        remarks: remarks.trim(),
      });
      toast.success('Overtime comparison saved and sent for approval');
      setDetail(null);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save overtime reconciliation');
    } finally {
      setBusy(false);
    }
  }

  async function submitDecision() {
    if (!decision) return;
    if (!decisionRemarks.trim()) {
      toast.error('Remarks are required');
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, any> = { remarks: decisionRemarks.trim() };
      if (decision.items?.length) body.items = decision.items;
      else Object.assign(body, { from, to, departmentId, search: debounced });
      const res = await api.post<any>(`/overtime/recon/${decision.action}`, body);
      toast.success(
        decision.action === 'approve'
          ? `Approved ${res.updated} overtime row(s)`
          : decision.action === 'reject'
            ? `Rejected ${res.updated} overtime row(s)`
            : `Reopened ${res.updated} overtime row(s)`,
      );
      setDecision(null);
      setDecisionRemarks('');
      setSelected(new Set());
      setDetail(null);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Overtime action failed');
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<any>[] = [
    {
      key: 'work_date',
      header: 'Date (BS / AD)',
      render: (r) => (
        <span className="nowrap">
          {bsDateLabel(r.work_date)}
          <br />
          <span className="small muted">{r.work_date}</span>
        </span>
      ),
    },
    { key: 'emp_code', header: 'Employee Code' },
    { key: 'employee_name', header: 'Employee Name', render: (r) => <Link to={`/employees/${r.employee_id}`}>{r.employee_name}</Link> },
    { key: 'department', header: 'Department' },
    {
      key: 'shift',
      header: 'Shift',
      width: 78,
      render: (r) => (r.shift ? <span className="nowrap">{r.shift}</span> : <span className="muted">{DASH}</span>),
    },
    {
      key: 'req_wh_minutes',
      header: 'Req WH',
      align: 'right',
      width: 70,
      render: (r) => <span className={r.req_wh_minutes === null || r.req_wh_minutes === undefined ? 'muted' : undefined}>{hoursOrDash(r.req_wh_minutes)}</span>,
    },
    {
      key: 'in_time',
      header: 'In Time',
      align: 'right',
      width: 68,
      render: (r) => <span className={`nowrap ${clockTime(r.in_time) === DASH ? 'muted' : ''}`}>{clockTime(r.in_time)}</span>,
    },
    {
      key: 'out_time',
      header: 'Out Time',
      align: 'right',
      width: 70,
      render: (r) => <span className={`nowrap ${clockTime(r.out_time) === DASH ? 'muted' : ''}`}>{clockTime(r.out_time)}</span>,
    },
    {
      key: 'bio_ot_minutes',
      header: 'Bio OT',
      align: 'right',
      render: (r) => <span title={`${r.bio_ot_minutes} minutes from the machine`}>{hours(r.bio_ot_minutes)}</span>,
    },
    {
      key: 'supervisor_ot_minutes',
      header: 'Supervisor OT',
      align: 'right',
      render: (r) =>
        r.has_supervisor_ot ? (
          <span title={`${r.supervisor_ot_minutes} minutes`} style={r.supervisor_ot_minutes < r.bio_ot_minutes ? { color: '#b45309', fontWeight: 700 } : undefined}>
            {hours(r.supervisor_ot_minutes)}
          </span>
        ) : (
          <span className="muted">{DASH}</span>
        ),
    },
    {
      key: 'gate_pass_minutes',
      header: 'Gate Pass',
      align: 'right',
      render: (r) => (
        <span title={`${r.gate_pass_minutes} minutes`} style={r.gate_pass_minutes > 0 ? { color: '#b45309' } : undefined}>
          {hours(r.gate_pass_minutes)}
        </span>
      ),
    },
    {
      key: 'final_ot_minutes',
      header: 'Final OT',
      align: 'right',
      render: (r) => <strong style={{ color: '#0f766e' }} title={`${r.final_ot_minutes} minutes`}>{hours(r.final_ot_minutes)}</strong>,
    },
    {
      key: 'hr_saving_minutes',
      header: 'HR Saving',
      align: 'right',
      render: (r) => <span style={{ color: '#15803d' }} title={`${r.hr_saving_minutes} minutes`}>{hours(r.hr_saving_minutes)}</span>,
    },
    { key: 'status', header: 'Status', render: (r) => statusBadge(r.status) },
    {
      key: 'approved_by_name',
      header: 'Approved By',
      render: (r) => (r.approved_by_name ? <span className="small">{r.approved_by_name}<br /><span className="muted">{dualDateTime(r.approved_at)}</span></span> : <span className="muted">—</span>),
    },
  ];

  return (
    <div className="stack">
      
    <DashboardStrip items={[{ label: 'Open', value: '-', to: '/ot-reconciliation' }]} />

      <PageHeader
        title="Overtime Reconciliation"
        subtitle="Bio OT is the machine figure only. Final OT is the lower of bio and supervisor OT, minus gate pass."
        actions={
          <>
            {has('ot_reconciliation', 'export') ? (
              <>
                <Button onClick={() => download(`/overtime/recon/export${qs({ format: 'xlsx', from, to, departmentId, status, search: debounced })}`, 'overtime-recon.xlsx')}>
                  Excel
                </Button>
                <Button onClick={() => download(`/overtime/recon/export${qs({ format: 'pdf', from, to, departmentId, status, search: debounced })}`, 'overtime-recon.pdf')}>
                  PDF
                </Button>
              </>
            ) : null}
            {has('ot_reconciliation', 'reject') ? (
              <Button variant="secondary" onClick={() => { setDecisionRemarks(''); setDecision({ action: 'reject', items: selectedItems.length ? selectedItems : undefined }); }}>
                Reject
              </Button>
            ) : null}
            {has('ot_reconciliation', 'approve') ? (
              <Button onClick={() => { setDecisionRemarks(''); setDecision({ action: 'approve', items: selectedItems.length ? selectedItems : undefined }); }}>
                Approve OT
              </Button>
            ) : null}
          </>
        }
      />

      <Notice tone="info">
        <strong>Final OT = lower of Bio OT and Supervisor OT − gate pass.</strong>{' '}
        If only one figure exists, that figure is used. If the supervisor claims less than biometric OT, that cut is HR saving. A supervisor entry never changes Bio OT. Gate-pass time is deducted after the lower value is chosen.
      </Notice>

      <div className="grid grid-stats">
        <StatCard label="Bio OT" value={hours(summary.bioOtMinutes)} hint={`${summary.rows ?? 0} row(s)`} tone="blue" />
        <StatCard label="Supervisor OT" value={hours(summary.supervisorOtMinutes)} hint={`${summary.pending ?? 0} pending`} tone="indigo" />
        <StatCard label="Gate Pass" value={hours(summary.gatePassMinutes)} hint="deducted from the lower OT" tone="amber" />
        <StatCard label="Final Eligible OT" value={hours(summary.finalOtMinutes)} hint={`${summary.approved ?? 0} approved`} tone="teal" />
        <StatCard label="HR Saving OT" value={hours(summary.hrSavingMinutes)} hint={`supervisor cut ${hours(summary.supervisorCutMinutes)}`} tone="green" />
      </div>

      <div className="filters">
        <DateField label="From" compact value={from} onChange={setFrom} />
        <DateField label="To" compact value={to} onChange={setTo} />
        <label className="field">
          <span className="field-label">Department</span>
          <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All</option>
            {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Status</span>
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </Select>
        </label>
        <label className="field grow">
          <span className="field-label">Search</span>
          <Input placeholder="Employee code or name" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </div>

      <Card pad={false}>
        <DataTable
          columns={columns}
          rows={rows}
          loading={loading}
          rowKey={(r) => `${r.employee_id}:${r.work_date}`}
          compact
          empty="No biometric overtime found for this period. Process attendance first, or widen the date range."
          selectable={has('ot_reconciliation', 'approve') || has('ot_reconciliation', 'reject')}
          selected={selected}
          onSelectedChange={setSelected}
          onRowClick={openDetail}
        />
        <div style={{ padding: '0 12px' }}>
          <Pagination page={data?.page ?? 1} pageSize={data?.pageSize ?? pageSize} total={data?.total ?? 0} onPage={setPage} />
        </div>
      </Card>

      <Modal
        open={!!detail}
        title={detail ? `OT Reconciliation — ${detail.emp_code} · ${detail.work_date}` : 'OT Reconciliation'}
        onClose={() => setDetail(null)}
        wide
        footer={
          <>
            <Button variant="secondary" onClick={() => setDetail(null)}>Close</Button>
            {detail?.status === 'approved' && has('ot_reconciliation', 'approve') ? (
              <Button
                variant="secondary"
                onClick={() => { setDecisionRemarks(''); setDecision({ action: 'reopen', items: [{ employeeId: detail.employee_id, workDate: detail.work_date }] }); }}
              >
                Reopen
              </Button>
            ) : null}
            {detail?.status !== 'approved' && has('ot_reconciliation', 'edit') ? (
              <Button onClick={save} loading={busy}>Save comparison</Button>
            ) : null}
          </>
        }
      >
        {detail ? (
          <div className="stack">
            <div className="small muted">
              {detail.employee_name} · {detail.department || 'No department'} · {detail.shift || 'No shift'} · {bsDateLabel(detail.work_date)}
            </div>
            {detail.status === 'approved' ? (
              <Notice tone="success">
                Approved by {detail.approved_by_name || 'HR'} on {dualDateTime(detail.approved_at)}. This row is locked; reopen it to correct supervisor OT or gate pass.
              </Notice>
            ) : null}
            {detail.bio_changed ? (
              <Notice tone="warn">
                Biometric OT has changed from {hours(detail.bio_ot_minutes)} to {hours(detail.current_bio_ot_minutes)} since this row was saved. Save again to reconcile the new biometric figure.
              </Notice>
            ) : null}

            <div className="grid grid-4">
              <StatCard label="Bio OT (from punches)" value={hours(detail.bio_ot_minutes)} hint="biometric OT" tone="blue" />
              <StatCard label="Compared (lower)" value={hours(preview.compared)} hint={preview.hasSupervisor ? 'min(bio, supervisor)' : 'bio only'} tone="indigo" />
              <StatCard label="Final Eligible OT" value={hours(preview.final)} hint={`after ${hours(preview.deduction)} gate pass`} tone="teal" />
              <StatCard label="HR Saving" value={hours(preview.saving)} hint={`supervisor cut ${hours(preview.supervisorCut)}`} tone="green" />
            </div>

            <div className="form-grid">
              <Field
                label="Supervisor OT (h:mm)"
                hint="The supervisor's claimed overtime for this day, for example 2:30."
                required
                error={supervisorOt.trim() && toMinutes(supervisorOt) === null ? 'Use h:mm, for example 2:30' : undefined}
              >
                <Input
                  inputMode="numeric"
                  placeholder="2:30"
                  value={supervisorOt}
                  onChange={(e) => setSupervisorOt(e.target.value)}
                  disabled={detail.status === 'approved'}
                />
              </Field>
              <Field
                label="Gate Pass (h:mm)"
                hint="Time on gate pass/official errand; deducted after the lower OT is chosen."
                required
                error={gatePass.trim() && toMinutes(gatePass) === null ? 'Use h:mm, for example 0:45' : undefined}
              >
                <Input
                  inputMode="numeric"
                  placeholder="0:45"
                  value={gatePass}
                  onChange={(e) => setGatePass(e.target.value)}
                  disabled={detail.status === 'approved'}
                />
              </Field>
            </div>

            <Field
              label="Remarks"
              hint="Required — why the supervisor figure or gate pass differs from biometric OT."
              required
              error={detail.status !== 'approved' && !remarks.trim() ? 'A remark is required before saving' : undefined}
            >
              <TextArea rows={2} maxLength={400} value={remarks} onChange={(e) => setRemarks(e.target.value)} disabled={detail.status === 'approved'} />
            </Field>

            <div className="small muted">
              Saving a rejected row returns it to pending. Approved rows must be reopened before editing.
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={!!decision}
        title={decision?.action === 'approve' ? 'Approve overtime' : decision?.action === 'reject' ? 'Reject overtime' : 'Reopen approved overtime'}
        onClose={() => setDecision(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDecision(null)}>Cancel</Button>
            <Button onClick={submitDecision} loading={busy} variant={decision?.action === 'reject' ? 'danger' : 'primary'}>
              {decision?.action === 'approve' ? 'Approve' : decision?.action === 'reject' ? 'Reject' : 'Reopen'}
            </Button>
          </>
        }
      >
        <div className="stack">
          <p>
            {decision?.action === 'reopen'
              ? 'This approved row will return to pending so supervisor OT or gate pass can be corrected.'
              : decision?.items?.length
                ? `${decision.items.length} selected row(s) will be ${decision.action === 'approve' ? 'approved' : 'rejected'} using the saved comparison. Rows without a saved comparison use biometric OT as the supervisor figure.`
                : `${decision?.action === 'approve' ? 'All pending' : 'All pending'} overtime rows in this filter (${from} to ${to}) will be ${decision?.action === 'approve' ? 'approved' : 'rejected'}. Rows without a saved comparison use biometric OT as the supervisor figure.`}
          </p>
          <div className="small muted">
            Final OT for this filter is {hours(summary.finalOtMinutes)} and HR saving is {hours(summary.hrSavingMinutes)}. Approval locks each row.
          </div>
          <Field
            label="Remarks"
            hint={decision?.action === 'reopen' ? 'Required — why is this being reopened?' : 'Required — the approval or rejection note saved on every row.'}
            required
            error={!decisionRemarks.trim() ? 'A remark is required for this decision' : undefined}
          >
            <TextArea rows={2} maxLength={400} value={decisionRemarks} onChange={(e) => setDecisionRemarks(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
