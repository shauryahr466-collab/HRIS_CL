import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, download, hours, qs, today } from '../api';
import { useFetch, useRealtime } from '../hooks';
import { useAuth } from '../auth';
import { useToast } from '../ui';
import { Button, Card, Input, Notice, PageHeader, Select, Spinner, StatCard } from '../ui';
import { BS_MONTHS, bsMonthLabel, bsMonthName, currentBsYearMonth } from '../bs';
import DashboardStrip from '../components/DashboardStrip';

const TOTALS: Array<[string, string]> = [
  ['P', 'P'],
  ['A', 'A'],
  ['H', 'H'],
  ['WO', 'WO'],
  ['PH', 'PH'],
  ['L', 'L'],
  ['FP', 'FP'],
];

export default function Muster() {
  const { has } = useAuth();
  const toast = useToast();
  const initialDate = today();
  const [calendar, setCalendar] = useState<'ad' | 'bs'>('ad');
  const [year, setYear] = useState(Number(initialDate.slice(0, 4)));
  const [month, setMonth] = useState(Number(initialDate.slice(5, 7)));
  const [bsPeriod, setBsPeriod] = useState(() => currentBsYearMonth());
  const [departmentId, setDepartmentId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [contractorId, setContractorId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [savingCell, setSavingCell] = useState<string | null>(null);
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
        contractorId,
        employeeId,
      })}`,
    [calendar, year, month, bsPeriod, departmentId, branchId, employeeId],
  );
  const { data, loading, error, reload, setData } = useFetch<any>(path);

  useRealtime((event) => {
    if (savingCell) return;
    if (['attendance.corrected', 'attendance.processed', 'attendance.approved', 'attendance.reopened', 'dashboard.refresh'].includes(event)) {
      reload();
    }
  });

  const days: number = data?.days ?? 30;
  const monthName = new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const periodLabel =
    calendar === 'bs'
      ? `${bsMonthName(bsPeriod.month - 1)} ${bsPeriod.year} (BS)${data?.from ? ` · ${data.from} to ${data.to} (AD)` : ''}`
      : `${monthName}${data?.from ? ` · ${bsMonthLabel(data.from)} (Bikram Sambat)` : ''}`;
  const codes = new Map<string, any>((data?.codes ?? []).map((c: any) => [c.code, c]));

  const rows = useMemo(() => {
    const list = (data?.rows ?? []).filter((r: any) => {
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return String(r.name ?? '').toLowerCase().includes(q) || String(r.empCode ?? '').toLowerCase().includes(q);
    });
    list.sort((a: any, b: any) => {
      let va: any = a[sortKey];
      let vb: any = b[sortKey];
      if (sortKey === 'paidDays') { va = a.totals?.paidDays; vb = b.totals?.paidDays; }
      if (sortKey === 'present') { va = a.totals?.present; vb = b.totals?.present; }
      if (va == null) va = '';
      if (vb == null) vb = '';
      if (typeof va === 'number' && typeof vb === 'number') return sortDir === 'asc' ? va - vb : vb - va;
      return sortDir === 'asc' ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
    });
    return list;
  }, [data, search, sortKey, sortDir]);

  const dayCounts = useMemo(() => {
    const t = { present: 0, half: 0, absent: 0, weeklyOff: 0, holiday: 0, corrected: 0, paidDays: data?.totals?.paidDays ?? 0 };
    for (const r of rows) {
      t.present += r.totals?.present ?? 0;
      t.half += r.totals?.halfDay ?? 0;
      t.absent += r.totals?.absent ?? 0;
      t.weeklyOff += r.totals?.weeklyOff ?? 0;
      t.holiday += r.totals?.holiday ?? 0;
      t.corrected += r.totals?.corrected ?? 0;
    }
    return t;
  }, [rows, data]);

  const totals = useMemo(() => {
    const t: Record<string, number> = {};
    for (const r of data?.rows ?? []) for (const [k, v] of Object.entries(r.totals.counts ?? {})) t[k] = (t[k] ?? 0) + Number(v);
    return t;
  }, [data]);

  async function saveCellCode(row: any, date: string, code: string) {
    const cell = row.days?.[date];
    const current = cell?.code ?? '';
    if (!code || code === current) return;
    const key = `${row.employeeId}:${date}`;
    const info = codes.get(code);
    const shown = code === 'P' && Number(cell?.ot ?? 0) > 0 ? 'P+OT' : code;
    const shownInfo = codes.get(shown) ?? info;
    setSavingCell(key);
    try {
      await api.post('/attendance/recon/correct', {
        employeeId: row.employeeId,
        workDate: date,
        statusCode: code,
        reason: `Muster cell correction: ${code} ${info?.name ?? ''}`.trim(),
      });
      setData((prev: any) => {
        if (!prev) return prev;
        return {
          ...prev,
          rows: (prev.rows ?? []).map((r: any) => {
            if (r.employeeId !== row.employeeId) return r;
            const old = r.days?.[date];
            const nextCell = old
              ? { ...old, code: shown, name: shownInfo?.name ?? old.name, color: shownInfo?.color ?? old.color }
              : {
                  code: shown,
                  firstIn: null,
                  lastOut: null,
                  name: shownInfo?.name ?? '',
                  color: shownInfo?.color ?? '',
                  paidFactor: 0,
                  isPresent: 0,
                  late: false,
                  early: false,
                  ot: 0,
                };
            return { ...r, days: { ...(r.days ?? {}), [date]: nextCell } };
          }),
        };
      });
      toast.success(`${row.name} · ${date}: ${shown} ${shownInfo?.name ?? ''}`.trim());
      await reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save the cell');
    } finally {
      setSavingCell(null);
    }
  }

  function exportCsv() {
    if (!data) return;
    const header = ['Emp ID', 'Name', 'Department', 'Shift', ...Array.from({ length: days }, (_, i) => String(i + 1)), 'Paid Days'];
    const lines = [header.join(',')];
    for (const r of rows) {
      const vals = [r.empCode, `"${r.name}"`, `"${r.department}"`, r.shift];
      for (let i = 1; i <= days; i++) {
        const date = `${data.from.slice(0, 8)}${String(i).padStart(2, '0')}`;
        const cell = r.days[date];
        vals.push(cell ? cell.code : '');
      }
      vals.push(r.totals.paidDays);
      lines.push(vals.join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'muster.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="stack">
      <DashboardStrip items={[{ label: 'Present', value: '-', to: '/muster' }, { label: 'Absent', value: '-', to: '/muster' }, { label: 'Half day', value: '-', to: '/muster' }, { label: 'No punch', value: '-', to: '/muster' }]} />
      <PageHeader
        title="Monthly Muster Roll"
        subtitle={`${periodLabel} · generated from processed daily attendance`}
        actions={
          <>
            {has('muster', 'export') ? (
              <>
                <Button onClick={() => download(`/muster/export${qs({ calendar, year: calendar === 'ad' ? year : '', month: calendar === 'ad' ? month : '', bsYear: calendar === 'bs' ? bsPeriod.year : '', bsMonth: calendar === 'bs' ? bsPeriod.month : '', departmentId, branchId, contractorId, employeeId, format: 'xlsx' })}`, 'muster.xlsx')}>Export Excel</Button>
                <Button onClick={exportCsv}>Export CSV</Button>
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
        <label className="field"><span className="field-label">Contractor</span>
          <Select value={contractorId} onChange={(e) => setContractorId(e.target.value)}>
            <option value="">All contractors</option>
            {(meta.data?.contractors ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </label>
        <label className="field"><span className="field-label">Branch</span>
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {(meta.data?.branches ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </label>
        <label className="field grow"><span className="field-label">Search</span>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or code" />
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
            <StatCard label="Employees" value={rows.length} tone="blue" />
            <StatCard label="Present" value={dayCounts.present} tone="green" />
            <StatCard label="Half Day" value={dayCounts.half} tone="amber" />
            <StatCard label="Absent" value={dayCounts.absent} tone="red" />
            <StatCard label="Weekly Off" value={dayCounts.weeklyOff} tone="slate" />
            <StatCard label="Holiday" value={dayCounts.holiday} tone="purple" />
            <StatCard label="Corrected" value={dayCounts.corrected} tone="orange" />
            <StatCard label="Paid Days" value={dayCounts.paidDays} tone="green" />
          </div>

          <Notice tone="info">
            Pick a code from any day cell to change it. The change saves immediately, updates the cell, and syncs to Monthly
            Reconciliation and the Attendance Calendar. The audit trail is kept.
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
                    <th className="name-col" style={{ minWidth: 84, cursor: 'pointer' }} onClick={() => { setSortKey('empCode'); setSortDir(sortKey === 'empCode' && sortDir === 'asc' ? 'desc' : 'asc'); }}>Emp ID</th>
                    <th className="name-col" style={{ minWidth: 180, cursor: 'pointer' }} onClick={() => { setSortKey('name'); setSortDir(sortKey === 'name' && sortDir === 'asc' ? 'desc' : 'asc'); }}>Employee Name</th>
                    <th className="name-col" style={{ cursor: 'pointer' }} onClick={() => { setSortKey('department'); setSortDir(sortKey === 'department' && sortDir === 'asc' ? 'desc' : 'asc'); }}>Department</th>
                    <th className="name-col" style={{ cursor: 'pointer' }} onClick={() => { setSortKey('shift'); setSortDir(sortKey === 'shift' && sortDir === 'asc' ? 'desc' : 'asc'); }}>Shift</th>
                    {Array.from({ length: days }, (_, i) => <th key={i}>{i + 1}</th>)}
                    {TOTALS.map(([key, label]) => <th key={key}>{label}</th>)}
                    <th style={{ cursor: 'pointer' }} onClick={() => { setSortKey('paidDays'); setSortDir(sortKey === 'paidDays' && sortDir === 'asc' ? 'desc' : 'asc'); }}>OT Hrs</th>
                    <th style={{ cursor: 'pointer' }} onClick={() => { setSortKey('paidDays'); setSortDir(sortKey === 'paidDays' && sortDir === 'asc' ? 'desc' : 'asc'); }}>Paid Days</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r: any, idx: number) => (
                    <tr key={r.employeeId}>
                      <td>{idx + 1}</td>
                      <td className="name-col">{r.empCode}</td>
                      <td className="name-col"><Link to={`/employees/${r.employeeId}`}>{r.name}</Link></td>
                      <td className="name-col">{r.department}</td>
                      <td className="name-col">{r.shift}</td>
                      {Array.from({ length: days }, (_, i) => {
                        const date = `${data.from.slice(0, 8)}${String(i + 1).padStart(2, '0')}`;
                        const cell = r.days[date];
                        const key = `${r.employeeId}:${date}`;
                        const saving = savingCell === key;
                        const current = cell?.code ?? '';
                        const color = codes.get(current)?.color ?? (current === 'P+OT' ? '#15803d' : undefined);
                        return (
                          <td key={i} title={cell ? `${cell.name}${cell.late ? ' · late' : ''}${cell.ot ? ' · OT ' + Math.round(cell.ot / 60 * 100) / 100 + 'h' : ''}` : ''}>
                            <select
                              className="muster-select"
                              aria-label={`${r.name} ${date}`}
                              value={current}
                              disabled={saving}
                              style={{ color, opacity: saving ? 0.5 : 1 }}
                              onChange={(e) => saveCellCode(r, date, e.target.value)}
                            >
                              <option value="">—</option>
                              {current && !codes.has(current) ? <option value={current}>{current}</option> : null}
                              {(data.codes ?? []).map((c: any) => (
                                <option key={c.code} value={c.code} title={`${c.code} = ${c.name}`}>{c.code}</option>
                              ))}
                            </select>
                            {cell?.late ? <span className="muster-late" title="Late arrival">*</span> : null}
                          </td>
                        );
                      })}
                      {TOTALS.map(([key]) => <td key={key}>{r.totals.counts[key] ?? 0}</td>)}
                      <td>{(r.totals.otMinutes / 60).toFixed(2)}</td>
                      <td>{r.totals.paidDays}</td>
                    </tr>
                  ))}
                  {rows.length === 0 ? <tr><td colSpan={6 + days + TOTALS.length + 2} className="table-state">No employees match this selection</td></tr> : null}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5} className="name-col">TOTAL ({data.rows.length} employees)</td>
                    {Array.from({ length: days }, (_, i) => <td key={i} />)}
                    {TOTALS.map(([key]) => <td key={key}>{totals[key] ?? 0}</td>)}
                    <td>{(data.totals.otMinutes / 60).toFixed(2)}</td>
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
