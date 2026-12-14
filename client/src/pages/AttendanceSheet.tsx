import { useMemo, useState } from 'react';
import { api, download, fmtDateTime, qs } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import { Button, Card, Column, DataTable, Field, Input, Modal, Notice, PageHeader, Pagination, Select, StatCard, TextArea, useToast } from '../ui';
import { BS_MONTHS, currentBsYearMonth } from '../bs';

const FIELDS: Array<{ key: string; label: string; required?: boolean }> = [
  { key: 'empCode', label: 'Employee Code', required: true },
  { key: 'date', label: 'Date', required: true },
  { key: 'shift', label: 'Shift' },
  { key: 'inTime', label: 'In Time' },
  { key: 'outTime', label: 'Out Time' },
  { key: 'remarks', label: 'Remarks / Leave Type' },
];

export default function AttendanceSheet() {
  const toast = useToast();
  const { has } = useAuth();
  const { year: bsYearNow, month: bsMonthNow } = currentBsYearMonth();

  const [contractorId, setContractorId] = useState('');
  const [bsYear, setBsYear] = useState(String(bsYearNow));
  const [bsMonth, setBsMonth] = useState(String(bsMonthNow));
  const [file, setFile] = useState<File | null>(null);
  const [pasted, setPasted] = useState('');
  const [mapping, setMapping] = useState<Record<string, number | null> | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [previewFilter, setPreviewFilter] = useState<'' | 'matched' | 'unmatched' | 'bad_date'>('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<any>(null);

  const [search, setSearch] = useState('');
  const [filterContractor, setFilterContractor] = useState('');
  const [filterYear, setFilterYear] = useState('');
  const [filterMonth, setFilterMonth] = useState('');
  const [page, setPage] = useState(1);

  const contractors = useFetch<any>('/contractors?pageSize=200');
  const listPath = useMemo(
    () => `/attendance-sheets${qs({ contractorId: filterContractor, bsYear: filterYear, bsMonth: filterMonth, search, page, pageSize: 25 })}`,
    [filterContractor, filterYear, filterMonth, search, page],
  );
  const list = useFetch<any>(listPath);

  function payload(withMapping: boolean): FormData {
    const form = new FormData();
    form.set('contractorId', contractorId);
    form.set('bsYear', bsYear);
    form.set('bsMonth', bsMonth);
    if (file) form.set('file', file);
    else form.set('rows', pasted);
    if (withMapping && mapping) form.set('mapping', JSON.stringify(mapping));
    return form;
  }

  async function readSheet(nextMapping?: Record<string, number | null>) {
    if (!contractorId) {
      toast.error('Select the contractor this sheet belongs to');
      return;
    }
    if (!file && !pasted.trim()) {
      toast.error('Choose a file or paste rows from Excel');
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.set('contractorId', contractorId);
      form.set('bsYear', bsYear);
      form.set('bsMonth', bsMonth);
      if (file) form.set('file', file);
      else form.set('rows', pasted);
      if (nextMapping ?? mapping) form.set('mapping', JSON.stringify(nextMapping ?? mapping));
      const res = await api.upload<any>('/attendance-sheets/preview', form);
      setPreview(res);
      setMapping(res.mapping);
      setPreviewFilter('');
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not read the sheet');
    } finally {
      setBusy(false);
    }
  }

  async function changeMapping(key: string, value: string) {
    const next = { ...(mapping ?? {}), [key]: value === '' ? null : Number(value) };
    setMapping(next);
    await readSheet(next);
  }

  async function saveSheet() {
    if (!preview) return;
    setSaving(true);
    try {
      const res = await api.upload<any>('/attendance-sheets', payload(true));
      toast.success(
        `Sheet saved: ${res.matched} of ${res.totalRows} row(s) matched the employee master.`,
      );
      setPreview(null);
      setFile(null);
      setPasted('');
      list.reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save the sheet');
    } finally {
      setSaving(false);
    }
  }

  async function openSheet(id: number) {
    try {
      setDetail(await api.get<any>(`/attendance-sheets/${id}`));
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not open the sheet');
    }
  }

  const contractorRows: any[] = contractors.data?.rows ?? [];
  const previewRows: any[] = preview?.rows ?? [];
  const shownPreview = previewFilter ? previewRows.filter((r) => r.status === previewFilter) : previewRows;

  const previewColumns: Column<any>[] = [
    { key: 'rowNo', header: 'Row', align: 'right', width: 60 },
    { key: 'empCode', header: 'Employee Code' },
    { key: 'employeeName', header: 'Employee Name' },
    {
      key: 'bsDate',
      header: 'Date (BS / AD)',
      render: (r) => (r.bsDate ? <span className="nowrap">{r.bsDate}<br /><span className="small muted">{r.workDate}</span></span> : <span className="badge tone-red">bad date</span>),
    },
    { key: 'shift', header: 'Shift' },
    { key: 'inTime', header: 'In Time' },
    { key: 'outTime', header: 'Out Time' },
    { key: 'remarks', header: 'Remarks' },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <span className={`badge tone-${r.status === 'matched' ? 'green' : r.status === 'unmatched' ? 'amber' : 'red'}`}>{r.status === 'matched' ? 'Matched' : r.status === 'unmatched' ? 'Unmatched' : 'Bad date'}</span>,
    },
    { key: 'problem', header: 'Problem', render: (r) => <span className="small muted">{r.problem || '—'}</span> },
  ];

  const listColumns: Column<any>[] = [
    { key: 'period', header: 'BS Month', render: (r) => `${r.bs_year}-${String(r.bs_month).padStart(2, '0')}` },
    { key: 'contractor_name', header: 'Contractor' },
    { key: 'file_name', header: 'File', render: (r) => r.file_name || '—' },
    { key: 'row_count', header: 'Rows', align: 'right' },
    { key: 'matched', header: 'Matched', align: 'right' },
    { key: 'unmatched', header: 'Unmatched', align: 'right' },
    { key: 'bad_dates', header: 'Bad dates', align: 'right' },
    { key: 'is_current', header: 'Status', render: (r) => <span className={`badge tone-${r.is_current ? 'green' : 'slate'}`}>{r.is_current ? 'Current' : 'Replaced'}</span> },
    { key: 'username', header: 'Uploaded by', render: (r) => r.username || '—' },
    { key: 'uploaded_at', header: 'Uploaded at', render: (r) => fmtDateTime(r.uploaded_at) },
    { key: 'actions', header: '', render: (r) => <Button size="sm" variant="ghost" onClick={() => openSheet(r.id)}>View</Button> },
  ];

  return (
    <div className="stack">
      <PageHeader
        title="Attendance Sheet"
        subtitle="One sheet for the whole factory, per BS month and contractor. The department is only a column; the sheet is never split by department."
        actions={
          <>
            <Button onClick={() => download(`/attendance-sheets/export${qs({ format: 'xlsx', contractorId: filterContractor, bsYear: filterYear, bsMonth: filterMonth, search })}`, 'attendance-sheets.xlsx')}>
              Excel
            </Button>
            <Button onClick={() => download(`/attendance-sheets/export${qs({ format: 'pdf', contractorId: filterContractor, bsYear: filterYear, bsMonth: filterMonth, search })}`, 'attendance-sheets.pdf')}>
              PDF
            </Button>
          </>
        }
      />

      {has('import_export', 'import') ? (
        <Card>
          <h2>Upload a sheet</h2>
          <div className="form-grid">
            <Field label="Contractor" required>
              <Select value={contractorId} onChange={(e) => { setContractorId(e.target.value); setPreview(null); }}>
                <option value="">Select contractor</option>
                {contractorRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="BS year" required>
              <Select value={bsYear} onChange={(e) => { setBsYear(e.target.value); setPreview(null); }}>
                {[bsYearNow - 1, bsYearNow, bsYearNow + 1].map((y) => <option key={y} value={y}>{y}</option>)}
              </Select>
            </Field>
            <Field label="BS month" required>
              <Select value={bsMonth} onChange={(e) => { setBsMonth(e.target.value); setPreview(null); }}>
                {BS_MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
              </Select>
            </Field>
          </div>

          <Field label="Sheet file" hint=".xlsx, .csv or .xls. The first row must be the header.">
            <Input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPreview(null); }} />
          </Field>

          <Field label="Or paste rows from Excel" hint="Paste with the header row first. Tabs or commas both work.">
            <TextArea rows={4} value={pasted} onChange={(e) => { setPasted(e.target.value); setPreview(null); }} placeholder="Code	Date	Shift	In	Out	Remarks" />
          </Field>

          <div className="row">
            <Button variant="primary" loading={busy} onClick={() => readSheet()}>Read sheet</Button>
            {preview ? <Button onClick={() => { setPreview(null); setMapping(null); }}>Clear preview</Button> : null}
          </div>

          {preview ? (
            <div className="stack mt16">
              <h3>Column mapping</h3>
              <div className="small muted">Mapping is remembered for this contractor and month.</div>
              <div className="form-grid">
                {FIELDS.map((f) => (
                  <Field key={f.key} label={f.label} required={f.required}>
                    <Select value={mapping?.[f.key] ?? ''} onChange={(e) => changeMapping(f.key, e.target.value)}>
                      <option value="">— not used —</option>
                      {(preview.headers ?? []).map((h: string, i: number) => <option key={`${h}-${i}`} value={i}>{h}</option>)}
                    </Select>
                  </Field>
                ))}
              </div>

              <div className="grid grid-stats">
                <div role="button" tabIndex={0} onClick={() => setPreviewFilter('')} onKeyDown={(e) => e.key === 'Enter' && setPreviewFilter('')}>
                  <StatCard label="Rows" value={preview.totalRows} hint="in this sheet" tone="blue" />
                </div>
                <div role="button" tabIndex={0} onClick={() => setPreviewFilter('matched')} onKeyDown={(e) => e.key === 'Enter' && setPreviewFilter('matched')}>
                  <StatCard label="Matched" value={preview.matched} hint="employee code found" tone="green" />
                </div>
                <div role="button" tabIndex={0} onClick={() => setPreviewFilter('unmatched')} onKeyDown={(e) => e.key === 'Enter' && setPreviewFilter('unmatched')}>
                  <StatCard label="Unmatched" value={preview.unmatched} hint="code not found" tone="amber" />
                </div>
                <div role="button" tabIndex={0} onClick={() => setPreviewFilter('bad_date')} onKeyDown={(e) => e.key === 'Enter' && setPreviewFilter('bad_date')}>
                  <StatCard label="Bad dates" value={preview.badDates} hint="not a BS or AD date" tone="red" />
                </div>
              </div>

              {preview.unmatched ? (
                <Notice tone="warn">
                  <strong>{preview.unmatched} row(s) have an employee code that is not in the master.</strong>
                  <div className="small">
                    {preview.unmatchedList.map((u: any) => `row ${u.rowNo}: ${u.empCode || '(empty)'}`).join(' · ')}
                  </div>
                </Notice>
              ) : null}

              <div>
                <strong>Preview</strong>
                <span className="small muted"> — nothing is saved until you press Save sheet.</span>
              </div>
              <Card pad={false}>
                <DataTable columns={previewColumns} rows={shownPreview} rowKey={(r) => String(r.rowNo)} compact empty="No rows in this view" />
              </Card>

              <div className="row">
                <Button variant="primary" loading={saving} onClick={saveSheet}>
                  Save sheet ({preview.matched} matched row(s))
                </Button>
                <span className="small muted">A second upload of the same month replaces this one; the old sheet stays in the audit trail.</span>
              </div>
            </div>
          ) : null}
        </Card>
      ) : (
        <Notice tone="warn">Your role can view the attendance sheets but not upload them.</Notice>
      )}

      <Card pad={false}>
        <div className="filters" style={{ border: 0, marginBottom: 0 }}>
          <label className="field">
            <span className="field-label">Contractor</span>
            <Select value={filterContractor} onChange={(e) => { setFilterContractor(e.target.value); setPage(1); }}>
              <option value="">All</option>
              {contractorRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </label>
          <label className="field">
            <span className="field-label">BS year</span>
            <Select value={filterYear} onChange={(e) => { setFilterYear(e.target.value); setPage(1); }}>
              <option value="">All</option>
              {[bsYearNow - 1, bsYearNow, bsYearNow + 1].map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
          </label>
          <label className="field">
            <span className="field-label">BS month</span>
            <Select value={filterMonth} onChange={(e) => { setFilterMonth(e.target.value); setPage(1); }}>
              <option value="">All</option>
              {BS_MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
            </Select>
          </label>
          <label className="field grow">
            <span className="field-label">Search</span>
            <Input placeholder="File name, uploader or contractor" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </label>
        </div>
        <DataTable columns={listColumns} rows={list.data?.rows ?? []} loading={list.loading} rowKey={(r) => String(r.id)} empty="No attendance sheet uploaded yet" />
        <div style={{ padding: '0 12px' }}>
          <Pagination page={list.data?.page ?? 1} pageSize={list.data?.pageSize ?? 25} total={list.data?.total ?? 0} onPage={setPage} />
        </div>
      </Card>

      <Modal open={!!detail} title={detail ? `Attendance sheet ${detail.sheet.bs_year}-${String(detail.sheet.bs_month).padStart(2, '0')} · ${detail.sheet.contractor_name}` : 'Attendance sheet'} onClose={() => setDetail(null)} wide footer={<Button onClick={() => setDetail(null)}>Close</Button>}>
        {detail ? (
          <div className="stack">
            <div className="small muted">
              {detail.sheet.file_name || 'Pasted rows'} · {detail.rows.length} row(s) · {detail.sheet.matched} matched · {detail.sheet.unmatched} unmatched · {detail.sheet.bad_dates} bad date(s) · uploaded by {detail.sheet.username || '—'} on {fmtDateTime(detail.sheet.uploaded_at)}
            </div>
            <Card pad={false}>
              <DataTable
                columns={[
                  { key: 'row_no', header: 'Row', align: 'right', width: 60 },
                  { key: 'emp_code', header: 'Employee Code' },
                  { key: 'employee_name', header: 'Employee Name' },
                  { key: 'work_date', header: 'Date (AD)' },
                  { key: 'shift', header: 'Shift' },
                  { key: 'in_time', header: 'In Time' },
                  { key: 'out_time', header: 'Out Time' },
                  { key: 'remarks', header: 'Remarks' },
                  { key: 'status', header: 'Status' },
                ]}
                rows={detail.rows}
                rowKey={(r) => String(r.id)}
                compact
              />
            </Card>
            <div className="row">
              <Button onClick={() => download(`/attendance-sheets/${detail.sheet.id}/export${qs({ format: 'xlsx' })}`, `attendance-sheet-${detail.sheet.id}.xlsx`)}>Excel</Button>
              <Button onClick={() => download(`/attendance-sheets/${detail.sheet.id}/export${qs({ format: 'pdf' })}`, `attendance-sheet-${detail.sheet.id}.pdf`)}>PDF</Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
