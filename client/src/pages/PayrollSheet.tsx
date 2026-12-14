import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useFetch } from '../hooks';
import { api, download, money, qs } from '../api';
import { Button, Card, Field, Input, Notice, PageHeader, Select, useToast } from '../ui';
import { bsMonthName, bsMonthRange, currentBsYearMonth } from '../bs';
import { useAuth } from '../auth';

export default function PayrollSheet() {
  const toast = useToast();
  const { has } = useAuth();
  const initialBs = currentBsYearMonth();
  const [contractorId, setContractorId] = useState('');
  const [bsYear, setBsYear] = useState(initialBs.year);
  const [bsMonth, setBsMonth] = useState(initialBs.month);
  const [departmentId, setDepartmentId] = useState('');
  const [search, setSearch] = useState('');
  const debounced = search;
  const meta = useFetch<any>('/employees/options');

  const path = useMemo(() => `/payroll-sheet${qs({ contractorId, bsYear, bsMonth, departmentId, search: debounced })}`, [contractorId, bsYear, bsMonth, departmentId, debounced]);
  const { data, loading, error, reload } = useFetch<any>(contractorId ? path : null);

  const adRange = bsMonthRange(bsYear, bsMonth);
  const monthName = bsMonthName(bsMonth - 1, 'en');

  async function exportExcel() {
    if (!contractorId) return;
    try {
      await download(`/payroll-sheet/excel${qs({ contractorId, bsYear, bsMonth, departmentId, search: debounced })}`, `payroll-sheet-${monthName}-${bsYear}.xlsx`);
      toast.success('Payroll exported to Excel');
    } catch (err: any) {
      toast.error(err?.message ?? 'Export failed');
    }
  }
  async function exportPdf() {
    if (!contractorId) return;
    try {
      await download(`/payroll-sheet/pdf${qs({ contractorId, bsYear, bsMonth, departmentId, search: debounced })}`, `payroll-sheet-${monthName}-${bsYear}.pdf`);
      toast.success('Payroll exported to PDF');
    } catch (err: any) {
      toast.error(err?.message ?? 'Export failed');
    }
  }

  return (
    <div className="stack">
      <PageHeader title="Payroll Sheet" subtitle="Day-by-day salary for a Nepali month." />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Card>
        <div className="filters" style={{ margin: 0 }}>
          <Field label="Contractor">
            <Select value={contractorId} onChange={(e) => setContractorId(e.target.value)}>
              <option value="">Select contractor</option>
              {(meta.data?.contractors ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
            </Select>
          </Field>
          <Field label="BS month">
            <div className="row" style={{ gap: 6 }}>
              <Input type="number" value={bsYear} onChange={(e) => setBsYear(Number(e.target.value) || bsYear)} style={{ width: 90 }} />
              <Select value={bsMonth} onChange={(e) => setBsMonth(Number(e.target.value))}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{bsMonthName(m - 1)}</option>)}
              </Select>
            </div>
          </Field>
          <Field label="AD month">
            <Input value={`${adRange.from} to ${adRange.to}`} readOnly />
          </Field>
          <Field label="Department">
            <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">All departments</option>
              {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          <Field label="Search">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or code" />
          </Field>
          <Button onClick={() => reload()} disabled={loading || !contractorId}>Load</Button>
          <Button size="sm" onClick={exportExcel} disabled={!data}>Excel</Button>
          <Button size="sm" onClick={exportPdf} disabled={!data}>PDF</Button>
        </div>
      </Card>

      {data && (
        <Card>
          <p>Days in month: {data.daysInMonth} · Workers: {data.totals.count}</p>
          <div className="table-wrap" style={{ maxHeight: '60vh' }}>
            <table className="data-table" border={1} cellPadding={4}>
              <thead>
                <tr>
                  <th>Code</th><th>Name</th><th>Monthly salary</th><th>One day pay</th><th>Paid days</th><th>Salary</th><th>OT hrs</th><th>OT amt</th><th>SSF emp</th><th>Other deduction</th><th>Net pay</th>
                </tr>
              </thead>
              <tbody>
                {(data.rows ?? []).map((r: any) => (
                  <tr key={r.employeeId}>
                    <td>{r.empCode}</td>
                    <td><Link to={`/employees/${r.employeeId}`}>{r.name}</Link></td>
                    <td>{money(r.monthlySalary)}</td>
                    <td>{money(r.dayPay)}</td>
                    <td>{r.paidDays}</td>
                    <td>{money(r.salary)}</td>
                    <td>{Number(r.otHours).toFixed(2)}</td>
                    <td>{money(r.otAmount)}</td>
                    <td>{money(r.ssfEmployee)}</td>
                    <td>{money(r.otherDeduction)}</td>
                    <td>{money(r.netPay)}</td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={2}><strong>Total</strong></td>
                  <td></td><td></td>
                  <td><strong>{data.totals.paidDays}</strong></td>
                  <td><strong>{money(data.totals.salary)}</strong></td>
                  <td><strong>{(data.rows.reduce((s:any,r:any)=>s+Number(r.otHours),0)).toFixed(2)}</strong></td>
                  <td><strong>{money(data.totals.otAmount)}</strong></td>
                  <td><strong>{money(data.totals.ssfEmployee)}</strong></td>
                  <td><strong>{money(data.totals.otherDeduction)}</strong></td>
                  <td><strong>{money(data.totals.netPay)}</strong></td>
                </tr>
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
