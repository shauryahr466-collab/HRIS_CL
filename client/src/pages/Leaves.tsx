import { useMemo, useState } from 'react';
import { api, qs, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, DateField, Field, Modal, PageHeader, Select, Tabs, TextArea, useToast } from '../ui';
import { bsDateShort, dualDateTime } from '../bs';

export default function Leaves() {
  const toast = useToast();
  const { has } = useAuth();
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

  async function create() {
    setBusy(true);
    try {
      await api.post('/leaves', form);
      toast.success('Leave request created');
      setFormOpen(false);
      setForm({ employeeId: '', leaveTypeId: '', fromDate: today(), toDate: today(), reason: '' });
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not create leave'); }
    finally { setBusy(false); }
  }

  async function decide(id: number, action: 'approve' | 'reject') {
    const remarks = action === 'reject' ? window.prompt('Reason for rejection (optional)') ?? '' : '';
    try {
      await api.post(`/leaves/${id}/${action}`, { remarks });
      toast.success(`Leave ${action === 'approve' ? 'approved' : 'rejected'}`);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Action failed'); }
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

  return (
    <div className="stack">
      <PageHeader
        title="Leave Management"
        subtitle="Approved leave is applied automatically during attendance processing and appears in the muster roll."
        actions={has('leaves', 'create') ? <Button variant="primary" onClick={() => setFormOpen(true)}>+ New Leave Request</Button> : null}
      />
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

      <Modal open={formOpen} title="New leave request" onClose={() => setFormOpen(false)}
        footer={<><Button onClick={() => setFormOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={create} disabled={!form.employeeId || !form.leaveTypeId}>Submit request</Button></>}>
        <div className="form-grid">
          <Field label="Employee" required>
            <Select value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })}>
              <option value="">Select employee</option>
              {(meta.data?.supervisors ?? []).map((e: any) => <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>)}
            </Select>
          </Field>
          <Field label="Leave type" required>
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
    </div>
  );
}
