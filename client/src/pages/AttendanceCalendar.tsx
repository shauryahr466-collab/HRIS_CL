import { useMemo, useState } from 'react';
import { hours } from '../api';
import {
  BS_MONTHS,
  adToBs,
  bsDateLabel,
  bsDateLabelNepali,
  bsMonthName,
  currentBsYearMonth,
  toNepaliDigits,
} from '../bs';
import { useFetch, useRealtime } from '../hooks';
import { displayLabel } from '../attendanceCodes';
import { Button, Card, Input, Modal, Notice, PageHeader, Select, Spinner, TextArea, useToast } from '../ui';
import { useAuth } from '../auth';
import { api } from '../api';

const WEEKDAYS = [
  { ne: 'आइत', short: 'आ', en: 'SUN' },
  { ne: 'सोम', short: 'सो', en: 'MON' },
  { ne: 'मंगल', short: 'मं', en: 'TUE' },
  { ne: 'बुध', short: 'बु', en: 'WED' },
  { ne: 'बिही', short: 'बि', en: 'THU' },
  { ne: 'शुक्र', short: 'शु', en: 'FRI' },
  { ne: 'शनि', short: 'श', en: 'SAT' },
];

const SHORT_STATUS: Record<string, string> = {
  P: 'Present',
  'P+OT': 'Present + OT',
  PWO: 'Present (WO)',
  PPH: 'Present (PH)',
  A: 'Absent',
  WO: 'Day Off',
  PH: 'Holiday',
  L: 'Leave',
  UL: 'Unpaid Leave',
  HD: 'Half Day',
  MI: 'Miss In',
  MD: 'Miss Out',
  SPF: 'Single Punch',
  REVIEW: 'Review',
  OD: 'Official Duty',
  FD: 'Fieldwork',
  FA: 'Force Duty',
};

const SUMMARY_ROWS: Array<{ key: string; label: string; color: string }> = [
  { key: 'present', label: 'Present', color: '#16a34a' },
  { key: 'absent', label: 'Absent', color: '#dc2626' },
  { key: 'leave', label: 'Leave', color: '#2563eb' },
  { key: 'off', label: 'Day Off', color: '#64748b' },
  { key: 'holiday', label: 'Holiday', color: '#9333ea' },
  { key: 'fieldwork', label: 'Fieldwork', color: '#0891b2' },
  { key: 'lateBy', label: 'Late By', color: '#f59e0b' },
  { key: 'earlyBy', label: 'Early By', color: '#f97316' },
];

const REQUEST_KINDS = [
  { key: 'all', label: 'All request types' },
  { key: 'leave', label: 'Leave requests' },
  { key: 'ot', label: 'OT requests' },
  { key: 'attendance', label: 'Attendance requests' },
  { key: 'adjustment', label: 'Attendance corrections' },
];

const REQUEST_STATUSES = [
  { key: 'all', label: 'All statuses' },
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'corrected', label: 'Corrected' },
];

const KIND_SHORT: Record<string, string> = {
  leave: 'Leave',
  ot: 'OT',
  attendance: 'Attendance',
  adjustment: 'Correction',
};

const statusLabel = (code?: string | null) =>
  code ? displayLabel(code) : 'Not marked';

function adRangeLabel(from?: string, to?: string): string {
  if (!from || !to) return '';
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  const month = (d: Date) => d.toLocaleString('en-US', { month: 'short' }).toUpperCase();
  const startYear = start.getFullYear();
  const endYear = end.getFullYear();
  if (startYear === endYear && start.getMonth() === end.getMonth()) return `${month(start)} ${startYear}`;
  if (startYear === endYear) return `${month(start)}/${month(end)} ${startYear}`;
  return `${month(start)} ${startYear}/${month(end)} ${endYear}`;
}

function monthShift(period: { year: number; month: number }, delta: number) {
  let month = period.month + delta;
  let year = period.year;
  if (month < 1) {
    month = 12;
    year -= 1;
  }
  if (month > 12) {
    month = 1;
    year += 1;
  }
  return { year, month };
}

