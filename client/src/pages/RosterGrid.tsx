import { useMemo, useState } from 'react';
import { api, qs } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Field, Input, Modal, PageHeader, Select, useToast } from '../ui';
import { adToBs, MONTHS } from '../bs';
import DashboardStrip from '../components/DashboardStrip';

function bsLabel(adDate: string): string {
  const bs = adToBs(adDate);
  if (!bs) return adDate;
  const [y, m, d] = bs.split('-').map(Number);
  return `${y} ${MONTHS[m - 1]} ${d}`;
}

export default function RosterGrid() {
  const toast = useToast();
  const { has } = useAuth();
  const canEdit = has('roster', 'create');
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const lastDay = new Date(year, month, 0).getDate();
  const to = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  const [contractorId, setContractorId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [search, setSearch] = useState('');

  const path = useMemo(() => `/roster${qs({ from, to, contractorId, departmentId })}`, [from, to, contractorId, departmentId]);
  const { data, loading, reload } = useFetch<any>(path);
  const meta = useFetch<any>('/employees/options');
  const { data: strip } = useFetch<any>(`/roster/strip?date=${from}`);

  const [cell, setCell] = useState<{ employeeId: number; date: string; current: any } | null>(null);
  const [shiftId, setShiftId] = useState('');
  const [isWeekOff, setIsWeekOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [woOpen, setWoOpen] = useState(false);
  const [woDays, setWoDays] = useState<number[]>([6]);
  const [woDept, setWoDept] = useState('');
  const [empWo, setEmpWo] = useState<{ id: number; name: string; days: number[] } | null>(null);

  const days = Array.from({ length: lastDay }, (_, i) => `${year}-${String(month).padStart(2, '0')}-${String(i + 1).padStart(2, '0')}`);

  const rows = useMemo(() => {
    const map = new Map<number, any>();
    for (const r of data?.rows ?? []) {
      if (!map.has(r.employee_id ?? r.emp_id)) {
        map.set(r.employee_id ?? r.emp_id, { employeeId: r.employee_id ?? r.emp_id, empCode: r.emp_code, name: r.employee_name, department: r.department, days: {} });
      }
      const row = map.get(r.employee_id ?? r.emp_id);
      if (row) row.days[r.date] = r;
    }
    // merge weekly off days from employee records
    for (const e of meta.data?.supervisors ?? []) {
      const row = map.get(e.id);
      if (row) row.weeklyOffDays = e.weekly_off_days;
    }
    // include employees with no roster entries
    for (const e of meta.data?.supervisors ?? []) {
      if (contractorId && String(e.contractor_id) !== contractorId) continue;
      if (departmentId && String(e.department_id) !== departmentId) continue;
      if (search && !(`${e.emp_code} ${e.name}`.toLowerCase().includes(search.toLowerCase()))) continue;
      if (!map.has(e.id)) map.set(e.id, { employeeId: e.id, empCode: e.emp_code, name: e.name, department: e.department, weeklyOffDays: e.weekly_off_days, days: {} });
    }
    return [...map.values()].filter((r) => {
      if (search && !(`${r.empCode} ${r.name}`.toLowerCase().includes(search.toLowerCase()))) return false;
      return true;
    });
  }, [data, meta.data, contractorId, departmentId, search]);

  async function saveCell() {
    if (!cell) return;
    setBusy(true);
    try {
      const res: any = await api.post('/roster', { employeeId: cell.employeeId, date: cell.date, shiftId: shiftId ? Number(shiftId) : null, isWeekOff, confirm: true });
      if (res?.warning) toast.warn(res.warning); else toast.success('Roster saved');
      setCell(null);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save'); }
    finally { setBusy(false); }
  }

  return (
    <div className="stack">
      
    <DashboardStrip items={strip ? [
        { label: 'With shift', value: strip.withShift, to: '/roster-grid' },
        { label: 'Week off', value: strip.weekOff, to: '/roster-grid' },
        { label: 'No roster', value: strip.noRoster, to: '/roster-grid' },
      ] : []} />

      <PageHeader title="Roster Month Grid" subtitle="Employees as rows, days as columns. Nepali date first, English date beside."
        actions={canEdit ? <Button variant="secondary" onClick={() => setWoOpen(true)}>Set weekly off</Button> : null} />
      <div className="filters">
        <label className="field"><span className="field-label">Year</span>
          <Select value={String(year)} onChange={(e) => setYear(Number(e.target.value))}>
            {[year - 1, year, year + 1].map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        </label>
        <label className="field"><span className="field-label">Month</span>
          <Select value={String(month)} onChange={(e) => setMonth(Number(e.target.value))}>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{m}</option>)}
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
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or code" />
        </label>
      </div>
      <Card pad={false}>
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table compact">
            <thead>
              <tr>
                <th>Employee</th>
                <th style={{ width: 60 }}>WO</th>
                {days.map((d) => (
                  <th key={d} style={{ minWidth: 44, textAlign: 'center', fontSize: 10 }}>
                    <div>{bsLabel(d).split(' ').slice(1).join(' ')}</div>
                    <div style={{ fontSize: 9, color: '#666' }}>{d.slice(8)}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.employeeId}>
                  <td style={{ whiteSpace: 'nowrap' }}>{r.empCode} · {r.name}</td>
                  <td style={{ textAlign: 'center' }}>
                    {canEdit ? <Button size="sm" variant="ghost" onClick={() => {
                      let d: number[] = [];
                      try { d = JSON.parse(r.weeklyOffDays || '[]'); } catch {}
                      setEmpWo({ id: r.employeeId, name: r.name, days: Array.isArray(d) ? d : [] });
                    }}>Edit</Button> : null}
                  </td>
                  {days.map((d) => {
                    const entry = r.days[d];
                    let label = '—';
                    if (entry) label = entry.is_week_off ? 'WO' : (entry.shift_code ?? 'P');
                    else {
                      try {
                        const days = JSON.parse(r.weeklyOffDays || '[]');
                        if (Array.isArray(days) && days.includes(new Date(d + 'T00:00:00').getDay())) label = 'WO';
                      } catch {}
                    }
                    return (
                      <td key={d} style={{ textAlign: 'center', cursor: canEdit ? 'pointer' : 'default', fontSize: 11 }}
                        onClick={() => {
                          if (!canEdit) return;
                          setCell({ employeeId: r.employeeId, date: d, current: entry });
                          setShiftId(entry?.shift_id ? String(entry.shift_id) : '');
                          setIsWeekOff(!!entry?.is_week_off);
                        }}>
                        {label}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal open={!!cell} title={cell ? `Roster · ${cell.date}` : ''} onClose={() => setCell(null)} footer={<><Button onClick={() => setCell(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={saveCell}>Save</Button></>}>
        <div className="stack">
          <Field label="Shift">
            <Select value={shiftId} onChange={(e) => setShiftId(e.target.value)}>
              <option value="">No shift (use employee default)</option>
              {(meta.data?.shifts ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
            </Select>
          </Field>
          <label className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={isWeekOff} onChange={(e) => setIsWeekOff(e.target.checked)} />
            <span>Mark as weekly off</span>
          </label>
        </div>
      </Modal>

      <Modal open={woOpen} title="Set weekly off days" onClose={() => setWoOpen(false)} footer={<><Button onClick={() => setWoOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={async () => {
        setBusy(true);
        try {
          await api.post('/employees/weekly-off/bulk', { departmentId: woDept ? Number(woDept) : undefined, days: woDays });
          toast.success('Weekly off days saved');
          setWoOpen(false);
        } catch (err: any) { toast.error(err?.message ?? 'Could not save'); }
        finally { setBusy(false); }
      }}>Save</Button></>}>
        <div className="stack">
          <Field label="Department (blank = all active)">
            <Select value={woDept} onChange={(e) => setWoDept(e.target.value)}>
              <option value="">All active employees</option>
              {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((name, i) => (
              <label key={i} className="row" style={{ gap: 4 }}>
                <input type="checkbox" checked={woDays.includes(i)} onChange={(e) => {
                  setWoDays((prev) => e.target.checked ? [...prev, i] : prev.filter((x) => x !== i));
                }} />
                <span>{name}</span>
              </label>
            ))}
          </div>
        </div>
      </Modal>

      <Modal open={!!empWo} title={empWo ? `Weekly off · ${empWo.name}` : ''} onClose={() => setEmpWo(null)} footer={<><Button onClick={() => setEmpWo(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={async () => {
        if (!empWo) return;
        setBusy(true);
        try {
          await api.post(`/employees/${empWo.id}/weekly-off`, { days: empWo.days });
          toast.success('Weekly off saved');
          setEmpWo(null);
          reload();
        } catch (err: any) { toast.error(err?.message ?? 'Could not save'); }
        finally { setBusy(false); }
      }}>Save</Button></>}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((name, i) => (
            <label key={i} className="row" style={{ gap: 4 }}>
              <input type="checkbox" checked={empWo?.days.includes(i) ?? false} onChange={(e) => {
                setEmpWo((prev) => prev ? { ...prev, days: e.target.checked ? [...prev.days, i] : prev.days.filter((x) => x !== i) } : prev);
              }} />
              <span>{name}</span>
            </label>
          ))}
        </div>
      </Modal>
    </div>
  );
}
