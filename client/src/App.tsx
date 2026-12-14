import React, { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { useFetch } from './hooks';
import { useRealtimeConnection } from './hooks';
import { api } from './api';
import { Button, Field, Input, Modal, useToast } from './ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Employees from './pages/Employees';
import EmployeeDetail from './pages/EmployeeDetail';
import Contractors from './pages/Contractors';
import ContractorDetail from './pages/ContractorDetail';
import ContractorRules from './pages/ContractorRules';
import Devices from './pages/Devices';
import Biometric from './pages/Biometric';
import Processing from './pages/Processing';
import Reconciliation from './pages/Reconciliation';
import MonthlyReconciliation from './pages/MonthlyReconciliation';
import ContractorClaims from './pages/ContractorClaims';
import ContractorBill from './pages/ContractorBill';
import BillConclusion from './pages/BillConclusion';
import PayrollSheet from './pages/PayrollSheet';
import OvertimeReconciliation from './pages/OvertimeReconciliation';
import AttendanceSheet from './pages/AttendanceSheet';
import CrossVerification from './pages/CrossVerification';
import OTGrid from './pages/OTGrid';
import LateEarly from './pages/LateEarly';
import AttendanceCalendar from './pages/AttendanceCalendar';
import Shifts from './pages/Shifts';
import Roster from './pages/Roster';
import RosterGrid from './pages/RosterGrid';
import Holidays from './pages/Holidays';
import Leaves from './pages/Leaves';
import ForceAttendance from './pages/ForceAttendance';
import Muster from './pages/Muster';
import MissedPunches from './pages/MissedPunches';
import Reports from './pages/Reports';
import ImportExport from './pages/ImportExport';
import Users from './pages/Users';
import Audit from './pages/Audit';
import Backup from './pages/Backup';
import Settings from './pages/Settings';
import Masters from './pages/Masters';

interface NavItem {
  to: string;
  label: string;
  module: string;
  icon: string;
}
interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV: NavGroup[] = [
  {
    label: 'Overview',
    items: [{ to: '/dashboard', label: 'Dashboard', module: 'dashboard', icon: '◫' }],
  },
  {
    label: 'Attendance',
    items: [
      { to: '/biometric', label: 'Biometric Records', module: 'biometric', icon: '⌚' },
      { to: '/attendance-sheet', label: 'Attendance Sheet', module: 'import_export', icon: '📄' },
      { to: '/cross-verification', label: 'Cross Verification', module: 'reconciliation', icon: '🔍' },
      { to: '/processing', label: 'Attendance Processing', module: 'processing', icon: '⚙' },
      { to: '/reconciliation', label: 'Daily Reconciliation', module: 'reconciliation', icon: '☑' },
      { to: '/reconciliation/monthly', label: 'Monthly Reconciliation', module: 'reconciliation', icon: '▦' },
      { to: '/contractor-claims', label: 'Contractor Claims', module: 'reconciliation', icon: '⇪' },
      { to: '/ot-reconciliation', label: 'OT Reconciliation', module: 'ot_reconciliation', icon: '⚖' },
      { to: '/ot-grid', label: 'OT Grid', module: 'ot_reconciliation', icon: '⏱' },
      { to: '/late-early', label: 'Late-In / Early-Out', module: 'late_early', icon: '⏱' },
      { to: '/calendar', label: 'Attendance Calendar', module: 'muster', icon: '🗓' },
      { to: '/muster', label: 'Monthly Muster Roll', module: 'muster', icon: '▦' },
      { to: '/missed-punches', label: 'Missed Punch Review', module: 'muster', icon: '⚠' },
    ],
  },
  {
    label: 'Bills',
    items: [
      { to: '/contractor-bill', label: 'Contractor Bill', module: 'reconciliation', icon: '🧾' },
      { to: '/bill-conclusion', label: 'Bill Conclusion', module: 'reconciliation', icon: '✅' },
    ],
  },
  {
    label: 'Human Resources',
    items: [
      { to: '/contractors', label: 'Contractor Master', module: 'contractors', icon: '🏢' },
      { to: '/contractor-rules', label: 'Contractor Rules', module: 'contractors', icon: '📋' },
      { to: '/employees', label: 'Employee Master', module: 'employees', icon: '👤' },
      { to: '/shifts', label: 'Shift Master', module: 'shifts', icon: '🕘' },
      { to: '/roster', label: 'Shift Roster', module: 'roster', icon: '📅' },
      { to: '/roster-grid', label: 'Roster Grid', module: 'roster', icon: '🗓' },
      { to: '/holidays', label: 'Holiday Calendar', module: 'shifts', icon: '🎉' },
      { to: '/leaves', label: 'Leave Management', module: 'leaves', icon: '📝' },
      { to: '/force-attendance', label: 'Force Attendance', module: 'force_attendance', icon: '✎' },
    ],
  },
  {
    label: 'Devices & Data',
    items: [
      { to: '/devices', label: 'ZKTeco Devices', module: 'devices', icon: '🖧' },
      { to: '/reports', label: 'Attendance Reports', module: 'reports', icon: '📊' },
      { to: '/import-export', label: 'Excel Import / Export', module: 'import_export', icon: '⇅' },
    ],
  },
  {
    label: 'Administration',
    items: [
      { to: '/users', label: 'User Management', module: 'users', icon: '👥' },
      { to: '/users?tab=roles', label: 'Roles & Permissions', module: 'roles', icon: '🛡' },
      { to: '/masters', label: 'Master Data', module: 'masters', icon: '🗂' },
      { to: '/audit', label: 'Audit Trail', module: 'audit', icon: '🧾' },
      { to: '/backup', label: 'Backup & Restore', module: 'backup', icon: '💾' },
      { to: '/settings', label: 'System Configuration', module: 'settings', icon: '⚙' },
    ],
  },
];

function ChangePasswordModal({ open, onClose, forced }: { open: boolean; onClose: () => void; forced?: boolean }) {
  const toast = useToast();
  const { refresh } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (next !== again) {
      setError('New passwords do not match');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/change-password', { currentPassword: current, newPassword: next });
      toast.success('Password changed successfully');
      await refresh();
      setCurrent('');
      setNext('');
      setAgain('');
      onClose();
    } catch (err: any) {
      setError(err?.message ?? 'Could not change password');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={forced ? 'Change your temporary password' : 'Change password'}
      onClose={() => {
        if (!forced) onClose();
      }}
      footer={
        <>
          {!forced ? <Button onClick={onClose}>Cancel</Button> : null}
          <Button variant="primary" loading={busy} onClick={submit} disabled={!current || !next || !again}>
            Update password
          </Button>
        </>
      }
    >
      {forced ? <div className="notice notice-warn mb16">Your account uses a temporary password. Set a new password to continue.</div> : null}
      {error ? <div className="notice notice-danger mb16">{error}</div> : null}
      <div className="stack">
        <Field label="Current password" required>
          <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </Field>
        <Field label="New password" hint="At least 8 characters with letters and numbers" required>
          <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        </Field>
        <Field label="Confirm new password" required>
          <Input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
        </Field>
      </div>
    </Modal>
  );
}

function RequireModule({ module, children }: { module: string; children: React.ReactNode }) {
  const { canSeeModule } = useAuth();
  if (!canSeeModule(module)) {
    return (
      <div className="card card-pad">
        <h2>Access restricted</h2>
        <p className="muted mt8">Your role does not have access to this module. Contact your Super Admin to request access.</p>
      </div>
    );
  }
  return <>{children}</>;
}

function RequireSuperAdmin({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (!user?.isSuperAdmin) {
    return (
      <div className="card card-pad">
        <h2>Access restricted</h2>
        <p className="muted mt8">Master data can only be managed by a Super Admin.</p>
      </div>
    );
  }
  return <>{children}</>;
}

function Shell() {
  const { user, logout, canSeeModule } = useAuth();
  const live = useRealtimeConnection();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const missedCount = useFetch<any>('/missed-punches/count');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('attendance.sidebarCollapsed') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    setMenuOpen(false);
    setProfileOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    try {
      localStorage.setItem('attendance.sidebarCollapsed', sidebarCollapsed ? '1' : '0');
    } catch {
      /* storage is optional */
    }
  }, [sidebarCollapsed]);

  const title =
    NAV.flatMap((g) => g.items).find((i) => location.pathname === i.to.split('?')[0] || location.pathname.startsWith(i.to.split('?')[0] + '/'))?.label ??
    (location.pathname === '/' ? 'Dashboard' : 'Attendance Management');

  useEffect(() => {
    document.title = title ? `${title} — Attendance Management` : 'Attendance Management System';
  }, [title]);

  if (!user) return <Login />;

  const initials = user.fullName
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <div className="app-shell">
      {menuOpen ? <div className="sidebar-backdrop" onClick={() => setMenuOpen(false)} /> : null}
      <aside className={`sidebar ${menuOpen ? 'open' : ''} ${sidebarCollapsed ? 'collapsed' : ''}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">A</div>
          <div className="brand-text">
            <strong>Attendance System</strong>
            <span>Muster &amp; Reconciliation</span>
          </div>
        </div>
        <nav style={{ paddingBottom: 10 }}>
          {NAV.map((group) => {
            const items = group.items.filter((i) => canSeeModule(i.module));
            if (!items.length) return null;
            return (
              <div key={group.label}>
                <div className="nav-group-label">{group.label}</div>
                {items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    title={item.label}
                    aria-label={item.label}
                    className={() => {
                      const base = item.to.split('?')[0];
                      const activePath = location.pathname === base || location.pathname.startsWith(base + '/');
                      const activeQuery = !item.to.includes('?') || location.search.includes(item.to.split('?')[1]);
                      return `nav-link ${activePath && activeQuery ? 'active' : ''}`;
                    }}
                  >
                    <span className="nav-icon" aria-hidden>
                      {item.icon}
                    </span>
                    <span className="nav-label">{item.label}</span>
                    {item.to === '/missed-punches' && (missedCount.data?.count ?? 0) > 0 ? <span className="nav-badge">{missedCount.data.count}</span> : null}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          v1.0.0 · LAN deployment
          <br />
          Role: {user.roleName}
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-btn menu-toggle" onClick={() => setMenuOpen(true)} aria-label="Open menu">
              ☰
            </button>
            <button
              className="icon-btn sidebar-toggle"
              onClick={() => setSidebarCollapsed((v) => !v)}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Minimize sidebar while you work'}
            >
              {sidebarCollapsed ? '»' : '«'}
            </button>
            <span className="topbar-title">{title}</span>
          </div>
          <div className="topbar-right">
            <span className="chip" title={live ? 'Real-time updates connected' : 'Reconnecting to real-time updates'}>
              <span className={`live-dot ${live ? '' : 'off'}`} /> {live ? 'Live' : 'Reconnecting'}
            </span>
            <div style={{ position: 'relative' }}>
              <button className="user-chip" onClick={() => setProfileOpen((v) => !v)}>
                <span className="user-avatar">{initials || 'U'}</span>
                <span style={{ textAlign: 'left' }}>
                  <span style={{ display: 'block', fontWeight: 700, lineHeight: 1.1 }}>{user.fullName}</span>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {user.roleName}
                  </span>
                </span>
                <span className="muted">▾</span>
              </button>
              {profileOpen ? (
                <div
                  className="card"
                  style={{ position: 'absolute', right: 0, top: 42, width: 220, zIndex: 50, padding: 6 }}
                >
                  <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start' }} onClick={() => { setPwOpen(true); setProfileOpen(false); }}>
                    Change password
                  </button>
                  <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', color: '#b91c1c' }} onClick={() => logout()}>
                    Sign out
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </header>

        <main className="page">
          <Routes>
            <Route path="/" element={<Navigate to={user?.employeeId ? `/calendar?employeeId=${user.employeeId}` : '/dashboard'} replace />} />
            <Route path="/dashboard" element={<RequireModule module="dashboard"><Dashboard /></RequireModule>} />
            <Route path="/contractors" element={<RequireModule module="contractors"><Contractors /></RequireModule>} />
            <Route path="/contractors/:id" element={<RequireModule module="contractors"><ContractorDetail /></RequireModule>} />
            <Route path="/contractor-rules" element={<RequireModule module="contractors"><ContractorRules /></RequireModule>} />
            <Route path="/employees" element={<RequireModule module="employees"><Employees /></RequireModule>} />
            <Route path="/employees/:id" element={<RequireModule module="employees"><EmployeeDetail /></RequireModule>} />
            <Route path="/devices" element={<RequireModule module="devices"><Devices /></RequireModule>} />
            <Route path="/biometric" element={<RequireModule module="biometric"><Biometric /></RequireModule>} />
            <Route path="/processing" element={<RequireModule module="processing"><Processing /></RequireModule>} />
            <Route path="/reconciliation" element={<RequireModule module="reconciliation"><Reconciliation /></RequireModule>} />
            <Route path="/reconciliation/monthly" element={<RequireModule module="reconciliation"><MonthlyReconciliation /></RequireModule>} />
            <Route path="/contractor-claims" element={<RequireModule module="reconciliation"><ContractorClaims /></RequireModule>} />
            <Route path="/contractor-bill" element={<RequireModule module="reconciliation"><ContractorBill /></RequireModule>} />
            <Route path="/bill-conclusion" element={<RequireModule module="reconciliation"><BillConclusion /></RequireModule>} />
            <Route path="/payroll-sheet" element={<RequireModule module="reconciliation"><PayrollSheet /></RequireModule>} />
            <Route path="/ot-reconciliation" element={<RequireModule module="ot_reconciliation"><OvertimeReconciliation /></RequireModule>} />
            <Route path="/attendance-sheet" element={<RequireModule module="import_export"><AttendanceSheet /></RequireModule>} />
            <Route path="/cross-verification" element={<RequireModule module="reconciliation"><CrossVerification /></RequireModule>} />
            <Route path="/ot-grid" element={<RequireModule module="ot_reconciliation"><OTGrid /></RequireModule>} />
            <Route path="/late-early" element={<RequireModule module="late_early"><LateEarly /></RequireModule>} />
            <Route path="/shifts" element={<RequireModule module="shifts"><Shifts /></RequireModule>} />
            <Route path="/roster" element={<RequireModule module="roster"><Roster /></RequireModule>} />
            <Route path="/roster-grid" element={<RequireModule module="roster"><RosterGrid /></RequireModule>} />
            <Route path="/holidays" element={<RequireModule module="shifts"><Holidays /></RequireModule>} />
            <Route path="/leaves" element={<RequireModule module="leaves"><Leaves /></RequireModule>} />
            <Route path="/force-attendance" element={<RequireModule module="force_attendance"><ForceAttendance /></RequireModule>} />
            <Route path="/calendar" element={<RequireModule module="muster"><AttendanceCalendar /></RequireModule>} />
            <Route path="/muster" element={<RequireModule module="muster"><Muster /></RequireModule>} />
            <Route path="/missed-punches" element={<RequireModule module="muster"><MissedPunches /></RequireModule>} />
            <Route path="/reports" element={<RequireModule module="reports"><Reports /></RequireModule>} />
            <Route path="/import-export" element={<RequireModule module="import_export"><ImportExport /></RequireModule>} />
            <Route path="/users" element={<RequireModule module="users"><Users /></RequireModule>} />
            <Route path="/audit" element={<RequireModule module="audit"><Audit /></RequireModule>} />
            <Route path="/backup" element={<RequireModule module="backup"><Backup /></RequireModule>} />
            <Route path="/settings" element={<RequireModule module="settings"><Settings /></RequireModule>} />
            <Route path="/masters" element={<RequireSuperAdmin><Masters /></RequireSuperAdmin>} />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </main>
      </div>

      <ChangePasswordModal open={pwOpen} onClose={() => setPwOpen(false)} />
      <ChangePasswordModal open={user.mustChangePassword} onClose={() => undefined} forced />
    </div>
  );
}

class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 30 }}>
          <div className="card card-pad">
            <h2>Something went wrong on this screen</h2>
            <p className="muted mt8">An unexpected error occurred. Please reload the application.</p>
            <button className="btn btn-primary mt16" onClick={() => window.location.reload()}>
              Reload application
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <ErrorBoundary>
      <Shell />
    </ErrorBoundary>
  );
}
