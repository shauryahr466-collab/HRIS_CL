import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { api, download, qs, hours } from '../api';
import { useDebounced, useFetch } from '../hooks';
import { useAuth } from '../auth';
import {
  Button, Card, DataTable, DateField, Field, Input, Modal, PageHeader, Pagination, Select, TextArea, useToast, StatusBadge as Badge, Column,
} from '../ui';
import { dualDate } from '../bs';
import { type StepDef, type SectionDef, showIfHolds, sectionsFor, stepsFor } from '../formLayout';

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

// ---------------------------------------------------------------- data-driven form layout
// Same pattern as the Shifts form: a layout expressed as data, grouped into
// steps, with progressive disclosure (show_if) and a sweep that places any
// field the layout forgot into a final "Other settings" group so a new field
// can never silently disappear from the form.

interface MasterOption { id: number; code: string; name: string; is_active: number }

type EmployeeOptions = {
  departments: any[];
  branches: any[];
  designations: MasterOption[];
  grades: MasterOption[];
  categories: MasterOption[];
  statuses: MasterOption[];
  supervisors: any[];
  shifts: any[];
};

const masterLabel = (row: MasterOption) => `${row.name}${row.is_active ? '' : ' (inactive)'}`;

const STEPS: StepDef[] = [
  { key: 'identity', label: 'Identity', hint: 'Employee code, name and device ID.' },
  { key: 'posting', label: 'Posting', hint: 'Department, branch, section and role.' },
  { key: 'reporting', label: 'Reporting', hint: 'Supervisor and HOD.' },
  { key: 'employment', label: 'Employment', hint: 'Joining, leaving and status.' },
  { key: 'contact', label: 'Contact', hint: 'Phone, email, address and remarks.' },
];

const LAYOUT: SectionDef[] = [
  { key: 's1', step: 'identity', title: 'Who this employee is', hint: 'The code is the payroll identity; the biometric ID must match the ID enrolled on the ZKTeco device.', rows: [
    { name: 'empCode', width: 4 }, { name: 'name', width: 8 }, { name: 'biometricId', width: 6 },
  ]},
  { key: 's2', step: 'posting', title: 'Where they work', hint: null, rows: [
    { name: 'departmentId', width: 6 }, { name: 'branchId', width: 6 },
    { name: 'section', width: 4 }, { name: 'designation', width: 8 },
    { name: 'grade', width: 4 }, { name: 'category', width: 4 }, { name: 'shiftId', width: 4 },
  ]},
  { key: 's3', step: 'reporting', title: 'Reporting line', hint: null, rows: [
    { name: 'supervisorId', width: 6 }, { name: 'hodId', width: 6 },
  ]},
  { key: 's4', step: 'employment', title: 'Joining & status', hint: null, rows: [
    { name: 'status', width: 4 }, { name: 'doj', width: 4 }, { name: 'dol', width: 4, showIf: 'status=separated' },
  ]},
  { key: 's5', step: 'contact', title: 'Contact & notes', hint: null, rows: [
    { name: 'phone', width: 4 }, { name: 'email', width: 8 }, { name: 'address', width: 12 }, { name: 'remarks', width: 12 },
  ]},
];

const formLayout = {
  steps: STEPS,
  layout: LAYOUT,
};

