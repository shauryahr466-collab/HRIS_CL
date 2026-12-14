import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, download, hours, qs, today } from '../api';
import { useDebounced, useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, DateField, Field, Input, Modal, Notice, PageHeader, Select, TextArea, useToast } from '../ui';
import { adToBs, bsDateShort, bsMonthName, bsMonthRange, currentBsYearMonth, dualDateTime } from '../bs';
import DashboardStrip from '../components/DashboardStrip';

function daysBetween(from: string, to: string) {
  if (!from || !to) return 0;
  const a = new Date(`${from}T00:00:00`).getTime();
  const b = new Date(`${to}T00:00:00`).getTime();
  return b < a ? 0 : Math.round((b - a) / 86400000) + 1;
}

function ruleLine(cell: any) {
  const rs = cell?.ruleSnapshot;
  if (!rs) return 'No rule snapshot for this day (manual row or old row).';
  return `${rs.source}${rs.ruleId ? ` (#${rs.ruleId})` : ''}. Present ${rs.presentMinHours} h · Half day ${rs.halfDayMinHours} h · Grace ${rs.graceMinutes} min · OT from ${rs.otMinMinutes} min${rs.otRounding ? `, rounded to ${rs.otRounding} min` : ', no rounding'}. Shift ${rs.shiftCode}.`;
}

export default function MonthlyReconciliation() {
  const toast = useToast();
  const { has, user } = useAuth();
  const initial = today();
  const initialBs = currentBsYearMonth();
  const [calendarMode, setCalendarMode] = useState<'ad' | 'bs'>('ad');
  const [year, setYear] = useState(Number(initial.slice(0, 4)));
  const [month, setMonth] = useState(Number(initial.slice(5, 7)));
  const [bsYear, setBsYear] = useState(initialBs.year);
  const [bsMonth, setBsMonth] = useState(initialBs.month);
  const [contractorId, setContractorId] = useState('');
  const [workLocation, setWorkLocation] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const meta = useFetch<any>('/employees/options');
  const stripPath = `/attendance/monthly-strip?calendar=${calendarMode}&year=${year}&month=${month}&bsYear=${bsYear}&bsMonth=${bsMonth}`;
  const { data: strip } = useFetch<any>(stripPath);

  // Keep the AD and BS month pickers in sync.
  useEffect(() => {
    if (calendarMode === 'bs') {
      const r = bsMonthRange(bsYear, bsMonth);
      if (r.from) {
        setYear(Number(r.from.slice(0, 4)));
        setMonth(Number(r.from.slice(5, 7)));
      }
    } else {
      const bs = adToBs(`${year}-${String(month).padStart(2, '0')}-01`);
      const [by, bm] = bs.split('-').map(Number);
      if (by) {
        setBsYear(by);
        setBsMonth(bm);
      }
    }
  }, [calendarMode, bsYear, bsMonth, year, month]);

  const path = useMemo(
    () => calendarMode === 'bs'
      ? `/attendance/month-grid${qs({ calendar: 'bs', bsYear, bsMonth, contractorId, workLocation, departmentId, search: debounced })}`
      : `/attendance/month-grid${qs({ year, month, contractorId, workLocation, departmentId, search: debounced })}`,
    [calendarMode, year, month, bsYear, bsMonth, contractorId, workLocation, departmentId, debounced],
  );
  const { data, loading, error, reload } = useFetch<any>(path);

  const [day, setDay] = useState<any>(null);
  const [form, setForm] = useState({ statusCode: 'P', firstIn: '', lastOut: '', remarks: '' });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const punches = useFetch<any>(day ? `/attendance/day-punches/${day.row.employeeId}/${day.date}` : null, [day?.row?.employeeId, day?.date]);

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkStep, setBulkStep] = useState<'form' | 'confirm'>('form');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [bulkForm, setBulkForm] = useState({ from: '', to: '', statusCode: 'FP', firstIn: '', lastOut: '', reason: '' });

  const [lockOpen, setLockOpen] = useState(false);
  const [lockMode, setLockMode] = useState<'lock' | 'unlock'>('lock');
  const [lockReason, setLockReason] = useState('');

  const canEdit = has('reconciliation', 'edit');
  const canManageLock = !!user && (user.isSuperAdmin || user.roleName === 'HR Administrator');
  const locked = data?.lock?.status === 'locked';
  const days: number = data?.days ?? 30;
  const codes: any[] = meta.data?.attendanceCodes ?? [];

  function openDay(row: any, date: string, cell: any) {
    setDay({ row, date, cell });
    setForm({
      statusCode: cell?.code ?? cell?.storedCode ?? 'P',
      firstIn: cell?.firstIn ? String(cell.firstIn).slice(11, 16) : '',
      lastOut: cell?.lastOut ? String(cell.lastOut).slice(11, 16) : '',
      remarks: '',
    });
    setReason('');
  }

  async function saveDay() {
    if (!day) return;
    if (!reason.trim()) {
      toast.error('A reason is mandatory for every correction');
      return;
    }
    setBusy(true);
    try {
      await api.post('/attendance/recon/correct', {
        employeeId: day.row.employeeId,
        workDate: day.date,
        statusCode: form.statusCode,
        firstIn: form.firstIn || null,
        lastOut: form.lastOut || null,
        remarks: form.remarks,
        reason,
      });
      toast.success('Day corrected and sent back for approval');
      setDay(null);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Correction failed');
    } finally {
      setBusy(false);
    }
  }

  function openBulk() {
    setBulkForm({
      from: data?.from ?? '',
      to: data?.to ?? '',
      statusCode: 'FP',
      firstIn: '',
      lastOut: '',
      reason: '',
    });
    setPicked(new Set());
    setBulkStep('form');
    setBulkOpen(true);
  }

  const bulkCount = picked.size * daysBetween(bulkForm.from, bulkForm.to);

  async function runBulk() {
    if (!bulkForm.reason.trim()) {
      toast.error('One reason is mandatory for the bulk action');
      return;
    }
    if (!picked.size || !bulkCount) {
      toast.error('Select employees and a valid date range');
      return;
    }
    setBusy(true);
    try {
      const res = await api.post('/attendance/bulk-force', {
        employeeIds: [...picked],
        from: bulkForm.from,
        to: bulkForm.to,
        statusCode: bulkForm.statusCode,
        firstIn: bulkForm.firstIn || null,
        lastOut: bulkForm.lastOut || null,
        reason: bulkForm.reason,
      });
      toast.success(`${res.changed} row(s) changed. ${res.skippedLocked ? `${res.skippedLocked} locked day(s) skipped.` : ''}`);
      setBulkOpen(false);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Bulk force attendance failed');
    } finally {
      setBusy(false);
    }
  }

  async function applyLock() {
    setBusy(true);
    try {
      if (lockMode === 'unlock') {
        if (!lockReason.trim()) {
          toast.error('A reason is mandatory when unlocking a month');
          setBusy(false);
          return;
        }
        await api.post('/attendance/month-unlock', { year, month, reason: lockReason });
        toast.success('Month unlocked');
      } else {
        await api.post('/attendance/month-lock', { year, month });
        toast.success('Month locked');
      }
      setLockOpen(false);
      setLockReason('');
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not change the month lock');
    } finally {
      setBusy(false);
    }
  }

  function togglePick(id: number) {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  }

  const allPicked = !!data?.rows?.length && picked.size === data.rows.length;

  return (
    <div className="stack">
      
          <DashboardStrip items={strip ? [
        { label: 'Corrections', value: strip.corrections, to: '/reconciliation/monthly' },
        { label: 'No punch', value: strip.noPunch, to: '/reconciliation/monthly' },
        { label: 'Month', value: strip.lockState, to: '/reconciliation/monthly' },
      ] : []} />

      <PageHeader
        title="Monthly Reconciliation"
        subtitle="One row per employee and one column per day. Click a day to correct it; the reason and audit trail are mandatory."
        actions={
          <>
            {has('reconciliation', 'export') ? (
              <Button onClick={() => download(`/attendance/month-grid/export${qs(calendarMode === 'bs' ? { calendar: 'bs', bsYear, bsMonth, contractorId, workLocation, departmentId, search: debounced } : { year, month, contractorId, workLocation, departmentId, search: debounced })}`, calendarMode === 'bs' ? `monthly-attendance-${bsYear}-${bsMonthName(bsMonth - 1, 'ne')}.xlsx` : `monthly-attendance-${year}-${String(month).padStart(2, '0')}.xlsx`)}>
                Export Excel
              </Button>
            ) : null}
            {canEdit ? <Button onClick={openBulk}>Bulk Force Attendance</Button> : null}
            {canManageLock ? (
              locked ? (
                <Button variant="danger" onClick={() => { setLockMode('unlock'); setLockReason(''); setLockOpen(true); }}>Unlock month</Button>
              ) : (
                <Button onClick={() => { setLockMode('lock'); setLockOpen(true); }}>Lock month</Button>
              )
            ) : null}
          </>
        }
      />

      <div className="filters">
        <label className="field"><span className="field-label">Calendar</span>
          <Select value={calendarMode} onChange={(e) => setCalendarMode(e.target.value as 'ad' | 'bs')}>
            <option value="ad">English (AD)</option>
            <option value="bs">Nepali (BS)</option>
          </Select>
        </label>
        {calendarMode === 'bs' ? (
          <>
            <label className="field" style={{ minWidth: 90 }}><span className="field-label">BS year</span>
              <Input type="number" value={bsYear} onChange={(e) => setBsYear(Number(e.target.value) || bsYear)} />
            </label>
            <label className="field"><span className="field-label">BS month</span>
              <Select value={bsMonth} onChange={(e) => setBsMonth(Number(e.target.value))}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>{bsMonthName(m - 1)}</option>
                ))}
              </Select>
            </label>
          </>
        ) : (
          <>
            <label className="field" style={{ minWidth: 90 }}><span className="field-label">Year</span>
              <Input type="number" value={year} onChange={(e) => setYear(Number(e.target.value) || year)} />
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
        <label className="field"><span className="field-label">Contractor</span>
          <Select value={contractorId} onChange={(e) => setContractorId(e.target.value)}>
            <option value="">All contractors</option>
            {(meta.data?.contractors ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </label>
        <label className="field"><span className="field-label">Work location</span>
          <Select value={workLocation} onChange={(e) => setWorkLocation(e.target.value)}>
            <option value="">All locations</option>
            {(meta.data?.workLocations ?? []).map((w: string) => <option key={w} value={w}>{w}</option>)}
          </Select>
        </label>
        <label className="field"><span className="field-label">Department</span>
          <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All departments</option>
            {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </label>
        <label className="field grow"><span className="field-label">Name or employee code</span>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search employee" />
        </label>
      </div>

      {error ? <Notice tone="danger">{error}</Notice> : null}

      {locked ? (
        <Notice tone="warn">
          <strong>{new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' })} is locked.</strong>{' '}
          Locked by {data.lock.locked_by_name ?? '—'} on {data.lock.locked_at ? dualDateTime(data.lock.locked_at) : '—'}.
          No one can change a day until an HR Administrator unlocks it with a reason.
        </Notice>
      ) : null}

      {!canManageLock ? (
        <p className="small muted">Only HR Administrator can lock or unlock a month.</p>
      ) : null}

      <div className="legend">
        {(data?.codes ?? []).map((c: any) => <span key={c.code}><strong>{c.code}</strong> = {c.name}</span>)}
        <span><strong>*</strong> = late arrival</span>
      </div>

      <Card pad={false}>
        {loading ? <div className="card-body small muted">Loading monthly grid…</div> : null}
        <div className="table-wrap" style={{ maxHeight: '72vh' }}>
          <table className="data-table muster-table">
            <thead>
              <tr>
                <th style={{ width: 34 }}>SN</th>
                <th className="name-col" style={{ minWidth: 86 }}>Emp Code</th>
                <th className="name-col" style={{ minWidth: 180 }}>Employee Name</th>
                <th className="name-col">Contractor</th>
                <th className="name-col">Location</th>
                <th className="name-col">Department</th>
                {Array.from({ length: days }, (_, i) => {
                  const date = (data?.dates ?? [])[i] ?? `${data?.from?.slice(0, 8)}${String(i + 1).padStart(2, '0')}`;
                  return (
                    <th key={i} style={{ minWidth: 34 }}>
                      <div>{i + 1}</div>
                      <div className="small muted">{bsDateShort(date)}</div>
                    </th>
                  );
                })}
                <th>OT</th>
                <th>Paid</th>
              </tr>
            </thead>
            <tbody>
              {(data?.rows ?? []).map((r: any, idx: number) => (
                <tr key={r.employeeId}>
                  <td>{idx + 1}</td>
                  <td className="name-col">{r.empCode}</td>
                  <td className="name-col"><Link to={`/employees/${r.employeeId}`}>{r.name}</Link></td>
                  <td className="name-col">{r.contractorName || 'Own staff'}</td>
                  <td className="name-col">{r.workLocation || '—'}</td>
                  <td className="name-col">{r.department || '—'}</td>
                  {Array.from({ length: days }, (_, i) => {
                    const date = (data?.dates ?? [])[i] ?? `${data.from.slice(0, 8)}${String(i + 1).padStart(2, '0')}`;
                    const cell = r.days[date];
                    return (
                      <td key={i} title={cell ? `${cell.code} · ${cell.name}${cell.late ? ' · late' : ''}${cell.isManual ? ' · manual' : ''}` : 'No attendance row'}>
                        <button
                          type="button"
                          className="muster-cell"
                          style={{ color: cell?.color, background: 'none', border: 0, cursor: canEdit && !locked ? 'pointer' : 'default', padding: 0 }}
                          onClick={() => canEdit && !locked && openDay(r, date, cell)}
                        >
                          {cell ? `${cell.code}${cell.late ? '*' : ''}` : '·'}
                        </button>
                      </td>
                    );
                  })}
                  <td>{(Object.values(r.days).reduce((a: number, c: any) => a + (c.otMinutes ?? 0), 0) / 60).toFixed(2)}</td>
                  <td>{Math.round(Object.values(r.days).reduce((a: number, c: any) => a + Number(c.paidFactor ?? 0), 0) * 100) / 100}</td>
                </tr>
              ))}
              {!loading && (data?.rows ?? []).length === 0 ? (
                <tr><td colSpan={8 + days} className="table-state">No active employees match these filters.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>

      <Card pad={false}>
        <div className="card-header">
          <h2>Monthly summary per employee</h2>
          <span className="small muted">Same filters as the grid. Paid days use each day's stored paid factor.</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>SN</th><th>Employee Code</th><th>Employee Name</th><th>Contractor</th><th>Location</th><th>Department</th>
                <th>P</th><th>A</th><th>H</th><th>WO</th><th>PH</th><th>L</th><th>FP</th><th>OT Hours</th><th>Paid Days</th>
              </tr>
            </thead>
            <tbody>
              {(data?.summary ?? []).map((r: any, i: number) => (
                <tr key={r.employeeId}>
                  <td>{i + 1}</td>
                  <td className="mono">{r.empCode}</td>
                  <td><Link to={`/employees/${r.employeeId}`}>{r.name}</Link></td>
                  <td>{r.contractorName || 'Own staff'}</td>
                  <td>{r.workLocation || '—'}</td>
                  <td>{r.department || '—'}</td>
                  {['P', 'A', 'H', 'WO', 'PH', 'L', 'FP'].map((code) => <td key={code}>{r.counts?.[code] ?? 0}</td>)}
                  <td>{(r.otMinutes / 60).toFixed(2)}</td>
                  <td>{r.paidDays}</td>
                </tr>
              ))}
              {data?.totals ? (
                <tr className="strong">
                  <td colSpan={6}>TOTAL</td>
                  {['P', 'A', 'H', 'WO', 'PH', 'L', 'FP'].map((code) => <td key={code}>{data.totals.counts?.[code] ?? 0}</td>)}
                  <td>{(data.totals.otMinutes / 60).toFixed(2)}</td>
                  <td>{data.totals.paidDays}</td>
                </tr>
              ) : null}
              {!loading && !(data?.summary ?? []).length ? (
                <tr><td colSpan={15} className="table-state">No summary rows for these filters.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Day cell popup */}
      <Modal
        open={!!day}
        title={day ? `${day.row.name} · ${day.date} (${bsDateShort(day.date)} BS)` : ''}
        onClose={() => setDay(null)}
        wide
        footer={
          <>
            <Button onClick={() => setDay(null)}>Close</Button>
            {canEdit ? <Button variant="primary" loading={busy} disabled={locked || !!day?.cell?.isLocked} onClick={saveDay}>Save correction</Button> : null}
          </>
        }
      >
        {day ? (
          <div className="stack">
            <div className="row-between">
              <div>
                <div className="strong">{day.row.empCode} · {day.row.contractorName || 'Own staff'} · {day.row.workLocation || '—'}</div>
                <div className="small muted">{day.row.department || '—'} · {day.row.shift || '—'}</div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                {day.cell ? <span className="badge tone-blue">{day.cell.code}</span> : <span className="badge">No row</span>}
                {day.cell?.isManual ? <span className="badge tone-amber">Manual</span> : null}
                {day.cell?.isLocked ? <span className="badge tone-red">Day locked</span> : null}
              </div>
            </div>

            {locked ? <Notice tone="warn">This month is locked. No correction can be saved until it is unlocked.</Notice> : null}
            {day.cell?.isLocked ? <Notice tone="warn">This day is finalized and locked. Reopen it in Daily Reconciliation first.</Notice> : null}

            <Notice tone="info">
              <strong>Calculation rule: {day.cell?.ruleSource || 'not recorded'}</strong>. {ruleLine(day.cell)}
              {day.cell?.ruleWarning ? <div className="small" style={{ marginTop: 4 }}>{day.cell.ruleWarning}</div> : null}
              {day.cell?.rosterWeekOff ? <div className="small" style={{ marginTop: 4 }}>Roster: weekly off day</div> : null}
              {day.cell?.rosterShiftId ? <div className="small" style={{ marginTop: 4 }}>Roster shift id: {day.cell.rosterShiftId}</div> : null}
            </Notice>

            <div>
              <h3>Original biometric punches</h3>
              {punches.data?.punches?.length ? (
                <div className="row">
                  {punches.data.punches.map((p: any, i: number) => (
                    <span className="chip mono" key={i}>{p.punch_time} · {p.punch_type || p.source}</span>
                  ))}
                </div>
              ) : <p className="small muted">No raw punch in the shift window.</p>}
              {day.cell ? (
                <p className="small muted" style={{ marginTop: 6 }}>
                  Stored day: IN {day.cell.firstIn ? String(day.cell.firstIn).slice(11, 16) : '—'} · OUT {day.cell.lastOut ? String(day.cell.lastOut).slice(11, 16) : '—'} · Worked {hours(day.cell.workedMinutes)} · OT {day.cell.otMinutes} ({(day.cell.otMinutes / 60).toFixed(2)})
                </p>
              ) : (
                <p className="small muted" style={{ marginTop: 6 }}>No processed attendance row for this day. Saving creates a manual row with the reason and audit row.</p>
              )}
            </div>

            {canEdit ? (
              <div className="form-grid">
                <Field label="Attendance status" required>
                  <Select value={form.statusCode} onChange={(e) => setForm({ ...form, statusCode: e.target.value })}>
                    {codes.map((c: any) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
                  </Select>
                </Field>
                <Field label="IN time" hint="HH:MM"><Input value={form.firstIn} onChange={(e) => setForm({ ...form, firstIn: e.target.value })} placeholder="08:02" /></Field>
                <Field label="OUT time" hint="HH:MM"><Input value={form.lastOut} onChange={(e) => setForm({ ...form, lastOut: e.target.value })} placeholder="17:05" /></Field>
                <div style={{ gridColumn: '1 / -1' }}>
                  <Field label="Remarks"><Input value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} /></Field>
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <Field label="Reason for correction (mandatory, stored in audit trail)" required>
                    <TextArea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Gate register verified by supervisor" />
                  </Field>
                </div>
              </div>
            ) : (
              <p className="small muted">You can view this day but you cannot change it.</p>
            )}
          </div>
        ) : null}
      </Modal>

      {/* Bulk force attendance */}
      <Modal
        open={bulkOpen}
        title="Bulk Force Attendance"
        onClose={() => setBulkOpen(false)}
        wide
        footer={
          bulkStep === 'form' ? (
            <>
              <Button onClick={() => setBulkOpen(false)}>Cancel</Button>
              <Button variant="primary" disabled={!picked.size || !bulkCount || !bulkForm.reason.trim()} onClick={() => setBulkStep('confirm')}>Review</Button>
            </>
          ) : (
            <>
              <Button onClick={() => setBulkStep('form')}>Back</Button>
              <Button variant="primary" loading={busy} onClick={runBulk}>Confirm {bulkCount} row(s)</Button>
            </>
          )
        }
      >
        {bulkStep === 'form' ? (
          <div className="stack">
            <Notice tone="info">Raw biometric punches are never changed. Every row is marked manual, sent back for approval and written to the audit trail.</Notice>
            <div className="form-grid">
              <DateField label="From date" required value={bulkForm.from} onChange={(v) => setBulkForm({ ...bulkForm, from: v })} />
              <DateField label="To date" required value={bulkForm.to} onChange={(v) => setBulkForm({ ...bulkForm, to: v })} />
              <Field label="Attendance status" required>
                <Select value={bulkForm.statusCode} onChange={(e) => setBulkForm({ ...bulkForm, statusCode: e.target.value })}>
                  {codes.map((c: any) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
                </Select>
              </Field>
              <Field label="IN time (optional)" hint="HH:MM"><Input value={bulkForm.firstIn} onChange={(e) => setBulkForm({ ...bulkForm, firstIn: e.target.value })} /></Field>
              <Field label="OUT time (optional)"><Input value={bulkForm.lastOut} onChange={(e) => setBulkForm({ ...bulkForm, lastOut: e.target.value })} /></Field>
              <div style={{ gridColumn: '1 / -1' }}>
                <Field label="One reason for the whole action" required>
                  <TextArea value={bulkForm.reason} onChange={(e) => setBulkForm({ ...bulkForm, reason: e.target.value })} placeholder="e.g. Device down; gate register verified" />
                </Field>
              </div>
            </div>

            <div className="row-between">
              <h3>Employees ({picked.size} selected)</h3>
              <Button size="sm" onClick={() => setPicked(allPicked ? new Set() : new Set((data?.rows ?? []).map((r: any) => r.employeeId)))}>
                {allPicked ? 'Clear all' : 'Select all'}
              </Button>
            </div>
            <div style={{ maxHeight: 220, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8, padding: 8 }}>
              {(data?.rows ?? []).map((r: any) => (
                <label key={r.employeeId} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 6px' }}>
                  <input type="checkbox" checked={picked.has(r.employeeId)} onChange={() => togglePick(r.employeeId)} />
                  <span className="mono small">{r.empCode}</span>
                  <span>{r.name}</span>
                  <span className="small muted">{r.contractorName || 'Own staff'} · {r.workLocation || '—'}</span>
                </label>
              ))}
              {!(data?.rows ?? []).length ? <p className="small muted">No employees in the current filters.</p> : null}
            </div>
            <p className="small muted">This action will change {picked.size} employee(s) × {daysBetween(bulkForm.from, bulkForm.to)} day(s) = <strong>{bulkCount}</strong> row(s).</p>
          </div>
        ) : (
          <div className="stack">
            <Notice tone="warn">
              Confirm: <strong>{bulkCount} row(s)</strong> will be set to <strong>{bulkForm.statusCode}</strong> from {bulkForm.from} to {bulkForm.to}.
            </Notice>
            <dl className="kv">
              <dt>Employees</dt><dd>{picked.size}</dd>
              <dt>Days</dt><dd>{daysBetween(bulkForm.from, bulkForm.to)}</dd>
              <dt>IN / OUT</dt><dd>{bulkForm.firstIn || '—'} / {bulkForm.lastOut || '—'}</dd>
              <dt>Reason</dt><dd>{bulkForm.reason}</dd>
            </dl>
            <p className="small muted">Locked days are skipped. If a month is locked, the server refuses the whole action.</p>
          </div>
        )}
      </Modal>

      {/* Month lock */}
      <Modal
        open={lockOpen}
        title={lockMode === 'lock' ? 'Lock attendance month' : 'Unlock attendance month'}
        onClose={() => setLockOpen(false)}
        footer={
          <>
            <Button onClick={() => setLockOpen(false)}>Cancel</Button>
            <Button variant={lockMode === 'lock' ? 'primary' : 'danger'} loading={busy} onClick={applyLock}>
              {lockMode === 'lock' ? 'Lock month' : 'Unlock month'}
            </Button>
          </>
        }
      >
        <div className="stack">
          <Notice tone="warn">
            {lockMode === 'lock'
              ? 'After locking, no one can correct a day, run bulk force attendance or reprocess this month. Only HR Administrator can unlock it.'
              : 'Unlocking is audited. Enter the reason for the unlock.'}
          </Notice>
          <p><strong>{new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' })}</strong></p>
          {lockMode === 'unlock' ? (
            <Field label="Reason for unlock" required>
              <TextArea value={lockReason} onChange={(e) => setLockReason(e.target.value)} />
            </Field>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
