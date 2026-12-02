import { FormEvent, useEffect, useRef, useState } from 'react';
import { api, download, fmtDateTime, qs } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Field, Input, Modal, Notice, PageHeader, Select, Tabs, useToast, Spinner } from '../ui';

export default function ImportExport() {
  const toast = useToast();
  const { has } = useAuth();
  const [tab, setTab] = useState('wizard');
  const [kinds, setKinds] = useState<any[]>([]);
  const [kind, setKind] = useState(new URLSearchParams(window.location.search).get('kind') || 'employees');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [mapping, setMapping] = useState<Record<string, number | null>>({});
  const [sheet, setSheet] = useState('');
  const [policy, setPolicy] = useState<'update' | 'skip_existing'>('update');
  const [templates, setTemplates] = useState<any[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const history = useFetch<any>(tab === 'history' ? '/import/batches' : null, [tab]);
  const [batchDetail, setBatchDetail] = useState<any>(null);
  const batchFetch = useFetch<any>(batchDetail ? `/import/batches/${batchDetail.id}` : null, [batchDetail?.id]);

  useEffect(() => {
    api.get('/import/kinds').then((r) => setKinds(r.kinds)).catch(() => undefined);
    api.get('/import/templates').then((r) => setTemplates(r.rows)).catch(() => undefined);
  }, []);

  async function upload(fileToSend: File, sheetName = '') {
    const fd = new FormData();
    fd.append('file', fileToSend);
    fd.append('kind', kind);
    if (sheetName) fd.append('sheet', sheetName);
    setBusy(true);
    try {
      const res = await api.upload('/import/preview', fd);
      setPreview(res);
      setMapping(res.mapping);
      setSheet(res.sheetName);
      setResult(null);
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not read the file');
    } finally {
      setBusy(false);
    }
  }

  async function onFile(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    await upload(file);
  }

  async function commit() {
    if (!preview) return;
    if (!window.confirm(`Import ${preview.ready} record(s) into ${kinds.find((k) => k.key === kind)?.label}? ${preview.rejected} row(s) will be rejected.`)) return;
    setBusy(true);
    try {
      const res = await api.post('/import/commit', {
        fileHash: preview.fileHash, kind, mapping, policy, fileName: preview.fileName,
        templateId: templateId ? Number(templateId) : undefined,
      });
      setResult(res);
      toast.success(`Import finished: ${res.inserted} inserted, ${res.updated} updated, ${res.skipped} skipped, ${res.rejected} rejected`);
      history.reload();
      setPreview(null);
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
    } catch (err: any) {
      toast.error(err?.message ?? 'Import failed');
    } finally {
      setBusy(false);
    }
  }

  async function saveTemplate() {
    const name = window.prompt('Template name (e.g. "Bio export - No./Date Time")');
    if (!name) return;
    try {
      const res = await api.post('/import/templates', { name, kind, mapping });
      toast.success('Mapping template saved');
      setTemplateId(String(res.id));
      const list = await api.get('/import/templates');
      setTemplates(list.rows);
    } catch (err: any) { toast.error(err?.message ?? 'Could not save template'); }
  }

  function applyTemplate(id: string) {
    setTemplateId(id);
    const t = templates.find((x) => String(x.id) === id);
    if (!t) return;
    try {
      setMapping(JSON.parse(t.mapping_json));
      if (t.kind !== kind) setKind(t.kind);
      toast.info(`Template "${t.name}" applied — upload or re-preview to see updated matching`);
    } catch { /* ignore */ }
  }

  const currentKind = kinds.find((k) => k.key === kind);

  return (
    <div className="stack">
      <PageHeader
        title="Excel Import / Export"
        subtitle="Import using your existing Excel columns — map once, save the template, and reuse it every month."
        actions={<>
          <Button onClick={() => download(`/export/employees`, 'employees.xlsx')}>Employee Master</Button>
          <Button onClick={() => download(`/export/attendance${qs({ format: 'xlsx', from: new Date().toISOString().slice(0, 8) + '01', to: new Date().toISOString().slice(0, 10) })}`, 'attendance.xlsx')}>Attendance</Button>
        </>}
      />
      <Tabs active={tab} onChange={setTab} tabs={[{ key: 'wizard', label: 'Import Wizard' }, { key: 'history', label: 'Import History' }, { key: 'templates', label: 'Saved Templates' }]} />

      {tab === 'wizard' ? (
        <div className="stack">
          <div className="wizard-steps">
            {['Choose data type', 'Upload & map columns', 'Review & confirm', 'Result'].map((label, i) => {
              const active = (!preview && !result && i === 0) || (preview && !result && i === 1) || (result && i === 3);
              const done = (preview && i === 0) || (result && i < 3);
              return <div key={label} className={`wizard-step ${active ? 'active' : ''} ${done ? 'done' : ''}`}><span className="step-num">{i + 1}</span>{label}</div>;
            })}
          </div>

          <Card>
            <div className="grid grid-3">
              {kinds.map((k) => (
                <button key={k.key} className={`card card-pad ${kind === k.key ? 'tone-blue' : ''}`} style={{ textAlign: 'left', cursor: 'pointer', borderColor: kind === k.key ? '#1d6fb8' : undefined, boxShadow: kind === k.key ? '0 0 0 2px rgba(29,111,184,0.18)' : undefined }} onClick={() => { setKind(k.key); setPreview(null); setResult(null); }}>
                  <strong>{k.label}</strong>
                  <p className="small muted" style={{ marginTop: 4 }}>{k.description}</p>
                </button>
              ))}
            </div>
          </Card>

          {!preview ? (
            <Card>
              <form onSubmit={onFile} className="stack">
                <h2>Upload {currentKind?.label ?? 'file'}</h2>
                <p className="small muted">Accepted: .xlsx and .csv (legacy .xls must be saved as .xlsx). Maximum 25 MB.</p>
                <div className="row">
                  <input ref={fileInput} className="input" type="file" accept=".xlsx,.xlsm,.csv,.txt,.xls" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                  <Button type="submit" variant="primary" loading={busy} disabled={!file}>Read file</Button>
                </div>
                {templates.length ? (
                  <Field label="Load saved mapping template (optional)">
                    <Select value={templateId} onChange={(e) => applyTemplate(e.target.value)}>
                      <option value="">No template</option>
                      {templates.filter((t) => t.kind === kind).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </Select>
                  </Field>
                ) : null}
                <Notice tone="info">
                  Your company's bio export (<code>Department | Name | No. | Date/Time</code>) and analysis workbook sheets
                  (<code>tbl_Bio</code>, <code>tbl_Master</code>) are recognised automatically. Select the sheet after upload if the file
                  contains several sheets.
                </Notice>
              </form>
            </Card>
          ) : null}

          {preview ? (
            <Card>
              <div className="row-between mb16">
                <div>
                  <h2>Map columns · {preview.fileName}</h2>
                  <p className="small muted">{preview.totalRows} data row(s) found · sheet “{preview.sheetName}”</p>
                </div>
                <div className="row">
                  {preview.sheets.length > 1 ? (
                    <Select value={sheet} onChange={(e) => { setSheet(e.target.value); if (file) upload(file, e.target.value); }} style={{ width: 180 }}>
                      {preview.sheets.map((s: string) => <option key={s} value={s}>{s}</option>)}
                    </Select>
                  ) : null}
                  <Button onClick={() => { setPreview(null); setResult(null); }}>Choose another file</Button>
                </div>
              </div>

              {preview.duplicateFile ? (
                <Notice tone="warn">
                  This exact file was already imported on {fmtDateTime(preview.previousImport?.createdAt)} by {preview.previousImport?.username}
                  {' '}({preview.previousImport?.inserted} inserted, {preview.previousImport?.skipped} skipped). Importing again will safely
                  skip duplicates — existing records are never overwritten silently.
                </Notice>
              ) : null}

              <div className="grid grid-2 mt16">
                <div>
                  <h3 className="mb8">Column mapping</h3>
                  {currentKind?.fields.map((f: any) => (
                    <div className="map-row" key={f.key}>
                      <span className="map-target">{f.label}{f.required ? <em style={{ color: '#dc2626' }}> *</em> : null}</span>
                      <Select
                        value={mapping[f.key] ?? ''}
                        onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value === '' ? null : Number(e.target.value) })}
                      >
                        <option value="">— not imported —</option>
                        {preview.headers.map((h: string, i: number) => <option key={i} value={i}>{h}</option>)}
                      </Select>
                    </div>
                  ))}
                  <div className="row mt16">
                    <Select value={policy} onChange={(e) => setPolicy(e.target.value as any)} style={{ width: 210 }}>
                      <option value="update">Update existing employees (mapped fields)</option>
                      <option value="skip_existing">Skip existing employees</option>
                    </Select>
                    {has('import_export', 'configure') ? <Button onClick={saveTemplate}>Save as template</Button> : null}
                  </div>
                </div>

                <div>
                  <h3 className="mb8">Validation preview</h3>
                  <div className="grid grid-stats" style={{ marginBottom: 10 }}>
                    <div className="stat-card tone-green"><div className="stat-label">Ready</div><div className="stat-value">{preview.ready}</div></div>
                    <div className="stat-card tone-red"><div className="stat-label">Rejected</div><div className="stat-value">{preview.rejected}</div></div>
                    <div className="stat-card tone-blue"><div className="stat-label">Total Rows</div><div className="stat-value">{preview.totalRows}</div></div>
                  </div>
                  {preview.issues.length ? (
                    <div className="issue-list">
                      {preview.issues.slice(0, 60).map((i: any, idx: number) => <div className="issue" key={idx}>Row {i.row}: {i.message}</div>)}
                    </div>
                  ) : <p className="small muted">No validation problems detected.</p>}
                  <h3 className="mb8 mt16">First rows</h3>
                  <div className="preview-scroll">
                    <table className="data-table table-compact">
                      <thead><tr>{preview.headers.map((h: string, i: number) => <th key={i}>{h}</th>)}</tr></thead>
                      <tbody>
                        {preview.sampleRows.map((row: any[], ri: number) => (
                          <tr key={ri}>{preview.headers.map((_: string, ci: number) => <td key={ci}>{row[ci] instanceof Date ? (row[ci] as Date).toLocaleString() : String(row[ci] ?? '')}</td>)}</tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div className="row mt16" style={{ justifyContent: 'flex-end' }}>
                <Button onClick={() => { setPreview(null); setResult(null); }}>Cancel</Button>
                <Button variant="primary" loading={busy} onClick={commit} disabled={preview.ready === 0}>
                  Confirm import of {preview.ready} row(s)
                </Button>
              </div>
            </Card>
          ) : null}

          {result ? (
            <Card>
              <h2>Import completed</h2>
              <div className="grid grid-stats mt16">
                <div className="stat-card tone-green"><div className="stat-label">Inserted</div><div className="stat-value">{result.inserted}</div></div>
                <div className="stat-card tone-teal"><div className="stat-label">Updated</div><div className="stat-value">{result.updated}</div></div>
                <div className="stat-card tone-amber"><div className="stat-label">Duplicates / Skipped</div><div className="stat-value">{result.skipped}</div></div>
                <div className="stat-card tone-red"><div className="stat-label">Rejected</div><div className="stat-value">{result.rejected}</div></div>
              </div>
              {result.issues?.length ? (
                <div className="mt16">
                  <h3>Rejected rows (download or correct and re-upload)</h3>
                  <div className="issue-list">
                    {result.issues.slice(0, 100).map((i: any, idx: number) => <div className="issue" key={idx}>Row {i.row}: {i.message}</div>)}
                  </div>
                </div>
              ) : null}
              <div className="row mt16">
                <Button variant="primary" onClick={() => { setResult(null); setPreview(null); }}>Import another file</Button>
                <Button onClick={() => { setTab('history'); history.reload(); }}>View import history</Button>
              </div>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === 'history' ? (
        <Card pad={false}>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Date</th><th>Type</th><th>File</th><th>Rows</th><th>Inserted</th><th>Updated</th><th>Skipped</th><th>Rejected</th><th>Status</th><th>User</th><th /></tr></thead>
              <tbody>
                {history.loading ? <tr><td colSpan={11} className="table-state"><Spinner /> Loading…</td></tr> : null}
                {(history.data?.rows ?? []).map((r: any) => (
                  <tr key={r.id}>
                    <td>{fmtDateTime(r.created_at)}</td>
                    <td>{r.kind}</td>
                    <td className="small">{r.file_name}</td>
                    <td>{r.total_rows}</td>
                    <td>{r.inserted}</td>
                    <td>{r.updated}</td>
                    <td>{r.skipped}</td>
                    <td>{r.rejected}</td>
                    <td><span className={`badge tone-${r.status === 'committed' ? 'green' : r.status === 'failed' ? 'red' : 'amber'}`}>{r.status}</span></td>
                    <td>{r.username}</td>
                    <td><Button size="sm" onClick={() => setBatchDetail(r)}>Details</Button></td>
                  </tr>
                ))}
                {!history.loading && (history.data?.rows ?? []).length === 0 ? <tr><td colSpan={11} className="table-state">No imports yet</td></tr> : null}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {tab === 'templates' ? (
        <Card>
          <h2>Saved column mappings</h2>
          <p className="small muted mt8">Templates keep your existing Excel column order — no need to change the company format.</p>
          <table className="data-table mt16">
            <thead><tr><th>Name</th><th>Type</th><th>Created</th><th /></tr></thead>
            <tbody>
              {templates.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>{t.kind}</td>
                  <td>{fmtDateTime(t.created_at)}</td>
                  <td>
                    {has('import_export', 'configure') ? (
                      <Button size="sm" variant="ghost" onClick={async () => {
                        if (!window.confirm(`Delete template "${t.name}"?`)) return;
                        try { await api.del(`/import/templates/${t.id}`); setTemplates((prev) => prev.filter((x) => x.id !== t.id)); toast.success('Template deleted'); } catch (err: any) { toast.error(err?.message ?? 'Failed'); }
                      }}>Delete</Button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {templates.length === 0 ? <tr><td colSpan={4} className="table-state">No templates saved yet</td></tr> : null}
            </tbody>
          </table>
        </Card>
      ) : null}

      <Modal open={!!batchDetail} title={`Import batch #${batchDetail?.id ?? ''}`} onClose={() => setBatchDetail(null)} wide
        footer={<>
          {batchFetch.data?.batch ? (
            <Button onClick={() => download(`/import/batches/${batchFetch.data.batch.id}/file`, batchFetch.data.batch.file_name)}>
              Download original file
            </Button>
          ) : null}
          <Button variant="primary" onClick={() => setBatchDetail(null)}>Close</Button>
        </>}>
        {batchFetch.data ? (
          <div className="stack">
            <dl className="kv">
              <dt>File</dt><dd>{batchFetch.data.batch.file_name}</dd>
              <dt>Type</dt><dd>{batchFetch.data.batch.kind}</dd>
              <dt>Imported at</dt><dd>{fmtDateTime(batchFetch.data.batch.created_at)}</dd>
              <dt>By</dt><dd>{batchFetch.data.batch.username}</dd>
              <dt>Counts</dt><dd>{batchFetch.data.batch.inserted} inserted · {batchFetch.data.batch.updated} updated · {batchFetch.data.batch.skipped} skipped · {batchFetch.data.batch.rejected} rejected</dd>
            </dl>
            {batchFetch.data.errors?.length ? (
              <div className="issue-list">{batchFetch.data.errors.map((e: any, i: number) => <div className="issue" key={i}>Row {e.row}: {e.message}</div>)}</div>
            ) : <p className="small muted">No rejected rows.</p>}
          </div>
        ) : <Spinner />}
      </Modal>
    </div>
  );
}
