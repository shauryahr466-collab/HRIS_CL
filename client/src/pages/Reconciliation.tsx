import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import FilterTag from '../components/FilterTag';

const STATUS_NAMES: Record<string, string> = { P: 'Present', A: 'Absent', L: 'Leave', UL: 'Unpaid leave', WO: 'Weekly off', PH: 'Holiday', H: 'Half day' };
function reconFilterLabel(sp: URLSearchParams) {
  const parts: string[] = [];
  if (sp.get('date')) parts.push(sp.get('date') as string);
  if (sp.get('status')) parts.push(STATUS_NAMES[sp.get('status') as string] ?? sp.get('status') as string);
  if (sp.get('missingOnly')) parts.push('Missing punch');
  if (sp.get('stage')) parts.push(`Stage ${sp.get('stage')}`);
  if (sp.get('search')) parts.push(`Search "${sp.get('search')}"`);
  if (!parts.length) return '';
  return `Filtered: ${parts.join(' · ')}`;
}
import { api, download, fmtDateTime, hours, qs, today } from '../api';
import { useDebounced, useFetch, useRealtime } from '../hooks';
import { useAuth } from '../auth';
import {
  Button, Card, Column, DataTable, DateField, Field, Input, Modal, Notice, PageHeader, Pagination, Select, StageBadge, StatCard, StatusBadge, TextArea, useToast,
} from '../ui';
import { bsDateLabel, dualDateTime } from '../bs';
import { displayCode } from '../attendanceCodes';
import DashboardStrip from '../components/DashboardStrip';

function ruleSnapshot(row: any) {
  try {
    return row?.rule_snapshot_json ? JSON.parse(row.rule_snapshot_json) : null;
  } catch {
    return null;
  }
}

const APPROVAL_STAGES = [
  { label: 'Supervisor', nameKey: 'supervisor_name', atKey: 'supervisor_at' },
  { label: 'HOD', nameKey: 'hod_name', atKey: 'hod_at' },
  { label: 'HR', nameKey: 'hr_name', atKey: 'hr_at' },
  { label: 'Finalized', nameKey: 'finalized_name', atKey: 'finalized_at' },
] as const;

/** Last completed approval step (who and when) on a reconciliation row. */
function lastApproval(row: any): { label: string; name: string; at: string } | undefined {
  let done: { label: string; name: string; at: string } | undefined;
  for (const s of APPROVAL_STAGES) {
    if (row[s.atKey]) done = { label: s.label, name: row[s.nameKey] ?? '', at: row[s.atKey] };
  }
  return done;
}

