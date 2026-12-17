import { useState, type CSSProperties } from 'react';
import { api, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, DateField, Field, Input, Modal, PageHeader, Select, useToast } from '../ui';
import { type StepDef, type SectionDef, showIfHolds, sectionsFor, stepsFor } from '../formLayout';

const emptyShift = {
  code: '', name: '', startTime: '08:00', endTime: '17:00', breakMinutes: 60, minHours: 8, halfDayHours: 4,
  graceLate: 15, graceEarly: 0, isOvernight: false, otAfter: 30, otEligible: true, weeklyOffs: '6',
  inBuffer: 360, outBuffer: 240, isActive: true,
};

// ---------------------------------------------------------------- data-driven form layout
// Mirrors component_layout.py: a layout expressed as data, grouped into steps,
// with progressive disclosure (show_if) and a sweep that places any field the
// layout forgot into a final "Other settings" group so a new field can never
// silently disappear from the form.

const STEPS: StepDef[] = [
  { key: 'identity', label: 'Identity', hint: 'Name the shift.' },
  { key: 'timing', label: 'Timing', hint: 'When it runs.' },
  { key: 'policy', label: 'Grace & buffers', hint: 'Late/early grace and punch buffers.' },
  { key: 'overtime', label: 'Overtime', hint: 'Eligibility and threshold.' },
  { key: 'availability', label: 'Availability', hint: 'Weekly off and active status.' },
];

const LAYOUT: SectionDef[] = [
  { key: 's1', step: 'identity', title: 'What this shift is', hint: null, rows: [
    { name: 'code', width: 6 }, { name: 'name', width: 6 },
  ]},
  { key: 's2', step: 'timing', title: 'When it runs', hint: 'Start, end and overnight handling.', rows: [
    { name: 'startTime', width: 4 }, { name: 'endTime', width: 4 }, { name: 'isOvernight', width: 4 },
    { name: 'breakMinutes', width: 4 }, { name: 'minHours', width: 4 }, { name: 'halfDayHours', width: 4 },
  ]},
  { key: 's3', step: 'policy', title: 'Grace & buffers', hint: 'Leave grace blank to inherit the plant policy defaults set in Settings (late-in 15 min, early-out 0 min).', rows: [
    { name: 'graceLate', width: 6 }, { name: 'graceEarly', width: 6 },
    { name: 'inBuffer', width: 6 }, { name: 'outBuffer', width: 6 },
  ]},
  { key: 's4', step: 'overtime', title: 'Overtime', hint: null, rows: [
    { name: 'otEligible', width: 6 }, { name: 'otAfter', width: 6, showIf: 'otEligible=1' },
  ]},
  { key: 's5', step: 'availability', title: 'Weekly off & status', hint: null, rows: [
    { name: 'weeklyOffs', width: 8 }, { name: 'isActive', width: 4 },
  ]},
];

const formLayout = {
  steps: STEPS,
  layout: LAYOUT,
};

function renderField(name: string, form: any, setForm: (f: any) => void) {
  const set = (patch: any) => setForm((f: any) => ({ ...f, ...patch }));
  switch (name) {
    case 'code': return <Field label="Shift code" required><Input value={form.code} onChange={(e) => set({ code: e.target.value })} placeholder="A" /></Field>;
    case 'name': return <Field label="Shift name" required><Input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="A Shift" /></Field>;
    case 'startTime': return <Field label="Start time" required><Input type="time" value={form.startTime} onChange={(e) => set({ startTime: e.target.value })} /></Field>;
    case 'endTime': return <Field label="End time" required><Input type="time" value={form.endTime} onChange={(e) => set({ endTime: e.target.value })} /></Field>;
    case 'isOvernight': return <Field label="Cross day (overnight)"><Select value={form.isOvernight ? '1' : '0'} onChange={(e) => set({ isOvernight: e.target.value === '1' })}><option value="0">No</option><option value="1">Yes (ends next day)</option></Select></Field>;
    case 'breakMinutes': return <Field label="Break (minutes)"><Input type="number" value={form.breakMinutes} onChange={(e) => set({ breakMinutes: Number(e.target.value) })} /></Field>;
    case 'minHours': return <Field label="Full day hours"><Input type="number" step="0.5" value={form.minHours} onChange={(e) => { const n = Number(e.target.value); set({ minHours: n, halfDayHours: n / 2 }); }} /></Field>;
    case 'halfDayHours': return <Field label="Half day hours" hint="Always half of full day hours"><Input value={String((Number(form.minHours) || 0) / 2)} disabled /></Field>;
    case 'graceLate': return <Field label="Late grace (minutes)" hint="Blank = inherit the Settings policy default"><Input type="number" placeholder="Default" value={form.graceLate ?? ''} onChange={(e) => set({ graceLate: e.target.value === '' ? null : Number(e.target.value) })} /></Field>;
    case 'graceEarly': return <Field label="Early-out grace (minutes)" hint="Blank = inherit the Settings policy default"><Input type="number" placeholder="Default" value={form.graceEarly ?? ''} onChange={(e) => set({ graceEarly: e.target.value === '' ? null : Number(e.target.value) })} /></Field>;
    case 'otAfter': return <Field label="OT after (minutes)" hint="OT only counted beyond shift hours plus this threshold"><Input type="number" value={form.otAfter} onChange={(e) => set({ otAfter: Number(e.target.value) })} /></Field>;
    case 'otEligible': return <Field label="OT eligible"><Select value={form.otEligible ? '1' : '0'} onChange={(e) => set({ otEligible: e.target.value === '1' })}><option value="1">Yes</option><option value="0">No</option></Select></Field>;
    case 'inBuffer': return <Field label="In buffer (minutes)"><Input type="number" value={form.inBuffer} onChange={(e) => set({ inBuffer: Number(e.target.value) })} /></Field>;
    case 'outBuffer': return <Field label="Out buffer (minutes)"><Input type="number" value={form.outBuffer} onChange={(e) => set({ outBuffer: Number(e.target.value) })} /></Field>;
    case 'weeklyOffs': return <Field label="Weekly off days" hint="0=Sun, 1=Mon … 6=Sat; comma separated"><Input value={form.weeklyOffs} onChange={(e) => set({ weeklyOffs: e.target.value })} /></Field>;
    case 'isActive': return <Field label="Active"><Select value={form.isActive ? '1' : '0'} onChange={(e) => set({ isActive: e.target.value === '1' })}><option value="1">Active</option><option value="0">Inactive</option></Select></Field>;
    default: return <Field label={name}><Input value={form[name] ?? ''} onChange={(e) => set({ [name]: e.target.value })} /></Field>;
  }
}

