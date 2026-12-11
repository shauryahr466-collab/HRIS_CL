import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, download, qs } from '../api';
import { useFetch, useDebounced } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, Field, Input, Modal, Notice, PageHeader, Pagination, Select, useToast } from '../ui';

const emptyContractor = {
  code: '',
  name: '',
  contactPerson: '',
  phone: '',
  email: '',
  address: '',
  isActive: true,
};

export default function Contractors() {
  const toast = useToast();
  const { has } = useAuth();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search, 350);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<any>(emptyContractor);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, status]);

  const path = `/contractors${qs({ search: debouncedSearch, status, page, pageSize: 50 })}`;
  const { data, loading, reload } = useFetch<any>(path);

  function openCreate() {
    setEditing(null);
    setForm(emptyContractor);
    setFormOpen(true);
  }

  function openEdit(row: any) {
    setEditing(row);
    setForm({
      code: row.code,
      name: row.name,
      contactPerson: row.contact_person ?? '',
      phone: row.phone ?? '',
      email: row.email ?? '',
      address: row.address ?? '',
      isActive: !!row.is_active,
    });
    setFormOpen(true);
  }

  async function save() {
    setBusy(true);
    try {
      if (editing) await api.put(`/contractors/${editing.id}`, form);
      else await api.post('/contractors', form);
      toast.success(editing ? `Contractor "${form.name}" updated` : `Contractor "${form.name}" created`);
      setFormOpen(false);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save the contractor');
    } finally {
      setBusy(false);
    }
  }

  async function deactivate(row: any) {
    if (!window.confirm(`Deactivate ${row.name}? The record stays for history and can be reactivated with Edit.`)) return;
    try {
      await api.del(`/contractors/${row.id}`);
      toast.success(`${row.name} deactivated`);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not deactivate the contractor');
    }
  }

  async function exportExcel() {
    try {
      await download(`/contractors/export${qs({ search: debouncedSearch, status })}`, 'contractors.xlsx');
      toast.success('Contractor list exported');
    } catch (err: any) {
      toast.error(err?.message ?? 'Export failed');
    }
  }

  const columns: Column<any>[] = [
    { key: 'code', header: 'Code', width: 90 },
    { key: 'name', header: 'Contractor', render: (r) => <Link to={`/contractors/${r.id}`} onClick={(e) => e.stopPropagation()}><strong>{r.name}</strong></Link> },
    { key: 'contact_person', header: 'Contact Person', render: (r) => r.contact_person || '—' },
    { key: 'phone', header: 'Phone', render: (r) => r.phone || '—' },
    { key: 'email', header: 'Email', render: (r) => r.email || '—' },
    {
      key: 'is_active',
      header: 'Status',
      render: (r) => (
        <span className={`badge tone-${r.is_active ? 'green' : 'slate'}`}>{r.is_active ? 'Active' : 'Inactive'}</span>
      ),
    },
    {
      key: 'actions',
      header: '',
      render: (r) => (
        <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
          {has('contractors', 'edit') ? <Button size="sm" onClick={(e) => { e.stopPropagation(); openEdit(r); }}>Edit</Button> : null}
          {has('contractors', 'delete') && r.is_active ? (
            <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); deactivate(r); }}>Deactivate</Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="stack">
      <PageHeader
        title="Contractor Master"
        subtitle="The outsource contractors that supply workers to the plant. Active contractors appear in the employee contractor dropdown."
        actions={
          <>
            {has('contractors', 'export') ? <Button onClick={exportExcel}>Export Excel</Button> : null}
            {has('contractors', 'create') ? <Button variant="primary" onClick={openCreate}>+ New Contractor</Button> : null}
          </>
        }
      />

      <Notice tone="info">
        The three contractors from the requirement guide are seeded as inactive drafts. Open each one, check the name and add the contact details, then set it to Active.
      </Notice>

      <Card pad={false}>
        <div className="row" style={{ gap: 10, padding: 12, flexWrap: 'wrap' }}>
          <div className="grow" style={{ minWidth: 220 }}>
            <Field label="Search">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Code, contractor name, contact person or phone"
              />
            </Field>
          </div>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </Field>
        </div>
        <DataTable
          columns={columns}
          rows={data?.rows ?? []}
          loading={loading}
          rowKey={(r) => String(r.id)}
          onRowClick={(r) => navigate(`/contractors/${r.id}`)}
          empty="No contractors match the current filters"
        />
      </Card>

      {(data?.total ?? 0) > 0 ? (
        <Pagination page={data?.page ?? 1} pageSize={data?.pageSize ?? 50} total={data?.total ?? 0} onPage={setPage} />
      ) : null}

      <Modal
        open={formOpen}
        title={editing ? `Edit contractor · ${editing.name}` : 'New contractor'}
        onClose={() => setFormOpen(false)}
        footer={
          <>
            <Button onClick={() => setFormOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={save}
              disabled={!form.code.trim() || !form.name.trim()}
            >
              Save contractor
            </Button>
          </>
        }
      >
        <div className="form-grid">
          <Field label="Contractor code" required hint="Short code, for example ISTS or GSS">
            <Input
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
              placeholder="ISTS"
            />
          </Field>
          <Field label="Contractor name" required>
            <Input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Indra Sarovar Talent Square"
            />
          </Field>
          <Field label="Contact person">
            <Input
              value={form.contactPerson}
              onChange={(e) => setForm({ ...form, contactPerson: e.target.value })}
              placeholder="Supervisor or owner name"
            />
          </Field>
          <Field label="Phone">
            <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="98XXXXXXXX" />
          </Field>
          <Field label="Email">
            <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="Status">
            <Select value={form.isActive ? '1' : '0'} onChange={(e) => setForm({ ...form, isActive: e.target.value === '1' })}>
              <option value="1">Active</option>
              <option value="0">Inactive</option>
            </Select>
          </Field>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label="Address">
              <Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
            </Field>
          </div>
        </div>
      </Modal>
    </div>
  );
}
