import { useMemo, useState } from 'react';
import { api, fmtDate, qs, today } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, Field, Input, Modal, Notice, PageHeader, Select, useToast } from '../ui';

export default function Roster() {
  const toast = useToast();
  const { has } = useAuth();
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today().slice(0, 8) + String(Math.min(28, Number(today().slice(8, 10)) + 7)).padStart(2, '0'));
  const [departmentId, setDepartmentId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const path = useMemo(() => `/roster${qs({ from, to, departmentId, employeeId })}`, [from, to, departmentId, employeeId]);
  const { data, loading, reload } = useFetch<any>(path);
  const meta = useFetch<any>('/employees/options');

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulk, setBulk] = useState({ departmentId: '', shiftId: '', from, to, employeeIds: [] as number[], skipExisting: true });
  const [single, setSingle] = useState({ open: false, employeeId: '', date: from, shiftId: '', isWeekOff: false, note: '' });
  const [busy, setBusy] = useState(false);

  const employeesInDept = useMemo(
    () => (meta.data?.supervisors ?? []).filter((e: any) => !bulk.departmentId || true),
    [meta.data, bulk.departmentId],
  );

  async function saveBulk() {
    setBusy(true);
    try {
      const res = await api.post('/roster/bulk', bulk);
      toast.success(`Roster saved: ${res.inserted} new, ${res.updated} updated, ${res.skipped} skipped`);
      setBulkOpen(false);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Bulk assignment failed'); }
    finally { setBusy(false); }
  }

  async function saveSingle() {
    setBusy(true);
    try {
      await api.post('/roster', { ...single, confirm: true });
      toast.success('Roster entry saved');
      setSingle({ ...single, open: false });
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save roster entry'); }
    finally { setBusy(false); }
  }

  const columns: Column<any>[] = [
    { key: 'date', header: 'Date' },
    { key: 'emp_code', header: 'Employee Code' },
    { key: 'employee_name', header: 'Employee Name' },
    { key: 'department', header: 'Department' },
    { key: 'shift_code', header: 'Shift' },
    { key: 'start_time', header: 'Start' },
    { key: 'end_time', header: 'End' },
    { key: 'is_week_off', header: 'Week Off', render: (r) => (r.is_week_off ? 'Yes' : 'No') },
    { key: 'note', header: 'Note', render: (r) => r.note ?? '' },
    { key: 'actions', header: '', render: (r) => (has('roster', 'delete') ? (
      <Button size="sm" variant="ghost" onClick={async () => {
        if (!window.confirm(`Remove roster for ${r.employee_name} on ${r.date}?`)) return;
        try { await api.del(`/roster/${r.id}`); toast.success('Roster entry removed'); reload(); } catch (err: any) { toast.error(err?.message ?? 'Failed'); }
      }}>Remove</Button>
    ) : null) },
  ];

  return (
    <div className="stack">
      <PageHeader
        title="Shift Roster"
        subtitle="Per-employee shift assignment. Roster overrides the shift master for the assigned date."
        actions={has('roster', 'create') ? (
          <>
            <Button onClick={() => setSingle({ ...single, open: true, date: from })}>+ Single Day</Button>
            <Button variant="primary" onClick={() => setBulkOpen(true)}>Bulk Assign</Button>
          </>
        ) : null}
      />

      <div className="filters">
        <label className="field"><span className="field-label">From</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span className="field-label">To</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="field"><span className="field-label">Department</span>
          <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All</option>
            {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </label>
        <label className="field grow"><span className="field-label">Employee</span>
          <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">All</option>
            {(meta.data?.supervisors ?? []).map((e: any) => <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>)}
          </Select>
        </label>
      </div>

      <Card pad={false}>
        <DataTable columns={columns} rows={data?.rows ?? []} loading={loading} rowKey={(r) => String(r.id)} compact empty="No roster entries in this period" />
      </Card>
      <Notice tone="info">
        Days without a roster entry use the employee's own shift from the employee master. Roster changes are recorded in the audit
        trail, and processed attendance is recalculated when you change a roster and re-run processing.
      </Notice>

      <Modal open={bulkOpen} title="Bulk roster assignment" onClose={() => setBulkOpen(false)} wide
        footer={<><Button onClick={() => setBulkOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={saveBulk} disabled={!bulk.shiftId || !bulk.employeeIds.length}>Assign roster</Button></>}>
        <div className="stack">
          <div className="form-grid">
            <Field label="From date" required><Input type="date" value={bulk.from} onChange={(e) => setBulk({ ...bulk, from: e.target.value })} /></Field>
            <Field label="To date" required><Input type="date" value={bulk.to} onChange={(e) => setBulk({ ...bulk, to: e.target.value })} /></Field>
            <Field label="Shift" required>
              <Select value={bulk.shiftId} onChange={(e) => setBulk({ ...bulk, shiftId: e.target.value })}>
                <option value="">Select shift</option>
                {(meta.data?.shifts ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
              </Select>
            </Field>
            <Field label="Existing entries">
              <Select value={bulk.skipExisting ? 'skip' : 'replace'} onChange={(e) => setBulk({ ...bulk, skipExisting: e.target.value === 'skip' })}>
                <option value="skip">Keep existing</option>
                <option value="replace">Overwrite existing</option>
              </Select>
            </Field>
          </div>
          <Field label={`Employees (${bulk.employeeIds.length} selected)`} required>
            <div className="preview-scroll" style={{ padding: 8 }}>
              <div className="row" style={{ marginBottom: 6 }}>
                <Button size="sm" onClick={() => setBulk({ ...bulk, employeeIds: (meta.data?.supervisors ?? []).map((e: any) => e.id) })}>Select all</Button>
                <Button size="sm" onClick={() => setBulk({ ...bulk, employeeIds: [] })}>Clear</Button>
              </div>
              {(meta.data?.supervisors ?? []).map((e: any) => (
                <label key={e.id} className="small" style={{ display: 'flex', gap: 6, padding: '2px 0' }}>
                  <input
                    type="checkbox"
                    checked={bulk.employeeIds.includes(e.id)}
                    onChange={(ev) => {
                      const next = new Set(bulk.employeeIds);
                      if (ev.target.checked) next.add(e.id);
                      else next.delete(e.id);
                      setBulk({ ...bulk, employeeIds: [...next] });
                    }}
                  />
                  {e.emp_code} · {e.name} {e.designation ? `· ${e.designation}` : ''}
                </label>
              ))}
            </div>
          </Field>
        </div>
      </Modal>

      <Modal open={single.open} title="Single roster entry" onClose={() => setSingle({ ...single, open: false })}
        footer={<><Button onClick={() => setSingle({ ...single, open: false })}>Cancel</Button><Button variant="primary" loading={busy} onClick={saveSingle} disabled={!single.employeeId || !single.shiftId}>Save</Button></>}>
        <div className="form-grid">
          <Field label="Employee" required>
            <Select value={single.employeeId} onChange={(e) => setSingle({ ...single, employeeId: e.target.value })}>
              <option value="">Select employee</option>
              {(meta.data?.supervisors ?? []).map((e: any) => <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>)}
            </Select>
          </Field>
          <Field label="Date" required><Input type="date" value={single.date} onChange={(e) => setSingle({ ...single, date: e.target.value })} /></Field>
          <Field label="Shift" required>
            <Select value={single.shiftId} onChange={(e) => setSingle({ ...single, shiftId: e.target.value })}>
              <option value="">Select shift</option>
              {(meta.data?.shifts ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
            </Select>
          </Field>
          <Field label="Mark as week off">
            <Select value={single.isWeekOff ? '1' : '0'} onChange={(e) => setSingle({ ...single, isWeekOff: e.target.value === '1' })}>
              <option value="0">No</option>
              <option value="1">Yes</option>
            </Select>
          </Field>
          <div style={{ gridColumn: '1 / -1' }}><Field label="Note"><Input value={single.note} onChange={(e) => setSingle({ ...single, note: e.target.value })} /></Field></div>
        </div>
      </Modal>
    </div>
  );
}
