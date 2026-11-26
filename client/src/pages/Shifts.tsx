import { useState } from 'react';
import { api, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, Field, Input, Modal, PageHeader, Select, useToast } from '../ui';

const emptyShift = {
  code: '', name: '', startTime: '08:00', endTime: '17:00', breakMinutes: 60, minHours: 8, halfDayHours: 4,
  graceLate: 15, graceEarly: 0, isOvernight: false, otAfter: 30, otEligible: true, weeklyOffs: '6',
  inBuffer: 360, outBuffer: 240, isActive: true,
};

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
              <Field label="Date"><Input type="date" value={holiday.date} onChange={(e) => setHoliday({ ...holiday, date: e.target.value })} /></Field>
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
        <div className="form-grid">
          <Field label="Shift code" required><Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="A" /></Field>
          <Field label="Shift name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="A Shift" /></Field>
          <Field label="Start time" required><Input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></Field>
          <Field label="End time" required><Input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></Field>
          <Field label="Cross day (overnight)">
            <Select value={form.isOvernight ? '1' : '0'} onChange={(e) => setForm({ ...form, isOvernight: e.target.value === '1' })}>
              <option value="0">No</option>
              <option value="1">Yes (ends next day)</option>
            </Select>
          </Field>
          <Field label="Break (minutes)"><Input type="number" value={form.breakMinutes} onChange={(e) => setForm({ ...form, breakMinutes: Number(e.target.value) })} /></Field>
          <Field label="Full day hours"><Input type="number" step="0.5" value={form.minHours} onChange={(e) => setForm({ ...form, minHours: Number(e.target.value) })} /></Field>
          <Field label="Half day hours"><Input type="number" step="0.5" value={form.halfDayHours} onChange={(e) => setForm({ ...form, halfDayHours: Number(e.target.value) })} /></Field>
          <Field label="Late grace (minutes)"><Input type="number" value={form.graceLate} onChange={(e) => setForm({ ...form, graceLate: Number(e.target.value) })} /></Field>
          <Field label="Early-out grace (minutes)"><Input type="number" value={form.graceEarly} onChange={(e) => setForm({ ...form, graceEarly: Number(e.target.value) })} /></Field>
          <Field label="OT after (minutes)" hint="OT only counted beyond shift hours plus this threshold">
            <Input type="number" value={form.otAfter} onChange={(e) => setForm({ ...form, otAfter: Number(e.target.value) })} />
          </Field>
          <Field label="OT eligible">
            <Select value={form.otEligible ? '1' : '0'} onChange={(e) => setForm({ ...form, otEligible: e.target.value === '1' })}>
              <option value="1">Yes</option>
              <option value="0">No</option>
            </Select>
          </Field>
          <Field label="In buffer (minutes)"><Input type="number" value={form.inBuffer} onChange={(e) => setForm({ ...form, inBuffer: Number(e.target.value) })} /></Field>
          <Field label="Out buffer (minutes)"><Input type="number" value={form.outBuffer} onChange={(e) => setForm({ ...form, outBuffer: Number(e.target.value) })} /></Field>
          <Field label="Weekly off days" hint="0=Sun, 1=Mon … 6=Sat; comma separated">
            <Input value={form.weeklyOffs} onChange={(e) => setForm({ ...form, weeklyOffs: e.target.value })} />
          </Field>
          <Field label="Active">
            <Select value={form.isActive ? '1' : '0'} onChange={(e) => setForm({ ...form, isActive: e.target.value === '1' })}>
              <option value="1">Active</option>
              <option value="0">Inactive</option>
            </Select>
          </Field>
        </div>
      </Modal>
    </div>
  );
}
