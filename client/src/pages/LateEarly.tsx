import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import FilterTag from '../components/FilterTag';
import { download, hours, qs, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, DateField, PageHeader, Pagination, Select, StatCard, StatusBadge } from '../ui';
import { bsDateLabel } from '../bs';
import DashboardStrip from '../components/DashboardStrip';

export default function LateEarly() {
  const { has } = useAuth();
  const [searchParams] = useSearchParams();
  const [mode, setMode] = useState<'late' | 'early'>((searchParams.get('mode') as 'late' | 'early') || 'late');
  const [from, setFrom] = useState(searchParams.get('from') || today());
  const [to, setTo] = useState(searchParams.get('to') || today());
  const [departmentId, setDepartmentId] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 100;
  const meta = useFetch<any>('/employees/options');
  const stripPath = `/late-early/strip?from=${from}&to=${to}`;
  const { data: strip } = useFetch<any>(stripPath);
  const path = useMemo(() => `/analysis/late-early${qs({ mode, from, to, departmentId, page, pageSize })}`, [mode, from, to, departmentId, page]);
  const { data, loading } = useFetch<any>(path);

  useEffect(() => setPage(1), [mode, from, to, departmentId]);

  const minutesKey = mode === 'late' ? 'late_minutes' : 'early_minutes';
  const columns: Column<any>[] = [
    { key: 'work_date', header: 'Date (BS / AD)', render: (r) => (<span className="nowrap">{bsDateLabel(r.work_date)}<br /><span className="small muted">{r.work_date}</span></span>) },
    { key: 'emp_code', header: 'Employee Code' },
    { key: 'employee_name', header: 'Employee Name', render: (r) => <Link to={`/employees/${r.employee_id}`}>{r.employee_name}</Link> },
    { key: 'department', header: 'Department' },
    { key: 'shift', header: 'Shift' },
    { key: 'first_in', header: 'First IN', render: (r) => (r.first_in ? r.first_in.slice(11, 16) : '—') },
    { key: 'last_out', header: 'Last OUT', render: (r) => (r.last_out ? r.last_out.slice(11, 16) : '—') },
    { key: 'worked_minutes', header: 'Worked', align: 'right', render: (r) => hours(r.worked_minutes) },
    {
      key: minutesKey,
      header: mode === 'late' ? 'Late (min)' : 'Early (min)',
      align: 'right',
      render: (r: any) => <strong style={{ color: '#b45309' }}>{r[minutesKey]}</strong>,
    },
    { key: 'status_code', header: 'Status', render: (r: any) => <StatusBadge code={r.status_code} /> },
    { key: 'remarks', header: 'Remarks', render: (r) => <span className="small muted">{r.remarks ?? ''}</span> },
  ];

  return (
    <div className="stack">
      
    <DashboardStrip items={strip ? [
        { label: 'Late', value: strip.late, to: '/late-early' },
        { label: 'Early', value: strip.early, to: '/late-early' },
        { label: 'Both', value: strip.both, to: '/late-early' },
      ] : []} />

      <PageHeader
        title="Late-In / Early-Out Analysis"
        subtitle="Grace periods are per shift: late-in and early-out are calculated separately and never combined."
        actions={
          has('late_early', 'export') ? (
            <Button onClick={() => download(`/reports/${mode === 'late' ? 'late_in' : 'early_out'}/export${qs({ format: 'xlsx', from, to, departmentId })}`, `${mode}.xlsx`)}>
              Export Excel
            </Button>
          ) : null
        }
      />

      <div className="grid grid-stats">
        <StatCard label="Employees Affected" value={data?.summary?.employees ?? 0} tone="blue" />
        <StatCard label="Occurrences" value={data?.summary?.occurrences ?? 0} tone="amber" />
        <StatCard label={`Total ${mode === 'late' ? 'Late' : 'Early'} Minutes`} value={data?.summary?.totalMinutes ?? 0} tone="orange" />
      </div>

      <div className="filters">
        <label className="field">
          <span className="field-label">Analysis</span>
          <Select value={mode} onChange={(e) => setMode(e.target.value as 'late' | 'early')}>
            <option value="late">Late-In</option>
            <option value="early">Early-Out</option>
          </Select>
        </label>
        <DateField label="From" compact value={from} onChange={setFrom} />
        <DateField label="To" compact value={to} onChange={setTo} />
        <label className="field">
          <span className="field-label">Department</span>
          <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All</option>
            {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </label>
      </div>

      <FilterTag label={`${mode === 'late' ? 'Late-in' : 'Early-out'} — ${from} to ${to}`} count={data?.total ?? data?.rows?.length} onClear={() => { setFrom(today()); setTo(today()); }} />
      <Card pad={false}>
        <DataTable columns={columns} rows={data?.rows ?? []} loading={loading} rowKey={(r) => `${r.employee_id}:${r.work_date}`} compact empty="No exceptions found for this period" />
        <div style={{ padding: '0 12px' }}>
          <Pagination page={data?.page ?? 1} pageSize={data?.pageSize ?? pageSize} total={data?.total ?? 0} onPage={setPage} />
        </div>
      </Card>
    </div>
  );
}