export default function Reconciliation() {
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { has } = useAuth();
  const [date, setDate] = useState(today());
  const [rangeMode, setRangeMode] = useState(false);
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [departmentId, setDepartmentId] = useState('');
  const [status, setStatus] = useState('');
  const [stage, setStage] = useState('');
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [flag, setFlag] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 100;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<any>(null);
  const [correction, setCorrection] = useState<any>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approvalTarget, setApprovalTarget] = useState('supervisor');
  const [approvalRemarks, setApprovalRemarks] = useState('');
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState('');
  const [shiftRow, setShiftRow] = useState<any>(null);
  const [shiftId, setShiftId] = useState('');
  const [otRow, setOtRow] = useState<any>(null);
  const [otHours, setOtHours] = useState('0');
  const [otMinutes, setOtMinutes] = useState('0');
  const [otReason, setOtReason] = useState('');
  const [forceRow, setForceRow] = useState<any>(null);
  const [forceIn, setForceIn] = useState('');
  const [forceOut, setForceOut] = useState('');
  const [forceCode, setForceCode] = useState('P');
  const [forceReason, setForceReason] = useState('');

  const meta = useFetch<any>('/employees/options');
  const stripDate = rangeMode ? from : date;
  const { data: strip } = useFetch<any>(`/reconciliation/strip?date=${stripDate}`);
  const path = useMemo(
    () =>
      `/attendance/recon${qs({
        date: rangeMode ? '' : date,
        from: rangeMode ? from : '',
        to: rangeMode ? to : '',
        departmentId,
        status,
        stage,
        search: debounced,
        lateOnly: flag === 'late' ? 1 : '',
        earlyOnly: flag === 'early' ? 1 : '',
        missingOnly: flag === 'missing' ? 1 : '',
        absentOnly: flag === 'absent' ? 1 : '',
        forceOnly: flag === 'force' ? 1 : '',
        page,
        pageSize,
      })}`,
    [date, rangeMode, from, to, departmentId, status, stage, debounced, flag, page],
  );
  const { data, loading, reload } = useFetch<any>(path);
  const detailFetch = useFetch<any>(detail ? `/attendance/recon/${detail.employee_id}/${detail.work_date}` : null, [detail?.id]);

  useEffect(() => setPage(1), [date, rangeMode, from, to, departmentId, status, stage, debounced, flag]);
  useRealtime((event) => {
    if (['attendance.processed', 'attendance.approved', 'attendance.corrected', 'attendance.reopened', 'dashboard.refresh'].includes(event)) reload();
  });

  function openDetail(row: any) {
    setDetail(row);
    setCorrection({
      statusCode: displayCode(row.status_code),
      firstIn: row.first_in ? row.first_in.slice(11, 16) : '',
      lastOut: row.last_out ? row.last_out.slice(11, 16) : '',
      otMinutes: row.ot_minutes,
      lateMinutes: row.late_minutes,
      earlyMinutes: row.early_minutes,
      remarks: row.remarks ?? '',
    });
    setReason('');
  }

  async function saveCorrection() {
    if (!detail) return;
    if (!reason.trim()) {
      toast.error('A reason is mandatory for every correction');
      return;
    }
    setBusy(true);
    try {
      await api.post('/attendance/recon/correct', {
        employeeId: detail.employee_id,
        workDate: detail.work_date,
        ...correction,
        reason,
      });
      toast.success('Attendance corrected and sent back for approval');
      setDetail(null);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Correction failed');
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    setBusy(true);
    try {
      const ids = [...selected];
      const res = await api.post('/attendance/recon/approve', {
        target: approvalTarget,
        ids: ids.length ? ids : undefined,
        from: ids.length ? undefined : rangeMode ? from : date,
        to: ids.length ? undefined : rangeMode ? to : date,
        departmentId: ids.length ? undefined : departmentId || undefined,
        remarks: approvalRemarks || undefined,
      });
      toast.success(`${res.count} record(s) moved to ${res.stage}`);
      setApprovalOpen(false);
      setSelected(new Set());
      setApprovalRemarks('');
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Approval failed');
    } finally {
      setBusy(false);
    }
  }

  async function reopen() {
    if (!detail) return;
    if (!reopenReason.trim()) {
      toast.error('A reason is mandatory when reopening');
      return;
    }
    setBusy(true);
    try {
      await api.post('/attendance/recon/reopen', { employeeId: detail.employee_id, workDate: detail.work_date, reason: reopenReason });
      toast.success('Record reopened for correction');
      setReopenOpen(false);
      setReopenReason('');
      setDetail(null);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Reopen failed');
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<any>[] = [
    { key: 'sn', header: 'SN', width: 42, render: (r) => data.rows.indexOf(r) + 1 + ((data.page - 1) * data.pageSize) },
    { key: 'emp_code', header: 'Employee Code', width: 92 },
    { key: 'employee_name', header: 'Employee Name', render: (r) => <Link to={`/employees/${r.employee_id}`}><strong>{r.employee_name}</strong></Link> },
    { key: 'branch', header: 'Branch' },
    { key: 'department', header: 'Department' },
    { key: 'designation', header: 'Designation' },
    { key: 'shift', header: 'Shift' },
    { key: 'work_date', header: 'Date (BS / AD)', width: 118, render: (r) => (<span className="nowrap"><span className="mono">{bsDateLabel(r.work_date)}</span><br /><span className="small muted">{r.work_date}</span></span>) },
    { key: 'first_in', header: 'First IN', render: (r) => (r.first_in ? r.first_in.slice(11, 16) : <span className="muted">—</span>) },
    { key: 'last_out', header: 'Last OUT', render: (r) => (r.last_out ? r.last_out.slice(11, 16) : <span className="muted">—</span>) },
    { key: 'worked_minutes', header: 'Worked', align: 'right', render: (r) => hours(r.worked_minutes) },
    { key: 'late_minutes', header: 'Late', align: 'right', render: (r) => (r.late_minutes > 0 ? <span style={{ color: '#b45309', fontWeight: 700 }}>{r.late_minutes}</span> : '—') },
    { key: 'early_minutes', header: 'Early', align: 'right', render: (r) => (r.early_minutes > 0 ? <span style={{ color: '#c2410c', fontWeight: 700 }}>{r.early_minutes}</span> : '—') },
    { key: 'ot_minutes', header: 'OT', align: 'right', render: (r) => `${r.ot_minutes} (${(r.ot_minutes / 60).toFixed(2)})` },
    { key: 'status_code', header: 'Status', render: (r) => <StatusBadge code={r.status_code} title={r.status} /> },
    { key: 'stage', header: 'Approval', render: (r) => <StageBadge stage={r.stage} /> },
    {
      key: 'approved_by',
      header: 'Approved By / On',
      render: (r) => {
        const a = lastApproval(r);
        return a ? (
          <span className="small">{a.name || '—'}<br /><span className="muted">{dualDateTime(a.at)}</span></span>
        ) : <span className="muted">Pending</span>;
      },
    },
    { key: 'remarks', header: 'Remarks', render: (r) => <span className="small muted">{r.remarks || ''}{r.is_manual ? ' · manual' : ''}{r.is_force ? ' · force' : ''}</span> },
    {
      key: 'actions', header: 'Row actions', width: 220, render: (r) => (
        <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
          <Button size="sm" onClick={() => { setShiftRow(r); setShiftId(String(r.shift_id ?? '')); }}>Shift</Button>
          <Button size="sm" onClick={() => { setOtRow(r); setOtHours(String(Math.floor((r.ot_minutes ?? 0) / 60))); setOtMinutes(String((r.ot_minutes ?? 0) % 60)); setOtReason(''); }}>Supervisor OT</Button>
          {['MD', 'MI', 'SPF'].includes(r.status_code) || (r.punch_count % 2 === 1) ? (
            <Button size="sm" onClick={() => { setForceRow(r); setForceIn(r.first_in ? r.first_in.slice(11, 16) : ''); setForceOut(r.last_out ? r.last_out.slice(11, 16) : ''); setForceCode(displayCode(r.status_code)); setForceReason(''); }}>Force</Button>
          ) : null}
        </div>
      ),
    },
  ];

  async function saveShift() {
    if (!shiftRow) return;
    if (!shiftId) { toast.error('Select a shift'); return; }
    setBusy(true);
    try {
      await api.post('/attendance/recon/correct', { employeeId: shiftRow.employee_id, workDate: shiftRow.work_date, shiftId: Number(shiftId), reason: 'Shift changed from reconciliation row' });
      toast.success(`Shift saved: ${meta.data?.shifts?.find((s:any)=>String(s.id)===String(shiftId))?.name ?? shiftId}`);
      setShiftRow(null);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not change shift'); }
    finally { setBusy(false); }
  }

  async function saveSupervisorOt() {
    if (!otRow) return;
    if (!otReason.trim()) { toast.error('A remark is required'); return; }
    const minutes = Math.round(Number(otHours) * 60 + Number(otMinutes));
    setBusy(true);
    try {
      await api.post('/attendance/recon/correct', { employeeId: otRow.employee_id, workDate: otRow.work_date, otMinutes: minutes, reason: otReason });
      toast.success(`Supervisor OT saved: ${otHours}h ${otMinutes}m`);
      setOtRow(null);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save supervisor OT'); }
    finally { setBusy(false); }
  }

  async function saveForce() {
    if (!forceRow) return;
    if (!forceReason.trim()) { toast.error('A reason is required'); return; }
    setBusy(true);
    try {
      await api.post('/attendance/recon/correct', { employeeId: forceRow.employee_id, workDate: forceRow.work_date, statusCode: forceCode, firstIn: forceIn || undefined, lastOut: forceOut || undefined, reason: forceReason });
      toast.success(`Force attendance saved: in ${forceIn || '—'}, out ${forceOut || '—'}, code ${forceCode}`);
      setForceRow(null);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not force attendance'); }
    finally { setBusy(false); }
  }

  const summary = data?.summary ?? {};
  const canApprove = has('reconciliation', 'approve');
  const canFinalize = has('reconciliation', 'finalize');
  const canReopen = has('reconciliation', 'reopen');

  return (
    <div className="stack">
      
    <DashboardStrip items={strip ? [
        { label: 'Pending', value: strip.pending, to: '/reconciliation' },
        { label: 'Corrected', value: strip.corrected, to: '/reconciliation' },
        { label: 'Approved', value: strip.approved, to: '/reconciliation' },
      ] : []} />

      <PageHeader
        title="Daily Attendance Reconciliation"
        subtitle="Review, correct and approve daily attendance. Corrections require a reason and are always audited."
        actions={
          <>
            <Button onClick={() => download(`/export/attendance${qs({ format: 'xlsx', date: rangeMode ? '' : date, from: rangeMode ? from : '', to: rangeMode ? to : '', departmentId, status })}`, 'attendance.xlsx')}>Excel</Button>
            <Button onClick={() => download(`/export/attendance${qs({ format: 'pdf', date: rangeMode ? '' : date, from: rangeMode ? from : '', to: rangeMode ? to : '', departmentId, status })}`, 'attendance.pdf')}>PDF</Button>
            {canApprove || canFinalize ? (
              <Button variant="primary" onClick={() => setApprovalOpen(true)}>
                Approval action{selected.size ? ` (${selected.size})` : ''}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid grid-stats">
        <StatCard label="Present" value={summary.present ?? 0} tone="green" />
        <StatCard label="Absent" value={summary.absent ?? 0} tone="red" />
        <StatCard label="Weekly Off" value={summary.weekly_off ?? 0} tone="slate" />
        <StatCard label="Holiday" value={summary.holiday ?? 0} tone="purple" />
        <StatCard label="Late-In" value={summary.late ?? 0} tone="amber" />
        <StatCard label="Early-Out" value={summary.early ?? 0} tone="orange" />
        <StatCard label="Missing Punch" value={summary.missing_punch ?? 0} tone="orange" />
        <StatCard label="OT Hours" value={(summary.ot_minutes / 60).toFixed(2)} tone="teal" />
        <StatCard label="Pending Supervisor" value={summary.pending_supervisor ?? 0} tone="blue" />
        <StatCard label="Pending HOD" value={summary.pending_hod ?? 0} tone="blue" />
        <StatCard label="Finalized" value={summary.finalized ?? 0} tone="green" />
      </div>

      <div className="filters">
        <label className="field" style={{ minWidth: 120 }}>
          <span className="field-label">Mode</span>
          <Select value={rangeMode ? 'range' : 'date'} onChange={(e) => setRangeMode(e.target.value === 'range')}>
            <option value="date">Single date</option>
            <option value="range">Date range</option>
          </Select>
        </label>
        {rangeMode ? (
          <>
            <DateField label="From" compact value={from} onChange={setFrom} />
            <DateField label="To" compact value={to} onChange={setTo} />
          </>
        ) : (
          <DateField label="Date" compact value={date} onChange={setDate} />
        )}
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
            <option value="">All</option>
            {(meta.data?.attendanceCodes ?? []).map((c: any) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Approval stage</span>
          <Select value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">All</option>
            <option value="draft">Draft</option>
            <option value="supervisor">Supervisor approved</option>
            <option value="hod">HOD approved</option>
            <option value="hr">HR verified</option>
            <option value="finalized">Finalized</option>
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Exceptions</span>
          <Select value={flag} onChange={(e) => setFlag(e.target.value)}>
            <option value="">None</option>
            <option value="late">Late-in only</option>
            <option value="early">Early-out only</option>
            <option value="missing">Missing punch only</option>
            <option value="absent">Absent only</option>
            <option value="force">Force attendance only</option>
          </Select>
        </label>
        <label className="field grow"><span className="field-label">Search</span><Input placeholder="Employee code, name or designation" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        <Button onClick={() => setSelected(new Set())} disabled={!selected.size}>Clear selection</Button>
      </div>

      <FilterTag label={reconFilterLabel(searchParams)} count={data?.rows?.length} onClear={() => navigate('/reconciliation')} />
      <Card pad={false}>
        <DataTable
          columns={columns}
          rows={data?.rows ?? []}
          loading={loading}
          empty="No attendance records for these filters. Run attendance processing or change the date."
          rowKey={(r) => `${r.employee_id}:${r.work_date}`}
          selectable={canApprove || canFinalize}
          selected={selected}
          onSelectedChange={setSelected}
          onRowClick={openDetail}
          compact
        />
        <div style={{ padding: '0 12px' }}>
          <Pagination page={data?.page ?? 1} pageSize={data?.pageSize ?? pageSize} total={data?.total ?? 0} onPage={setPage} />
        </div>
      </Card>
      <p className="scroll-note">
        Tip: select specific rows before an approval action, or leave the selection empty to act on the whole filtered date range.
        Click any row to correct attendance, view punches and adjustment history.
      </p>

      {/* Detail / correction */}
      <Modal open={!!detail} title={detail ? `${detail.employee_name} · ${bsDateLabel(detail.work_date)} (${detail.work_date})` : ''} onClose={() => setDetail(null)} wide
        footer={
          <>
            {detail?.is_locked && canReopen ? <Button variant="danger" onClick={() => setReopenOpen(true)}>Reopen day</Button> : null}
            <Button onClick={() => setDetail(null)}>Close</Button>
            {has('reconciliation', 'edit') && !detail?.is_locked ? <Button variant="primary" loading={busy} onClick={saveCorrection}>Save correction</Button> : null}
          </>
        }>
        {detail ? (
          <div className="stack">
            <div className="row-between">
              <div>
                <div className="strong">{detail.emp_code} · {detail.department || '—'} · {detail.shift || '—'}</div>
                <div className="small muted">{detail.designation || '—'} · Shift {detail.shift_code || '—'}</div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <StatusBadge code={detail.status_code} />
                <StageBadge stage={detail.stage} />
                {detail.is_locked ? <span className="badge tone-red">Locked</span> : null}
                {detail.is_manual ? <span className="badge tone-amber">Manual</span> : null}
              </div>
            </div>

            {detail.is_locked ? (
              <Notice tone="warn">This day is finalized and locked. Reopening requires the reopen permission and a reason; the action is audited.</Notice>
            ) : null}

            {(() => {
              const row = detailFetch.data?.row ?? detail;
              const rs = ruleSnapshot(row);
              if (!rs) {
                if (detailFetch.loading) return null;
                return <Notice tone="info">This day was calculated before rule tracking. Run attendance processing again to see the rule used.</Notice>;
              }
              return (
                <Notice tone={row.rule_warning ? 'warn' : 'info'}>
                  <strong>Calculation rule: {rs.source}</strong>
                  {rs.ruleId ? ` (#${rs.ruleId})` : ''}. Present {rs.presentMinHours} h · Half day {rs.halfDayMinHours} h ·
                  Grace {rs.graceMinutes} min · OT from {rs.otMinMinutes} min
                  {rs.otRounding ? `, rounded to ${rs.otRounding} min` : ', no rounding'}.
                  Shift {rs.shiftCode}.{rs.shiftNotAllowed ? ' This shift is not in the contractor allowed shifts.' : ''}
                  {row.rule_warning ? <div className="small" style={{ marginTop: 4 }}>{row.rule_warning}</div> : null}
                </Notice>
              );
            })()}

            {has('reconciliation', 'edit') && !detail.is_locked ? (
              <div className="form-grid">
                <Field label="Attendance status">
                  <Select value={correction.statusCode} onChange={(e) => setCorrection({ ...correction, statusCode: e.target.value })}>
                    {(meta.data?.attendanceCodes ?? []).map((c: any) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
                  </Select>
                </Field>
                <Field label="First IN" hint="HH:MM (overnight allowed)"><Input value={correction.firstIn} onChange={(e) => setCorrection({ ...correction, firstIn: e.target.value })} placeholder="08:02" /></Field>
                <Field label="Last OUT"><Input value={correction.lastOut} onChange={(e) => setCorrection({ ...correction, lastOut: e.target.value })} placeholder="17:05" /></Field>
                <Field label="OT minutes"><Input type="number" value={correction.otMinutes} onChange={(e) => setCorrection({ ...correction, otMinutes: Number(e.target.value) })} /></Field>
                <Field label="Late minutes"><Input type="number" value={correction.lateMinutes} onChange={(e) => setCorrection({ ...correction, lateMinutes: Number(e.target.value) })} /></Field>
                <Field label="Early-out minutes"><Input type="number" value={correction.earlyMinutes} onChange={(e) => setCorrection({ ...correction, earlyMinutes: Number(e.target.value) })} /></Field>
                <div style={{ gridColumn: '1 / -1' }}>
                  <Field label="Remarks"><Input value={correction.remarks} onChange={(e) => setCorrection({ ...correction, remarks: e.target.value })} /></Field>
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <Field label="Reason for correction (mandatory, stored in audit trail)" required>
                    <TextArea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Employee forgot to punch out; gate register verified by supervisor" />
                  </Field>
                </div>
              </div>
            ) : (
              <dl className="kv">
                <dt>First IN / Last OUT</dt><dd>{detail.first_in?.slice(11, 16) || '—'} / {detail.last_out?.slice(11, 16) || '—'}</dd>
                <dt>Worked / OT</dt><dd>{hours(detail.worked_minutes)} / {hours(detail.ot_minutes)}</dd>
                <dt>Late / Early</dt><dd>{detail.late_minutes} / {detail.early_minutes} min</dd>
                <dt>Remarks</dt><dd>{detail.remarks || '—'}</dd>
              </dl>
            )}

            <div>
              <h3>Approval record</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Stage</th><th>Approved by</th><th>Approved on</th></tr></thead>
                  <tbody>
                    {APPROVAL_STAGES.map((s) => (
                      <tr key={s.label}>
                        <td>{s.label}</td>
                        <td>{detail[s.nameKey] ?? <span className="muted">Pending</span>}</td>
                        <td className="nowrap">{detail[s.atKey] ? dualDateTime(detail[s.atKey]) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h3>Raw punches considered</h3>
              {detailFetch.data?.punches?.length ? (
                <div className="row">
                  {detailFetch.data.punches.map((p: any, i: number) => (
                    <span className="chip mono" key={i}>{p.punch_time} · {p.punch_type || p.source}</span>
                  ))}
                </div>
              ) : <p className="small muted">No raw punches in the shift window.</p>}
            </div>

            <div>
              <h3>Correction history</h3>
              {detailFetch.data?.adjustments?.length ? (
                <div className="table-wrap" style={{ maxHeight: 180 }}>
                  <table className="data-table">
                    <thead><tr><th>When</th><th>Field</th><th>Old</th><th>New</th><th>Reason</th><th>User</th></tr></thead>
                    <tbody>
                      {detailFetch.data.adjustments.map((a: any) => (
                        <tr key={a.id}>
                          <td className="nowrap">{fmtDateTime(a.created_at)}</td>
                          <td>{a.field}</td>
                          <td>{a.old_value ?? '—'}</td>
                          <td>{a.new_value ?? '—'}</td>
                          <td className="small">{a.reason}</td>
                          <td>{a.username}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="small muted">No manual corrections yet.</p>}
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Approval */}
      <Modal open={approvalOpen} title="Approval workflow action" onClose={() => setApprovalOpen(false)}
        footer={<><Button onClick={() => setApprovalOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={approve}>Confirm approval</Button></>}>
        <div className="stack">
          <Notice tone="info">
            {selected.size
              ? `${selected.size} selected record(s) will be processed.`
              : `The whole filtered range (${rangeMode ? `${from} → ${to}` : date}${departmentId ? ', department filter applied' : ''}) will be processed.`}
          </Notice>
          <Field label="Approval step" required>
            <Select value={approvalTarget} onChange={(e) => setApprovalTarget(e.target.value)}>
              <option value="supervisor">Supervisor review (Draft → Supervisor)</option>
              <option value="hod">HOD approval (Supervisor → HOD)</option>
              <option value="hr">HR verification (HOD → HR)</option>
              <option value="finalize">Finalize and lock (HR → Finalized)</option>
            </Select>
          </Field>
          <Field label="Remarks"><TextArea value={approvalRemarks} onChange={(e) => setApprovalRemarks(e.target.value)} placeholder="Optional note for the audit trail" /></Field>
          <p className="small muted">Only records currently at the preceding stage are advanced. Finalized records are locked for normal users.</p>
        </div>
      </Modal>

      {/* Reopen */}
      <Modal open={reopenOpen} title="Reopen finalized day" onClose={() => setReopenOpen(false)}
        footer={<><Button onClick={() => setReopenOpen(false)}>Cancel</Button><Button variant="danger" loading={busy} onClick={reopen}>Reopen</Button></>}>
        <div className="stack">
          <Notice tone="warn">Reopening unlocks the day and returns it to HR verification. The reason is permanently recorded in the audit trail.</Notice>
          <Field label="Reason for reopening" required>
            <TextArea value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} />
          </Field>
        </div>
      </Modal>

      {/* Shift change */}
      <Modal open={!!shiftRow} title="Change shift" onClose={() => setShiftRow(null)} footer={<><Button onClick={() => setShiftRow(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={saveShift}>Save</Button></>}>
        <div className="stack">
          {shiftRow ? <p className="small">{shiftRow.employee_name} ({shiftRow.emp_code}) · {shiftRow.contractor ?? '—'} · {bsDateLabel(shiftRow.work_date)} ({shiftRow.work_date})</p> : null}
          <Field label="Shift"><Select value={shiftId} onChange={(e) => setShiftId(e.target.value)}><option value="">Select shift</option>{(meta.data?.shifts ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        </div>
      </Modal>

      {/* Supervisor OT */}
      <Modal open={!!otRow} title="Supervisor OT" onClose={() => setOtRow(null)} footer={<><Button onClick={() => setOtRow(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={saveSupervisorOt}>Save</Button></>}>
        <div className="stack">
          {otRow ? <p className="small">{otRow.employee_name} ({otRow.emp_code}) · {otRow.contractor ?? '—'} · {bsDateLabel(otRow.work_date)} ({otRow.work_date}) · Bio OT: {Math.floor((otRow.bio_ot_minutes ?? otRow.ot_minutes ?? 0)/60)}h {(otRow.bio_ot_minutes ?? otRow.ot_minutes ?? 0)%60}m</p> : null}
          <div className="row" style={{ gap: 8 }}>
            <Field label="Hours"><Input type="number" value={otHours} onChange={(e) => setOtHours(e.target.value)} /></Field>
            <Field label="Minutes"><Input type="number" value={otMinutes} onChange={(e) => setOtMinutes(e.target.value)} /></Field>
          </div>
          <Field label="Remark (required)"><TextArea value={otReason} onChange={(e) => setOtReason(e.target.value)} /></Field>
        </div>
      </Modal>

      {/* Force attendance */}
      <Modal open={!!forceRow} title="Force attendance" onClose={() => setForceRow(null)} footer={<><Button onClick={() => setForceRow(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={saveForce}>Save</Button></>}>
        <div className="stack">
          {forceRow ? <p className="small">{forceRow.employee_name} ({forceRow.emp_code}) · {forceRow.contractor ?? '—'} · {bsDateLabel(forceRow.work_date)} ({forceRow.work_date})</p> : null}
          <div className="row" style={{ gap: 8 }}>
            <Field label="In time"><Input value={forceIn} onChange={(e) => setForceIn(e.target.value)} placeholder="HH:MM" /></Field>
            <Field label="Out time"><Input value={forceOut} onChange={(e) => setForceOut(e.target.value)} placeholder="HH:MM" /></Field>
          </div>
          <Field label="Code"><Select value={forceCode} onChange={(e) => setForceCode(e.target.value)}>{(meta.data?.attendanceCodes ?? []).map((c: any) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}</Select></Field>
          <Field label="Reason (required)"><TextArea value={forceReason} onChange={(e) => setForceReason(e.target.value)} /></Field>
        </div>
      </Modal>
    </div>
  );
}
