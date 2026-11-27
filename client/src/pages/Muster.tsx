import { useMemo, useState } from 'react';
import { download, hours, qs, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Field, Input, Notice, PageHeader, Select, Spinner, StatCard } from '../ui';
import { BS_MONTHS, bsMonthLabel, bsMonthName, currentBsYearMonth } from '../bs';

const TOTALS: Array<[string, string]> = [
  ['P', 'P'],
  ['PWO', 'PWO'],
  ['P+OT', 'P+OT'],
  ['PPH', 'PPH'],
  ['A', 'A'],
  ['WO', 'WO'],
  ['PH', 'PH'],
  ['L', 'L'],
  ['MI', 'MI'],
  ['MD', 'MD'],
  ['SPF', 'SPF'],
];

export default function Muster() {
  const { has } = useAuth();
  const initialDate = today();
  const [calendar, setCalendar] = useState<'ad' | 'bs'>('ad');
  const [year, setYear] = useState(Number(initialDate.slice(0, 4)));
  const [month, setMonth] = useState(Number(initialDate.slice(5, 7)));
  const [bsPeriod, setBsPeriod] = useState(() => currentBsYearMonth());
  const [departmentId, setDepartmentId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const meta = useFetch<any>('/employees/options');
  const path = useMemo(
    () =>
      `/muster${qs({
        calendar,
        year: calendar === 'ad' ? year : '',
        month: calendar === 'ad' ? month : '',
        bsYear: calendar === 'bs' ? bsPeriod.year : '',
        bsMonth: calendar === 'bs' ? bsPeriod.month : '',
        departmentId,
        branchId,
        employeeId,
      })}`,
    [calendar, year, month, bsPeriod, departmentId, branchId, employeeId],
  );
  const { data, loading, error } = useFetch<any>(path);

  const days: number = data?.days ?? 30;
  const monthName = new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const periodLabel =
    calendar === 'bs'
      ? `${bsMonthName(bsPeriod.month - 1)} ${bsPeriod.year} (BS)${data?.from ? ` · ${data.from} to ${data.to} (AD)` : ''}`
      : `${monthName}${data?.from ? ` · ${bsMonthLabel(data.from)} (Bikram Sambat)` : ''}`;
  const codes = new Map<string, any>((data?.codes ?? []).map((c: any) => [c.code, c]));

  const totals = useMemo(() => {
    const t: Record<string, number> = {};
    for (const r of data?.rows ?? []) for (const [k, v] of Object.entries(r.totals.counts ?? {})) t[k] = (t[k] ?? 0) + Number(v);
    return t;
  }, [data]);

  return (
    <div className="stack">
      <PageHeader
        title="Monthly Muster Roll"
        subtitle={`${periodLabel} · generated from processed daily attendance`}
        actions={
          <>
            {has('muster', 'export') ? (
              <>
                <Button onClick={() => download(`/muster/export${qs({ calendar, year: calendar === 'ad' ? year : '', month: calendar === 'ad' ? month : '', bsYear: calendar === 'bs' ? bsPeriod.year : '', bsMonth: calendar === 'bs' ? bsPeriod.month : '', departmentId, branchId, employeeId, format: 'xlsx' })}`, 'muster.xlsx')}>Export Excel</Button>
                <Button onClick={() => download(`/muster/export${qs({ calendar, year: calendar === 'ad' ? year : '', month: calendar === 'ad' ? month : '', bsYear: calendar === 'bs' ? bsPeriod.year : '', bsMonth: calendar === 'bs' ? bsPeriod.month : '', departmentId, branchId, employeeId, format: 'pdf' })}`, 'muster.pdf')}>Export PDF</Button>
              </>
            ) : null}
            <Button onClick={() => window.print()}>Print</Button>
          </>
        }
      />

      <div className="filters">
        <label className="field"><span className="field-label">Calendar</span>
          <Select value={calendar} onChange={(e) => setCalendar(e.target.value as 'ad' | 'bs')}>
            <option value="ad">AD (Gregorian)</option>
            <option value="bs">BS (Bikram Sambat)</option>
          </Select>
        </label>
        {calendar === 'bs' ? (
          <>
            <label className="field"><span className="field-label">BS Year</span>
              <Input type="number" value={bsPeriod.year} onChange={(e) => setBsPeriod({ ...bsPeriod, year: Number(e.target.value) || bsPeriod.year })} />
            </label>
            <label className="field"><span className="field-label">BS Month</span>
              <Select value={bsPeriod.month} onChange={(e) => setBsPeriod({ ...bsPeriod, month: Number(e.target.value) })}>
                {BS_MONTHS.map((name, i) => (
                  <option key={name} value={i + 1}>{bsMonthName(i)} · {bsMonthName(i, 'ne')}</option>
                ))}
              </Select>
            </label>
          </>
        ) : (
          <>
            <label className="field"><span className="field-label">Year</span>
              <Input type="number" value={year} onChange={(e) => setYear(Number(e.target.value) || Number(initialDate.slice(0, 4)))} />
            </label>
            <label className="field"><span className="field-label">Month</span>
              <Select value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>{new Date(2024, m - 1, 1).toLocaleString('en-US', { month: 'long' })}</option>
                ))}
              </Select>
            </label>
          </>
        )}
        <label className="field"><span className="field-label">Department</span>
          <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All departments</option>
            {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </label>
        <label className="field"><span className="field-label">Branch</span>
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {(meta.data?.branches ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </label>
        <label className="field grow"><span className="field-label">Employee</span>
          <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">All employees</option>
            {(meta.data?.supervisors ?? []).map((e: any) => <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>)}
          </Select>
        </label>
      </div>

      {error ? <Notice tone="danger">{error}</Notice> : null}

      {data ? (
        <>
          <div className="grid grid-stats">
            <StatCard label="Employees" value={data.rows.length} tone="blue" />
            <StatCard label="Present (P)" value={totals.P ?? 0} tone="green" />
            <StatCard label="Present + OT" value={totals['P+OT'] ?? 0} tone="teal" />
            <StatCard label="Absent (A)" value={totals.A ?? 0} tone="red" />
            <StatCard label="Weekly Off (WO)" value={totals.WO ?? 0} tone="slate" />
            <StatCard label="Miss In / Miss Out" value={`${totals.MI ?? 0} / ${totals.MD ?? 0}`} tone="amber" />
            <StatCard label="Single Punch (SPF)" value={totals.SPF ?? 0} tone="orange" />
            <StatCard label="Total OT" value={hours(data.totals.otMinutes)} tone="teal" />
            <StatCard label="Paid Days" value={data.totals.paidDays} tone="green" />
          </div>

          <Notice tone="info">
            Rows are generated from daily attendance. To change a day, correct it in Daily Attendance Reconciliation — the muster
            roll recalculates automatically and keeps an audit trail.
          </Notice>

          <div className="legend">
            {(data.codes ?? []).map((c: any) => (
              <span key={c.code}><strong>{c.code}</strong> = {c.name}</span>
            ))}
          </div>

          <Card pad={false}>
            {loading ? <div className="card-body"><Spinner /> Loading…</div> : null}
            <div className="table-wrap" style={{ maxHeight: '72vh' }}>
              <table className="data-table muster-table">
                <thead>
                  <tr>
                    <th style={{ width: 36 }}>SN</th>
                    <th className="name-col" style={{ minWidth: 84 }}>Emp ID</th>
                    <th className="name-col" style={{ minWidth: 180 }}>Employee Name</th>
                    <th className="name-col">Department</th>
                    <th className="name-col">Shift</th>
                    {Array.from({ length: days }, (_, i) => <th key={i}>{i + 1}</th>)}
                    {TOTALS.map(([key, label]) => <th key={key}>{label}</th>)}
                    <th>OT Hrs</th>
                    <th>Paid Days</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.rows ?? []).map((r: any, idx: number) => (
                    <tr key={r.employeeId}>
                      <td>{idx + 1}</td>
                      <td className="name-col">{r.empCode}</td>
                      <td className="name-col">{r.name}</td>
                      <td className="name-col">{r.department}</td>
                      <td className="name-col">{r.shift}</td>
                      {Array.from({ length: days }, (_, i) => {
                        const date = `${data.from.slice(0, 8)}${String(i + 1).padStart(2, '0')}`;
                        const cell = r.days[date];
                        return (
                          <td key={i} title={cell ? `${cell.name}${cell.late ? ' · late' : ''}` : ''}>
                            {cell ? <span className="muster-cell" style={{ color: codes.get(cell.code)?.color }}>{cell.code}{cell.late ? '*' : ''}</span> : ''}
                          </td>
                        );
                      })}
                      {TOTALS.map(([key]) => <td key={key}>{r.totals.counts[key] ?? 0}</td>)}
                      <td>{hours(r.totals.otMinutes)}</td>
                      <td>{r.totals.paidDays}</td>
                    </tr>
                  ))}
                  {data.rows.length === 0 ? <tr><td colSpan={6 + days + TOTALS.length + 2} className="table-state">No employees match this selection</td></tr> : null}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5} className="name-col">TOTAL ({data.rows.length} employees)</td>
                    {Array.from({ length: days }, (_, i) => <td key={i} />)}
                    {TOTALS.map(([key]) => <td key={key}>{totals[key] ?? 0}</td>)}
                    <td>{hours(data.totals.otMinutes)}</td>
                    <td>{data.totals.paidDays}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </Card>

          <Card>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span>Prepared By: {data.signatories?.preparedBy ?? ''} ___________________</span>
              <span>Checked By: {data.signatories?.checkedBy ?? ''} ___________________</span>
              <span>Approved By: {data.signatories?.approvedBy ?? ''} ___________________</span>
            </div>
          </Card>
        </>
      ) : loading ? <div className="card card-pad"><Spinner /> Loading muster roll…</div> : null}
    </div>
  );
}