export default function AttendanceCalendar() {
  const toast = useToast();
  const { has } = useAuth();
  const canEdit = has('reconciliation', 'edit');
  /** null = server default (first employee in scope); [] = the user cleared the list. */
  const [picked, setPicked] = useState<number[] | null>(null);
  const [period, setPeriod] = useState(() => currentBsYearMonth());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const meta = useFetch<any>('/employees/options');
  const [shiftRow, setShiftRow] = useState<any>(null);
  const [shiftId, setShiftId] = useState('');
  const [otRow, setOtRow] = useState<any>(null);
  const [otHours, setOtHours] = useState('0');
  const [otMinutes, setOtMinutes] = useState('0');
  const [otReason, setOtReason] = useState('');
  const [forceRow, setForceRow] = useState<any>(null);
  const [forceIn, setForceIn] = useState('');
  const [forceOut, setForceOut] = useState('');
  const [forceCode, setForceCode] = useState('P');
  const [forceReason, setForceReason] = useState('');
  const [requestSearch, setRequestSearch] = useState('');
  const [requestKind, setRequestKind] = useState('all');
  const [requestStatus, setRequestStatus] = useState('all');

  const queryIds = picked === null ? '' : picked.join(',');
  const path = `/attendance/calendar?calendar=bs&bsYear=${period.year}&bsMonth=${period.month}${
    queryIds ? `&employeeIds=${queryIds}` : ''
  }`;
  const { data, loading, error, reload } = useFetch<any>(path);

  useRealtime((event) => {
    if (
      [
        'dashboard.refresh',
        'attendance.processed',
        'attendance.corrected',
        'attendance.approved',
        'attendance.reopened',
        'device.sync',
        'leaves.updated',
        'force.updated',
        'overtime.updated',
      ].includes(event)
    ) {
      reload();
    }
  });

  const cells: any[] = data?.cells ?? [];
  const lead = cells.length ? Number(cells[0].weekday) : 0;
  const tail = cells.length ? (7 - ((lead + cells.length) % 7)) % 7 : 0;
  const summary = data?.summary;
  const totalDays = summary?.totalDays ?? data?.days ?? 0;
  const bsYear = data?.bs?.year ?? period.year;
  const bsMonth = data?.bs?.month ?? period.month;
  const periodPrimary = `${bsMonthName(bsMonth - 1, 'ne')} ${toNepaliDigits(bsYear)}`;
  const periodSecondary = `${bsMonthName(bsMonth - 1)} ${bsYear}${
    data?.from ? ` · ${adRangeLabel(data.from, data.to)}` : ''
  }`;

  const employees: any[] = data?.employees ?? [];
  const selected: number[] = data?.selected ?? [];
  const single = data?.mode === 'single';
  const cleared = picked !== null && picked.length === 0;
  const allSelected = employees.length > 0 && selected.length === employees.length;

  const visibleEmployees = useMemo(() => {
    const q = employeeSearch.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter((e: any) =>
      [e.empCode, e.name, e.department, e.shift].join(' ').toLowerCase().includes(q),
    );
  }, [employees, employeeSearch]);

  const employeeSummary = new Map<number, any>(
    (data?.employeeSummaries ?? []).map((row: any) => [Number(row.id), row]),
  );

  const selectedLabel = cleared
    ? 'No employee selected'
    : selected.length === 1
      ? (employees.find((e: any) => Number(e.id) === selected[0])?.name ??
        data?.employee?.name ??
        'Employee')
      : `All ${employees.length} employees`;

  const toggleEmployee = (id: number) => {
    const base = picked ?? selected;
    setPicked(base.includes(id) ? base.filter((x) => x !== id) : [...base, id]);
  };

  const toggleAll = () => {
    if (allSelected) setPicked([]);
    else setPicked(employees.map((e: any) => Number(e.id)));
  };

  const requests: any[] = data?.requests ?? [];
  const filteredRequests = useMemo(() => {
    const q = requestSearch.trim().toLowerCase();
    return requests
      .filter((r) => (requestKind === 'all' ? true : r.kind === requestKind))
      .filter((r) => (requestStatus === 'all' ? true : r.status === requestStatus))
      .filter((r) =>
        q
          ? [r.employeeName, r.empCode, r.department, r.title, r.detail, r.status, r.from, r.to]
              .join(' ')
              .toLowerCase()
              .includes(q)
          : true,
      )
      .sort((a, b) => a.date.localeCompare(b.date) || a.employeeName.localeCompare(b.employeeName));
  }, [requests, requestSearch, requestKind, requestStatus]);

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (loading && !data)
    return (
      <div className="card card-pad">
        <Spinner /> Loading attendance calendar…
      </div>
    );
  if (!data) return null;

  const selectedDay = selectedDate ? cells.find((c) => c.date === selectedDate) : null;
  const singleEmployeeId = data?.employee?.id;

  async function saveShift() {
    if (!shiftRow) return;
    if (!shiftId) { toast.error('Select a shift'); return; }
    try {
      await api.post('/attendance/recon/correct', { employeeId: shiftRow.employeeId, workDate: shiftRow.date, shiftId: Number(shiftId), reason: 'Shift changed from calendar' });
      toast.success(`Shift saved`);
      setShiftRow(null);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not change shift'); }
  }
  async function saveSupervisorOt() {
    if (!otRow) return;
    if (!otReason.trim()) { toast.error('A remark is required'); return; }
    const minutes = Math.round(Number(otHours) * 60 + Number(otMinutes));
    try {
      await api.post('/attendance/recon/correct', { employeeId: otRow.employeeId, workDate: otRow.date, otMinutes: minutes, reason: otReason });
      toast.success(`Supervisor OT saved: ${otHours}h ${otMinutes}m`);
      setOtRow(null);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save supervisor OT'); }
  }
  async function saveForce() {
    if (!forceRow) return;
    if (!forceReason.trim()) { toast.error('A reason is required'); return; }
    try {
      await api.post('/attendance/recon/correct', { employeeId: forceRow.employeeId, workDate: forceRow.date, statusCode: forceCode, firstIn: forceIn || undefined, lastOut: forceOut || undefined, reason: forceReason });
      toast.success(`Force attendance saved`);
      setForceRow(null);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not force attendance'); }
  }

  return (
    <div className="stack">
      <PageHeader
        title="Employee Attendance Calendar"
        subtitle={
          single && data.employee
            ? `${data.employee.name} (${data.employee.empCode}) · ${data.employee.department || 'No department'}${
                data.employee.designation ? ` · ${data.employee.designation}` : ''
              }${data.employee.shift ? ` · ${data.employee.shift}` : ''}`
            : cleared
              ? 'Choose one or more employees to show their live attendance'
              : `${selected.length} employees · ${summary?.present ?? 0} present days of ${totalDays} · ${summary?.requestsPending ?? 0} request(s) pending`
        }
        actions={
          <>
            <Button onClick={reload}>Refresh</Button>
            <Button onClick={() => window.print()}>Print</Button>
          </>
        }
      />

      <div className="filters cal-filters">
        <div className="field grow cal-emp">
          <span className="field-label">Employee</span>
          <button type="button" className="cal-emp-toggle" onClick={() => setPickerOpen((v) => !v)}>
            <span className="cal-emp-toggle-label">{selectedLabel}</span>
            <span className="cal-emp-toggle-count">{selected.length ? `${selected.length}/${employees.length}` : '0/0'}</span>
            <span className="cal-emp-caret">▾</span>
          </button>
          {pickerOpen ? (
            <div className="cal-emp-pop">
              <div className="cal-emp-search">
                <Input
                  autoFocus
                  placeholder="Search name, code or department…"
                  value={employeeSearch}
                  onChange={(e) => setEmployeeSearch(e.target.value)}
                />
              </div>
              <label className="cal-emp-option cal-emp-all">
                <input type="checkbox" checked={allSelected} onChange={toggleAll} />
                <span>All employees</span>
                <span className="muted small">{employees.length}</span>
              </label>
              <div className="cal-emp-list">
                {visibleEmployees.map((e: any) => (
                  <label key={e.id} className="cal-emp-option">
                    <input
                      type="checkbox"
                      checked={selected.includes(Number(e.id))}
                      onChange={() => toggleEmployee(Number(e.id))}
                    />
                    <span className="cal-emp-name">
                      <strong>{e.empCode}</strong> {e.name}
                      <span className="muted small"> {e.department || 'No department'}</span>
                    </span>
                    <span className="muted small">{employeeSummary.get(Number(e.id))?.present ?? 0}P</span>
                  </label>
                ))}
                {!visibleEmployees.length ? <p className="muted small pad8">No employee matches “{employeeSearch}”.</p> : null}
              </div>
              <div className="cal-emp-actions">
                <Button onClick={() => setPicked(employees.map((e: any) => Number(e.id)))}>Select all</Button>
                <Button onClick={() => setPicked([])}>Deselect all</Button>
                <Button onClick={() => setPickerOpen(false)}>Done</Button>
              </div>
            </div>
          ) : null}
        </div>
        <label className="field">
          <span className="field-label">BS Month</span>
          <Select value={period.month} onChange={(e) => setPeriod({ ...period, month: Number(e.target.value) })}>
            {BS_MONTHS.map((_name, i) => (
              <option key={i} value={i + 1}>
                {bsMonthName(i, 'ne')} · {bsMonthName(i)}
              </option>
            ))}
          </Select>
        </label>
        <label className="field" style={{ maxWidth: 120 }}>
          <span className="field-label">BS Year</span>
          <Input
            type="number"
            min={1970}
            max={2100}
            value={period.year}
            onChange={(e) => setPeriod({ ...period, year: Number(e.target.value) || period.year })}
          />
        </label>
        <Button onClick={() => setPeriod(currentBsYearMonth())}>This month</Button>
      </div>

      <Card pad={false} className="att-calendar-card">
        <div className="cal-toolbar">
          <button className="cal-nav" onClick={() => setPeriod(monthShift(period, -1))} aria-label="Previous BS month">
            ‹
          </button>
          <div className="cal-period">
            <strong>{periodPrimary}</strong>
            <span>{periodSecondary}</span>
          </div>
          <button className="cal-nav" onClick={() => setPeriod(monthShift(period, 1))} aria-label="Next BS month">
            ›
          </button>
        </div>

        {cleared ? (
          <div className="pad16">
            <Notice tone="info">
              No employee is selected. Pick one or more employees in the filter above to show the calendar.
            </Notice>
          </div>
        ) : (
          <div className="att-cal-scroll">
            <div className="att-calendar">
              <div className="att-weekdays">
                {WEEKDAYS.map((w) => (
                  <div key={w.en} className="att-weekday">
                    <strong>{w.ne}</strong>
                    <span>{w.en}</span>
                  </div>
                ))}
              </div>
              <div className="att-grid">
                {Array.from({ length: lead }, (_, i) => (
                  <div key={`lead-${i}`} className="att-day empty" />
                ))}
                {cells.map((cell) => {
                  const status = cell.status;
                  const label = single
                    ? status
                      ? statusLabel(status.code)
                      : cell.holiday
                        ? 'Holiday'
                        : cell.leave
                          ? 'Leave'
                          : cell.isFuture
                            ? ''
                            : 'Not marked'
                    : '';
                  const chipClass = status
                    ? 'att-status'
                    : cell.holiday
                      ? 'att-holiday'
                      : cell.leave
                        ? 'att-leave'
                        : 'att-unmarked';
                  const requestFlags = [...new Set(cell.requests.map((r: any) => KIND_SHORT[r.kind]))].join(' · ');
                  const pending = cell.requests.some((r: any) => r.status === 'pending');
                  const tip = [
                    `${WEEKDAYS[cell.weekday].ne} ${toNepaliDigits(cell.bsDay)} (${cell.date} AD)`,
                    single
                      ? status
                        ? status.name
                        : cell.holiday ?? cell.leave ?? 'Not marked'
                      : `${cell.attendance} of ${cell.entries.length} employees marked`,
                    single && (cell.firstIn || cell.lastOut)
                      ? `In ${cell.firstIn ?? '—'} · Out ${cell.lastOut ?? '—'}`
                      : '',
                    cell.workedMinutes ? `Worked ${hours(cell.workedMinutes)}` : '',
                    cell.otMinutes ? `OT ${cell.otMinutes} (${(cell.otMinutes / 60).toFixed(2)})` : '',
                    cell.lateMinutes ? `Late ${cell.lateMinutes} min` : '',
                    cell.earlyMinutes ? `Early ${cell.earlyMinutes} min` : '',
                    cell.remarks ?? '',
                    requestFlags ? `Requests: ${requestFlags}` : '',
                    'Click for the day detail',
                  ]
                    .filter(Boolean)
                    .join('\n');
                  return (
                    <button
                      type="button"
                      key={cell.date}
                      className={`att-day ${selectedDate === cell.date ? 'selected' : ''} ${
                        cell.isToday ? 'today' : ''
                      } ${cell.isFuture ? 'future' : ''} ${!cell.marked ? 'unmarked-day' : ''}`}
                      title={tip}
                      onClick={() => setSelectedDate(cell.date)}
                    >
                      <div className="att-day-head">
                        <span className="att-bs-day">{toNepaliDigits(cell.bsDay)}</span>
                        <span className="att-ad-day" title={`${cell.date} (AD)`}>
                          {cell.adDay}
                        </span>
                        {cell.changed ? <span title="Changed">✎</span> : null}
                      </div>

                      {single ? (
                        <>
                          {label ? (
                            <div
                              className={`att-chip ${chipClass}`}
                              style={status ? { background: status.color } : undefined}
                              title={status?.name ?? label}
                            >
                              {label}
                            </div>
                          ) : null}
                          {cell.firstIn || cell.lastOut ? (
                            <div className="att-chip att-time">
                              <span>In {cell.firstIn ?? '—'}</span>
                              <span>Out {cell.lastOut ?? '—'}</span>
                            </div>
                          ) : null}
                          {cell.otMinutes > 0 ? <div className="att-chip att-ot">OT {cell.otMinutes} ({(cell.otMinutes / 60).toFixed(2)})</div> : null}
                          {cell.lateMinutes > 0 ? <div className="att-chip att-late">Late {cell.lateMinutes}m</div> : null}
                          {cell.earlyMinutes > 0 ? (
                            <div className="att-chip att-late">Early {cell.earlyMinutes}m</div>
                          ) : null}
                          {cell.remarks ? (
                            <div className="att-remark" title={cell.remarks}>
                              {cell.remarks}
                            </div>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <div className="att-multi-main">
                            {cell.attendance}/{cell.entries.length} marked
                          </div>
                          <div className="att-multi-chips">
                            {cell.counts.present ? <span className="att-mchip p">{cell.counts.present}P</span> : null}
                            {cell.counts.absent ? <span className="att-mchip a">{cell.counts.absent}A</span> : null}
                            {cell.counts.leave ? <span className="att-mchip l">{cell.counts.leave}L</span> : null}
                            {cell.counts.off ? <span className="att-mchip o">{cell.counts.off}WO</span> : null}
                            {cell.counts.holiday ? <span className="att-mchip h">{cell.counts.holiday}PH</span> : null}
                            {cell.counts.late ? <span className="att-mchip late">{cell.counts.late} late</span> : null}
                          </div>
                          {cell.otMinutes > 0 ? <div className="att-multi-ot">OT {cell.otMinutes} ({(cell.otMinutes / 60).toFixed(2)})</div> : null}
                        </>
                      )}

                      {requestFlags ? (
                        <div className={`att-req-flag ${pending ? 'pending' : ''}`} title={requestFlags}>
                          {pending ? '● ' : ''}
                          {requestFlags}
                        </div>
                      ) : null}

                      <div className="att-day-foot">
                        {cell.shiftCode ? <span className="att-shift">{cell.shiftCode}</span> : <span />}
                        {cell.workedMinutes > 0 ? (
                          <span className="att-worked">{hours(cell.workedMinutes)}</span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
                {Array.from({ length: tail }, (_, i) => (
                  <div key={`tail-${i}`} className="att-day empty" />
                ))}
              </div>
            </div>
          </div>
        )}
      </Card>

      <div className="cal-lower">
        <Card className="cal-day-card">
          <div className="row-between" style={{ marginBottom: 8 }}>
            <h2>Day detail</h2>
            {selectedDay ? <Button onClick={() => setSelectedDate(null)}>Close</Button> : null}
          </div>
          {!selectedDay ? (
            <p className="muted small">
              Click any day in the calendar to see its punches, worked hours, leave, OT and attendance requests.
            </p>
          ) : (
            <>
              <div className="cal-day-head">
                <div>
                  <strong className="cal-day-bs">{bsDateLabelNepali(selectedDay.date)}</strong>
                  <span className="cal-day-ad">
                    {bsDateLabel(selectedDay.date)} · {selectedDay.date} · {WEEKDAYS[selectedDay.weekday].en}
                  </span>
                </div>
                {selectedDay.isToday ? <span className="cal-day-flag">Today</span> : null}
              </div>
              {selectedDay.holiday ? <p className="small muted">Holiday: {selectedDay.holiday}</p> : null}
              {!single ? (
                <div className="cal-day-counts">
                  <span className="att-mchip p">{selectedDay.counts.present} present</span>
                  <span className="att-mchip a">{selectedDay.counts.absent} absent</span>
                  <span className="att-mchip l">{selectedDay.counts.leave} leave</span>
                  <span className="att-mchip o">{selectedDay.counts.off} off</span>
                  {selectedDay.counts.holiday ? (
                    <span className="att-mchip h">{selectedDay.counts.holiday} holiday</span>
                  ) : null}
                  {selectedDay.counts.late ? (
                    <span className="att-mchip late">{selectedDay.counts.late} late</span>
                  ) : null}
                  <span className="muted small">{selectedDay.attendance}/{selectedDay.entries.length} marked</span>
                </div>
              ) : null}

              <div className="cal-entries">
                {[...selectedDay.entries]
                  .filter((e: any) => single || e.marked || e.requests.length || e.leave)
                  .sort(
                    (a: any, b: any) =>
                      Number(b.marked) - Number(a.marked) ||
                      b.requests.length - a.requests.length ||
                      a.empCode.localeCompare(b.empCode),
                  )
                  .map((entry: any) => (
                  <div key={entry.employeeId} className="cal-entry">
                    <div className="cal-entry-head">
                      <strong>
                        {entry.empCode} · {entry.name}
                      </strong>
                      <span
                        className="att-chip"
                        style={entry.status ? { background: entry.status.color } : undefined}
                      >
                        {entry.status ? entry.status.name : entry.holiday ?? entry.leave ?? 'Not marked'}
                      </span>
                    </div>
                    <div className="cal-entry-grid">
                      <span>Shift <b>{entry.shiftCode || '—'}</b></span>
                      <span>In <b>{entry.firstIn ?? '—'}</b></span>
                      <span>Out <b>{entry.lastOut ?? '—'}</b></span>
                      <span>Worked <b>{hours(entry.workedMinutes)}</b></span>
                      <span>OT <b>{entry.otMinutes} ({(entry.otMinutes / 60).toFixed(2)})</b></span>
                      <span>Late <b>{entry.lateMinutes} min</b></span>
                      <span>Early <b>{entry.earlyMinutes} min</b></span>
                    </div>
                    {entry.remarks ? <p className="small cal-entry-remarks">{entry.remarks}</p> : null}
                    {single && canEdit ? (
                      <div className="row" style={{ gap: 4, marginTop: 6 }}>
                        <Button size="sm" onClick={() => { setShiftRow({ employeeId: entry.employeeId, date: selectedDay.date, shift: entry.shiftCode }); setShiftId(''); }}>Shift</Button>
                        <Button size="sm" onClick={() => { setOtRow({ employeeId: entry.employeeId, date: selectedDay.date, ot: entry.otMinutes }); setOtHours(String(Math.floor(entry.otMinutes / 60))); setOtMinutes(String(entry.otMinutes % 60)); setOtReason(''); }}>Supervisor OT</Button>
                        <Button size="sm" onClick={() => { setForceRow({ employeeId: entry.employeeId, date: selectedDay.date }); setForceIn(entry.firstIn ?? ''); setForceOut(entry.lastOut ?? ''); setForceCode('P'); setForceReason(''); }}>Force</Button>
                      </div>
                    ) : null}
                    {entry.changedBy ? <p className="small muted">Changed by {entry.changedBy} at {entry.changedAt}: {entry.changeReason}</p> : null}
                    {entry.requests.length ? (
                      <div className="cal-day-requests">
                        {entry.requests.map((r: any) => (
                          <div key={`${r.kind}-${r.id}`} className="cal-req-inline">
                            <span className={`cal-req-status ${r.status}`}>{r.status}</span>
                            <span>
                              <strong>{KIND_SHORT[r.kind]}</strong> {r.title} · {r.time}
                            </span>
                            {r.detail ? <span className="muted small">{r.detail}</span> : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
              {!single &&
              selectedDay.entries.filter((e: any) => !e.marked && !e.requests.length && !e.leave).length ? (
                <p className="small muted">
                  +{' '}
                  {selectedDay.entries.filter((e: any) => !e.marked && !e.requests.length && !e.leave).length}{' '}
                  employee(s) with no attendance marked on this date.
                </p>
              ) : null}

              {selectedDay.requests.length ? (
                <p className="small muted">
                  {selectedDay.requests.length} request(s) on this date ·{' '}
                  {selectedDay.requests.filter((r: any) => r.status === 'pending').length} pending
                </p>
              ) : (
                <p className="small muted">No leave, OT or attendance request on this date.</p>
              )}
            </>
          )}
        </Card>

        <Card className="cal-req-card">
          <div className="row-between" style={{ marginBottom: 8 }}>
            <h2>Leave · OT · Attendance requests</h2>
            <span className="muted small">
              {summary?.requestsTotal ?? 0} in month · {summary?.requestsPending ?? 0} pending
            </span>
          </div>
          <div className="cal-req-filters">
            <Input
              placeholder="Search employee, type, reason, status…"
              value={requestSearch}
              onChange={(e) => setRequestSearch(e.target.value)}
            />
            <Select value={requestKind} onChange={(e) => setRequestKind(e.target.value)}>
              {REQUEST_KINDS.map((k) => (
                <option key={k.key} value={k.key}>
                  {k.label}
                </option>
              ))}
            </Select>
            <Select value={requestStatus} onChange={(e) => setRequestStatus(e.target.value)}>
              {REQUEST_STATUSES.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </Select>
          </div>
          {filteredRequests.length ? (
            <div className="cal-req-list">
              {filteredRequests.map((r: any) => (
                <button
                  type="button"
                  key={`${r.kind}-${r.id}`}
                  className={`cal-req-row ${selectedDate === r.date ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedDate(r.date);
                    if (!selected.includes(r.employeeId)) setPicked([r.employeeId]);
                  }}
                >
                  <span className="cal-req-date">
                    <strong>{toNepaliDigits(Number((adToBs(r.date) || '').slice(8, 10)) || Number(r.date.slice(8, 10)))}</strong>
                    <span>{bsMonthName(Number((adToBs(r.date) || '').slice(5, 7)) - 1, 'ne')}</span>
                  </span>
                  <span className="cal-req-body">
                    <span className="cal-req-title">
                      <strong>{r.employeeName}</strong> <span className="muted small">{r.empCode}</span>
                    </span>
                    <span className="cal-req-detail">
                      {r.title} · {r.time}
                      {r.from !== r.to ? ` · ${r.from} → ${r.to}` : ''}
                    </span>
                    {r.detail ? <span className="cal-req-detail muted">{r.detail}</span> : null}
                  </span>
                  <span className={`cal-req-status ${r.status}`}>{r.status}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="muted small">
              {requests.length
                ? 'No request matches this search and filter.'
                : 'No leave, OT or attendance request falls in this month for the selected employee(s).'}
            </p>
          )}
        </Card>
      </div>

      <Card>
        <div className="row-between" style={{ marginBottom: 8 }}>
          <h2>
            {bsMonthName(bsMonth - 1, 'ne')} {toNepaliDigits(bsYear)} · Month summary
          </h2>
          <span className="muted small">
            Marked {summary?.marked ?? 0} / {totalDays} · Final OT {summary?.otMinutes ?? 0} ({((summary?.otMinutes ?? 0) / 60).toFixed(2)}) · Worked{' '}
            {hours(summary?.workedMinutes ?? 0)}
          </span>
        </div>
        <div className="att-summary">
          {SUMMARY_ROWS.map((row) => {
            const count = Number(summary?.[row.key] ?? 0);
            const pct = totalDays ? Math.min(100, Math.round((count / totalDays) * 100)) : 0;
            return (
              <div key={row.key} className="att-summary-row">
                <div className="att-summary-label">
                  <span className="att-dot" style={{ background: row.color }} />
                  {row.label}
                </div>
                <div className="att-summary-bar">
                  <span style={{ width: `${pct}%`, background: row.color }} />
                </div>
                <div className="att-summary-count">
                  {count} / {totalDays}
                </div>
              </div>
            );
          })}
        </div>

        {!single ? (
          <div className="cal-emp-summary">
            <h3>By employee</h3>
            <div className="table-wrap cal-emp-table">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Department</th>
                    <th className="num">Present</th>
                    <th className="num">Absent</th>
                    <th className="num">Leave</th>
                    <th className="num">Late</th>
                    <th className="num">Worked (H:mm)</th>
                    <th className="num">OT (H:mm)</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.employeeSummaries ?? []).map((row: any) => (
                    <tr key={row.id}>
                      <td>
                        <strong>{row.empCode}</strong> {row.name}
                      </td>
                      <td>{row.department || '—'}</td>
                      <td className="num">{row.present}</td>
                      <td className="num">{row.absent}</td>
                      <td className="num">{row.leave}</td>
                      <td className="num">{row.late}</td>
                      <td className="num">{hours(row.workedMinutes)}</td>
                      <td className="num">{row.otMinutes} ({(row.otMinutes / 60).toFixed(2)})</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        <div className="att-legend mt16">
          {data.codes.map((c: any) => (
            <span key={c.code} className="att-legend-item">
              <i style={{ background: c.color }} />
              <strong>{c.code}</strong> {c.name}
            </span>
          ))}
        </div>
      </Card>

      <Modal open={!!shiftRow} title="Change shift" onClose={() => setShiftRow(null)} footer={<><Button onClick={() => setShiftRow(null)}>Cancel</Button><Button variant="primary" onClick={saveShift}>Save</Button></>}>
        <div className="stack">
          {shiftRow ? <p className="small">{shiftRow.employeeId} · {bsDateLabel(shiftRow.date)} ({shiftRow.date})</p> : null}
          <label className="field"><span className="field-label">Shift</span><Select value={shiftId} onChange={(e) => setShiftId(e.target.value)}><option value="">Select shift</option>{(meta.data?.shifts ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></label>
        </div>
      </Modal>
      <Modal open={!!otRow} title="Supervisor OT" onClose={() => setOtRow(null)} footer={<><Button onClick={() => setOtRow(null)}>Cancel</Button><Button variant="primary" onClick={saveSupervisorOt}>Save</Button></>}>
        <div className="stack">
          {otRow ? <p className="small">OT now {Math.round((otRow.ot ?? 0) / 60)}h {(otRow.ot ?? 0) % 60}m · {bsDateLabel(otRow.date)} ({otRow.date})</p> : null}
          <div className="row" style={{ gap: 8 }}>
            <label className="field"><span className="field-label">Hours</span><Input type="number" value={otHours} onChange={(e) => setOtHours(e.target.value)} /></label>
            <label className="field"><span className="field-label">Minutes</span><Input type="number" value={otMinutes} onChange={(e) => setOtMinutes(e.target.value)} /></label>
          </div>
          <label className="field"><span className="field-label">Remark (required)</span><TextArea value={otReason} onChange={(e) => setOtReason(e.target.value)} /></label>
        </div>
      </Modal>
      <Modal open={!!forceRow} title="Force attendance" onClose={() => setForceRow(null)} footer={<><Button onClick={() => setForceRow(null)}>Cancel</Button><Button variant="primary" onClick={saveForce}>Save</Button></>}>
        <div className="stack">
          {forceRow ? <p className="small">{bsDateLabel(forceRow.date)} ({forceRow.date})</p> : null}
          <div className="row" style={{ gap: 8 }}>
            <label className="field"><span className="field-label">In time</span><Input value={forceIn} onChange={(e) => setForceIn(e.target.value)} placeholder="HH:MM" /></label>
            <label className="field"><span className="field-label">Out time</span><Input value={forceOut} onChange={(e) => setForceOut(e.target.value)} placeholder="HH:MM" /></label>
          </div>
          <label className="field"><span className="field-label">Code</span><Select value={forceCode} onChange={(e) => setForceCode(e.target.value)}>{(meta.data?.attendanceCodes ?? []).map((c: any) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}</Select></label>
          <label className="field"><span className="field-label">Reason (required)</span><TextArea value={forceReason} onChange={(e) => setForceReason(e.target.value)} /></label>
        </div>
      </Modal>
    </div>
  );
}
