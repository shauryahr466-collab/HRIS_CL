import { useState } from 'react';
import { api } from '../api';
import { useFetch } from '../hooks';
import { Button, Card, Column, DataTable, Field, Input, Modal, PageHeader, Select, Tabs, useToast } from '../ui';

type Kind =
  | 'departments'
  | 'branches'
  | 'leave-types'
  | 'attendance-codes'
  | 'designations'
  | 'grades'
  | 'employee-categories'
  | 'employee-statuses';

const TABS: Array<{ key: Kind; label: string }> = [
  { key: 'departments', label: 'Departments' },
  { key: 'branches', label: 'Branches' },
  { key: 'leave-types', label: 'Leave Types' },
  { key: 'attendance-codes', label: 'Attendance Codes' },
  { key: 'designations', label: 'Designations' },
  { key: 'grades', label: 'Grades' },
  { key: 'employee-categories', label: 'Employee Categories' },
  { key: 'employee-statuses', label: 'Employee Statuses' },
];

const SINGULAR: Record<Kind, string> = {
  departments: 'department',
  branches: 'branch',
  'leave-types': 'leave type',
  'attendance-codes': 'attendance code',
  designations: 'designation',
  grades: 'grade',
  'employee-categories': 'employment category',
  'employee-statuses': 'employee status',
};

const EMPLOYEE_KINDS: Kind[] = ['designations', 'grades', 'employee-categories', 'employee-statuses'];
const isEmployeeKind = (kind: Kind) => EMPLOYEE_KINDS.includes(kind);

const CATEGORIES = ['present', 'absent', 'off', 'holiday', 'leave', 'exception', 'duty', 'other'];

function emptyForm(kind: Kind): any {
  switch (kind) {
    case 'departments':
      return { code: '', name: '', branchId: '', isActive: true };
    case 'branches':
      return { code: '', name: '', location: '', isActive: true };
    case 'leave-types':
      return { code: '', name: '', isPaid: true, entitlementDays: '0', isActive: true };
    case 'attendance-codes':
      return {
        code: '',
        name: '',
        category: 'present',
        isPresent: true,
        isPaid: true,
        paidFactor: '1',
        color: '#16a34a',
        sortOrder: '100',
        isActive: true,
      };
    default:
      return { code: '', name: '', sortOrder: '100', isActive: true };
  }
}

function formFromRow(kind: Kind, row: any): any {
  switch (kind) {
    case 'departments':
      return { code: row.code, name: row.name, branchId: row.branch_id ? String(row.branch_id) : '', isActive: !!row.is_active };
    case 'branches':
      return { code: row.code, name: row.name, location: row.location ?? '', isActive: !!row.is_active };
    case 'leave-types':
      return {
        code: row.code,
        name: row.name,
        isPaid: !!row.is_paid,
        entitlementDays: String(row.entitlement_days ?? 0),
        isActive: !!row.is_active,
      };
    case 'attendance-codes':
      return {
        code: row.code,
        name: row.name,
        category: row.category,
        isPresent: !!row.is_present,
        isPaid: !!row.is_paid,
        paidFactor: String(row.paid_factor ?? 1),
        color: row.color ?? '#64748b',
        sortOrder: String(row.sort_order ?? 100),
        isActive: !!row.is_active,
      };
    default:
      return { code: row.code, name: row.name, sortOrder: String(row.sort_order ?? 100), isActive: !!row.is_active };
  }
}

/**
 * Master data screen. Only reachable by a Super Admin: the nav item is shown
 * only to that role, the route is guarded here, and every /api/masters endpoint
 * enforces the same rule on the server.
 */
