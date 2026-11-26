import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, download, fmtDate, qs, hours } from '../api';
import { useDebounced, useFetch } from '../hooks';
import { useAuth } from '../auth';
import {
  Button, Card, DataTable, Field, Input, Modal, PageHeader, Pagination, Select, TextArea, useToast, StatusBadge as Badge, Column,
} from '../ui';

interface EmployeeRow {
  id: number;
  emp_code: string;
  biometric_id: string | null;
  name: string;
  department: string | null;
  branch: string | null;
  designation: string | null;
  section: string | null;
  grade: string | null;
  category: string;
  status: string;
  doj: string | null;
  dol: string | null;
  shift: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  remarks: string | null;
  department_id: number | null;
  branch_id: number | null;
  shift_id: number | null;
  supervisor_id: number | null;
  hod_id: number | null;
  supervisor_name: string | null;
  hod_name: string | null;
  attendance_days: number;
}

const emptyForm = {
  empCode: '', name: '', biometricId: '', departmentId: '', branchId: '', shiftId: '', section: '', designation: '',
  grade: '', category: 'Permanent', status: 'active', doj: '', dol: '', supervisorId: '', hodId: '', phone: '', email: '',
  address: '', remarks: '',
};

export default function Employees() {
  const toast = useToast();
  const { has } = useAuth();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [departmentId, setDepartmentId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [shiftId, setShiftId] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<EmployeeRow | null>(null);
  const [form, setForm] = useState<any>(emptyForm);
  const [busy, setBusy] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [actionModal, setActionModal] = useState<{ kind: 'transfer' | 'separate'; employee: EmployeeRow } | null>(null);
  const [actionForm, setActionForm] = useState({ departmentId: '', branchId: '', effectiveDate: new Date().toISOString().slice(0, 10), date: new Date().toISOString().slice(0, 10), reason: '' });

  const meta = useFetch<any>('/employees/options');
  const path = useMemo(
    () => `/employees${qs({ search: debounced, departmentId, branchId, shiftId, status, page, pageSize })}`,
    [debounced, departmentId, branchId, shiftId, status, page],
  );
  const { data, loading, reload } = useFetch<any>(path);
  const detail = useFetch<any>(detailId ? `/employees/${detailId}` : null, [detailId]);

  useEffect(() => setPage(1), [debounced, departmentId, branchId, shiftId, status]);

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormOpen(true);
  }

  function openEdit(emp: EmployeeRow) {
    setEditing(emp);
    setForm({
      empCode: emp.emp_code,
      name: emp.name,
      biometricId: emp.biometric_id ?? '',
      departmentId: emp.department_id ?? '',
      branchId: emp.branch_id ?? '',
      shiftId: emp.shift_id ?? '',
      section: emp.section ?? '',
      designation: emp.designation ?? '',
      grade: emp.grade ?? '',
      category: emp.category ?? 'Permanent',
      status: emp.status ?? 'active',
      doj: emp.doj ?? '',
      dol: emp.dol ?? '',
      supervisorId: emp.supervisor_id ?? '',
      hodId: emp.hod_id ?? '',
      phone: emp.phone ?? '',
      email: emp.email ?? '',
      address: emp.address ?? '',
      remarks: emp.remarks ?? '',
    });
    setFormOpen(true);
  }

  async function save() {
    setBusy(true);
    try {
      if (editing) {
        await api.put(`/employees/${editing.id}`, form);
        toast.success('Employee updated');
      } else {
        await api.post('/employees', form);
        toast.success('Employee created');
      }
      setFormOpen(false);
      reload();
      if (detailId) detail.reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save employee');
    } finally {
      setBusy(false);
    }
  }

  async function runAction() {
    if (!actionModal) return;
    setBusy(true);
    try {
      if (actionModal.kind === 'transfer') {
        await api.post(`/employees/${actionModal.employee.id}/transfer`, actionForm);
        toast.success('Employee transferred');
      } else {
        await api.post(`/employees/${actionModal.employee.id}/separate`, { date: actionForm.date, reason: actionForm.reason });
        toast.success('Separation recorded');
      }
      setActionModal(null);
      reload();
      detail.reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Action failed');
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(emp: EmployeeRow) {
    const next = emp.status === 'active' ? 'inactive' : 'active';
    if (!window.confirm(`Set ${emp.name} (${emp.emp_code}) to ${next}?`)) return;
    try {
      await api.put(`/employees/${emp.id}`, { status: next });
      toast.success(`Employee marked ${next}`);
      reload();
      detail.reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Update failed');
    }
  }

  async function remove(emp: EmployeeRow) {
    if (!window.confirm(`Delete ${emp.name} (${emp.emp_code})? Employees with attendance history cannot be deleted.`)) return;
    try {
      await api.del(`/employees/${emp.id}`);
      toast.success('Employee deleted');
      setDetailId(null);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Delete failed');
    }
  }

  const columns: Column<EmployeeRow>[] = [
    { key: 'emp_code', header: 'Code', width: 90 },
    { key: 'biometric_id', header: 'Biometric', width: 85, render: (r) => r.biometric_id || <span className="badge tone-amber">unmapped</span> },
    { key: 'name', header: 'Employee Name', render: (r) => <strong>{r.name}</strong> },
    { key: 'department', header: 'Department' },
    { key: 'designation', header: 'Designation' },
    { key: 'shift', header: 'Shift' },
    { key: 'category', header: 'Category' },
    { key: 'status', header: 'Status', render: (r) => <span className={`badge tone-${r.status === 'active' ? 'green' : r.status === 'separated' ? 'red' : 'slate'}`}>{r.status}</span> },
    { key: 'attendance_days', header: 'Days', align: 'right', sortValue: (r) => r.attendance_days },
    {
      key: 'actions',
      header: '',
      render: (r) => (
        <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
          <Button size="sm" onClick={(e) => { e.stopPropagation(); setDetailId(r.id); }}>View</Button>
          {has('employees', 'edit') ? <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); openEdit(r); }}>Edit</Button> : null}
        </div>
      ),
    },
  ];

  return (
    <div className="stack">
      <PageHeader
        title="Employee Master"
        subtitle="Central employee register with biometric mapping, department transfers and separation history."
        actions={
          <>
            <Button onClick={() => download(`/export/employees${qs({ status, departmentId })}`, 'employees.xlsx')}>Export Excel</Button>
            <Link className="btn" to="/import-export?kind=employees">Import from Excel</Link>
            {has('employees', 'create') ? <Button variant="primary" onClick={openCreate}>+ New Employee</Button> : null}
          </>
        }
      />

      <div className="grid grid-stats">
        <div className="stat-card tone-blue"><div className="stat-label">Total Employees</div><div className="stat-value">{data?.total ?? 0}</div></div>
        <div className="stat-card tone-green"><div className="stat-label">Active</div><div className="stat-value">{data?.summary?.active ?? 0}</div></div>
        <div className="stat-card tone-slate"><div className="stat-label">Inactive</div><div className="stat-value">{data?.summary?.inactive ?? 0}</div></div>
        <div className="stat-card tone-red"><div className="stat-label">Separated</div><div className="stat-value">{data?.summary?.separated ?? 0}</div></div>
        <div className="stat-card tone-amber"><div className="stat-label">Biometric Not Mapped</div><div className="stat-value">{data?.summary?.unmapped ?? 0}</div></div>
      </div>

      <div className="filters">
        <label className="field grow">
          <span className="field-label">Search</span>
          <Input placeholder="Employee code, name, biometric ID, designation" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Department</span>
          <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All</option>
            {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Branch</span>
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All</option>
            {(meta.data?.branches ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Shift</span>
          <Select value={shiftId} onChange={(e) => setShiftId(e.target.value)}>
            <option value="">All</option>
            {(meta.data?.shifts ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Status</span>
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="separated">Separated</option>
          </Select>
        </label>
      </div>

      <Card pad={false}>
        <DataTable columns={columns} rows={data?.rows ?? []} loading={loading} onRowClick={(r) => setDetailId(r.id)} empty="No employees match the current filters" />
        <div style={{ padding: '0 12px' }}>
          <Pagination page={data?.page ?? 1} pageSize={data?.pageSize ?? pageSize} total={data?.total ?? 0} onPage={setPage} />
        </div>
      </Card>

      {/* Create / edit */}
      <Modal
        open={formOpen}
        title={editing ? `Edit employee · ${editing.emp_code}` : 'New employee'}
        onClose={() => setFormOpen(false)}
        wide
        footer={
          <>
            <Button onClick={() => setFormOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={save} disabled={!form.empCode || !form.name}>
              {editing ? 'Save changes' : 'Create employee'}
            </Button>
          </>
        }
      >
        <div className="form-grid">
          <Field label="Employee Code" required><Input value={form.empCode} onChange={(e) => setForm({ ...form, empCode: e.target.value })} /></Field>
          <Field label="Full Name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Biometric / Device ID" hint="Must match the ID enrolled on the ZKTeco device">
            <Input value={form.biometricId} onChange={(e) => setForm({ ...form, biometricId: e.target.value })} />
          </Field>
          <Field label="Department">
            <Select value={form.departmentId} onChange={(e) => setForm({ ...form, departmentId: e.target.value })}>
              <option value="">—</option>
              {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          <Field label="Branch / Location">
            <Select value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
              <option value="">—</option>
              {(meta.data?.branches ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Section"><Input value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })} /></Field>
          <Field label="Designation"><Input value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} /></Field>
          <Field label="Grade"><Input value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value })} /></Field>
          <Field label="Employment Category">
            <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {(meta.data?.categories ?? ['Permanent']).map((c: string) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="separated">Separated</option>
            </Select>
          </Field>
          <Field label="Date of Joining"><Input type="date" value={form.doj} onChange={(e) => setForm({ ...form, doj: e.target.value })} /></Field>
          <Field label="Date of Leaving"><Input type="date" value={form.dol} onChange={(e) => setForm({ ...form, dol: e.target.value })} /></Field>
          <Field label="Reporting Supervisor">
            <Select value={form.supervisorId} onChange={(e) => setForm({ ...form, supervisorId: e.target.value })}>
              <option value="">—</option>
              {(meta.data?.supervisors ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.emp_code} · {s.name}</option>)}
            </Select>
          </Field>
          <Field label="HOD">
            <Select value={form.hodId} onChange={(e) => setForm({ ...form, hodId: e.target.value })}>
              <option value="">—</option>
              {(meta.data?.supervisors ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.emp_code} · {s.name}</option>)}
            </Select>
          </Field>
          <Field label="Shift">
            <Select value={form.shiftId} onChange={(e) => setForm({ ...form, shiftId: e.target.value })}>
              <option value="">—</option>
              {(meta.data?.shifts ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.name} ({s.start_time}–{s.end_time})</option>)}
            </Select>
          </Field>
          <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          <Field label="Email"><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Address"><Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label="Remarks"><TextArea value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} /></Field>
          </div>
        </div>
      </Modal>

      {/* Detail */}
      <Modal open={detailId !== null} title="Employee Profile" onClose={() => setDetailId(null)} wide
        footer={
          <>
            {has('employees', 'edit') && detail.data ? (
              <>
                <Button onClick={() => { setActionModal({ kind: 'transfer', employee: detail.data.employee }); setActionForm({ ...actionForm, departmentId: '', branchId: detail.data.employee.branch_id ?? '', effectiveDate: new Date().toISOString().slice(0, 10), date: actionForm.date, reason: '' }); }}>Transfer</Button>
                <Button onClick={() => { setActionModal({ kind: 'separate', employee: detail.data.employee }); setActionForm({ ...actionForm, date: new Date().toISOString().slice(0, 10), reason: '' }); }}>Record Separation</Button>
              </>
            ) : null}
            {has('employees', 'edit') && detail.data ? (
              <Button onClick={() => { toggleStatus(detail.data.employee); }}>
                {detail.data.employee.status === 'active' ? 'Mark Inactive' : 'Reactivate'}
              </Button>
            ) : null}
            {has('employees', 'delete') && detail.data ? <Button variant="danger" onClick={() => remove(detail.data.employee)}>Delete</Button> : null}
            <Button variant="primary" onClick={() => setDetailId(null)}>Close</Button>
          </>
        }
      >
        {detail.loading && !detail.data ? <p className="muted">Loading…</p> : null}
        {detail.data ? (
          <div className="stack">
            <div className="row-between">
              <div>
                <h2>{detail.data.employee.name}</h2>
                <div className="muted small">
                  {detail.data.employee.emp_code} · Biometric {detail.data.employee.biometric_id || 'not mapped'} · {detail.data.employee.designation || '—'}
                </div>
              </div>
              <span className={`badge tone-${detail.data.employee.status === 'active' ? 'green' : 'slate'}`}>{detail.data.employee.status}</span>
            </div>
            <dl className="kv">
              <dt>Department</dt><dd>{detail.data.employee.department || '—'}</dd>
              <dt>Branch</dt><dd>{detail.data.employee.branch || '—'}</dd>
              <dt>Section</dt><dd>{detail.data.employee.section || '—'}</dd>
              <dt>Grade / Category</dt><dd>{detail.data.employee.grade || '—'} · {detail.data.employee.category}</dd>
              <dt>Shift</dt><dd>{detail.data.employee.shift || '—'}</dd>
              <dt>Supervisor</dt><dd>{detail.data.employee.supervisor_name || '—'}</dd>
              <dt>HOD</dt><dd>{detail.data.employee.hod_name || '—'}</dd>
              <dt>Date of joining</dt><dd>{fmtDate(detail.data.employee.doj)}</dd>
              <dt>Contact</dt><dd>{[detail.data.employee.phone, detail.data.employee.email].filter(Boolean).join(' · ') || '—'}</dd>
            </dl>
            <h3>Recent attendance</h3>
            {detail.data.recentAttendance.length === 0 ? <p className="muted small">No attendance records.</p> : (
              <div className="table-wrap" style={{ maxHeight: 240 }}>
                <table className="data-table">
                  <thead><tr><th>Date</th><th>Status</th><th>In</th><th>Out</th><th>Worked</th><th>OT</th><th>Late</th><th>Remarks</th></tr></thead>
                  <tbody>
                    {detail.data.recentAttendance.map((a: any) => (
                      <tr key={a.work_date}>
                        <td>{a.work_date}</td>
                        <td><Badge code={a.status_code} /></td>
                        <td>{a.first_in ? a.first_in.slice(11, 16) : '—'}</td>
                        <td>{a.last_out ? a.last_out.slice(11, 16) : '—'}</td>
                        <td>{hours(a.worked_minutes)}</td>
                        <td>{hours(a.ot_minutes)}</td>
                        <td>{a.late_minutes || 0}</td>
                        <td className="small muted">{a.remarks || ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <h3>Movement history</h3>
            {detail.data.movements.length === 0 ? <p className="muted small">No transfers or separations recorded.</p> : (
              <ul style={{ margin: 0, paddingLeft: 18 }} className="small">
                {detail.data.movements.map((m: any) => (
                  <li key={m.id}>
                    {m.kind} · {m.effective_date} · {m.from_department || '—'} → {m.to_department || '—'} {m.reason ? `· ${m.reason}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </Modal>

      {/* Transfer / separate */}
      <Modal open={actionModal !== null} title={actionModal?.kind === 'transfer' ? 'Transfer employee' : 'Record separation'} onClose={() => setActionModal(null)}
        footer={<><Button onClick={() => setActionModal(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={runAction}>Confirm</Button></>}>
        {actionModal ? (
          <div className="stack">
            <Notice2 text={`${actionModal.employee.name} (${actionModal.employee.emp_code})`} />
            {actionModal.kind === 'transfer' ? (
              <div className="form-grid">
                <Field label="New department" required>
                  <Select value={actionForm.departmentId} onChange={(e) => setActionForm({ ...actionForm, departmentId: e.target.value })}>
                    <option value="">Select department</option>
                    {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </Select>
                </Field>
                <Field label="Branch">
                  <Select value={actionForm.branchId} onChange={(e) => setActionForm({ ...actionForm, branchId: e.target.value })}>
                    <option value="">—</option>
                    {(meta.data?.branches ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </Select>
                </Field>
                <Field label="Effective date"><Input type="date" value={actionForm.effectiveDate} onChange={(e) => setActionForm({ ...actionForm, effectiveDate: e.target.value })} /></Field>
                <div style={{ gridColumn: '1 / -1' }}><Field label="Reason"><Input value={actionForm.reason} onChange={(e) => setActionForm({ ...actionForm, reason: e.target.value })} /></Field></div>
              </div>
            ) : (
              <div className="form-grid">
                <Field label="Date of leaving" required><Input type="date" value={actionForm.date} onChange={(e) => setActionForm({ ...actionForm, date: e.target.value })} /></Field>
                <div style={{ gridColumn: '1 / -1' }}><Field label="Reason"><Input value={actionForm.reason} onChange={(e) => setActionForm({ ...actionForm, reason: e.target.value })} /></Field></div>
              </div>
            )}
            <p className="small muted">Attendance and biometric history is retained permanently. Employees are never hard-deleted once they have attendance.</p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function Notice2({ text }: { text: string }) {
  return <div className="notice notice-info">{text}</div>;
}
