import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, moneyOrDash } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, Field, Modal, Notice, PageHeader, StatusBadge, Tabs, TextArea, useToast } from '../ui';

function value(v: any) {
  if (v === null || v === undefined || v === '') return <span className="muted">—</span>;
  return <>{v}</>;
}

function badge(status: string | null) {
  const tone = status === 'verified' || status === 'active' ? 'green' : status === 'rejected' || status === 'separated' ? 'red' : 'amber';
  return <span className={`badge tone-${tone}`}>{status || 'pending'}</span>;
}

export default function EmployeeDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { has } = useAuth();
  const { data, loading, reload } = useFetch<any>(id ? `/employees/${id}` : null, [id]);
  const [tab, setTab] = useState('details');
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyForm, setVerifyForm] = useState({ status: 'verified', remarks: '' });
  const [busy, setBusy] = useState(false);

  const emp = data?.employee;
  // Global Security has no basic wage, no SSF and no OT. It bills one rate per
  // designation, so those fields are hidden instead of showing empty values.
  const isGlobal = emp?.contractor_code === 'GSS';

  async function submitVerification() {
    setBusy(true);
    try {
      await api.post(`/employees/${id}/verify`, verifyForm);
      toast.success(verifyForm.status === 'verified' ? 'Employee verified' : 'Employee rejected');
      setVerifyOpen(false);
      setVerifyForm({ status: 'verified', remarks: '' });
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save the verification');
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) return <p className="muted">Loading employee…</p>;
  if (!data || !emp) {
    return (
      <div className="stack">
        <PageHeader title="Employee" actions={<Button onClick={() => navigate('/employees')}>Back to list</Button>} />
        <Notice tone="danger">This employee was not found, or you do not have access to it.</Notice>
      </div>
    );
  }

  const attendanceColumns: Column<any>[] = [
    { key: 'work_date', header: 'Date', width: 110 },
    { key: 'status_code', header: 'Status', width: 90, render: (r) => <StatusBadge code={r.status_code} /> },
    { key: 'first_in', header: 'First In', width: 90, render: (r) => value(r.first_in) },
    { key: 'last_out', header: 'Last Out', width: 90, render: (r) => value(r.last_out) },
    { key: 'worked_minutes', header: 'Worked', align: 'right', render: (r) => (r.worked_minutes ? `${Math.floor(r.worked_minutes / 60)}h ${r.worked_minutes % 60}m` : '—') },
    { key: 'ot_minutes', header: 'OT', align: 'right', render: (r) => (r.ot_minutes ? `${r.ot_minutes} min` : '—') },
    { key: 'late_minutes', header: 'Late', align: 'right', render: (r) => (r.late_minutes ? `${r.late_minutes} min` : '—') },
    { key: 'early_minutes', header: 'Early', align: 'right', render: (r) => (r.early_minutes ? `${r.early_minutes} min` : '—') },
    { key: 'remarks', header: 'Remarks', render: (r) => value(r.remarks) },
  ];

  const otColumns: Column<any>[] = [
    { key: 'work_date', header: 'Date', width: 110 },
    { key: 'status_code', header: 'Status', width: 90, render: (r) => <StatusBadge code={r.status_code} /> },
    { key: 'first_in', header: 'First In', width: 90, render: (r) => value(r.first_in) },
    { key: 'last_out', header: 'Last Out', width: 90, render: (r) => value(r.last_out) },
    { key: 'ot_minutes', header: 'OT Minutes', align: 'right' },
    { key: 'ot_hours', header: 'OT Hours', align: 'right', render: (r) => (r.ot_minutes / 60).toFixed(2) },
  ];

  const rosterColumns: Column<any>[] = [
    { key: 'date', header: 'Date', width: 110 },
    { key: 'shift_name', header: 'Shift', render: (r) => r.is_week_off ? <span className="badge tone-slate">Week off</span> : value(r.shift_name) },
    { key: 'start_time', header: 'Start', width: 90, render: (r) => value(r.start_time) },
    { key: 'end_time', header: 'End', width: 90, render: (r) => value(r.end_time) },
  ];

  const verificationColumns: Column<any>[] = [
    { key: 'created_at', header: 'When', width: 165 },
    { key: 'status', header: 'Decision', width: 100, render: (r) => badge(r.status) },
    { key: 'remarks', header: 'Remarks', render: (r) => value(r.remarks) },
    { key: 'username', header: 'By', width: 140, render: (r) => value(r.username) },
  ];

  return (
    <div className="stack">
      <PageHeader
        title={emp.name}
        subtitle={`${emp.emp_code}${emp.contractor_name ? ` · ${emp.contractor_name}` : ''}`}
        actions={
          <>
            <Button onClick={() => navigate('/employees')}>Back to list</Button>
            {has('employees', 'edit') ? <Button onClick={() => navigate(`/employees?edit=${emp.id}`)}>Edit</Button> : null}
            {has('employees', 'approve') ? (
              <Button variant="primary" onClick={() => { setVerifyForm({ status: 'verified', remarks: '' }); setVerifyOpen(true); }}>
                Verify / Reject
              </Button>
            ) : null}
          </>
        }
      />

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {badge(emp.verification_status)}
        <span className={`badge tone-${emp.status === 'active' ? 'green' : emp.status === 'separated' ? 'red' : 'slate'}`}>{emp.status}</span>
        {emp.work_location ? <span className="badge tone-blue">{emp.work_location}</span> : <span className="badge tone-amber">location not set</span>}
        {emp.verification_remarks ? <span className="small muted">Latest remark: {emp.verification_remarks}</span> : null}
      </div>

      <Tabs
        tabs={[
          { key: 'details', label: 'Details' },
          { key: 'attendance', label: 'Attendance', count: data.recentAttendance?.length ?? 0 },
          ...(isGlobal ? [] : [{ key: 'ot', label: 'Shifts & OT', count: data.otRows?.length ?? 0 }]),
          { key: 'verification', label: 'Verification History', count: data.verifications?.length ?? 0 },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'details' ? (
        <div className="stack">
          <Card>
            <h3>Identity</h3>
            <div className="form-grid" style={{ marginTop: 10 }}>
              <div><div className="small muted">Employee code</div><div>{emp.emp_code}</div></div>
              <div><div className="small muted">Full name</div><div>{emp.name}</div></div>
              <div><div className="small muted">Father's name</div><div>{value(emp.father_name)}</div></div>
              <div><div className="small muted">ID document</div><div>{value(emp.id_document_type)}</div></div>
              <div><div className="small muted">ID number</div><div>{value(emp.id_number)}</div></div>
              <div><div className="small muted">Phone</div><div>{value(emp.phone)}</div></div>
              <div><div className="small muted">Email</div><div>{value(emp.email)}</div></div>
              <div><div className="small muted">Address</div><div>{value(emp.address)}</div></div>
            </div>
          </Card>

          <Card>
            <h3>Contractor and posting</h3>
            <div className="form-grid" style={{ marginTop: 10 }}>
              <div>
                <div className="small muted">Contractor</div>
                <div>{emp.contractor_id ? <Link to={`/contractors/${emp.contractor_id}`}>{emp.contractor_name}</Link> : <span className="muted">—</span>}</div>
              </div>
              <div><div className="small muted">Work location</div><div>{value(emp.work_location)}</div></div>
              <div><div className="small muted">Department</div><div>{value(emp.department)}</div></div>
              <div><div className="small muted">Designation</div><div>{value(emp.designation)}</div></div>
              <div><div className="small muted">Designation rate</div><div>NPR {moneyOrDash(data.designationRate)}</div></div>
              <div><div className="small muted">Skill category</div><div>{value(emp.skill_category)}</div></div>
              <div><div className="small muted">Section</div><div>{value(emp.section)}</div></div>
              <div><div className="small muted">Shift</div><div>{value(emp.shift)}</div></div>
              <div><div className="small muted">Grade / category</div><div>{value(emp.grade)} / {value(emp.category)}</div></div>
              <div><div className="small muted">Reporting supervisor</div><div>{value(emp.supervisor_name)}</div></div>
              <div><div className="small muted">HOD</div><div>{value(emp.hod_name)}</div></div>
            </div>
          </Card>

          <Card>
            <h3>Employment and bank</h3>
            <div className="form-grid" style={{ marginTop: 10 }}>
              <div><div className="small muted">Date of joining</div><div>{value(emp.doj)}</div></div>
              <div><div className="small muted">Date of leaving</div><div>{value(emp.dol)}</div></div>
              {isGlobal ? null : <div><div className="small muted">Daily wage rate</div><div>NPR {moneyOrDash(emp.daily_wage_rate)}</div></div>}
              <div><div className="small muted">Rate</div><div>NPR {moneyOrDash(data.effectiveUnitPrice)} {Number(data.effectiveUnitPrice) > 0 ? (data.unitPriceSource === 'override' ? <span className="small muted">(override)</span> : <span className="small muted">(from designation)</span>) : null}</div></div>
              <div><div className="small muted">Unit price override</div><div>{Number(emp.unit_price) > 0 ? `NPR ${moneyOrDash(emp.unit_price)}` : <span className="muted">empty</span>}</div></div>
              <div><div className="small muted">Rate used for the bill</div><div>NPR {moneyOrDash(data.effectiveUnitPrice)}</div></div>
              <div><div className="small muted">Bank account</div><div>{value(emp.bank_account)}</div></div>
              {isGlobal ? null : <div><div className="small muted">PF number</div><div>{value(emp.pf_number)}</div></div>}
              {isGlobal ? null : <div><div className="small muted">ESI number</div><div>{value(emp.esi_number)}</div></div>}
              {isGlobal ? null : <div><div className="small muted">OT eligible</div><div>{emp.ot_eligible === 1 ? 'Yes' : emp.ot_eligible === 0 ? 'No' : '—'}</div></div>}
              <div><div className="small muted">Remarks</div><div>{value(emp.remarks)}</div></div>
            </div>
          </Card>

          <Card>
            <h3>Biometric</h3>
            <div className="form-grid" style={{ marginTop: 10 }}>
              <div><div className="small muted">Biometric ID</div><div>{value(emp.biometric_id)}</div></div>
              <div><div className="small muted">Device</div><div>{value(emp.device_name)}</div></div>
              <div><div className="small muted">Device serial</div><div>{value(emp.device_serial)}</div></div>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === 'attendance' ? (
        <Card pad={false}>
          <DataTable columns={attendanceColumns} rows={data.recentAttendance ?? []} empty="No attendance recorded for this employee" />
        </Card>
      ) : null}

      {tab === 'ot' ? (
        <div className="stack">
          <Card pad={false}>
            <div style={{ padding: 12 }}><h3>Upcoming roster</h3></div>
            <DataTable columns={rosterColumns} rows={data.roster ?? []} empty="No upcoming roster rows" />
          </Card>
          <Card pad={false}>
            <div style={{ padding: 12 }}><h3>Overtime days</h3></div>
            <DataTable columns={otColumns} rows={data.otRows ?? []} empty="No overtime recorded" />
          </Card>
        </div>
      ) : null}

      {tab === 'verification' ? (
        <Card pad={false}>
          <DataTable columns={verificationColumns} rows={data.verifications ?? []} empty="No verification decisions yet" />
        </Card>
      ) : null}

      <Modal
        open={verifyOpen}
        title={`Verification · ${emp.emp_code} ${emp.name}`}
        onClose={() => setVerifyOpen(false)}
        footer={
          <>
            <Button onClick={() => setVerifyOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={submitVerification}>
              Save decision
            </Button>
          </>
        }
      >
        <div className="stack">
          <Field label="Decision" required>
            <select className="input" value={verifyForm.status} onChange={(e) => setVerifyForm({ ...verifyForm, status: e.target.value })}>
              <option value="verified">Verified</option>
              <option value="rejected">Rejected</option>
            </select>
          </Field>
          <Field label="Remarks" required={verifyForm.status === 'rejected'} hint="Saved in the verification history and the audit log">
            <TextArea value={verifyForm.remarks} onChange={(e) => setVerifyForm({ ...verifyForm, remarks: e.target.value })} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