export default function Masters() {
  const toast = useToast();
  const [tab, setTab] = useState<Kind>('departments');
  const [search, setSearch] = useState('');
  const { data, loading, reload } = useFetch<any>(`/masters/${tab}`);
  const branches = useFetch<any>('/masters/branches');
  const [modal, setModal] = useState<{ mode: 'create' | 'edit'; row?: any } | null>(null);
  const [form, setForm] = useState<any>(emptyForm('departments'));
  const [busy, setBusy] = useState(false);

  const rows: any[] = data?.rows ?? [];
  const filteredRows = rows.filter((r) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return `${r.code ?? ''} ${r.name ?? ''}`.toLowerCase().includes(q);
  });

  function exportCsv() {
    const cols = columns.filter((c) => c.key !== 'actions');
    const header = cols.map((c) => c.header).join(',');
    const lines = filteredRows.map((r) =>
      cols.map((c) => `"${String(r[c.key] ?? '').replace(/"/g, '""')}"`).join(','),
    );
    const blob = new Blob([header + '\n' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tab}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(`${filteredRows.length} row(s) exported`);
  }

  function switchTab(next: string) {
    const kind = next as Kind;
    setTab(kind);
    setSearch('');
    setModal(null);
    setForm(emptyForm(kind));
  }

  function openCreate() {
    setForm(emptyForm(tab));
    setModal({ mode: 'create' });
  }

  function openEdit(row: any) {
    setForm(formFromRow(tab, row));
    setModal({ mode: 'edit', row });
  }

  function body() {
    switch (tab) {
      case 'departments':
        return { code: form.code, name: form.name, branchId: form.branchId || null, isActive: !!form.isActive };
      case 'branches':
        return { code: form.code, name: form.name, location: form.location, isActive: !!form.isActive };
      case 'leave-types':
        return {
          code: form.code,
          name: form.name,
          isPaid: !!form.isPaid,
          entitlementDays: form.entitlementDays,
          isActive: !!form.isActive,
        };
      case 'attendance-codes':
        return {
          code: form.code,
          name: form.name,
          category: form.category,
          isPresent: !!form.isPresent,
          isPaid: !!form.isPaid,
          paidFactor: form.paidFactor,
          color: form.color,
          sortOrder: form.sortOrder,
          isActive: !!form.isActive,
        };
      default:
        return { name: form.name, sortOrder: form.sortOrder, isActive: !!form.isActive };
    }
  }

  async function save() {
    if (!modal) return;
    setBusy(true);
    try {
      if (modal.mode === 'create') {
        await api.post(`/masters/${tab}`, body());
        toast.success(`Added ${SINGULAR[tab]}`);
      } else {
        await api.put(`/masters/${tab}/${modal.row.id ?? modal.row.code}`, body());
        toast.success(`Saved ${SINGULAR[tab]}`);
      }
      setModal(null);
      reload();
      if (tab === 'branches') branches.reload();
    } catch (err: any) {
      toast.error(err?.message ?? `Could not save the ${SINGULAR[tab]}`);
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(row: any) {
    try {
      await api.put(`/masters/${tab}/${row.id ?? row.code}`, { isActive: !row.is_active });
      toast.success(row.is_active ? `${SINGULAR[tab]} deactivated` : `${SINGULAR[tab]} activated`);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not change the status');
    }
  }

  async function remove(row: any) {
    const label = isEmployeeKind(tab) ? row.name : `${row.code} · ${row.name}`;
    if (!window.confirm(`Delete ${SINGULAR[tab]} ${label}? This cannot be undone.`)) return;
    try {
      await api.del(`/masters/${tab}/${row.id ?? row.code}`);
      toast.success(`Deleted ${SINGULAR[tab]}`);
      reload();
      if (tab === 'branches') branches.reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not delete this record');
    }
  }

  function actions(row: any) {
    return (
      <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
        <Button size="sm" variant="ghost" onClick={() => openEdit(row)}>Edit</Button>
        <Button size="sm" variant="ghost" onClick={() => toggleActive(row)}>{row.is_active ? 'Deactivate' : 'Activate'}</Button>
        <Button size="sm" variant="ghost" onClick={() => remove(row)}>Delete</Button>
      </div>
    );
  }

  const statusColumn: Column<any> = {
    key: 'is_active',
    header: 'Status',
    render: (r) => (
      <span className={`badge tone-${r.is_active ? 'green' : 'slate'}`}>{r.is_active ? 'Active' : 'Inactive'}</span>
    ),
  };

  const columns: Column<any>[] = (() => {
    switch (tab) {
      case 'departments':
        return [
          { key: 'code', header: 'Code' },
          { key: 'name', header: 'Department' },
          { key: 'branch_name', header: 'Branch', render: (r) => r.branch_name ?? '—' },
          { key: 'employee_count', header: 'Employees', align: 'right' },
          statusColumn,
          { key: 'actions', header: 'Actions', render: actions },
        ];
      case 'branches':
        return [
          { key: 'code', header: 'Code' },
          { key: 'name', header: 'Branch' },
          { key: 'location', header: 'Location', render: (r) => r.location ?? '—' },
          { key: 'department_count', header: 'Departments', align: 'right' },
          { key: 'employee_count', header: 'Employees', align: 'right' },
          statusColumn,
          { key: 'actions', header: 'Actions', render: actions },
        ];
      case 'leave-types':
        return [
          { key: 'code', header: 'Code' },
          { key: 'name', header: 'Leave Type' },
          { key: 'is_paid', header: 'Paid', render: (r) => (r.is_paid ? 'Yes' : 'No') },
          { key: 'entitlement_days', header: 'Entitlement (days)', align: 'right' },
          { key: 'request_count', header: 'Requests', align: 'right' },
          { key: 'balance_count', header: 'Balances', align: 'right' },
          statusColumn,
          { key: 'actions', header: 'Actions', render: actions },
        ];
      case 'attendance-codes':
        return [
          { key: 'code', header: 'Code' },
          { key: 'name', header: 'Name' },
          { key: 'category', header: 'Category' },
          { key: 'is_present', header: 'Present', render: (r) => (r.is_present ? 'Yes' : 'No') },
          { key: 'is_paid', header: 'Paid', render: (r) => (r.is_paid ? 'Yes' : 'No') },
          { key: 'paid_factor', header: 'Paid Factor', align: 'right' },
          { key: 'usage_count', header: 'Days Used', align: 'right' },
          statusColumn,
          { key: 'actions', header: 'Actions', render: actions },
        ];
      default:
        return [
          { key: 'name', header: tab === 'employee-statuses' ? 'Status' : 'Name' },
          { key: 'sort_order', header: 'Order', align: 'right' },
          { key: 'employee_count', header: 'Employees', align: 'right' },
          statusColumn,
          { key: 'actions', header: 'Actions', render: actions },
        ];
    }
  })();

  const check = (key: string, label: string) => (
    <label className="row" style={{ gap: 8, alignItems: 'center' }}>
      <input type="checkbox" checked={!!form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.checked })} />
      <span>{label}</span>
    </label>
  );

  return (
    <div className="stack">
      <PageHeader
        title="Master Data"
        subtitle="Add, edit, activate or delete departments, branches, leave types, attendance codes, designations, grades and employment categories/statuses. Every client reads these from the one central database. Deleting a record is refused while attendance, leave or employee history still uses it — deactivate it instead."
        actions={<Button variant="primary" onClick={openCreate}>+ Add {SINGULAR[tab]}</Button>}
      />
      <Tabs active={tab} onChange={switchTab} tabs={TABS.map((t) => ({ key: t.key, label: t.label }))} />
      <div className="notice notice-info">
        This screen is restricted to the Super Admin. Other roles see these masters only where their own screens use them.
      </div>
      <div className="filters">
        <label className="field grow">
          <span className="field-label">Search</span>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search code or name" />
        </label>
        <Button size="sm" onClick={exportCsv} disabled={filteredRows.length === 0}>Export CSV</Button>
      </div>
      <Card pad={false}>
        <DataTable
          columns={columns}
          rows={filteredRows}
          loading={loading}
          rowKey={(r) => String(r.id ?? r.code)}
          empty={`No ${tab.replace('-', ' ')} yet`}
        />
      </Card>

      <Modal
        open={!!modal}
        title={`${modal?.mode === 'create' ? 'Add' : 'Edit'} ${SINGULAR[tab]}`}
        onClose={() => setModal(null)}
        footer={
          <>
            <Button onClick={() => setModal(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={save} disabled={(isEmployeeKind(tab) ? false : !String(form.code ?? '').trim()) || !String(form.name ?? '').trim()}>
              {modal?.mode === 'create' ? 'Add' : 'Save changes'}
            </Button>
          </>
        }
      >
        <div className="form-grid">
          {isEmployeeKind(tab) ? null : (
            <Field label="Code" required hint={modal?.mode === 'edit' && tab !== 'departments' && tab !== 'branches' ? 'The code cannot be changed after creation' : undefined}>
              <Input
                value={form.code ?? ''}
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                disabled={modal?.mode === 'edit' && tab !== 'departments' && tab !== 'branches'}
              />
            </Field>
          )}
          <Field label="Name" required hint={isEmployeeKind(tab) ? 'Employees already using this value keep it, and see the new label straight away' : undefined}>
            <Input value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          {isEmployeeKind(tab) ? (
            <Field label="Sort order" hint="Lower numbers appear first in employee pickers">
              <Input type="number" value={form.sortOrder ?? '100'} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} />
            </Field>
          ) : null}

          {tab === 'departments' ? (
            <Field label="Branch">
              <Select value={form.branchId ?? ''} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
                <option value="">No branch</option>
                {(branches.data?.rows ?? []).map((b: any) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </Select>
            </Field>
          ) : null}

          {tab === 'branches' ? (
            <Field label="Location">
              <Input value={form.location ?? ''} onChange={(e) => setForm({ ...form, location: e.target.value })} />
            </Field>
          ) : null}

          {tab === 'leave-types' ? (
            <Field label="Annual entitlement (days)" hint="0 means this type is not balance-tracked">
              <Input type="number" min={0} max={1000} step="0.5" value={form.entitlementDays ?? '0'} onChange={(e) => setForm({ ...form, entitlementDays: e.target.value })} />
            </Field>
          ) : null}

          {tab === 'attendance-codes' ? (
            <>
              <Field label="Category">
                <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
              </Field>
              <Field label="Paid factor" hint="1 = full day, 0.5 = half day, 0 = unpaid">
                <Input type="number" min={0} max={10} step="0.5" value={form.paidFactor ?? '1'} onChange={(e) => setForm({ ...form, paidFactor: e.target.value })} />
              </Field>
              <Field label="Colour">
                <Input value={form.color ?? ''} placeholder="#16a34a" onChange={(e) => setForm({ ...form, color: e.target.value })} />
              </Field>
              <Field label="Sort order">
                <Input type="number" value={form.sortOrder ?? '100'} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} />
              </Field>
            </>
          ) : null}

          <div className="row" style={{ gap: 18, gridColumn: '1 / -1', flexWrap: 'wrap' }}>
            {tab === 'leave-types' ? check('isPaid', 'Paid leave') : null}
            {tab === 'attendance-codes' ? check('isPresent', 'Counts as present') : null}
            {tab === 'attendance-codes' ? check('isPaid', 'Paid day') : null}
            {check('isActive', 'Active')}
          </div>
        </div>
      </Modal>
    </div>
  );
}
