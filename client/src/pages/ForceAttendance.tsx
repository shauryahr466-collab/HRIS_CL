import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, DateField, Field, Input, Modal, Notice, PageHeader, Select, Tabs, TextArea, useToast } from '../ui';
import { bsDateLabel, dualDateTime } from '../bs';
import DashboardStrip from '../components/DashboardStrip';

export default function ForceAttendance() {
  const toast = useToast();
  const { has } = useAuth();
  const [tab, setTab] = useState('pending');
  const [page, setPage] = useState(1);
  const meta = useFetch<any>('/employees/options');
  const now = new Date();
  const fm = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-01`;
  const lm = new Date(now.getFullYear(), now.getMonth()+1, 0).getDate();
  const tm = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(lm).padStart(2,'0')}`;
  const { data: strip } = useFetch<any>(`/force-attendance/strip?from=${fm}&to=${tm}`);
  const path = useMemo(() => `/force-attendance${qs({ status: tab === 'all' ? '' : tab, page, pageSize: 50 })}`, [tab, page]);
  const { data, loading, reload } = useFetch<any>(path);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ employeeId: '', workDate: today(), inTime: '08:00', outTime: '17:00', reason: '' });
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    try {
      await api.post('/force-attendance', form);
      toast.success('Force attendance request submitted');
      setOpen(false);
      setForm({ ...form, employeeId: '', reason: '' });
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not submit request'); }
    finally { setBusy(false); }
  }

  async function decide(id: number, action: 'approve' | 'reject') {
    const remarks = action === 'reject' ? window.prompt('Reason for rejection') ?? '' : '';
    try {
      await api.post(`/force-attendance/${id}/${action}`, { remarks });
      toast.success(`Request ${action}d`);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Action failed'); }
  }

  const columns: Column<any>[] = [
    { key: 'work_date', header: 'Date (BS / AD)', render: (r) => (<span className="nowrap">{bsDateLabel(r.work_date)}<br /><span className="small muted">{r.work_date}</span></span>) },
    { key: 'emp_code', header: 'Employee Code' },
    { key: 'employee_name', header: 'Employee Name', render: (r) => <Link to={`/employees/${r.employee_id}`}>{r.employee_name}</Link> },
    { key: 'department', header: 'Department' },
    { key: 'in_time', header: 'IN', render: (r) => r.in_time ?? '—' },
    { key: 'out_time', header: 'OUT', render: (r) => r.out_time ?? '—' },
    { key: 'reason', header: 'Reason', render: (r) => <span className="small">{r.reason}</span> },
    { key: 'status', header: 'Status', render: (r) => <span className={`badge tone-${r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}`}>{r.status}</span> },
    { key: 'requested_at', header: 'Request Date', render: (r) => <span className="nowrap">{dualDateTime(r.requested_at)}</span> },
    { key: 'requested_by_name', header: 'Requested By', render: (r) => r.requested_by_name ?? '—' },
    { key: 'decided_by_name', header: 'Approved By', render: (r) => r.decided_by_name ?? '—' },
    { key: 'decided_at', header: 'Approved On', render: (r) => (r.decided_at ? <span className="nowrap">{dualDateTime(r.decided_at)}</span> : '—') },
    {
      key: 'actions',
      header: '',
      render: (r) => r.status === 'pending' ? (
        <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
          {has('force_attendance', 'approve') ? <Button size="sm" variant="success" onClick={() => decide(r.id, 'approve')}>Approve</Button> : null}
          {has('force_attendance', 'reject') ? <Button size="sm" variant="ghost" onClick={() => decide(r.id, 'reject')}>Reject</Button> : null}
        </div>
      ) : null,
    },
  ];

  return (
    <div className="stack">
      
    <DashboardStrip items={strip ? [
        { label: 'Forced days', value: strip.forcedDays, to: '/force-attendance' },
        { label: 'Workers', value: strip.workers, to: '/force-attendance' },
        ...(strip.last ? [{ label: 'Last entry', value: strip.last, to: '/force-attendance' }] : []),
      ] : []} />

      <PageHeader
        title="Force Attendance Management"
        subtitle="Grant attendance when a biometric punch is missing for a valid operational reason. Approval and reason are mandatory."
        actions={has('force_attendance', 'create') ? <Button variant="primary" onClick={() => setOpen(true)}>+ Force Attendance Request</Button> : null}
      />
      <Notice tone="warn">
        Force attendance never modifies raw biometric data. Once approved it is applied in the next attendance calculation and is
        marked as force attendance in the muster roll and reports.
      </Notice>
      <Tabs active={tab} onChange={(k) => { setTab(k); setPage(1); }} tabs={[{ key: 'pending', label: 'Pending' }, { key: 'approved', label: 'Approved' }, { key: 'rejected', label: 'Rejected' }, { key: 'all', label: 'All' }]} />
      <Card pad={false}>
        <DataTable columns={columns} rows={data?.rows ?? []} loading={loading} rowKey={(r) => String(r.id)} empty="No force attendance requests" />
      </Card>

      <Modal open={open} title="Force attendance request" onClose={() => setOpen(false)}
        footer={<><Button onClick={() => setOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={create} disabled={!form.employeeId || !form.reason}>Submit for approval</Button></>}>
        <div className="form-grid">
          <Field label="Employee" required>
            <Select value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })}>
              <option value="">Select employee</option>
              {(meta.data?.supervisors ?? []).map((e: any) => <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>)}
            </Select>
          </Field>
          <DateField label="Date" required value={form.workDate} onChange={(v) => setForm({ ...form, workDate: v })} />
          <Field label="IN time"><Input type="time" value={form.inTime} onChange={(e) => setForm({ ...form, inTime: e.target.value })} /></Field>
          <Field label="OUT time"><Input type="time" value={form.outTime} onChange={(e) => setForm({ ...form, outTime: e.target.value })} /></Field>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label="Reason" required><TextArea value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Biometric device was under maintenance; gate register verified" /></Field>
          </div>
        </div>
      </Modal>
    </div>
  );
}
