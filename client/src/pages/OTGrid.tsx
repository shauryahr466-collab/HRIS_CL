import { useEffect, useMemo, useState } from 'react';
import { api, qs } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Field, Input, Modal, PageHeader, Select, useToast } from '../ui';
import { adToBs, bsMonthRange, bsToAd, currentBsYearMonth, MONTHS } from '../bs';
import DashboardStrip from '../components/DashboardStrip';

function bsLabel(adDate: string): string {
  const bs = adToBs(adDate);
  if (!bs) return adDate;
  const [y, m, d] = bs.split('-').map(Number);
  return `${y} ${MONTHS[m - 1]} ${d}`;
}

export default function OTGrid() {
  const toast = useToast();
  const { has } = useAuth();
  const initialBs = currentBsYearMonth();
  const [bsFrom, setBsFrom] = useState(`${initialBs.year}-${String(initialBs.month).padStart(2, '0')}-01`);
  const [bsTo, setBsTo] = useState(() => {
    const r = bsMonthRange(initialBs.year, initialBs.month);
    return `${initialBs.year}-${String(initialBs.month).padStart(2, '0')}-${String(r.days).padStart(2, '0')}`;
  });
  const [quickYear, setQuickYear] = useState(initialBs.year);
  const [quickMonth, setQuickMonth] = useState(initialBs.month);
  const [contractorId, setContractorId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [search, setSearch] = useState('');
  const [day, setDay] = useState<any>(null);
  const [showDayTotals, setShowDayTotals] = useState(true);
  const [showDays, setShowDays] = useState(false);

  useEffect(() => {
    const r = bsMonthRange(quickYear, quickMonth);
    setBsFrom(`${quickYear}-${String(quickMonth).padStart(2, '0')}-01`);
    setBsTo(`${quickYear}-${String(quickMonth).padStart(2, '0')}-${String(r.days).padStart(2, '0')}`);
  }, [quickYear, quickMonth]);

  const params: any = { calendar: 'bs', bsFrom, bsTo };
  if (contractorId) params.contractorId = contractorId;
  if (departmentId) params.departmentId = departmentId;
  if (search) params.search = search;

  const adFrom = bsToAd(bsFrom);
  const adTo = bsToAd(bsTo);

  const { data, loading } = useFetch<any>(`/attendance/month-grid${qs(params)}`);
  const meta = useFetch<any>('/employees/options');
  const stripPath = `/ot-reconciliation/strip?from=${adFrom}&to=${adTo}`;
  const { data: strip } = useFetch<any>(stripPath);

  const days = data?.dates ?? [];
  const rows = data?.rows ?? [];
  const dayTotals = useMemo(() => days.map((d: string) => {
    let mins = 0;
    for (const r of rows) mins += (r.days?.[d]?.otMinutes ?? 0);
    return { date: d, minutes: mins };
  }), [days, rows]);
  const grandMinutes = dayTotals.reduce((s: number, d: any) => s + d.minutes, 0);
  const grandHours = grandMinutes / 60;
  const grandDays = grandHours / 8;

  return (
    <div className="stack">
      <DashboardStrip items={strip ? [
        { label: 'OT hours', value: strip.otHours, to: '/ot-grid' },
        { label: 'Waiting', value: strip.waiting, to: '/ot-grid' },
      ] : []} />

      <PageHeader title="OT Month Grid" subtitle="Employees as rows, days as columns. OT minutes per day." />
      <div className="filters">
        <label className="field"><span className="field-label">BS from</span>
          <Input value={bsFrom} onChange={(e) => setBsFrom(e.target.value)} placeholder="2083-07-01" />
          <span className="field-hint">{adFrom}</span>
        </label>
        <label className="field"><span className="field-label">BS to</span>
          <Input value={bsTo} onChange={(e) => setBsTo(e.target.value)} placeholder="2083-07-30" />
          <span className="field-hint">{adTo}</span>
        </label>
        <label className="field"><span className="field-label">Quick year</span>
          <Select value={String(quickYear)} onChange={(e) => setQuickYear(Number(e.target.value))}>
            {[quickYear - 1, quickYear, quickYear + 1].map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        </label>
        <label className="field"><span className="field-label">Quick month</span>
          <Select value={String(quickMonth)} onChange={(e) => setQuickMonth(Number(e.target.value))}>
            {MONTHS.map((m, i) => <option key={i + 1} value={i + 1}>{m}</option>)}
          </Select>
        </label>
        <label className="field"><span className="field-label">Contractor</span>
          <Select value={contractorId} onChange={(e) => setContractorId(e.target.value)}>
            <option value="">All</option>
            {(meta.data?.contractors ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </label>
        <label className="field"><span className="field-label">Department</span>
          <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All</option>
            {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </label>
        <label className="field grow"><span className="field-label">Name</span>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" />
        </label>
      </div>
      <div className="filters">
        <Button size="sm" onClick={() => setShowDayTotals((v) => !v)}>{showDayTotals ? 'Hide day totals' : 'Show day totals'}</Button>
        <Button size="sm" onClick={() => setShowDays((v) => !v)}>{showDays ? 'Show hours' : 'Show OT days'}</Button>
      </div>
      <Card pad={false}>
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table compact">
            <thead>
              <tr>
                <th>Employee</th>
                {days.map((d: string) => (
                  <th key={d} style={{ minWidth: 40, textAlign: 'center', fontSize: 10 }}>
                    <div>{bsLabel(d).split(' ').slice(1).join(' ')}</div>
                    <div style={{ fontSize: 9, color: '#666' }}>{d.slice(8)}</div>
                  </th>
                ))}
                <th>Bio OT</th>
                <th>Final OT</th>
                <th>Total OT h</th>
                <th>OT days</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r: any) => {
                const finalMinutes = Object.values(r.days ?? {}).reduce((s: number, c: any) => s + (c?.otMinutes ?? 0), 0);
                const finalHours = finalMinutes / 60;
                const req = r.requiredHours || 8;
                const otDays = finalHours / req;
                return (
                  <tr key={r.employeeId}>
                    <td style={{ whiteSpace: 'nowrap' }}>{r.empCode} · {r.name}</td>
                    {days.map((d: string) => {
                      const cell = r.days?.[d];
                      const ot = cell?.otMinutes ?? 0;
                      const shown = showDays ? (ot / 60 / (r.requiredHours || 8)).toFixed(2) : (ot > 0 ? (ot / 60).toFixed(2) : '');
                      return (
                        <td key={d} style={{ textAlign: 'center', cursor: 'pointer', fontSize: 10 }}
                          onClick={() => setDay({ row: r, date: d, cell })}>
                          {shown}
                        </td>
                      );
                    })}
                    <td style={{ textAlign: 'center', fontSize: 10 }}>{(r.bioOtMinutes / 60).toFixed(2)}</td>
                    <td style={{ textAlign: 'center', fontSize: 10 }}>{finalHours.toFixed(2)}{r.approverName ? ` (${r.approverName}${r.approvedAt ? ', ' + r.approvedAt.slice(0, 16) : ''})` : ''}</td>
                    <td style={{ textAlign: 'center', fontSize: 10 }}>{finalHours.toFixed(2)}</td>
                    <td style={{ textAlign: 'center', fontSize: 10 }}>{otDays.toFixed(2)}</td>
                  </tr>
                );
              })}
              {showDayTotals && (
                <tr>
                  <td><strong>Day total</strong></td>
                  {dayTotals.map((d: any) => (
                    <td key={d.date} style={{ textAlign: 'center', fontSize: 10 }}>
                      <strong>{showDays ? (d.minutes / 60 / 8).toFixed(2) : (d.minutes / 60).toFixed(2)}</strong>
                    </td>
                  ))}
                  <td></td>
                  <td></td>
                  <td><strong>{grandHours.toFixed(2)}</strong></td>
                  <td><strong>{grandDays.toFixed(2)}</strong></td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      <div className="small muted">Total OT hours {grandHours.toFixed(2)} h ÷ 8 = {grandDays.toFixed(2)} OT days</div>
      </Card>

      <Modal open={!!day} title={day ? `${day.row.name} · ${day.date}` : ''} onClose={() => setDay(null)} footer={<Button onClick={() => setDay(null)}>Close</Button>}>
        {day ? (
          <div className="stack">
            <div className="small muted">Punches: {day.cell?.firstIn ?? '—'} to {day.cell?.lastOut ?? '—'}</div>
            <div className="small muted">Shift: {day.row.shift ?? '—'}</div>
            <div className="small muted">OT minutes: {day.cell?.otMinutes ?? 0} ({((day.cell?.otMinutes ?? 0) / 60).toFixed(2)} h)</div>
            <div className="small muted">Bio OT: {((day.cell?.bioOtMinutes ?? 0) / 60).toFixed(2)} h</div>
            <div className="small muted">Rule: {day.cell?.ruleSource ?? 'not recorded'}</div>
            {day.cell?.ruleWarning ? <div className="small">{day.cell.ruleWarning}</div> : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
