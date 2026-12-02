import { FormEvent, useEffect, useState } from 'react';
import { useAuth } from '../auth';
import { Button, Input } from '../ui';
import { api } from '../api';

const MODULES: Array<{ key: string; label: string; color: string }> = [
  { key: 'workforce', label: 'Workforce', color: '#fb7185' },
  { key: 'biometrics', label: 'Biometrics', color: '#38bdf8' },
  { key: 'attendance', label: 'Attendance', color: '#fbbf24' },
  { key: 'leave', label: 'Leave', color: '#34d399' },
  { key: 'payroll', label: 'Payroll OT', color: '#4ade80' },
  { key: 'shifts', label: 'Shifts', color: '#a78bfa' },
  { key: 'devices', label: 'Devices', color: '#fdba74' },
  { key: 'analytics', label: 'Analytics', color: '#22d3ee' },
];

/** Inline icons, so the tiles never depend on an emoji font being installed. */
function ModuleIcon({ name }: { name: string }) {
  const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
      {name === 'workforce' ? (
        <>
          <circle cx="9.5" cy="8" r="3" {...stroke} />
          <path d="M3.8 19c.6-3 2.8-4.7 5.7-4.7s5.1 1.7 5.7 4.7" {...stroke} />
          <circle cx="17.3" cy="9.6" r="2.3" {...stroke} />
          <path d="M16 14.7c2.3.3 3.8 1.8 4.3 4.3" {...stroke} />
        </>
      ) : name === 'biometrics' ? (
        <>
          <path d="M4.8 12a7.2 7.2 0 0 1 14.4 0" {...stroke} />
          <path d="M8 12a4 4 0 0 1 8 0v2.6" {...stroke} />
          <path d="M11.2 15.8V12" {...stroke} />
        </>
      ) : name === 'attendance' ? (
        <>
          <circle cx="12" cy="12" r="8.2" {...stroke} />
          <path d="M12 7.4V12l3.1 2" {...stroke} />
        </>
      ) : name === 'leave' ? (
        <>
          <rect x="3.8" y="5.4" width="16.4" height="14.2" rx="2" {...stroke} />
          <path d="M3.8 10.2h16.4M9 3.4v4M15 3.4v4" {...stroke} />
        </>
      ) : name === 'payroll' ? (
        <>
          <rect x="3.2" y="6" width="17.6" height="12" rx="2" {...stroke} />
          <path d="M3.2 10.4h17.6M7 14.7h3.4" {...stroke} />
        </>
      ) : name === 'shifts' ? (
        <>
          <path d="M20.2 12a8.2 8.2 0 1 1-2.6-6" {...stroke} />
          <path d="M20.4 4.2v4h-4" {...stroke} />
          <path d="M12 8.3V12l2.6 1.7" {...stroke} />
        </>
      ) : name === 'devices' ? (
        <>
          <rect x="4" y="4.2" width="16" height="6.1" rx="1.7" {...stroke} />
          <rect x="4" y="13.7" width="16" height="6.1" rx="1.7" {...stroke} />
          <path d="M7.3 7.2h.01M7.3 16.8h.01M11 7.2h5M11 16.8h5" {...stroke} />
        </>
      ) : (
        <>
          <path d="M4 19.2V4.8M4 19.2h16" {...stroke} />
          <path d="M8 16v-4.8M12.2 16V8.2M16.4 16v-3" {...stroke} />
        </>
      )}
    </svg>
  );
}

export default function Login() {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [company, setCompany] = useState('Attendance Management System');

  useEffect(() => {
    api
      .get<{ companyName: string }>('/auth/app-info')
      .then((info) => setCompany(info.companyName || 'Attendance Management System'))
      .catch(() => undefined);
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username.trim(), password);
    } catch (err: any) {
      setError(err?.message ?? 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-brand">
        <div className="login-brand-head">
          <span className="login-logo" aria-hidden>
            <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M16 3.2 27 7.4v8.2c0 6.3-4.4 11-11 13.2-6.6-2.2-11-6.9-11-13.2V7.4L16 3.2Z" fill="#fff" fillOpacity=".92" />
              <circle cx="16" cy="12.6" r="3.3" fill="#d9482a" />
              <path d="M9.6 23.2c.5-3 3.2-4.8 6.4-4.8s5.9 1.8 6.4 4.8" stroke="#d9482a" strokeWidth="2.4" strokeLinecap="round" />
            </svg>
          </span>
          <div>
            <strong>{company}</strong>
            <span>Workforce operations</span>
          </div>
        </div>

        <div className="login-visual">
          <img src="/login-illustration.jpg" alt="" aria-hidden />
        </div>

        <div className="login-modules">
          {MODULES.map((m) => (
            <div className="login-module" key={m.label}>
              <span className="login-module-icon" style={{ color: m.color }} aria-hidden>
                <ModuleIcon name={m.key} />
              </span>
              <span>{m.label}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="login-panel">
        <form className="login-card" onSubmit={onSubmit}>
          <h2>Sign In</h2>
          <p className="sub">Centralised attendance, muster roll and reconciliation for the plant.</p>
          {error ? <div className="notice notice-danger mb16">{error}</div> : null}
          <label className="field">
            <span className="field-label">Login ID</span>
            <Input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" placeholder="e.g. hr.officer" />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" placeholder="••••••••" />
          </label>
          <Button type="submit" variant="primary" loading={busy} disabled={!username || !password}>
            Sign In
          </Button>
          <p className="login-restricted">
            Restricted company portal. Access is limited to provisioned accounts — contact your System Administrator
            for credentials.
          </p>
        </form>
      </div>
    </div>
  );
}
