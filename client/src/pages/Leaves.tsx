import { useMemo, useState } from 'react';
import { api, qs, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, DateField, Field, Input, Modal, PageHeader, Select, Tabs, TextArea, useToast } from '../ui';
import { bsDateShort, currentBsYearMonth, dualDateTime } from '../bs';

/** Whole days between two AD dates, inclusive; 0 when the range is invalid. */
function daysBetween(from: string, to: string): number {
  if (!from || !to || to < from) return 0;
  const a = Date.parse(`${from}T00:00:00`);
  const b = Date.parse(`${to}T00:00:00`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86400000) + 1;
}

const fmtDays = (v: unknown) =>
  v === null || v === undefined || v === ''
    ? '—'
    : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });

/** Leave requests and the per-employee entitlement/balance ledger. */
export default function Leaves() {
  const toast = useToast();
  const { has } = useAuth();
  const [section, setSection] = useState('requests');
  const [tab, setTab] = useState('pending');
  const [departmentId, setDepartmentId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [page, setPage] = useState(1);
  const meta = useFetch<any>('/employees/options');
  const path = useMemo(() => `/leaves${qs({ status: tab === 'all' ? '' : tab, departmentId, employeeId, page, pageSize: 50 })}`, [tab, departmentId, employeeId, page]);
  const { data, loading, reload } = useFetch<any>(path);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState({ employeeId: '', leaveTypeId: '', fromDate: today(), toDate: today(), reason: '' });
  const [busy, setBusy] = useState(false);

  // Balances
  const [bsYear, setBsYear] = useState(String(currentBsYearMonth().year));
  const [balanceTypeId, setBalanceTypeId] = useState('');
  const balancePath = useMemo(
    () =>
      section === 'balances'
        ? `/leave-balances${qs({ bsYear, departmentId, employeeId, leaveTypeId: balanceTypeId })}`
        : null,
    [section, bsYear, departmentId, employeeId, balanceTypeId],
  );
  const balances = useFetch<any>(balancePath);
  const [adjustRow, setAdjustRow] = useState<any>(null);
  const [adjustForm, setAdjustForm] = useState({ entitlementDays: '', carryForwardDays: '', adjustmentDays: '', remarks: '' });
  const [adjustBusy, setAdjustBusy] = useState(false);
  const [typesOpen, setTypesOpen] = useState(false);
  const [typeRows, setTypeRows] = useState<Array<any>>([]);
  const [typesBusy, setTypesBusy] = useState(false);

  // Balance preview for the request being entered.
  const formBalancePath = form.employeeId && form.leaveTypeId
    ? `/leave-balances${qs({ employeeId: form.employeeId, leaveTypeId: form.leaveTypeId, date: form.fromDate || today() })}`
    : null;
  const formBalance = useFetch<any>(formBalancePath);
  const formBalanceRow = formBalance.data?.rows?.[0];
  const requestedDays = daysBetween(form.fromDate, form.toDate);
  const overBalance = !!formBalanceRow?.tracked && requestedDays > Number(formBalanceRow.available);
  const balanceHint = formBalanceRow
    ? formBalanceRow.tracked
      ? `Available ${fmtDays(formBalanceRow.available)} of ${fmtDays(formBalanceRow.accrued)} accrued day(s) in BS ${formBalanceRow.bs_year}${requestedDays ? ` · this request ${fmtDays(requestedDays)} day(s)` : ''}`
      : 'Not balance-tracked: no entitlement limit for this type'
    : undefined;

  async function create() {
    setBusy(true);
    try {
      await api.post('/leaves', form);
      toast.success('Leave request created');
      setFormOpen(false);
      setForm({ employeeId: '', leaveTypeId: '', fromDate: today(), toDate: today(), reason: '' });
      reload();
      balances.reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not create leave'); }
    finally { setBusy(false); }
  }

  async function decide(id: number, action: 'approve' | 'reject') {
    const remarks = action === 'reject' ? window.prompt('Reason for rejection (optional)') ?? '' : '';
    try {
      await api.post(`/leaves/${id}/${action}`, { remarks });
      toast.success(`Leave ${action === 'approve' ? 'approved' : 'rejected'}`);
      reload();
      balances.reload();
    } catch (err: any) { toast.error(err?.message ?? 'Action failed'); }
  }

  function openAdjust(row: any) {
    setAdjustRow(row);
    setAdjustForm({
      entitlementDays: String(row.entitlement),
      carryForwardDays: String(row.carryForward),
      adjustmentDays: String(row.adjustment),
      remarks: row.remarks ?? '',
    });
  }

  async function saveAdjust() {
    if (!adjustRow) return;
    setAdjustBusy(true);
    try {
      await api.put('/leave-balances', {
        employeeId: adjustRow.employee_id,
        leaveTypeId: adjustRow.leave_type_id,
        bsYear: adjustRow.bs_year,
        entitlementDays: adjustForm.entitlementDays,
        carryForwardDays: adjustForm.carryForwardDays,
        adjustmentDays: adjustForm.adjustmentDays,
        remarks: adjustForm.remarks,
      });
      toast.success('Leave balance saved');
      setAdjustRow(null);
      balances.reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save the balance'); }
    finally { setAdjustBusy(false); }
  }

  function openTypes() {
    setTypeRows((meta.data?.leaveTypes ?? []).map((t: any) => ({
      id: t.id,
      code: t.code,
      name: t.name,
      entitlementDays: String(t.entitlement_days ?? 0),
    })));
    setTypesOpen(true);
  }

  async function saveTypes() {
    setTypesBusy(true);
    try {
      // Send only the types whose entitlement changed, in parallel: a change to
      // one type should not wait for a round trip per remaining type.
      const original = new Map((meta.data?.leaveTypes ?? []).map((t: any) => [Number(t.id), Number(t.entitlement_days ?? 0)]));
      const changed = typeRows.filter((t) => Number(t.entitlementDays) !== original.get(Number(t.id)));
      await Promise.all(changed.map((t) => api.put(`/leave-types/${t.id}`, { entitlementDays: t.entitlementDays })));
      toast.success(changed.length ? `Saved ${changed.length} leave entitlement${changed.length === 1 ? '' : 's'}` : 'No entitlement changes to save');
      setTypesOpen(false);
      meta.reload();
      balances.reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save entitlements'); }
    finally { setTypesBusy(false); }
  }

  const columns: Column<any>[] = [
    { key: 'emp_code', header: 'Employee Code' },
    { key: 'employee_name', header: 'Employee Name' },
    { key: 'department', header: 'Department' },
    { key: 'leave_type', header: 'Leave Type' },
    { key: 'from_date', header: 'From (AD / BS)', render: (r) => (<span className="nowrap">{r.from_date}<br /><span className="small muted">{bsDateShort(r.from_date)} BS</span></span>) },
    { key: 'to_date', header: 'To (AD / BS)', render: (r) => (<span className="nowrap">{r.to_date}<br /><span className="small muted">{bsDateShort(r.to_date)} BS</span></span>) },
    { key: 'days', header: 'Days', align: 'right' },
    { key: 'created_at', header: 'Request Date', render: (r) => <span className="nowrap">{dualDateTime(r.created_at)}</span> },
    { key: 'requested_by_name', header: 'Requested By', render: (r) => r.requested_by_name ?? '—' },
    { key: 'status', header: 'Status', render: (r) => <span className={`badge tone-${r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}`}>{r.status}</span> },
    { key: 'reason', header: 'Reason', render: (r) => <span className="small">{r.reason ?? ''}</span> },
    { key: 'approved_by_name', header: 'Decided By', render: (r) => r.approved_by_name ?? '—' },
    { key: 'approved_at', header: 'Approved / Decided On', render: (r) => (r.approved_at ? <span className="nowrap">{dualDateTime(r.approved_at)}</span> : '—') },
    {
      key: 'actions',
      header: '',
      render: (r) => r.status === 'pending' ? (
        <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
          {has('leaves', 'approve') ? <Button size="sm" variant="success" onClick={() => decide(r.id, 'approve')}>Approve</Button> : null}
          {has('leaves', 'reject') ? <Button size="sm" variant="ghost" onClick={() => decide(r.id, 'reject')}>Reject</Button> : null}
        </div>
      ) : null,
    },
  ];

  const balanceColumns: Column<any>[] = [
    { key: 'emp_code', header: 'Employee Code' },
    { key: 'employee_name', header: 'Employee Name' },
    { key: 'department', header: 'Department', render: (r) => r.department ?? '—' },
    { key: 'leave_type_name', header: 'Leave Type' },
    { key: 'entitlement', header: 'Entitlement', align: 'right', render: (r) => fmtDays(r.entitlement) },
    { key: 'carryForward', header: 'Carry Forward', align: 'right', render: (r) => fmtDays(r.carryForward) },
    { key: 'adjustment', header: 'Adjusted', align: 'right', render: (r) => fmtDays(r.adjustment) },
    { key: 'accrued', header: 'Accrued', align: 'right', render: (r) => fmtDays(r.accrued) },
    { key: 'taken', header: 'Taken', align: 'right', render: (r) => fmtDays(r.taken) },
    { key: 'pending', header: 'Pending', align: 'right', render: (r) => fmtDays(r.pending) },
    { key: 'available', header: 'Available', align: 'right', render: (r) => <strong>{fmtDays(r.available)}</strong> },
    {
      key: 'actions',
      header: '',
      render: (r) => has('leaves', 'edit') ? <Button size="sm" variant="ghost" onClick={() => openAdjust(r)}>Adjust</Button> : null,
    },
  ];

  return (
    <div className="stack">
      <PageHeader
        title="Leave Management"
        subtitle="Approved leave is applied automatically during attendance processing and appears in the muster roll. Applications are validated against the employee's balance for the Bikram Sambat leave year."
        actions={has('leaves', 'create') ? <Button variant="primary" onClick={() => setFormOpen(true)}>+ New Leave Request</Button> : null}
      />
      <Tabs active={section} onChange={setSection} tabs={[{ key: 'requests', label: 'Leave Requests' }, { key: 'balances', label: 'Leave Balances' }]} />

      {section === 'requests' ? (
        <>
          <Tabs active={tab} onChange={(k) => { setTab(k); setPage(1); }} tabs={[{ key: 'pending', label: 'Pending' }, { key: 'approved', label: 'Approved' }, { key: 'rejected', label: 'Rejected' }, { key: 'all', label: 'All' }]} />
          <div className="filters">
            <label className="field"><span className="field-label">Department</span>
              <Select value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setPage(1); }}>
                <option value="">All</option>
                {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </label>
            <label className="field grow"><span className="field-label">Employee</span>
              <Select value={employeeId} onChange={(e) => { setEmployeeId(e.target.value); setPage(1); }}>
                <option value="">All</option>
                {(meta.data?.supervisors ?? []).map((e: any) => <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>)}
              </Select>
            </label>
          </div>
          <Card pad={false}>
            <DataTable columns={columns} rows={data?.rows ?? []} loading={loading} rowKey={(r) => String(r.id)} empty="No leave requests" />
          </Card>
        </>
      ) : (
        <>
          <div className="filters">
            <label className="field"><span className="field-label">BS leave year</span>
              <Select value={bsYear} onChange={(e) => setBsYear(e.target.value)}>
                {(balances.data?.years ?? [Number(bsYear)]).map((y: number) => <option key={y} value={y}>{y}</option>)}
              </Select>
            </label>
            <label className="field"><span className="field-label">Department</span>
              <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                <option value="">All</option>
                {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </label>
            <label className="field"><span className="field-label">Employee</span>
              <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                <option value="">All</option>
                {(meta.data?.supervisors ?? []).map((e: any) => <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>)}
              </Select>
            </label>
            <label className="field"><span className="field-label">Leave type</span>
              <Select value={balanceTypeId} onChange={(e) => setBalanceTypeId(e.target.value)}>
                <option value="">All tracked types</option>
                {(meta.data?.leaveTypes ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </label>
            {has('leaves', 'edit') ? (
              <div className="field" style={{ alignSelf: 'end' }}>
                <Button onClick={openTypes}>Leave type entitlements</Button>
              </div>
            ) : null}
          </div>
          <Card>
            <div className="small muted">
              {balances.data
                ? `BS year ${balances.data.bsYear} · ${balances.data.from} to ${balances.data.to} (AD). Accrued = entitlement + carry forward + adjustment. Taken and pending come from leave requests that start in this BS year.`
                : 'Loading balances…'}
            </div>
          </Card>
          <Card pad={false}>
            <DataTable
              columns={balanceColumns}
              rows={balances.data?.rows ?? []}
              loading={balances.loading}
              rowKey={(r) => `${r.employee_id}-${r.leave_type_id}`}
              empty="No balance-tracked leave types"
            />
          </Card>
        </>
      )}

      <Modal open={formOpen} title="New leave request" onClose={() => setFormOpen(false)}
        footer={<><Button onClick={() => setFormOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={create} disabled={!form.employeeId || !form.leaveTypeId || overBalance}>Submit request</Button></>}>
        <div className="form-grid">
          <Field label="Employee" required>
            <Select value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })}>
              <option value="">Select employee</option>
              {(meta.data?.supervisors ?? []).map((e: any) => <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>)}
            </Select>
          </Field>
          <Field label="Leave type" required hint={balanceHint} error={overBalance ? 'Requested days exceed the available balance' : undefined}>
            <Select value={form.leaveTypeId} onChange={(e) => setForm({ ...form, leaveTypeId: e.target.value })}>
              <option value="">Select type</option>
              {(meta.data?.leaveTypes ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name} {t.is_paid ? '(paid)' : '(unpaid)'}</option>)}
            </Select>
          </Field>
          <DateField label="From date" required value={form.fromDate} onChange={(v) => setForm({ ...form, fromDate: v })} />
          <DateField label="To date" required value={form.toDate} onChange={(v) => setForm({ ...form, toDate: v })} />
          <div style={{ gridColumn: '1 / -1' }}><Field label="Reason"><TextArea value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field></div>
        </div>
      </Modal>

      <Modal open={!!adjustRow} title="Leave balance" onClose={() => setAdjustRow(null)}
        footer={<><Button onClick={() => setAdjustRow(null)}>Cancel</Button><Button variant="primary" loading={adjustBusy} onClick={saveAdjust}>Save balance</Button></>}>
        {adjustRow ? (
          <div className="stack">
            <div>
              <strong>{adjustRow.employee_name}</strong> <span className="small muted">({adjustRow.emp_code})</span>
              <div className="small muted">{adjustRow.leave_type_name} · BS year {adjustRow.bs_year}</div>
            </div>
            <div className="form-grid">
              <Field label="Annual entitlement (days)"><Input type="number" min={0} max={1000} step="0.5" value={adjustForm.entitlementDays} onChange={(e) => setAdjustForm({ ...adjustForm, entitlementDays: e.target.value })} /></Field>
              <Field label="Carry forward (days)"><Input type="number" min={0} max={1000} step="0.5" value={adjustForm.carryForwardDays} onChange={(e) => setAdjustForm({ ...adjustForm, carryForwardDays: e.target.value })} /></Field>
              <Field label="Manual adjustment (days)" hint="Use a negative value to reduce the balance"><Input type="number" min={-1000} max={1000} step="0.5" value={adjustForm.adjustmentDays} onChange={(e) => setAdjustForm({ ...adjustForm, adjustmentDays: e.target.value })} /></Field>
              <Field label="Remarks"><Input value={adjustForm.remarks} onChange={(e) => setAdjustForm({ ...adjustForm, remarks: e.target.value })} /></Field>
            </div>
            <div className="small muted">
              Taken {fmtDays(adjustRow.taken)} · pending {fmtDays(adjustRow.pending)} day(s) already recorded. Available after saving:{' '}
              {fmtDays(Number(adjustForm.entitlementDays || 0) + Number(adjustForm.carryForwardDays || 0) + Number(adjustForm.adjustmentDays || 0) - Number(adjustRow.taken) - Number(adjustRow.pending))}
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal open={typesOpen} title="Leave type entitlements" onClose={() => setTypesOpen(false)}
        footer={<><Button onClick={() => setTypesOpen(false)}>Cancel</Button><Button variant="primary" loading={typesBusy} onClick={saveTypes}>Save entitlements</Button></>}>
        <div className="stack">
          <div className="small muted">Annual days per employee, used when no employee-specific balance is set. 0 means the type is not balance-tracked.</div>
          {typeRows.map((t, i) => (
            <div className="row" key={t.id} style={{ gap: 12, alignItems: 'end' }}>
              <div style={{ minWidth: 180 }}>
                <div className="small muted">{t.code}</div>
                <strong>{t.name}</strong>
              </div>
              <Field label="Annual entitlement (days)">
                <Input
                  type="number"
                  min={0}
                  max={1000}
                  step="0.5"
                  value={t.entitlementDays}
                  onChange={(e) => setTypeRows(typeRows.map((row, idx) => (idx === i ? { ...row, entitlementDays: e.target.value } : row)))}
                />
              </Field>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
