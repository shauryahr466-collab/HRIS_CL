import { Link, useNavigate, useParams } from 'react-router-dom';
import { useFetch } from '../hooks';
import { Button, Card, Column, DataTable, Notice, PageHeader } from '../ui';

function value(v: any) {
  if (v === null || v === undefined || v === '') return <span className="muted">—</span>;
  return <>{v}</>;
}

export default function ContractorDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, loading } = useFetch<any>(id ? `/contractors/${id}` : null, [id]);
  const employees = useFetch<any>(id ? `/employees?contractorId=${id}&pageSize=500` : null, [id]);

  if (loading && !data) return <p className="muted">Loading contractor…</p>;
  if (!data?.contractor) {
    return (
      <div className="stack">
        <PageHeader title="Contractor" actions={<Button onClick={() => navigate('/contractors')}>Back to list</Button>} />
        <Notice tone="danger">This contractor was not found, or you do not have access to it.</Notice>
      </div>
    );
  }

  const c = data.contractor;
  const counts = data.counts ?? {};

  const columns: Column<any>[] = [
    { key: 'emp_code', header: 'Code', width: 95 },
    { key: 'name', header: 'Employee', render: (r) => <Link to={`/employees/${r.id}`}><strong>{r.name}</strong></Link> },
    { key: 'work_location', header: 'Location', render: (r) => r.work_location || <span className="badge tone-amber">not set</span> },
    { key: 'department', header: 'Department', render: (r) => value(r.department) },
    { key: 'designation', header: 'Designation', render: (r) => value(r.designation) },
    { key: 'skill_category', header: 'Skill', render: (r) => value(r.skill_category) },
    { key: 'verification_status', header: 'Verification', render: (r) => <span className={`badge tone-${r.verification_status === 'verified' ? 'green' : r.verification_status === 'rejected' ? 'red' : 'amber'}`}>{r.verification_status}</span> },
    { key: 'status', header: 'Status', render: (r) => <span className={`badge tone-${r.status === 'active' ? 'green' : r.status === 'separated' ? 'red' : 'slate'}`}>{r.status}</span> },
  ];

  return (
    <div className="stack">
      <PageHeader
        title={c.name}
        subtitle={c.code}
        actions={<Button onClick={() => navigate('/contractors')}>Back to list</Button>}
      />

      <div className="grid grid-stats">
        <div className="stat-card tone-blue"><div className="stat-label">Employees</div><div className="stat-value">{counts.employees ?? 0}</div></div>
        <div className="stat-card tone-green"><div className="stat-label">Active</div><div className="stat-value">{counts.active ?? 0}</div></div>
        <div className="stat-card tone-amber"><div className="stat-label">Pending Verification</div><div className="stat-value">{counts.pending_verification ?? 0}</div></div>
        <div className="stat-card tone-green"><div className="stat-label">Verified</div><div className="stat-value">{counts.verified ?? 0}</div></div>
        <div className="stat-card tone-red"><div className="stat-label">Rejected</div><div className="stat-value">{counts.rejected ?? 0}</div></div>
      </div>

      <Card>
        <h3>Contractor details</h3>
        <div className="form-grid" style={{ marginTop: 10 }}>
          <div><div className="small muted">Code</div><div>{c.code}</div></div>
          <div><div className="small muted">Name</div><div>{c.name}</div></div>
          <div><div className="small muted">Contact person</div><div>{value(c.contact_person)}</div></div>
          <div><div className="small muted">Phone</div><div>{value(c.phone)}</div></div>
          <div><div className="small muted">Email</div><div>{value(c.email)}</div></div>
          <div><div className="small muted">Address</div><div>{value(c.address)}</div></div>
          <div><div className="small muted">Status</div><div><span className={`badge tone-${c.is_active ? 'green' : 'slate'}`}>{c.is_active ? 'Active' : 'Inactive'}</span></div></div>
        </div>
      </Card>

      <Card pad={false}>
        <div style={{ padding: 12 }}><h3>Employees supplied</h3></div>
        <DataTable columns={columns} rows={employees.data?.rows ?? []} loading={employees.loading} empty="No employees are assigned to this contractor" />
      </Card>
    </div>
  );
}
