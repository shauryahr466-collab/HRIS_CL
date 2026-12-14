import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, download, money, qs } from '../api';
import { useDebounced, useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, Field, Input, Notice, PageHeader, Select, StatCard, TextArea, useToast } from '../ui';
import { BS_MONTHS, currentBsYearMonth } from '../bs';

const SIGN_OFF_TONE: Record<string, string> = {
  Draft: 'slate',
  Reviewed: 'blue',
  Locked: 'green',
  Disputed: 'red',
};

export default function BillConclusion() {
  const toast = useToast();
  const navigate = useNavigate();
  const { has } = useAuth();
  const { year: bsYearNow, month: bsMonthNow } = currentBsYearMonth();
  const [contractorId, setContractorId] = useState('');
  const [bsYear, setBsYear] = useState(String(bsYearNow));
  const [bsMonth, setBsMonth] = useState(String(bsMonthNow));
  const [department, setDepartment] = useState('');
  const [change, setChange] = useState('');
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [remark, setRemark] = useState('');
  const [busy, setBusy] = useState(false);

  const contractors = useFetch<any>('/contractors?pageSize=200');
  const path = contractorId
    ? `/bill-conclusion${qs({ contractorId, bsYear, bsMonth, department, change, search: debounced })}`
    : null;
  const { data, loading, reload } = useFetch<any>(path);
  const summary = data?.summary ?? {};
  const rows: any[] = data?.rows ?? [];
  const totals = data?.totals ?? {};
  const signOff: string = data?.signOff ?? 'Draft';
  const canEdit = has('reconciliation', 'edit');
  const locked = signOff === 'Locked';

  const monthText = useMemo(() => {
    const name = BS_MONTHS[Number(bsMonth) - 1] ?? '';
    return `${name} ${bsYear}${data?.from ? ` · AD ${data.from} to ${data.to}` : ''}`;
  }, [bsMonth, bsYear, data?.from, data?.to]);

  async function sign(action: 'review' | 'lock' | 'dispute') {
    if (!remark.trim()) {
      toast.error('Type the reason for this sign-off');
      return;
    }
    setBusy(true);
    try {
      await api.post('/bill-conclusion/signoff', { contractorId, bsYear, bsMonth, action, remark: remark.trim() });
      toast.success(action === 'review' ? 'Conclusion marked Reviewed' : action === 'lock' ? 'Conclusion locked' : 'Conclusion marked Disputed');
      setRemark('');
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save the sign-off');
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<any>[] = [
    { key: 'emp_code', header: 'Code' },
    { key: 'employee_name', header: 'Name' },
    { key: 'department', header: 'Department', render: (r) => r.department || <span className="muted">—</span> },
    { key: 'original_days', header: 'Original days', align: 'right' },
    { key: 'final_days', header: 'Final days', align: 'right' },
    { key: 'days_added', header: 'Added', align: 'right', render: (r) => (r.days_added ? <span className="badge tone-green">+{r.days_added}</span> : <span className="muted">—</span>) },
    { key: 'days_removed', header: 'Removed', align: 'right', render: (r) => (r.days_removed ? <span className="badge tone-red">−{r.days_removed}</span> : <span className="muted">—</span>) },
    { key: 'original_amount', header: 'Original amount', align: 'right', render: (r) => <span className="nowrap">{money(r.original_amount)}</span> },
    { key: 'final_amount', header: 'Final amount', align: 'right', render: (r) => <span className="nowrap">{money(r.final_amount)}</span> },
    {
      key: 'difference',
      header: 'Difference',
      align: 'right',
      render: (r) => (
        <span
          className="nowrap"
          style={{ color: r.difference > 0 ? '#15803d' : r.difference < 0 ? '#b91c1c' : undefined }}
        >
          {r.difference > 0 ? '+' : r.difference < 0 ? '−' : ''}
          {money(Math.abs(r.difference))}
        </span>
      ),
    },
    { key: 'exceptions_open', header: 'Open', align: 'right', render: (r) => (r.exceptions_open ? <span className="badge tone-amber">{r.exceptions_open}</span> : <span className="muted">0</span>) },
    { key: 'sign_off', header: 'Sign-off', render: (r) => <span className={`badge tone-${SIGN_OFF_TONE[r.sign_off] ?? 'slate'}`}>{r.sign_off}</span> },
  ];

  const totalsRow = (
    <tr>
      <td colSpan={3}><strong>Total</strong></td>
      <td className="right"><strong>{totals.original_days ?? 0}</strong></td>
      <td className="right"><strong>{totals.final_days ?? 0}</strong></td>
      <td className="right"><strong>{totals.days_added ?? 0}</strong></td>
      <td className="right"><strong>{totals.days_removed ?? 0}</strong></td>
      <td className="right"><strong>{money(totals.original_amount ?? 0)}</strong></td>
      <td className="right"><strong>{money(totals.final_amount ?? 0)}</strong></td>
      <td className="right"><strong>{money(totals.difference ?? 0)}</strong></td>
      <td className="right"><strong>{totals.exceptions_open ?? 0}</strong></td>
      <td />
    </tr>
  );

  return (
    <div className="stack">
      <PageHeader
        title="Bill Conclusion"
        subtitle="What the three-way check changed in the bill, and in money. Every amount comes from the bill's own calculation."
        actions={
          <>
            <Button onClick={() => data && download(`/bill-conclusion/export${qs({ format: 'xlsx', contractorId, bsYear, bsMonth, department, change, search: debounced })}`, 'bill-conclusion.xlsx')}>Excel</Button>
            <Button onClick={() => data && download(`/bill-conclusion/export${qs({ format: 'pdf', contractorId, bsYear, bsMonth, department, change, search: debounced })}`, 'bill-conclusion.pdf')}>PDF</Button>
            <Button variant="primary" onClick={() => data && download(`/bill-conclusion/analysis-pdf${qs({ contractorId, bsYear, bsMonth })}`, 'analysis-conclusion.pdf')}>
              Analysis &amp; Conclusion
            </Button>
          </>
        }
      />

      <div className="filters">
        <label className="field">
          <span className="field-label">Contractor</span>
          <Select value={contractorId} onChange={(e) => setContractorId(e.target.value)}>
            <option value="">Select contractor</option>
            {(contractors.data?.rows ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">BS year</span>
          <Select value={bsYear} onChange={(e) => setBsYear(e.target.value)}>
            {[bsYearNow - 1, bsYearNow, bsYearNow + 1].map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">BS month</span>
          <Select value={bsMonth} onChange={(e) => setBsMonth(e.target.value)}>
            {BS_MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Department</span>
          <Select value={department} onChange={(e) => setDepartment(e.target.value)}>
            <option value="">All departments</option>
            {(data?.departments ?? []).map((d: string) => <option key={d} value={d}>{d}</option>)}
          </Select>
        </label>
        <label className="field">
          <span className="field-label">Days changed</span>
          <Select value={change} onChange={(e) => setChange(e.target.value)}>
            <option value="">All employees</option>
            <option value="changed">Any day changed</option>
            <option value="added">Days added</option>
            <option value="removed">Days removed</option>
          </Select>
        </label>
        <label className="field grow">
          <span className="field-label">Search</span>
          <Input placeholder="Employee code or name" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </div>

      {!contractorId ? (
        <Notice tone="info">Select a contractor and a BS month to see what the check changed in the bill.</Notice>
      ) : (
        <>
          <div className="small muted">
            {monthText} · {data?.mode === 'global' ? 'Global rule: rate × days ÷ 30, VAT 13%' : 'ISTS rule: day rate, service charge 6.5%, VAT 13%'}
            {data?.hasSavedBill ? ` · saved bill #${data.savedBillId} (${data.billStatus})` : ' · no saved bill for this month'}
          </div>

          <div className="grid grid-stats">
            <div role="button" tabIndex={0} onClick={() => { setChange(''); setDepartment(''); setSearch(''); }} onKeyDown={(e) => e.key === 'Enter' && setChange('')}>
              <StatCard label="Employees processed" value={summary.employees ?? 0} tone="blue" hint="in this month's bill" />
            </div>
            <div role="button" tabIndex={0} onClick={() => navigate(`/cross-verification?contractorId=${contractorId}&bsYear=${bsYear}&bsMonth=${bsMonth}`)} onKeyDown={(e) => e.key === 'Enter' && navigate(`/cross-verification?contractorId=${contractorId}&bsYear=${bsYear}&bsMonth=${bsMonth}`)}>
              <StatCard label="Exceptions found" value={summary.exceptionsFound ?? 0} tone="amber" hint="open the exception queue" />
            </div>
            <div role="button" tabIndex={0} onClick={() => navigate(`/cross-verification?contractorId=${contractorId}&bsYear=${bsYear}&bsMonth=${bsMonth}&status=resolved`)} onKeyDown={(e) => e.key === 'Enter' && navigate(`/cross-verification?contractorId=${contractorId}&bsYear=${bsYear}&bsMonth=${bsMonth}&status=resolved`)}>
              <StatCard label="Resolved / still open" value={`${summary.exceptionsResolved ?? 0} / ${summary.exceptionsOpen ?? 0}`} tone="teal" hint="resolved / open" />
            </div>
            <div role="button" tabIndex={0} onClick={() => setChange('added')} onKeyDown={(e) => e.key === 'Enter' && setChange('added')}>
              <StatCard label="Days added" value={summary.daysAdded ?? 0} tone="green" hint="by corrections" />
            </div>
            <div role="button" tabIndex={0} onClick={() => setChange('removed')} onKeyDown={(e) => e.key === 'Enter' && setChange('removed')}>
              <StatCard label="Days removed" value={summary.daysRemoved ?? 0} tone="red" hint="by corrections" />
            </div>
            <div role="button" tabIndex={0} onClick={() => setChange('')} onKeyDown={(e) => e.key === 'Enter' && setChange('')}>
              <StatCard label="Changed, no total effect" value={summary.daysChangedNoEffect ?? 0} tone="slate" hint="time fixed, paid day same" />
            </div>
            <div role="button" tabIndex={0} onClick={() => setChange('changed')} onKeyDown={(e) => e.key === 'Enter' && setChange('changed')}>
              <StatCard
                label="Net money impact"
                value={`${data?.moneyImpactLabel ?? '0.00'}`}
                tone={(summary.moneyImpact ?? 0) > 0 ? 'green' : (summary.moneyImpact ?? 0) < 0 ? 'red' : 'slate'}
                hint="change in the bill total"
              />
            </div>
          </div>

          <Card>
            <div className="row-between" style={{ flexWrap: 'wrap', gap: 12 }}>
              <div className="stack" style={{ gap: 4 }}>
                <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                  <strong>Sign-off</strong>
                  <span className={`badge tone-${SIGN_OFF_TONE[signOff] ?? 'slate'}`}>{signOff}</span>
                </div>
                <div className="small muted">
                  {data?.signOffDetail?.reviewed_by_name ? `Reviewed by ${data.signOffDetail.reviewed_by_name}. ` : ''}
                  {data?.signOffDetail?.locked_by_name ? `Locked by ${data.signOffDetail.locked_by_name}. ` : ''}
                  {locked ? 'A locked conclusion refuses every further write.' : 'Draft → Reviewed → Locked. Each step needs a reason.'}
                </div>
              </div>
              {canEdit && !locked ? (
                <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <Field label="Reason" hint="Saved with your name and the time.">
                    <TextArea rows={2} maxLength={400} value={remark} onChange={(e) => setRemark(e.target.value)} style={{ minWidth: 280 }} />
                  </Field>
                  <Button variant="secondary" loading={busy} onClick={() => sign('dispute')}>Dispute</Button>
                  <Button variant="secondary" loading={busy} onClick={() => sign('review')} disabled={signOff !== 'Draft' && signOff !== 'Disputed'}>Mark Reviewed</Button>
                  <Button variant="primary" loading={busy} onClick={() => sign('lock')} disabled={signOff !== 'Reviewed'}>Lock</Button>
                </div>
              ) : null}
            </div>
          </Card>

          <Card pad={false}>
            <DataTable
              columns={columns}
              rows={rows}
              loading={loading}
              rowKey={(r) => String(r.employee_id)}
              compact
              empty="No employee for this filter"
              footer={totalsRow}
            />
          </Card>
        </>
      )}
    </div>
  );
}
