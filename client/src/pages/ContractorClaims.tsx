import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, today } from '../api';
import { useDebounced, useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, Input, Notice, PageHeader, Select, StatCard, Tabs, useToast } from '../ui';
import { adToBs, bsDateLabel, bsDateShort, bsMonthName, bsMonthRange, currentBsYearMonth, dualDate } from '../bs';
import DashboardStrip from '../components/DashboardStrip';

export default function ContractorClaims() {
  const toast = useToast();
  const { has } = useAuth();
  const initialBs = currentBsYearMonth();
  const [tab, setTab] = useState<'upload' | 'mismatch'>('upload');
  const [bsYear, setBsYear] = useState(initialBs.year);
  const [bsMonth, setBsMonth] = useState(initialBs.month);
  const bsRange = bsMonthRange(bsYear, bsMonth);
  const [contractorId, setContractorId] = useState('');
  const meta = useFetch<any>('/employees/options');
  const { data: strip } = useFetch<any>(`/contractor-claims/strip?contractorId=${contractorId}&bsYear=${bsYear}&bsMonth=${bsMonth}`);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [mapping, setMapping] = useState<Record<string, number | null>>({});
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const canImport = has('reconciliation', 'import');

  async function readFile(chosen: File, nextMapping?: Record<string, number | null>) {
    if (!contractorId) {
      toast.error('Select a contractor first');
      return;
    }
    const fd = new FormData();
    fd.append('file', chosen);
    fd.append('contractorId', contractorId);
    fd.append('bsYear', String(bsYear));
    fd.append('bsMonth', String(bsMonth));
    if (nextMapping) fd.append('mapping', JSON.stringify(nextMapping));
    setBusy(true);
    try {
      const res = await api.upload('/contractor-claims/preview', fd);
      setPreview(res);
      setMapping(res.mapping);
      setChecked(!!nextMapping || (res.savedMapping && res.complete));
      setResult(null);
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not read the contractor file');
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  async function onChooseFile(chosen: File | null) {
    setFile(chosen);
    setPreview(null);
    setResult(null);
    setChecked(false);
    if (chosen) await readFile(chosen);
  }

  async function checkRows() {
    if (!file) return;
    await readFile(file, mapping);
  }

  async function doImport() {
    if (!file || !preview) return;
    if (!window.confirm(`Import ${preview.ready} row(s) for ${preview.contractorName}?`)) return;
    const fd = new FormData();
    fd.append('file', file);
    fd.append('contractorId', contractorId);
    fd.append('bsYear', String(bsYear));
    fd.append('bsMonth', String(bsMonth));
    fd.append('mapping', JSON.stringify(mapping));
    setBusy(true);
    try {
      const res = await api.upload('/contractor-claims/import', fd);
      setResult(res);
      toast.success(`${res.rows} claim row(s) saved${res.replaced ? ' and the old claim replaced' : ''}`);
      setPreview(null);
      setFile(null);
      setChecked(false);
      const input = document.querySelector<HTMLInputElement>('input[type=file]');
      if (input) input.value = '';
    } catch (err: any) {
      toast.error(err?.message ?? 'Claim import failed. Nothing was saved.');
    } finally {
      setBusy(false);
    }
  }

  const [mContractor, setMContractor] = useState('');
  const [mLocation, setMLocation] = useState('');
  const [mDepartment, setMDepartment] = useState('');
  const [mSearch, setMSearch] = useState('');
  const mDebounced = useDebounced(mSearch);
  const mismatchPath = useMemo(
    () =>
      tab === 'mismatch'
        ? `/attendance/claim-mismatches?${new URLSearchParams({
            bsYear: String(bsYear),
            bsMonth: String(bsMonth),
            ...(mContractor ? { contractorId: mContractor } : {}),
            ...(mLocation ? { workLocation: mLocation } : {}),
            ...(mDepartment ? { departmentId: mDepartment } : {}),
            ...(mDebounced ? { search: mDebounced } : {}),
          }).toString()}`
        : null,
    [tab, bsYear, bsMonth, mContractor, mLocation, mDepartment, mDebounced],
  );
  const mismatch = useFetch<any>(mismatchPath, [mismatchPath]);

  const mismatchColumns: Column<any>[] = [
    {
      key: 'workDate',
      header: 'Date (AD / BS)',
      render: (r) => (
        <span className="nowrap">
          {bsDateLabel(r.workDate)}
          <br />
          <span className="small muted">{r.workDate}</span>
        </span>
      ),
    },
    { key: 'empCode', header: 'Employee Code' },
    { key: 'employeeName', header: 'Employee Name', render: (r) => <Link to={`/employees/${r.employeeId}`}>{r.employeeName}</Link> },
    { key: 'contractor', header: 'Contractor' },
    { key: 'biometric', header: 'Biometric', render: (r) => r.biometric ?? '—' },
    { key: 'manual', header: 'Manual change', render: (r) => r.manual ?? '—' },
    { key: 'claim', header: 'Contractor claim', render: (r) => (r.claim ? <strong>{r.claim}</strong> : 'No row') },
    {
      key: 'claimTimes',
      header: 'Claim IN / OUT · OT',
      render: (r) =>
        r.claim ? `${r.claimIn ?? '—'} / ${r.claimOut ?? '—'}${r.claimOtMinutes !== null ? ` · ${Math.round(r.claimOtMinutes)} min` : ''}` : '—',
    },
    {
      key: 'reasons',
      header: 'Why look at this day',
      render: (r) => <span className="small">{r.reasons.join('. ')}</span>,
    },
  ];

  return (
    <div className="stack">
      
    <DashboardStrip items={strip ? [
        { label: 'Rows uploaded', value: strip.rowsUploaded, to: '/contractor-claims' },
        ...(strip.diffCount !== null ? [{ label: 'Differences', value: strip.diffCount, to: '/contractor-claims' }] : []),
        ...(strip.lastUpload ? [{ label: 'Last upload', value: strip.lastUpload, to: '/contractor-claims' }] : []),
      ] : []} />

      <PageHeader
        title="Contractor Claims"
        subtitle="Upload the contractor's own monthly sheet, save its column layout, and compare it with biometric and manual attendance."
      />
      <p className="small muted">Bill period: {bsYear} {bsMonthName(bsMonth - 1)} 1 to {bsYear} {bsMonthName(bsMonth - 1)} {bsRange.days} ({bsRange.from} to {bsRange.to})</p>
      <Tabs active={tab} onChange={(v) => setTab(v as 'upload' | 'mismatch')} tabs={[{ key: 'upload', label: 'Upload claim' }, { key: 'mismatch', label: 'Mismatch view' }]} />

      <div className="filters">
        <label className="field" style={{ minWidth: 90 }}>
          <span className="field-label">BS year</span>
          <Input type="number" value={bsYear} onChange={(e) => { setBsYear(Number(e.target.value) || bsYear); setPreview(null); setResult(null); }} />
        </label>
        <label className="field">
          <span className="field-label">BS month</span>
          <Select value={bsMonth} onChange={(e) => { setBsMonth(Number(e.target.value)); setPreview(null); setResult(null); }}>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <option key={m} value={m}>{bsMonthName(m - 1)}</option>
            ))}
          </Select>
        </label>
        <label className="field" style={{ minWidth: 90 }}>
          <span className="field-label">AD year</span>
          <Input type="number" value={bsRange.from.slice(0, 4)} onChange={(e) => {
            const y = Number(e.target.value) || Number(bsRange.from.slice(0, 4));
            const m = Number(bsRange.from.slice(5, 7));
            const bs = adToBs(`${y}-${String(m).padStart(2, '0')}-01`);
            const [by, bm] = bs.split('-').map(Number);
            if (by) { setBsYear(by); setBsMonth(bm); }
            setPreview(null); setResult(null);
          }} />
        </label>
        <label className="field">
          <span className="field-label">AD month</span>
          <Select value={bsRange.from.slice(5, 7)} onChange={(e) => {
            const m = Number(e.target.value);
            const y = Number(bsRange.from.slice(0, 4));
            const bs = adToBs(`${y}-${String(m).padStart(2, '0')}-01`);
            const [by, bm] = bs.split('-').map(Number);
            if (by) { setBsYear(by); setBsMonth(bm); }
            setPreview(null); setResult(null);
          }}>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <option key={m} value={String(m).padStart(2, '0')}>{new Date(2024, m - 1, 1).toLocaleString('en-US', { month: 'long' })}</option>
            ))}
          </Select>
        </label>
        {tab === 'upload' ? (
          <>
            <label className="field grow">
              <span className="field-label">Contractor</span>
              <Select value={contractorId} onChange={(e) => { setContractorId(e.target.value); setPreview(null); setResult(null); }}>
                <option value="">Select contractor</option>
                {(meta.data?.contractors ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </label>
            <label className="field grow">
              <span className="field-label">Contractor Excel file</span>
              <input
                className="input"
                type="file"
                accept=".xlsx,.xlsm,.csv,.txt,.xls"
                disabled={!canImport}
                onChange={(e) => onChooseFile(e.target.files?.[0] ?? null)}
              />
            </label>
          </>
        ) : (
          <>
            <label className="field">
              <span className="field-label">Contractor</span>
              <Select value={mContractor} onChange={(e) => setMContractor(e.target.value)}>
                <option value="">All contractors</option>
                {(meta.data?.contractors ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </label>
            <label className="field">
              <span className="field-label">Work location</span>
              <Select value={mLocation} onChange={(e) => setMLocation(e.target.value)}>
                <option value="">All locations</option>
                {(meta.data?.workLocations ?? []).map((w: string) => <option key={w} value={w}>{w}</option>)}
              </Select>
            </label>
            <label className="field">
              <span className="field-label">Department</span>
              <Select value={mDepartment} onChange={(e) => setMDepartment(e.target.value)}>
                <option value="">All departments</option>
                {(meta.data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </label>
            <label className="field grow">
              <span className="field-label">Name or employee code</span>
              <Input value={mSearch} onChange={(e) => setMSearch(e.target.value)} placeholder="Search worker" />
            </label>
          </>
        )}
      </div>

      {tab === 'upload' ? (
        <div className="stack">
          {!canImport ? <Notice tone="warn">Your role can view claims but cannot upload them.</Notice> : null}
          {preview ? (
            <Card>
              <div className="row-between mb16">
                <div>
                  <h2>Map columns · {preview.fileName}</h2>
                  <p className="small muted">
                    Sheet “{preview.sheetName}” · {preview.totalRows} data row(s) · {preview.contractorName}
                  </p>
                </div>
                <Button onClick={() => { setPreview(null); setFile(null); setChecked(false); }}>Choose another file</Button>
              </div>

              <Notice tone={preview.savedMapping ? 'info' : 'warn'}>
                {preview.savedMapping
                  ? 'Saved mapping loaded for this contractor. Check the sample, then import. The next upload of this contractor needs no mapping.'
                  : 'First upload for this contractor. Map the columns once; the mapping is saved after a successful import.'}
              </Notice>

              <div className="grid grid-2 mt16">
                <div>
                  <h3 className="mb8">Column mapping</h3>
                  {preview.fields.map((field: any) => (
                    <div className="map-row" key={field.key}>
                      <span className="map-target">
                        {field.label}
                        {field.required ? <em style={{ color: '#dc2626' }}> *</em> : null}
                      </span>
                      <Select
                        value={mapping[field.key] ?? ''}
                        onChange={(e) => {
                          setMapping({ ...mapping, [field.key]: e.target.value === '' ? null : Number(e.target.value) });
                          setChecked(false);
                        }}
                      >
                        <option value="">— not imported —</option>
                        {preview.headers.map((h: string, i: number) => <option key={i} value={i}>{h}</option>)}
                      </Select>
                    </div>
                  ))}
                  <div className="row mt16">
                    <Button loading={busy} onClick={checkRows} disabled={!file}>Check rows with this mapping</Button>
                  </div>
                </div>
                <div>
                  <h3 className="mb8">Preview</h3>
                  <div className="grid grid-stats" style={{ marginBottom: 10 }}>
                    <div className="stat-card tone-blue"><div className="stat-label">Rows in file</div><div className="stat-value">{preview.totalRows}</div></div>
                    <div className="stat-card tone-green"><div className="stat-label">Ready to save</div><div className="stat-value">{preview.ready}</div></div>
                    <div className="stat-card tone-red"><div className="stat-label">Errors</div><div className="stat-value">{preview.issuesTotal}</div></div>
                  </div>
                  {preview.issues.length ? (
                    <div className="issue-list">
                      {preview.issues.slice(0, 25).map((issue: any, i: number) => <div className="issue" key={i}>Row {issue.row}: {issue.message}</div>)}
                    </div>
                  ) : <p className="small muted">No file errors. Every row matches an employee and the selected month.</p>}
                  <h3 className="mb8 mt16">First rows</h3>
                  <div className="preview-scroll">
                    <table className="data-table table-compact">
                      <thead><tr>{preview.headers.map((h: string, i: number) => <th key={i}>{h}</th>)}</tr></thead>
                      <tbody>
                        {preview.sampleRows.map((row: any[], ri: number) => (
                          <tr key={ri}>{preview.headers.map((_: string, ci: number) => <td key={ci}>{row[ci] instanceof Date ? (row[ci] as Date).toLocaleDateString() : String(row[ci] ?? '')}</td>)}</tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div className="row mt16" style={{ justifyContent: 'flex-end' }}>
                {!checked ? <span className="small muted" style={{ marginRight: 10 }}>Press “Check rows” before import.</span> : null}
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={!checked || preview.ready === 0 || preview.issuesTotal > 0}
                  onClick={doImport}
                >
                  Import {preview.ready} row(s)
                </Button>
              </div>
            </Card>
          ) : null}

          {result ? (
            <Card>
              <h2>Claim saved</h2>
              <p className="mt8">
                {result.rows} row(s) for <strong>{result.contractorName}</strong> in {bsMonthName(result.bsMonth ? result.bsMonth - 1 : 0)} {result.bsYear ?? result.year} ({result.from ?? ''} to {result.to ?? ''}).
                {result.replaced ? ' The earlier claim for this month was replaced.' : ''}
              </p>
              <p className="small muted mt8">The column mapping is saved. Open the next month's file for this contractor and the columns are ready.</p>
              <Button className="mt16" onClick={() => { setResult(null); setTab('mismatch'); }}>Open mismatch view</Button>
            </Card>
          ) : null}

          {!preview && !result ? (
            <Card>
              <h2>Upload a claim</h2>
              <p className="small muted mt8">
                Choose the contractor and month, then the contractor's own Excel or CSV file. .xlsx and .csv are supported; save an old .xls as .xlsx first.
              </p>
              <p className="small muted mt8">
                The file must contain an employee code, a work date and an attendance status. A wrong or missing column shows an error and saves nothing.
              </p>
            </Card>
          ) : null}
        </div>
      ) : (
        <div className="stack">
          <div className="grid grid-stats">
            <StatCard label="Mismatched days" value={mismatch.data?.total ?? 0} tone="amber" />
            <StatCard label="Workers to check" value={mismatch.data?.employeesWithDifference ?? 0} tone="orange" />
            <StatCard label="Days compared" value={mismatch.data?.comparedDays ?? 0} tone="blue" />
            <StatCard label="Claims in month" value={mismatch.data?.claims?.length ?? 0} tone="slate" />
          </div>
          {mismatch.data?.lock?.status === 'locked' ? (
            <Notice tone="warn">This month is locked. This view only reads data and does not change anything.</Notice>
          ) : null}
          {!mismatch.loading && mismatch.data?.claims?.length === 0 ? (
            <Notice tone="info">No contractor claim is uploaded for this month. Upload the claim first.</Notice>
          ) : null}
          {mismatch.data?.rows?.length === 1000 ? <Notice tone="info">Showing the first 1,000 differences. Use the filters to narrow the list.</Notice> : null}
          <Card pad={false}>
            <DataTable
              columns={mismatchColumns}
              rows={mismatch.data?.rows ?? []}
              loading={mismatch.loading}
              rowKey={(r: any) => `${r.employeeId}:${r.workDate}`}
              compact
              empty="No differences for these filters"
            />
          </Card>
        </div>
      )}
    </div>
  );
}
