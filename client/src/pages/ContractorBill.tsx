import { useState } from 'react';
import { useFetch } from '../hooks';
import { api, download, money } from '../api';
import { Button, Card, Field, Input, Notice, PageHeader, Select, useToast } from '../ui';
import DashboardStrip from '../components/DashboardStrip';

export default function ContractorBill() {
  const toast = useToast();
  const [contractorId, setContractorId] = useState(1);
  const [bsYear, setBsYear] = useState(2083);
  const [bsMonth, setBsMonth] = useState(8);
  const [data, setData] = useState<any>(null);
  const [billId, setBillId] = useState<number | null>(null);
  const [bill, setBill] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data: strip } = useFetch<any>(`/contractor-bills-strip?contractorId=${contractorId}&bsYear=${bsYear}&bsMonth=${bsMonth}`);

  async function calc() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.get(`/contractor-bills/calculate?contractorId=${contractorId}&bsYear=${bsYear}&bsMonth=${bsMonth}`);
      setData(r);
      toast.success('Bill calculated');
    } catch (err: any) {
      setError(err?.message ?? 'Could not calculate the bill');
      toast.error(err?.message ?? 'Could not calculate the bill');
    } finally {
      setBusy(false);
    }
  }

  async function createBill() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/contractor-bills', { contractorId, bsYear, bsMonth });
      setBillId(r.id);
      await loadBill(r.id);
      toast.success(`Bill #${r.id} created`);
    } catch (err: any) {
      setError(err?.message ?? 'Could not create the bill');
      toast.error(err?.message ?? 'Could not create the bill');
    } finally {
      setBusy(false);
    }
  }

  async function loadBill(id: number) {
    try {
      const r = await api.get(`/contractor-bills/${id}`);
      setBill(r);
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not load the bill');
    }
  }

  async function changeStatus(status: string) {
    if (!billId) return;
    setBusy(true);
    try {
      await api.post(`/contractor-bills/${billId}/status`, { status });
      await loadBill(billId);
      toast.success(`Bill moved to ${status}`);
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not change the bill status');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <DashboardStrip items={strip ? [
        { label: 'Draft', value: strip.draft, to: '/contractor-bill' },
        { label: 'Waiting', value: strip.under, to: '/contractor-bill' },
        { label: 'Verified', value: strip.verified, to: '/contractor-bill' },
        { label: 'Amount waiting', value: money(strip.waiting), to: '/contractor-bill' },
      ] : []} />
      <PageHeader
        title="Contractor Bill"
        subtitle="Calculate, create, verify and export a contractor bill for a month."
        actions={null}
      />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Card>
        <div className="filters" style={{ margin: 0 }}>
          <Field label="Contractor ID">
            <Input type="number" value={contractorId} onChange={(e) => setContractorId(Number(e.target.value) || 1)} />
          </Field>
          <Field label="BS year">
            <Input type="number" value={bsYear} onChange={(e) => setBsYear(Number(e.target.value) || bsYear)} />
          </Field>
          <Field label="BS month">
            <Input type="number" value={bsMonth} onChange={(e) => setBsMonth(Number(e.target.value) || bsMonth)} />
          </Field>
          <Button loading={busy} onClick={calc} disabled={busy}>Calculate</Button>
          <Button variant="primary" loading={busy} onClick={createBill} disabled={busy || !data}>Create bill</Button>
        </div>
      </Card>

      {data && (
        <Card>
          <p>{data.contractor?.name}{data.contractor?.code ? ` (${data.contractor.code})` : ''} · Period: {data.from} to {data.to}</p>
          <p>Workers: {data.workers?.length ?? 0} · Total days: {data.totalDays}{data.mode === 'global' ? null : <> · OT hours: {Number(data.totalOtHours).toFixed(2)}</>}</p>
          {data.mode === 'global' ? (
            <div className="table-wrap">
              <table className="data-table" border={1} cellPadding={4}>
                <thead>
                  <tr><th>Name</th><th>Employee Code</th><th>Designation</th><th>Quantity (days)</th><th>Unit Price</th><th>Amount</th></tr>
                </thead>
                <tbody>
                  {(data.workers ?? []).map((w: any) => (
                    <tr key={w.employeeId}>
                      <td>{w.name}</td><td>{w.empCode}</td><td>{w.designation}</td><td>{w.paidDays}</td><td>{money(w.unitPrice)}</td><td>{money(w.basic)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="table-wrap" style={{ maxHeight: '50vh' }}>
              <table className="data-table" border={1} cellPadding={4}>
                <thead>
                  <tr><th>Code</th><th>Name</th><th>Paid days</th><th>OT hrs</th><th>Basic</th><th>OT amt</th><th>SSF emp</th><th>SSF er</th><th>Gratuity</th><th>Bonus</th><th>SC</th><th>GST</th><th>Total</th></tr>
                </thead>
                <tbody>
                  {(data.workers ?? []).map((w: any) => (
                    <tr key={w.employeeId}>
                      <td>{w.empCode}</td><td>{w.name}</td><td>{w.paidDays}</td><td>{Number(w.otHours).toFixed(2)}</td><td>{money(w.basic)}</td><td>{money(w.otAmount)}</td><td>{money(w.ssfEmployee)}</td><td>{money(w.ssfEmployer)}</td><td>{money(w.gratuity)}</td><td>{money(w.bonus)}</td><td>{money(w.serviceCharge)}</td><td>{money(w.gst)}</td><td>{money(w.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <dl className="kv" style={{ marginTop: 12 }}>
            <dt>Subtotal</dt><dd>{money(data.subtotal)}</dd>
            <dt>Service charge</dt><dd>{money(data.serviceCharge)}</dd>
            <dt>VAT {data.vatPercent ?? 13}%</dt><dd>{money(data.vat)}</dd>
            <dt><strong>Grand total</strong></dt><dd><strong>{money(data.grandTotal)}</strong></dd>
          </dl>
        </Card>
      )}

      {bill && (
        <Card>
          <h2>Bill #{bill.bill.id} · {bill.bill.status}</h2>
          <p className="small muted">Period: {bill.bill.ad_from} to {bill.bill.ad_to} · Workers: {bill.bill.worker_count} · Subtotal: {money(bill.bill.subtotal)} · Service charge: {money(bill.bill.service_charge)} · VAT: {money(bill.bill.vat)} · Total: {money(bill.bill.grand_total)}</p>
          <div className="filters" style={{ margin: '12px 0' }}>
            <Field label="Move to">
              <Select value={bill.bill.status} onChange={(e) => changeStatus(e.target.value)}>
                {['Draft', 'Under Verification', 'Verified', 'Disputed', 'Approved for Payment'].map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            </Field>
            <Button size="sm" onClick={async () => { try { await download(`/contractor-bills/${billId}/excel`, `contractor-bill-${bill.bill.bs_year}-${bill.bill.bs_month}.xlsx`); toast.success('Bill exported to Excel'); } catch (err: any) { toast.error(err?.message ?? 'Export failed'); } }}>Excel</Button>
            <Button size="sm" onClick={async () => { try { await download(`/contractor-bills/${billId}/pdf`, `contractor-bill-${bill.bill.bs_year}-${bill.bill.bs_month}.pdf`); toast.success('Bill exported to PDF'); } catch (err: any) { toast.error(err?.message ?? 'Export failed'); } }}>PDF</Button>
          </div>
        </Card>
      )}
    </div>
  );
}