export default function Shifts() {
  const toast = useToast();
  const { has } = useAuth();
  const { data, loading, reload } = useFetch<any>('/shifts');
  const holidays = useFetch<any>(`/holidays?year=${new Date().getFullYear()}`);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<any>(emptyShift);
  const [busy, setBusy] = useState(false);
  const [holiday, setHoliday] = useState({ date: today(), name: '', type: 'public', isPaid: true });

  function openCreate() { setEditing(null); setForm(emptyShift); setFormOpen(true); }
  function openEdit(s: any) {
    setEditing(s);
    setForm({
      code: s.code, name: s.name, startTime: s.start_time, endTime: s.end_time, breakMinutes: s.break_minutes,
      minHours: s.min_hours, halfDayHours: s.half_day_hours, graceLate: s.grace_late_min, graceEarly: s.grace_early_min,
      isOvernight: !!s.is_overnight, otAfter: s.ot_after_minutes, otEligible: !!s.ot_eligible, weeklyOffs: s.weekly_offs,
      inBuffer: s.in_buffer_minutes ?? 360, outBuffer: s.out_buffer_minutes ?? 240, isActive: !!s.is_active,
    });
    setFormOpen(true);
  }

  async function save() {
    setBusy(true);
    try {
      if (editing) await api.put(`/shifts/${editing.id}`, form);
      else await api.post('/shifts', form);
      toast.success(editing ? 'Shift updated' : 'Shift created');
      setFormOpen(false);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save shift');
    } finally {
      setBusy(false);
    }
  }

  async function remove(s: any) {
    if (!window.confirm(`Delete shift ${s.name}?`)) return;
    try {
      await api.del(`/shifts/${s.id}`);
      toast.success('Shift deleted');
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Delete failed'); }
  }

  async function addHoliday() {
    try {
      await api.post('/holidays', holiday);
      toast.success('Holiday added');
      setHoliday({ date: today(), name: '', type: 'public', isPaid: true });
      holidays.reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not add holiday'); }
  }

  const columns: Column<any>[] = [
    { key: 'code', header: 'Code', width: 70 },
    { key: 'name', header: 'Shift' },
    { key: 'start_time', header: 'Start' },
    { key: 'end_time', header: 'End' },
    { key: 'is_overnight', header: 'Cross Day', render: (r) => (r.is_overnight ? 'Yes' : 'No') },
    { key: 'min_hours', header: 'Hours', align: 'right' },
    { key: 'break_minutes', header: 'Break', align: 'right', render: (r) => `${r.break_minutes} min` },
    { key: 'grace_late_min', header: 'Late Grace', align: 'right', render: (r) => `${r.grace_late_min} min` },
    { key: 'grace_early_min', header: 'Early Grace', align: 'right', render: (r) => `${r.grace_early_min} min` },
    { key: 'in_buffer_minutes', header: 'In Buffer', align: 'right', render: (r) => `${r.in_buffer_minutes ?? 360} min` },
    { key: 'out_buffer_minutes', header: 'Out Buffer', align: 'right', render: (r) => `${r.out_buffer_minutes ?? 240} min` },
    { key: 'ot_eligible', header: 'OT', render: (r) => (r.ot_eligible ? 'Eligible' : 'No') },
    { key: 'weekly_offs', header: 'Weekly Off', render: (r) => (r.weekly_offs || '').split(',').map((d: string) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Number(d)] ?? d).join(', ') },
    { key: 'employee_count', header: 'Employees', align: 'right' },
    { key: 'actions', header: '', render: (r) => (
      <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
        {has('shifts', 'edit') ? <Button size="sm" onClick={() => openEdit(r)}>Edit</Button> : null}
        {has('shifts', 'delete') ? <Button size="sm" variant="ghost" onClick={() => remove(r)}>Delete</Button> : null}
      </div>
    ) },
  ];

  const sections = sectionsFor(formLayout, form);
  const steps = stepsFor(formLayout, sections);

  return (
    <div className="stack">
      <PageHeader
        title="Shift Master"
        subtitle="Configurable shift timings, grace periods, overtime rules and punch buffers used by attendance calculation."
        actions={has('shifts', 'create') ? <Button variant="primary" onClick={openCreate}>+ New Shift</Button> : null}
      />

      <Card pad={false}>
        <DataTable columns={columns} rows={data?.rows ?? []} loading={loading} rowKey={(r) => String(r.id)} />
      </Card>

      <div className="grid grid-2">
        <Card>
          <h2>Public Holidays</h2>
          <p className="small muted mt8">Holidays are applied to every employee unless a shift-specific roster says otherwise.</p>
          {has('shifts', 'create') ? (
            <div className="form-grid mt16">
              <DateField label="Date" value={holiday.date} onChange={(v) => setHoliday({ ...holiday, date: v })} />
              <Field label="Holiday name"><Input value={holiday.name} onChange={(e) => setHoliday({ ...holiday, name: e.target.value })} placeholder="e.g. Vijaya Dashami" /></Field>
              <Field label="Type">
                <Select value={holiday.type} onChange={(e) => setHoliday({ ...holiday, type: e.target.value })}>
                  <option value="public">Public</option>
                  <option value="festival">Festival</option>
                  <option value="company">Company</option>
                </Select>
              </Field>
              <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                <Button variant="primary" onClick={addHoliday} disabled={!holiday.name || !holiday.date}>Add holiday</Button>
              </div>
            </div>
          ) : null}
          <div className="table-wrap mt16" style={{ maxHeight: 260 }}>
            <table className="data-table">
              <thead><tr><th>Date</th><th>Name</th><th>Type</th>{has('shifts', 'delete') ? <th /> : null}</tr></thead>
              <tbody>
                {(holidays.data?.rows ?? []).map((h: any) => (
                  <tr key={h.id}>
                    <td>{h.date}</td>
                    <td>{h.name}</td>
                    <td>{h.type}</td>
                    {has('shifts', 'delete') ? (
                      <td><Button size="sm" variant="ghost" onClick={async () => {
                        if (!window.confirm(`Remove holiday ${h.name}?`)) return;
                        try { await api.del(`/holidays/${h.id}`); holidays.reload(); toast.success('Holiday removed'); } catch (err: any) { toast.error(err?.message ?? 'Failed'); }
                      }}>Remove</Button></td>
                    ) : null}
                  </tr>
                ))}
                {(holidays.data?.rows ?? []).length === 0 ? <tr><td colSpan={4} className="table-state">No holidays configured for this year</td></tr> : null}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <h2>How buffers work</h2>
          <div className="small muted mt8" style={{ lineHeight: 1.8 }}>
            <p><strong>In buffer</strong> — how many minutes before shift start are considered part of this shift when matching a punch.</p>
            <p><strong>Out buffer</strong> — how many minutes after shift end are considered part of the shift (especially important for C / night shifts).</p>
            <p>These match the buffer columns in your existing <code>tbl_Shift</code> sheet, and keep punches near midnight with the correct shift.</p>
            <p><strong>Grace</strong> — late-in grace 15 minutes and early-out grace 0 minutes are the current policy defaults and can be set per shift.</p>
          </div>
        </Card>
      </div>

      <Modal open={formOpen} title={editing ? `Edit shift · ${editing.name}` : 'New shift'} onClose={() => setFormOpen(false)} wide
        footer={<><Button onClick={() => setFormOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={save} disabled={!form.code || !form.name}>Save shift</Button></>}>
        <div className="form-step-bar">
          {steps.map((st) => (
            <button
              key={st.key}
              type="button"
              className="form-step-pill"
              title={st.hint}
              onClick={() => document.getElementById(`shift-step-${st.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            >
              <strong>{st.index}</strong> {st.label}
            </button>
          ))}
        </div>
        {steps.map((st) => (
          <div key={st.key} id={`shift-step-${st.key}`} className="form-step-block">
            {st.sections.map((sec) => (
              <div key={sec.key} className="form-section">
                <h3>{sec.title}</h3>
                {sec.hint ? <p className="small muted" style={{ margin: '0 0 8px' }}>{sec.hint}</p> : null}
                <div className="form-layout">
                  {sec.rows.map((r) => (
                    <div
                      key={r.name}
                      className="form-field"
                      style={{ '--span': r.width, display: showIfHolds(form, r.showIf) ? undefined : 'none' } as CSSProperties}
                    >
                      {renderField(r.name, form, setForm)}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))}
      </Modal>
    </div>
  );
}
