import { useState } from 'react';
import { useFetch } from '../hooks';
import { api, qs } from '../api';
import { Button, Card, Field, Input, Notice, PageHeader, useToast } from '../ui';

export default function MissedPunches() {
  const toast = useToast();
  const { data, loading, error, reload } = useFetch<any>('/missed-punches');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  async function correct(row: any) {
    const key = `${row.employee_id}-${row.work_date}`;
    const reason = reasons[key] || 'Missed punch corrected';
    setBusy(key);
    try {
      await api.post('/attendance/recon/correct', {
        employeeId: row.employee_id,
        workDate: row.work_date,
        statusCode: 'P',
        reason,
      });
      toast.success('Corrected');
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not correct');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <PageHeader title="Missed Punch Review" subtitle="Completed days with an in punch but no out punch, or an odd number of punches." />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Card>
        {loading ? <p>Loading…</p> : null}
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Employee</th><th>Department</th><th>Date</th><th>Status</th><th>Punches</th><th>First in</th><th>Last out</th><th>Reason</th><th>Action</th></tr>
            </thead>
            <tbody>
              {(data?.rows ?? []).map((r: any) => {
                const key = `${r.employee_id}-${r.work_date}`;
                return (
                  <tr key={key}>
                    <td>{r.emp_code} {r.name}</td>
                    <td>{r.department}</td>
                    <td>{r.work_date}</td>
                    <td>{r.status_code}</td>
                    <td>{r.punch_count}</td>
                    <td>{r.first_in ?? '—'}</td>
                    <td>{r.last_out ?? '—'}</td>
                    <td><Input value={reasons[key] ?? ''} onChange={(e) => setReasons({ ...reasons, [key]: e.target.value })} placeholder="Reason" /></td>
                    <td><Button size="sm" loading={busy === key} onClick={() => correct(r)}>Correct</Button></td>
                  </tr>
                );
              })}
              {(data?.rows ?? []).length === 0 ? <tr><td colSpan={9} className="table-state">No missed punches</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
