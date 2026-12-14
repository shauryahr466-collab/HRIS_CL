import { useState } from 'react';
import { api } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, DataTable, Column, Field, Input, Modal, PageHeader, Select, useToast } from '../ui';

export default function Holidays() {
  const toast = useToast();
  const { has } = useAuth();
  const canEdit = has('shifts', 'create');
  const [year, setYear] = useState(new Date().getFullYear());
  const { data, loading, reload } = useFetch<any>(`/holidays?year=${year}`);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState({ date: '', name: '', nameNp: '', nameEn: '', type: 'public', isPaid: true, locations: 'All' });
  const [busy, setBusy] = useState(false);

  function openNew() { setEditing(null); setForm({ date: '', name: '', nameNp: '', nameEn: '', type: 'public', isPaid: true, locations: 'All' }); setOpen(true); }
  function openEdit(row: any) {
    setEditing(row);
    setForm({ date: row.date, name: row.name, nameNp: row.name_np ?? '', nameEn: row.name_en ?? row.name, type: row.type ?? 'public', isPaid: !!row.is_paid, locations: row.locations ?? 'All' });
    setOpen(true);
  }

  async function save() {
    setBusy(true);
    try {
      if (editing) await api.put(`/holidays/${editing.id}`, form);
      else await api.post('/holidays', form);
      toast.success('Holiday saved');
      setOpen(false);
      reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save holiday'); }
    finally { setBusy(false); }
  }

  async function remove(id: number) {
    if (!window.confirm('Delete this holiday?')) return;
    try { await api.del(`/holidays/${id}`); toast.success('Holiday deleted'); reload(); }
    catch (err: any) { toast.error(err?.message ?? 'Could not delete holiday'); }
  }

  const columns: Column<any>[] = [
    { key: 'date', header: 'Date' },
    { key: 'name', header: 'Name' },
    { key: 'name_np', header: 'Nepali name', render: (r) => r.name_np ?? '' },
    { key: 'name_en', header: 'English name', render: (r) => r.name_en ?? r.name },
    { key: 'type', header: 'Type' },
    { key: 'locations', header: 'Locations', render: (r) => r.locations ?? 'All' },
    { key: 'is_paid', header: 'Paid', render: (r) => (r.is_paid ? 'Yes' : 'No') },
    { key: 'actions', header: '', render: (r) => canEdit ? (
      <div className="row" style={{ gap: 4 }}>
        <Button size="sm" onClick={() => openEdit(r)}>Edit</Button>
        <Button size="sm" variant="ghost" onClick={() => remove(r.id)}>Delete</Button>
      </div>
    ) : null },
  ];

  return (
    <div className="stack">
      <PageHeader title="Holiday Calendar" subtitle="Holidays shown on the roster and the monthly grid. A holiday never removes a punch."
        actions={canEdit ? <Button variant="primary" onClick={openNew}>+ Add Holiday</Button> : null} />
      <div className="filters">
        <label className="field"><span className="field-label">Year</span>
          <Select value={String(year)} onChange={(e) => setYear(Number(e.target.value))}>
            {Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - 2 + i).map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        </label>
      </div>
      <Card pad={false}>
        <DataTable columns={columns} rows={data?.rows ?? []} loading={loading} rowKey={(r) => String(r.id)} empty="No holidays for this year" />
      </Card>
      <Modal open={open} title={editing ? 'Edit holiday' : 'Add holiday'} onClose={() => setOpen(false)} footer={<><Button onClick={() => setOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
        <div className="stack">
          <Field label="Date" required><Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
          <Field label="Name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Name in Nepali"><Input value={form.nameNp} onChange={(e) => setForm({ ...form, nameNp: e.target.value })} /></Field>
          <Field label="Name in English"><Input value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></Field>
          <Field label="Type"><Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}><option value="public">Public</option><option value="company">Company</option><option value="optional">Optional</option></Select></Field>
          <Field label="Locations" hint="All, or comma separated"><Input value={form.locations} onChange={(e) => setForm({ ...form, locations: e.target.value })} /></Field>
          <Field label="Paid"><Select value={form.isPaid ? '1' : '0'} onChange={(e) => setForm({ ...form, isPaid: e.target.value === '1' })}><option value="1">Yes</option><option value="0">No</option></Select></Field>
        </div>
      </Modal>
    </div>
  );
}
