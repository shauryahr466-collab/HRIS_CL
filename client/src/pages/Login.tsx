import { FormEvent, useEffect, useState } from 'react';
import { useAuth } from '../auth';
import { Button, Input } from '../ui';
import { api } from '../api';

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
        <div className="row" style={{ marginBottom: 26 }}>
          <div className="brand-mark">A</div>
          <div>
            <strong style={{ color: '#fff', fontSize: 15 }}>{company}</strong>
            <div style={{ fontSize: 11, color: '#8ea9c1', letterSpacing: '0.05em', textTransform: 'uppercase' }}>
              Attendance &amp; Muster Roll System
            </div>
          </div>
        </div>
        <h1>Accurate attendance, from biometric device to monthly muster roll.</h1>
        <p>
          Centralised LAN attendance for factory, mines and office. Records are downloaded from ZKTeco terminals, duplicate
          punches are skipped, daily attendance is reconciled and approved, and the monthly muster roll is generated from
          finalized data.
        </p>
        <div className="login-points">
          {[
            ['ZKTeco integration', 'Pull over LAN or ADMS/PUSH, with configurable sync intervals and full sync logs.'],
            ['No duplicate attendance', 'Deterministic punch fingerprints guarantee each biometric event is stored once.'],
            ['Supervisor to HR workflow', 'Draft, supervisor review, HOD approval, HR verification and a locked final record.'],
            ['Excel in your format', 'Map your existing Excel columns, save the template, and export in the same layout.'],
          ].map(([title, text]) => (
            <div className="login-point" key={title}>
              <span className="login-check">✓</span>
              <span>
                <b>{title}.</b> {text}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="login-panel">
        <form className="login-card" onSubmit={onSubmit}>
          <h2>Sign in</h2>
          <p className="sub">Use the account provided by your HR administrator.</p>
          {error ? <div className="notice notice-danger mb16">{error}</div> : null}
          <label className="field">
            <span className="field-label">Username</span>
            <Input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" placeholder="e.g. hr.officer" />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" placeholder="••••••••" />
          </label>
          <Button type="submit" variant="primary" loading={busy} disabled={!username || !password}>
            Sign in
          </Button>
          <div className="demo-accounts">
            <strong>Demo accounts</strong> (sample data only): <code>admin</code> / <code>Admin@12345</code> · <code>hr</code> /{' '}
            <code>Demo@12345</code> · <code>supervisor</code> / <code>Demo@12345</code>
            <br />
            Change all demo passwords before going live.
          </div>
        </form>
      </div>
    </div>
  );
}
