import { useEffect, useMemo, useRef, useState } from 'react';
import { download, qs, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, DateField, Field, Input, Notice, PageHeader, Select, Spinner } from '../ui';
import { BS_MONTHS, bsMonthName, currentBsYearMonth } from '../bs';

function MultiSelect({ label, options, value, onChange }: { label: string; options: { id: number; label: string }[]; value: number[]; onChange: (v: number[]) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);
  const toggle = (id: number) => {
    onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  };
  return (
    <div className="multi-select" ref={ref} style={{ position: 'relative', minWidth: 160 }}>
      <button type="button" className="input" onClick={() => setOpen((o) => !o)} style={{ textAlign: 'left', width: '100%' }}>
        {value.length === 0 ? `All ${label}` : `${value.length} selected`}
      </button>
      {open ? (
        <div
          className="multi-select-panel"
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            zIndex: 20,
            background: '#fff',
            border: '1px solid #cbd5e1',
            borderRadius: 6,
            maxHeight: 220,
            overflowY: 'auto',
            minWidth: 200,
            boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
            padding: 6,
          }}
        >
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px', cursor: 'pointer', fontWeight: 600 }}>
            <input type="checkbox" checked={value.length === 0} onChange={() => onChange([])} />
            <span>All</span>
          </label>
          {options.map((o) => (
            <label key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px', cursor: 'pointer' }}>
              <input type="checkbox" checked={value.includes(o.id)} onChange={() => toggle(o.id)} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function Reports() {
  const { has } = useAuth();
  const catalog = useFetch<any>('/reports/catalog');
  const meta = useFetch<any>('/employees/options');
  const [selected, setSelected] = useState('daily_detail');
  const [date, setDate] = useState(today());
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const initialDate = today();
  const [year, setYear] = useState(Number(initialDate.slice(0, 4)));
  const [month, setMonth] = useState(Number(initialDate.slice(5, 7)));
  const [calendar, setCalendar] = useState<'ad' | 'bs'>('bs');
  const [bsPeriod, setBsPeriod] = useState(() => currentBsYearMonth());
  const [departmentIds, setDepartmentIds] = useState<number[]>([]);
  const [branchIds, setBranchIds] = useState<number[]>([]);
  const [employeeIds, setEmployeeIds] = useState<number[]>([]);

  const def = (catalog.data?.reports ?? []).find((r: any) => r.id === selected);
  const needsMonth = !!def?.needsMonth;
  const bsMode = needsMonth && calendar === 'bs';

  const query = useMemo(
    () => ({
      date: needsMonth ? '' : date,
      from: needsMonth ? '' : from,
      to: needsMonth ? '' : to,
      year: needsMonth && !bsMode ? year : '',
      month: needsMonth && !bsMode ? month : '',
      bsYear: bsMode ? bsPeriod.year : '',
      bsMonth: bsMode ? bsPeriod.month : '',
      departmentId: departmentIds,
      branchId: branchIds,
      employeeId: employeeIds,
    }),
    [needsMonth, bsMode, date, from, to, year, month, bsPeriod, departmentIds, branchIds, employeeIds],
  );
  const path = `/reports/${selected}${qs(query)}`;
  const { data, loading, error } = useFetch<any>(path, [path]);

  useEffect(() => {
    if (def?.needsMonth) {
      const first = `${year}-${String(month).padStart(2, '0')}-01`;
      setFrom(first);
    }
  }, [def?.needsMonth, year, month]);

  const groups = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const r of catalog.data?.reports ?? []) {
      const list = map.get(r.group) ?? [];
      list.push(r);
      map.set(r.group, list);
    }
    return [...map.entries()];
  }, [catalog.data]);

  return (
    <div className="stack">
      <PageHeader
        title="Attendance Reports"
        subtitle="All operational reports with the same filters, totals and Excel/PDF export."
        actions={has('reports', 'export') ? (
          <>
            <Button onClick={() => download(`/reports/${selected}/export${qs({ ...query, format: 'xlsx' })}`, `${selected}-${bsPeriod.year}-${bsMonthName(bsPeriod.month - 1, 'ne')}.xlsx`)}>Excel</Button>
            <Button onClick={() => download(`/reports/${selected}/export${qs({ ...query, format: 'pdf' })}`, `${selected}-${bsPeriod.year}-${bsMonthName(bsPeriod.month - 1, 'ne')}.pdf`)}>PDF</Button>
          </>
        ) : null}
      />

      <div className="grid reports-layout">
        <Card pad={false}>
          <div className="card-header"><h2>Report catalogue</h2></div>
          <div style={{ maxHeight: '70vh', overflowY: 'auto', padding: 8 }}>
            {groups.map(([group, reports]) => (
              <div key={group} style={{ marginBottom: 10 }}>
                <div className="nav-group-label" style={{ color: '#64748b', padding: '6px 8px' }}>{group}</div>
                {reports.map((r: any) => (
                  <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '2px 0' }}>
                    <button
                      className={`nav-link ${selected === r.id ? 'active' : ''}`}
                      style={{ color: selected === r.id ? '#0f2740' : '#334155', background: selected === r.id ? '#e8f2fb' : 'transparent', borderLeftColor: selected === r.id ? '#1d6fb8' : 'transparent', flex: 1, textAlign: 'left', cursor: 'pointer' }}
                      onClick={() => setSelected(r.id)}
                    >
                      {r.name}
                    </button>
                    {has('reports', 'export') ? (
                      <>
                        <Button size="sm" onClick={() => download(`/reports/${r.id}/export${qs({ ...query, format: 'xlsx' })}`, `${r.id}-${bsPeriod.year}-${bsMonthName(bsPeriod.month - 1, 'ne')}.xlsx`)}>Excel</Button>
                        <Button size="sm" onClick={() => download(`/reports/${r.id}/export${qs({ ...query, format: 'pdf' })}`, `${r.id}-${bsPeriod.year}-${bsMonthName(bsPeriod.month - 1, 'ne')}.pdf`)}>PDF</Button>
                      </>
                    ) : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </Card>

        <div className="stack">
          <Card>
            <div className="row-between" style={{ marginBottom: 10 }}>
              <div>
                <h2>{def?.name ?? 'Report'}</h2>
                <p className="small muted">{def?.description}</p>
              </div>
            </div>
            <div className="filters" style={{ margin: 0 }}>
              {needsMonth ? (
                <>
                  <Field label="Calendar">
                    <Select value={calendar} onChange={(e) => setCalendar(e.target.value as 'ad' | 'bs')}>
                      <option value="ad">AD (Gregorian)</option>
                      <option value="bs">BS (Bikram Sambat)</option>
                    </Select>
                  </Field>
                  {calendar === 'bs' ? (
                    <>
                      <Field label="BS year">
                        <Input type="number" value={bsPeriod.year} onChange={(e) => setBsPeriod({ ...bsPeriod, year: Number(e.target.value) })} />
                      </Field>
                      <Field label="BS month">
                        <Select value={bsPeriod.month} onChange={(e) => setBsPeriod({ ...bsPeriod, month: Number(e.target.value) })}>
                          {BS_MONTHS.map((name, i) => (
                            <option key={name} value={i + 1}>{bsMonthName(i)} · {bsMonthName(i, 'ne')}</option>
                          ))}
                        </Select>
                      </Field>
                    </>
                  ) : (
                    <>
                      <Field label="Year"><Input type="number" value={year} onChange={(e) => setYear(Number(e.target.value))} /></Field>
                      <Field label="Month">
                        <Select value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{new Date(2024, m - 1, 1).toLocaleString('en-US', { month: 'long' })}</option>)}
                        </Select>
                      </Field>
                    </>
                  )}
                </>
              ) : (
                <>
                  <DateField label="Date" compact value={date} onChange={setDate} />
                  <DateField label="From" compact value={from} onChange={setFrom} />
                  <DateField label="To" compact value={to} onChange={setTo} />
                </>
              )}
              <Field label="Department">
                <MultiSelect
                  label="departments"
                  options={(meta.data?.departments ?? []).map((d: any) => ({ id: d.id, label: d.name }))}
                  value={departmentIds}
                  onChange={setDepartmentIds}
                />
              </Field>
              <Field label="Branch">
                <MultiSelect
                  label="branches"
                  options={(meta.data?.branches ?? []).map((b: any) => ({ id: b.id, label: b.name }))}
                  value={branchIds}
                  onChange={setBranchIds}
                />
              </Field>
              <Field label="Employee">
                <MultiSelect
                  label="employees"
                  options={(meta.data?.supervisors ?? []).map((e: any) => ({ id: e.id, label: `${e.emp_code} · ${e.name}` }))}
                  value={employeeIds}
                  onChange={setEmployeeIds}
                />
              </Field>
            </div>
          </Card>

          {error ? <Notice tone="danger">{error}</Notice> : null}

          {data ? (
            <>
              <div className="row" style={{ gap: 8 }}>
                <span className="chip">Rows: {data.rows.length}</span>
                {data.totals ? Object.entries(data.totals).filter(([, v]) => v !== '' && v !== null).slice(0, 8).map(([k, v]) => (
                  <span className="chip" key={k}>{k}: <strong>{String(v)}</strong></span>
                )) : null}
              </div>
              <Card pad={false}>
                <div className="table-wrap" style={{ maxHeight: '65vh' }}>
                  <table className="data-table reports-table">
                    <thead><tr>{data.columns.map((c: any) => <th key={c.key} style={{ textAlign: c.align ?? 'left' }}>{c.header}</th>)}</tr></thead>
                    <tbody>
                      {loading ? <tr><td colSpan={data.columns.length} className="table-state"><Spinner /> Loading…</td></tr> : null}
                      {data.rows.map((r: any, i: number) => (
                        <tr key={i}>{data.columns.map((c: any) => <td key={c.key} style={{ textAlign: c.align ?? 'left' }}>{r[c.key] === '' || r[c.key] === null || r[c.key] === undefined ? '—' : String(r[c.key])}</td>)}</tr>
                      ))}
                      {!loading && data.rows.length === 0 ? <tr><td colSpan={data.columns.length} className="table-state">No data for the selected filters</td></tr> : null}
                    </tbody>
                  </table>
                </div>
                {data.columns.some((c: any) => c.key === 'bioOt') && data.columns.some((c: any) => c.key === 'ot') ? (
                  <p className="scroll-note" style={{ padding: '8px 12px 10px' }}>
                    Bio OT is the biometric figure; Final OT uses the approved overtime reconciliation where one exists and the biometric figure otherwise.
                  </p>
                ) : null}
              </Card>
            </>
          ) : loading ? <Card><Spinner /> Generating report…</Card> : null}
        </div>
      </div>
    </div>
  );
}