function renderField(name: string, form: any, update: (patch: any) => void, opts: EmployeeOptions) {
  switch (name) {
    case 'empCode': return <Field label="Employee Code" required><Input value={form.empCode} onChange={(e) => update({ empCode: e.target.value })} /></Field>;
    case 'name': return <Field label="Full Name" required><Input value={form.name} onChange={(e) => update({ name: e.target.value })} /></Field>;
    case 'biometricId': return <Field label="Biometric / Device ID" hint="Must match the ID enrolled on the ZKTeco device"><Input value={form.biometricId} onChange={(e) => update({ biometricId: e.target.value })} /></Field>;
    case 'departmentId': return <Field label="Department"><Select value={form.departmentId} onChange={(e) => update({ departmentId: e.target.value })}><option value="">—</option>{opts.departments.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>;
    case 'branchId': return <Field label="Branch / Location"><Select value={form.branchId} onChange={(e) => update({ branchId: e.target.value })}><option value="">—</option>{opts.branches.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>;
    case 'section': return <Field label="Section"><Input value={form.section} onChange={(e) => update({ section: e.target.value })} /></Field>;
    case 'designation': return (
      <Field label="Designation">
        <Select value={form.designation} onChange={(e) => update({ designation: e.target.value })}>
          <option value="">—</option>
          {form.designation && !opts.designations.some((d) => d.name === form.designation) ? <option value={form.designation}>{form.designation}</option> : null}
          {opts.designations.map((d) => <option key={d.id} value={d.name}>{masterLabel(d)}</option>)}
        </Select>
      </Field>
    );
    case 'grade': return (
      <Field label="Grade">
        <Select value={form.grade} onChange={(e) => update({ grade: e.target.value })}>
          <option value="">—</option>
          {form.grade && !opts.grades.some((g) => g.name === form.grade) ? <option value={form.grade}>{form.grade}</option> : null}
          {opts.grades.map((g) => <option key={g.id} value={g.name}>{masterLabel(g)}</option>)}
        </Select>
      </Field>
    );
    case 'category': return <Field label="Employment Category"><Select value={form.category} onChange={(e) => update({ category: e.target.value })}>{opts.categories.map((c) => <option key={c.id} value={c.name}>{masterLabel(c)}</option>)}</Select></Field>;
    case 'shiftId': return <Field label="Shift"><Select value={form.shiftId} onChange={(e) => update({ shiftId: e.target.value })}><option value="">—</option>{opts.shifts.map((s: any) => <option key={s.id} value={s.id}>{s.name} ({s.start_time}–{s.end_time})</option>)}</Select></Field>;
    case 'supervisorId': return <Field label="Reporting Supervisor"><Select value={form.supervisorId} onChange={(e) => update({ supervisorId: e.target.value })}><option value="">—</option>{opts.supervisors.map((s: any) => <option key={s.id} value={s.id}>{s.emp_code} · {s.name}</option>)}</Select></Field>;
    case 'hodId': return <Field label="HOD"><Select value={form.hodId} onChange={(e) => update({ hodId: e.target.value })}><option value="">—</option>{opts.supervisors.map((s: any) => <option key={s.id} value={s.id}>{s.emp_code} · {s.name}</option>)}</Select></Field>;
    case 'status': return <Field label="Status"><Select value={form.status} onChange={(e) => update({ status: e.target.value })}>{opts.statuses.map((s) => <option key={s.id} value={s.code}>{masterLabel(s)}</option>)}</Select></Field>;
    case 'doj': return <DateField label="Date of Joining" value={form.doj} onChange={(v) => update({ doj: v })} />;
    case 'dol': return <DateField label="Date of Leaving" value={form.dol} onChange={(v) => update({ dol: v })} />;
    case 'phone': return <Field label="Phone"><Input value={form.phone} onChange={(e) => update({ phone: e.target.value })} /></Field>;
    case 'email': return <Field label="Email"><Input value={form.email} onChange={(e) => update({ email: e.target.value })} /></Field>;
    case 'address': return <Field label="Address"><Input value={form.address} onChange={(e) => update({ address: e.target.value })} /></Field>;
    case 'remarks': return <Field label="Remarks"><TextArea value={form.remarks} onChange={(e) => update({ remarks: e.target.value })} /></Field>;
    default: return <Field label={name}><Input value={form[name] ?? ''} onChange={(e) => update({ [name]: e.target.value })} /></Field>;
  }
}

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
  const docs = useFetch<any>(detailId ? `/employees/${detailId}/documents` : null, [detailId]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docTitle, setDocTitle] = useState('');
  const [docBusy, setDocBusy] = useState(false);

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

  async function uploadDocument() {
    if (!detailId || !docFile) return;
    setDocBusy(true);
    try {
      const form = new FormData();
      form.append('file', docFile);
      if (docTitle.trim()) form.append('title', docTitle.trim());
      await api.upload(`/employees/${detailId}/documents`, form);
      toast.success('Document uploaded');
      setDocFile(null);
      setDocTitle('');
      if (fileInput.current) fileInput.current.value = '';
      docs.reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Upload failed');
    } finally {
      setDocBusy(false);
    }
  }

  async function deleteDocument(doc: any) {
    if (!window.confirm(`Delete "${doc.title}" (${doc.file_name})? The stored file is removed permanently.`)) return;
    try {
      await api.del(`/documents/${doc.id}`);
      toast.success('Document deleted');
      docs.reload();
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

  const options: EmployeeOptions = {
    departments: meta.data?.departments ?? [],
    branches: meta.data?.branches ?? [],
    designations: meta.data?.designations ?? [],
    grades: meta.data?.grades ?? [],
    categories: meta.data?.categories ?? [],
    statuses: meta.data?.statuses ?? [],
    supervisors: meta.data?.supervisors ?? [],
    shifts: meta.data?.shifts ?? [],
  };
  const update = (patch: any) => setForm((f: any) => ({ ...f, ...patch }));
  const sections = sectionsFor(formLayout, form);
  const steps = stepsFor(formLayout, sections);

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
            {(meta.data?.statuses ?? []).map((s: MasterOption) => <option key={s.id} value={s.code}>{s.name}</option>)}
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
        <div className="form-step-bar">
          {steps.map((st) => (
            <button
              key={st.key}
              type="button"
              className="form-step-pill"
              title={st.hint}
              onClick={() => document.getElementById(`employee-step-${st.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            >
              <strong>{st.index}</strong> {st.label}
            </button>
          ))}
        </div>
        {steps.map((st) => (
          <div key={st.key} id={`employee-step-${st.key}`} className="form-step-block">
            {st.sections.map((sec) => (
              <div key={sec.key} className="form-section">
                <h3>{sec.title}</h3>
                {sec.hint ? <p className="small muted" style={{ margin: '0 0 8px' }}>{sec.hint}</p> : null}
                <div className="form-layout">
                  {sec.rows.map((r) => (
                    <div
                      key={r.name}
                      className="form-field"
                      style={{ '--span': r.width, display: showIfHolds(form, r.showIf) ? undefined : 'none' } as CSSProperties}
                    >
                      {renderField(r.name, form, update, options)}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))}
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
              <dt>Date of joining</dt><dd>{detail.data.employee.doj ? dualDate(detail.data.employee.doj) : '—'}</dd>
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
            <h3>Documents</h3>
            {has('employees', 'edit') ? (
              <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
                <label className="field grow">
                  <span className="field-label">Title (optional)</span>
                  <Input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="e.g. Joining letter" />
                </label>
                <label className="field grow">
                  <span className="field-label">File</span>
                  <input
                    ref={fileInput}
                    className="input"
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.txt,.csv"
                    onChange={(e) => setDocFile(e.target.files?.[0] ?? null)}
                  />
                  <span className="field-hint">PDF, image, Word, Excel or text · up to 15 MB</span>
                </label>
                <Button variant="primary" loading={docBusy} disabled={!docFile} onClick={uploadDocument}>Upload</Button>
              </div>
            ) : null}
            {(docs.data?.rows ?? []).length === 0 ? (
              <p className="muted small">No documents attached.</p>
            ) : (
              <div className="table-wrap" style={{ maxHeight: 220 }}>
                <table className="data-table">
                  <thead><tr><th>Title</th><th>File</th><th>Size</th><th>Uploaded</th><th>By</th><th></th></tr></thead>
                  <tbody>
                    {(docs.data?.rows ?? []).map((d: any) => (
                      <tr key={d.id}>
                        <td>{d.title}</td>
                        <td className="small">{d.file_name}</td>
                        <td>{Math.max(1, Math.round(Number(d.size_bytes) / 1024))} KB</td>
                        <td className="small">{d.created_at?.slice(0, 10)}</td>
                        <td className="small">{d.uploaded_by || '—'}</td>
                        <td>
                          <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                            <Button size="sm" onClick={() => download(`/documents/${d.id}/download`, d.file_name).catch((err) => toast.error(err?.message ?? 'Download failed'))}>Download</Button>
                            {has('employees', 'edit') ? <Button size="sm" variant="ghost" onClick={() => deleteDocument(d)}>Delete</Button> : null}
                          </div>
                        </td>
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
                <DateField label="Effective date" value={actionForm.effectiveDate} onChange={(v) => setActionForm({ ...actionForm, effectiveDate: v })} />
                <div style={{ gridColumn: '1 / -1' }}><Field label="Reason"><Input value={actionForm.reason} onChange={(e) => setActionForm({ ...actionForm, reason: e.target.value })} /></Field></div>
              </div>
            ) : (
              <div className="form-grid">
                <DateField label="Date of leaving" required value={actionForm.date} onChange={(v) => setActionForm({ ...actionForm, date: v })} />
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
