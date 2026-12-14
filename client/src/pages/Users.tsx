import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, fmtDateTime } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Field, Input, Modal, PageHeader, Select, Tabs, useToast, Spinner } from '../ui';

export default function Users() {
  const toast = useToast();
  const { has, user } = useAuth();
  const [params] = useSearchParams();
  const [tab, setTab] = useState(params.get('tab') || 'users');
  const users = useFetch<any>('/users?pageSize=200');
  const roles = useFetch<any>('/roles');
  const modules = useFetch<any>('/modules');
  const catalog = useFetch<any>('/permissions/catalog');
  const meta = useFetch<any>('/employees/options');

  const [userModal, setUserModal] = useState<{ mode: 'create' | 'edit'; row?: any } | null>(null);
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [userForm, setUserForm] = useState<any>({ username: '', fullName: '', password: '', roleId: '', employeeId: '', email: '', phone: '', isActive: true, scopeContractors: [], scopeLocations: [], scopeDepartments: [] });
  const [pwdModal, setPwdModal] = useState<any>(null);
  const [newPwd, setNewPwd] = useState('');
  const [busy, setBusy] = useState(false);

  const [roleId, setRoleId] = useState('');
  const roleDetail = useFetch<any>(roleId ? `/roles/${roleId}` : null, [roleId]);
  const [perms, setPerms] = useState<Set<string>>(new Set());
  const [roleModules, setRoleModules] = useState<Record<string, boolean>>({});
  const [roleModal, setRoleModal] = useState<any>(null);
  const [roleForm, setRoleForm] = useState({ name: '', description: '', dataScope: 'all', copyFromRoleId: '' });

  useEffect(() => {
    if (roleDetail.data) {
      setPerms(new Set(roleDetail.data.permissions));
      const map: Record<string, boolean> = {};
      for (const m of roleDetail.data.modules) map[m.key] = m.enabled;
      setRoleModules(map);
    }
  }, [roleDetail.data]);

  useEffect(() => {
    if (!roleId && roles.data?.rows?.length) setRoleId(String(roles.data.rows.find((r: any) => !r.is_super_admin)?.id ?? roles.data.rows[0].id));
  }, [roles.data, roleId]);

  async function saveUser() {
    setBusy(true);
    try {
      const payload = { ...userForm, scopeContractors: userForm.scopeContractors ?? [], scopeLocations: userForm.scopeLocations ?? [], scopeDepartments: userForm.scopeDepartments ?? [] };
      if (userModal?.mode === 'edit') await api.put(`/users/${userModal.row.id}`, payload);
      else await api.post('/users', payload);
      toast.success(userModal?.mode === 'edit' ? 'User updated' : 'User created');
      setUserModal(null);
      users.reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save user'); }
    finally { setBusy(false); }
  }

  async function resetPassword() {
    setBusy(true);
    try {
      await api.post(`/users/${pwdModal.id}/reset-password`, { newPassword: newPwd });
      toast.success('Password reset. The user must set a new password at next login.');
      setPwdModal(null);
      setNewPwd('');
    } catch (err: any) { toast.error(err?.message ?? 'Reset failed'); }
    finally { setBusy(false); }
  }

  async function savePermissions() {
    setBusy(true);
    try {
      await api.put(`/roles/${roleId}/permissions`, { permissions: [...perms].map((key) => ({ key })) });
      await api.put(`/roles/${roleId}/modules`, { modules: Object.entries(roleModules).map(([key, enabled]) => ({ key, enabled })) });
      toast.success('Role permissions saved');
      roleDetail.reload();
      roles.reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save permissions'); }
    finally { setBusy(false); }
  }

  async function saveRole() {
    setBusy(true);
    try {
      if (roleModal?.id) await api.put(`/roles/${roleModal.id}`, roleForm);
      else await api.post('/roles', roleForm);
      toast.success('Role saved');
      setRoleModal(null);
      roles.reload();
    } catch (err: any) { toast.error(err?.message ?? 'Could not save role'); }
    finally { setBusy(false); }
  }

  const selectedRole = roles.data?.rows?.find((r: any) => String(r.id) === roleId);

  return (
    <div className="stack">
      <PageHeader
        title="User & Role Management"
        subtitle="Backend-enforced permissions at module and action level. Super Admin controls every role, module and user."
        actions={tab === 'users' && has('users', 'create') ? (
          <Button variant="primary" onClick={() => { setUserForm({ username: '', fullName: '', password: '', roleId: String(roles.data?.rows?.find((r: any) => !r.is_super_admin)?.id ?? ''), employeeId: '', email: '', phone: '', isActive: true, scopeContractors: [], scopeLocations: [], scopeDepartments: [] }); setUserModal({ mode: 'create' }); }}>
            + New User
          </Button>
        ) : null}
      />

      <Tabs active={tab} onChange={setTab} tabs={[{ key: 'users', label: 'Users' }, { key: 'roles', label: 'Roles & Permissions' }, { key: 'modules', label: 'Module Management' }, { key: 'permissiontable', label: 'Permission Table' }]} />

      {tab === 'users' ? (
        <Card pad={false}>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Username</th><th>Full Name</th><th>Role</th><th>Employee</th><th>Status</th><th>Last Login</th><th /></tr></thead>
              <tbody>
                {users.loading ? <tr><td colSpan={7} className="table-state"><Spinner /> Loading…</td></tr> : null}
                {(users.data?.rows ?? []).map((u: any) => (
                  <tr key={u.id}>
                    <td><strong>{u.username}</strong></td>
                    <td>{u.full_name}</td>
                    <td>{u.role_name}</td>
                    <td>{u.emp_code ? `${u.emp_code} · ${u.employee_name}` : '—'}</td>
                    <td><span className={`badge tone-${u.is_active ? 'green' : 'slate'}`}>{u.is_active ? 'active' : 'inactive'}</span></td>
                    <td>{u.last_login_at ? fmtDateTime(u.last_login_at) : 'Never'}</td>
                    <td>
                      <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                        {has('users', 'edit') ? <Button size="sm" onClick={() => {
                          setUserForm({ username: u.username, fullName: u.full_name, password: '', roleId: String(u.role_id), employeeId: u.employee_id ?? '', email: u.email ?? '', phone: u.phone ?? '', isActive: !!u.is_active,
                            scopeContractors: (() => { try { return JSON.parse(u.scope_contractors || '[]'); } catch { return []; } })(),
                            scopeLocations: (() => { try { return JSON.parse(u.scope_locations || '[]'); } catch { return []; } })(),
                            scopeDepartments: (() => { try { return JSON.parse(u.scope_departments || '[]'); } catch { return []; } })(),
                          });
                          setUserModal({ mode: 'edit', row: u });
                        }}>Edit</Button> : null}
                        {has('users', 'manage_users') ? <Button size="sm" variant="ghost" onClick={() => setPwdModal(u)}>Reset password</Button> : null}
                        {has('users', 'delete') && u.id !== user?.id ? (
                          <Button size="sm" variant="ghost" onClick={async () => {
                            if (!window.confirm(`Deactivate ${u.username}?`)) return;
                            try { await api.del(`/users/${u.id}`); toast.success('User deactivated'); users.reload(); } catch (err: any) { toast.error(err?.message ?? 'Failed'); }
                          }}>Deactivate</Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {tab === 'roles' ? (
        <div className="grid" style={{ gridTemplateColumns: '260px 1fr', alignItems: 'start' }}>
          <Card pad={false}>
            <div className="card-header"><h2>Roles</h2>{has('roles', 'create') ? <Button size="sm" onClick={() => { setRoleForm({ name: '', description: '', dataScope: 'all', copyFromRoleId: roleId }); setRoleModal({}); }}>+ New</Button> : null}</div>
            <div style={{ padding: 8 }}>
              {(roles.data?.rows ?? []).map((r: any) => (
                <button key={r.id} className={`nav-link ${roleId === String(r.id) ? 'active' : ''}`} style={{ width: '100%', textAlign: 'left', background: roleId === String(r.id) ? '#e8f2fb' : 'transparent', color: roleId === String(r.id) ? '#0f2740' : '#334155', borderLeftColor: roleId === String(r.id) ? '#1d6fb8' : 'transparent', cursor: 'pointer' }} onClick={() => setRoleId(String(r.id))}>
                  <span style={{ flex: 1 }}>{r.name}</span>
                  <span className="small muted">{r.user_count}</span>
                </button>
              ))}
            </div>
          </Card>

          <Card>
            {roleDetail.data ? (
              <div className="stack">
                <div className="row-between">
                  <div>
                    <h2>{selectedRole?.name}</h2>
                    <p className="small muted">{selectedRole?.description} · Data scope: <strong>{selectedRole?.data_scope}</strong></p>
                  </div>
                  <div className="row">
                    {has('roles', 'edit') && !selectedRole?.is_super_admin ? <Button size="sm" onClick={() => { setRoleForm({ name: selectedRole.name, description: selectedRole.description ?? '', dataScope: selectedRole.data_scope, copyFromRoleId: '' }); setRoleModal(selectedRole); }}>Edit role</Button> : null}
                    {has('roles', 'configure') ? <Button size="sm" variant="primary" loading={busy} onClick={savePermissions} disabled={!!selectedRole?.is_super_admin}>Save permissions</Button> : null}
                  </div>
                </div>
                {selectedRole?.is_super_admin ? <div className="notice notice-info">The Super Admin role always has every permission and cannot be reduced.</div> : null}
                <div className="table-wrap" style={{ maxHeight: '62vh' }}>
                  <table className="data-table matrix-table">
                    <thead>
                      <tr>
                        <th style={{ minWidth: 170 }}>Module / Action</th>
                        <th>Module on</th>
                        {(catalog.data?.actions ?? []).map((a: string) => <th key={a}>{a.replace('_', ' ')}</th>)}
                        <th>All</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(catalog.data?.modules ?? []).map((m: any) => (
                        <tr key={m.key}>
                          <td>{m.name}</td>
                          <td>
                            <input type="checkbox" checked={roleModules[m.key] !== false} onChange={(e) => setRoleModules({ ...roleModules, [m.key]: e.target.checked })} />
                          </td>
                          {(catalog.data?.actions ?? []).map((a: string) => {
                            const allowed = m.actions.includes(a);
                            const key = `${m.key}:${a}`;
                            return (
                              <td key={a}>
                                {allowed ? (
                                  <input type="checkbox" checked={perms.has(key)} disabled={!!selectedRole?.is_super_admin} onChange={(e) => {
                                    const next = new Set(perms);
                                    if (e.target.checked) next.add(key); else next.delete(key);
                                    setPerms(next);
                                  }} />
                                ) : <span className="muted">—</span>}
                              </td>
                            );
                          })}
                          <td>
                            <input type="checkbox" disabled={!!selectedRole?.is_super_admin} checked={m.actions.every((a: string) => perms.has(`${m.key}:${a}`))} onChange={(e) => {
                              const next = new Set(perms);
                              for (const a of m.actions) {
                                if (e.target.checked) next.add(`${m.key}:${a}`); else next.delete(`${m.key}:${a}`);
                              }
                              setPerms(next);
                            }} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : <Spinner />}
          </Card>
        </div>
      ) : null}

      {tab === 'modules' ? (
        <Card pad={false}>
          <div className="card-header"><h2>Application modules</h2><span className="small muted">Disabling a module hides it for every non-Super-Admin role and blocks its API.</span></div>
          <table className="data-table">
            <thead><tr><th>Module</th><th>Key</th><th>Order</th><th>Enabled</th></tr></thead>
            <tbody>
              {(modules.data?.rows ?? []).map((m: any) => (
                <tr key={m.key}>
                  <td>{m.name}</td>
                  <td className="small muted">{m.key}</td>
                  <td>{m.sort_order}</td>
                  <td>
                    <input type="checkbox" checked={!!m.is_enabled} disabled={!has('roles', 'configure') || m.key === 'settings'} onChange={async (e) => {
                      try { await api.put(`/modules/${m.key}`, { isEnabled: e.target.checked }); toast.success('Module updated'); modules.reload(); } catch (err: any) { toast.error(err?.message ?? 'Failed'); }
                    }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      {tab === 'permissiontable' ? (
        <Card>
          <table className="data-table">
            <thead><tr><th>Role</th><th>Can see</th><th>Can do</th></tr></thead>
            <tbody>
              <tr><td>Admin</td><td>Everything</td><td>Everything, including user and role management</td></tr>
              <tr><td>Management</td><td>All modules and reports</td><td>View and approve where allowed; no user or role changes</td></tr>
              <tr><td>Security Head</td><td>Devices, punches, muster for their scope</td><td>View only; no salary, wage or bill changes</td></tr>
              <tr><td>HOD</td><td>Their department only</td><td>Approve OT and employee changes for their department</td></tr>
              <tr><td>HR Administrator</td><td>All HR data in scope</td><td>Full HR edit, approve and lock months</td></tr>
              <tr><td>HR Officer</td><td>All HR data in scope</td><td>Enter and send for approval; no final approve</td></tr>
              <tr><td>Viewer</td><td>Reports and dashboard only</td><td>View only</td></tr>
            </tbody>
          </table>
        </Card>
      ) : null}

      <Modal open={!!userModal} title={userModal?.mode === 'edit' ? `Edit user · ${userModal?.row?.username}` : 'New user'} onClose={() => setUserModal(null)}
        footer={<><Button onClick={() => setUserModal(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={saveUser} disabled={!userForm.fullName || !userForm.roleId || (userModal?.mode === 'create' && (!userForm.username || !userForm.password))}>Save user</Button></>}>
        <div className="form-grid">
          <Field label="Username" required><Input value={userForm.username} disabled={userModal?.mode === 'edit'} onChange={(e) => setUserForm({ ...userForm, username: e.target.value })} /></Field>
          <Field label="Full name" required><Input value={userForm.fullName} onChange={(e) => setUserForm({ ...userForm, fullName: e.target.value })} /></Field>
          {userModal?.mode === 'create' ? (
            <Field label="Temporary password" required hint="At least 8 characters with letters and numbers">
              <Input type="password" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} />
            </Field>
          ) : null}
          <Field label="Role" required>
            <Select value={userForm.roleId} onChange={(e) => setUserForm({ ...userForm, roleId: e.target.value })}>
              <option value="">Select role</option>
              {(roles.data?.rows ?? []).map((r: any) => <option key={r.id} value={r.id} disabled={r.is_super_admin && !user?.isSuperAdmin}>{r.name}</option>)}
            </Select>
          </Field>
          <Field label="Linked employee (optional)">
            <Input placeholder="Search by name or code" value={employeeSearch} onChange={(e) => setEmployeeSearch(e.target.value)} />
            <Select value={userForm.employeeId} onChange={(e) => setUserForm({ ...userForm, employeeId: e.target.value })}>
              <option value="">—</option>
              {(meta.data?.supervisors ?? []).filter((e: any) => `${e.emp_code} ${e.name}`.toLowerCase().includes(employeeSearch.toLowerCase())).map((e: any) => <option key={e.id} value={e.id}>{e.emp_code} · {e.name}</option>)}
            </Select>
          </Field>
          <Field label="Email"><Input value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} /></Field>
          <Field label="Phone"><Input value={userForm.phone} onChange={(e) => setUserForm({ ...userForm, phone: e.target.value })} /></Field>
          {userModal?.mode === 'edit' ? (
            <Field label="Account status">
              <Select value={userForm.isActive ? '1' : '0'} onChange={(e) => setUserForm({ ...userForm, isActive: e.target.value === '1' })}>
                <option value="1">Active</option>
                <option value="0">Inactive</option>
              </Select>
            </Field>
          ) : null}
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label="Scope locations"><div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {['All', 'Factory', 'Mines'].map((loc) => (
                <label key={loc} className="row" style={{ gap: 4 }}>
                  <input type="checkbox" checked={(userForm.scopeLocations ?? []).includes(loc)} onChange={(e) => {
                    const cur = userForm.scopeLocations ?? [];
                    setUserForm({ ...userForm, scopeLocations: e.target.checked ? [...cur, loc] : cur.filter((x: string) => x !== loc) });
                  }} />
                  <span>{loc}</span>
                </label>
              ))}
            </div></Field>
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label="Scope departments"><div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {(meta.data?.departments ?? []).map((d: any) => (
                <label key={d.id} className="row" style={{ gap: 4 }}>
                  <input type="checkbox" checked={(userForm.scopeDepartments ?? []).includes(d.id)} onChange={(e) => {
                    const cur = userForm.scopeDepartments ?? [];
                    setUserForm({ ...userForm, scopeDepartments: e.target.checked ? [...cur, d.id] : cur.filter((x: number) => x !== d.id) });
                  }} />
                  <span>{d.name}</span>
                </label>
              ))}
            </div></Field>
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label="Scope contractors"><div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {(meta.data?.contractors ?? []).map((c: any) => (
                <label key={c.id} className="row" style={{ gap: 4 }}>
                  <input type="checkbox" checked={(userForm.scopeContractors ?? []).includes(c.id)} onChange={(e) => {
                    const cur = userForm.scopeContractors ?? [];
                    setUserForm({ ...userForm, scopeContractors: e.target.checked ? [...cur, c.id] : cur.filter((x: number) => x !== c.id) });
                  }} />
                  <span>{c.name}</span>
                </label>
              ))}
            </div></Field>
          </div>
        </div>
      </Modal>

      <Modal open={!!pwdModal} title={`Reset password · ${pwdModal?.username}`} onClose={() => setPwdModal(null)}
        footer={<><Button onClick={() => setPwdModal(null)}>Cancel</Button><Button variant="danger" loading={busy} onClick={resetPassword}>Reset password</Button></>}>
        <Field label="New temporary password" required hint="The user must change it at next login; all their sessions are ended">
          <Input type="password" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} />
        </Field>
      </Modal>

      <Modal open={!!roleModal} title={roleModal?.id ? `Edit role · ${roleModal.name}` : 'New role'} onClose={() => setRoleModal(null)}
        footer={<><Button onClick={() => setRoleModal(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={saveRole} disabled={!roleForm.name}>Save role</Button></>}>
        <div className="form-grid">
          <Field label="Role name" required><Input value={roleForm.name} onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })} /></Field>
          <Field label="Data scope" hint="own_team = supervisor's team, own_department = department staff">
            <Select value={roleForm.dataScope} onChange={(e) => setRoleForm({ ...roleForm, dataScope: e.target.value })}>
              <option value="all">All employees</option>
              <option value="own_department">Own department only</option>
              <option value="own_team">Own reporting team only</option>
            </Select>
          </Field>
          {!roleModal?.id ? (
            <Field label="Copy permissions from">
              <Select value={roleForm.copyFromRoleId} onChange={(e) => setRoleForm({ ...roleForm, copyFromRoleId: e.target.value })}>
                <option value="">Start empty</option>
                {(roles.data?.rows ?? []).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </Select>
            </Field>
          ) : null}
          <div style={{ gridColumn: '1 / -1' }}><Field label="Description"><Input value={roleForm.description} onChange={(e) => setRoleForm({ ...roleForm, description: e.target.value })} /></Field></div>
        </div>
      </Modal>
    </div>
  );
}
