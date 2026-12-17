import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money } from '../api';
import { useFetch } from '../hooks';
import { useAuth } from '../auth';
import {
  Button, Card, Column, DataTable, Field, Input, Modal, Notice, PageHeader, Select, useToast,
} from '../ui';

type RuleRow = any;

const EMPTY_COMPONENT = { name: '', formula: '', base: 'basic' };

function emptyRule(contractorId = '', workLocation = 'All') {
  return {
    contractorId,
    workLocation,
    attendanceMethod: 'biometric',
    presentMinHours: '8',
    halfDayMinHours: '4',
    graceMinutes: '15',
    weeklyOffPay: '1',
    holidayPay: '1',
    allowedShiftIds: [] as number[],
    otAllowed: true,
    otMinMinutes: '30',
    otRounding: '15',
    otRate: '1',
    monthlyOtLimitHours: '0',
    wageBasis: {} as Record<string, string>,
    billComponents: [] as Array<{ name: string; formula: string; base: string }>,
    pfPercent: '0',
    esiPercent: '0',
    bonusPercent: '0',
    serviceChargePercent: '0',
    gstPercent: '0',
    pfOn: 'basic',
    esiOn: 'basic',
    bonusOn: 'basic',
    serviceChargeOn: 'basic',
    gstOn: 'basic',
    leavePaid: [] as string[],
    weeklyOffDays: [] as number[],
    holidayCalendar: '',
    otRateBasis: 'basic',
    otDailyLimitHours: '0',
    otApprovalRole: 'hr',
    dailyWageRate: '0',
    wageBasisMode: 'calendar',
    billIncludesPf: false,
    billIncludesEsi: false,
    billIncludesBonus: true,
    billIncludesSsfEmployee: false,
    billIncludesSsfEmployer: false,
    billIncludesGratuity: false,
    ssfEmployeePercent: '11',
    ssfEmployerPercent: '20',
    gratuityPercent: '8.33',
    invoiceServiceChargePercent: '',
    billIncludesServiceCharge: true,
    billIncludesGst: true,
    paidLeaveDaysPerYear: '0',
    sickLeaveDaysPerYear: '0',
    leaveAllowedBeforeUnpaid: '0',
  };
}

export default function ContractorRules() {
  const toast = useToast();
  const { has } = useAuth();
  const canEdit = has('contractors', 'edit');
  const { data, loading, reload } = useFetch<any>('/contractor-rules');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<RuleRow | null>(null);
  const [form, setForm] = useState<any>(emptyRule());
  const [busy, setBusy] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copySource, setCopySource] = useState<RuleRow | null>(null);
  const [copyTarget, setCopyTarget] = useState('');
  const [copyBusy, setCopyBusy] = useState(false);
  const [rateContractorId, setRateContractorId] = useState('');
  const [rateEdit, setRateEdit] = useState<{ id: number; designation: string; rate: string }>({ id: 0, designation: '', rate: '' });
  const [rateBusy, setRateBusy] = useState(false);

  useEffect(() => {
    if (rateContractorId || !data) return;
    const withRates = data.designationRates?.[0]?.contractor_id;
    setRateContractorId(String(withRates ?? data.contractors?.[0]?.id ?? ''));
  }, [data, rateContractorId]);

  const defaults = data?.defaults ?? {};
  const skillCategories: string[] = Array.from(
    new Set<string>([
      'Skilled', 'Semi-skilled', 'Unskilled', 'Security',
      ...(data?.rows ?? []).flatMap((r: any) => Object.keys(r.wage_basis ?? {})),
    ]),
  );

  const withoutRules = useMemo(() => {
    const covered = new Set((data?.rows ?? []).map((r: any) => Number(r.contractor_id)));
    return (data?.contractors ?? []).filter((c: any) => !covered.has(Number(c.id)));
  }, [data]);

  function openCreate(contractorId = '') {
    setEditing(null);
    setForm(emptyRule(String(contractorId)));
    setFormOpen(true);
  }

  function openEdit(row: RuleRow) {
    setEditing(row);
    setForm({
      contractorId: String(row.contractor_id),
      workLocation: row.work_location,
      attendanceMethod: row.attendance_method,
      presentMinHours: String(row.present_min_hours),
      halfDayMinHours: String(row.half_day_min_hours),
      graceMinutes: String(row.grace_minutes),
      weeklyOffPay: String(row.weekly_off_pay),
      holidayPay: String(row.holiday_pay),
      allowedShiftIds: row.allowed_shift_ids ?? [],
      otAllowed: !!row.ot_allowed,
      otMinMinutes: String(row.ot_min_minutes),
      otRounding: String(row.ot_rounding),
      otRate: String(row.ot_rate),
      monthlyOtLimitHours: String(row.monthly_ot_limit_hours),
      wageBasis: { ...(row.wage_basis ?? {}) },
      billComponents: (row.bill_components ?? []).map((c: any) => ({ name: c.name, formula: c.formula, base: c.base ?? 'basic' })),
      pfPercent: String(row.pf_percent),
      esiPercent: String(row.esi_percent),
      bonusPercent: String(row.bonus_percent),
      serviceChargePercent: String(row.service_charge_percent),
      gstPercent: String(row.gst_percent),
      pfOn: row.pf_on,
      esiOn: row.esi_on,
      bonusOn: row.bonus_on,
      serviceChargeOn: row.service_charge_on,
      gstOn: row.gst_on,
      leavePaid: row.leave_paid ?? [],
      weeklyOffDays: row.weekly_off_days ?? [],
      holidayCalendar: row.holiday_calendar ?? '',
      otRateBasis: row.ot_rate_basis ?? 'basic',
      otDailyLimitHours: String(row.ot_daily_limit_hours ?? 0),
      otApprovalRole: row.ot_approval_role ?? 'hr',
      dailyWageRate: String(row.daily_wage_rate ?? 0),
      wageBasisMode: row.wage_basis_mode ?? 'calendar',
      billIncludesPf: !!row.bill_includes_pf,
      billIncludesEsi: !!row.bill_includes_esi,
      billIncludesBonus: !!row.bill_includes_bonus,
      billIncludesServiceCharge: !!row.bill_includes_service_charge,
      billIncludesGst: !!row.bill_includes_gst,
      billIncludesSsfEmployee: !!row.bill_includes_ssf_employee,
      billIncludesSsfEmployer: !!row.bill_includes_ssf_employer,
      billIncludesGratuity: !!row.bill_includes_gratuity,
      ssfEmployeePercent: String(row.ssf_employee_percent ?? 11),
      ssfEmployerPercent: String(row.ssf_employer_percent ?? 20),
      gratuityPercent: String(row.gratuity_percent ?? 8.33),
      invoiceServiceChargePercent: String(row.invoice_service_charge_percent ?? 6.5),
      paidLeaveDaysPerYear: String(row.paid_leave_days_per_year ?? 0),
      sickLeaveDaysPerYear: String(row.sick_leave_days_per_year ?? 0),
      leaveAllowedBeforeUnpaid: String(row.leave_allowed_before_unpaid ?? 0),
    });
    setFormOpen(true);
  }

  async function save() {
    setBusy(true);
    try {
      if (editing) {
        await api.put(`/contractor-rules/${editing.id}`, form);
        toast.success('Contractor rules updated');
      } else {
        await api.post('/contractor-rules', form);
        toast.success('Contractor rules saved');
      }
      setFormOpen(false);
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save the contractor rules');
    } finally {
      setBusy(false);
    }
  }

  const update = (patch: any) => setForm((f: any) => ({ ...f, ...patch }));

  const ratesForContractor = (data?.designationRates ?? []).filter((r: any) => String(r.contractor_id) === rateContractorId);

  function editRate(r: any) {
    setRateEdit({ id: r.id, designation: r.designation, rate: String(r.rate) });
  }

  function clearRate() {
    setRateEdit({ id: 0, designation: '', rate: '' });
  }

  async function saveRate() {
    if (!rateContractorId || !rateEdit.designation.trim()) return;
    setRateBusy(true);
    try {
      if (rateEdit.id) {
        await api.put(`/contractor-designation-rates/${rateEdit.id}`, { designation: rateEdit.designation, rate: rateEdit.rate });
      } else {
        await api.post('/contractor-designation-rates', { contractorId: Number(rateContractorId), designation: rateEdit.designation, rate: rateEdit.rate });
      }
      toast.success('Designation rate saved');
      clearRate();
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save the designation rate');
    } finally {
      setRateBusy(false);
    }
  }

  async function deleteRate(id: number) {
    if (!window.confirm('Delete this designation rate?')) return;
    try {
      await api.del(`/contractor-designation-rates/${id}`);
      toast.success('Designation rate deleted');
      reload();
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not delete the designation rate');
    }
  }

  function toggleShift(id: number) {
    const list = new Set<number>(form.allowedShiftIds ?? []);
    if (list.has(id)) list.delete(id);
    else list.add(id);
    update({ allowedShiftIds: [...list] });
  }

  function toggleLeave(code: string) {
    const list = new Set<string>(form.leavePaid ?? []);
    if (list.has(code)) list.delete(code);
    else list.add(code);
    update({ leavePaid: [...list] });
  }

  function setComponent(index: number, patch: any) {
    const rows = [...(form.billComponents ?? [])];
    rows[index] = { ...rows[index], ...patch };
    update({ billComponents: rows });
  }

  const columns: Column<RuleRow>[] = [
    {
      key: 'contractor_name',
      header: 'Contractor',
      render: (r) => <Link to={`/contractors/${r.contractor_id}`}><strong>{r.contractor_name}</strong></Link>,
    },
    { key: 'work_location', header: 'Location', width: 90 },
    { key: 'attendance_method', header: 'Method', width: 110 },
    { key: 'present_min_hours', header: 'Present h', width: 85, align: 'right' },
    { key: 'half_day_min_hours', header: 'Half day h', width: 90, align: 'right' },
    { key: 'grace_minutes', header: 'Grace min', width: 85, align: 'right' },
    {
      key: 'ot',
      header: 'OT',
      render: (r) => r.ot_allowed
        ? `${r.ot_min_minutes} min · ${r.ot_rounding} round · x${r.ot_rate}${Number(r.monthly_ot_limit_hours) > 0 ? ` · limit ${r.monthly_ot_limit_hours} h` : ''}`
        : <span className="badge tone-slate">Not allowed</span>,
    },
    { key: 'updated_at', header: 'Updated', width: 160 },
    {
      key: 'actions',
      header: '',
      width: 70,
      render: (r) => canEdit ? <div className="row" style={{ gap: 4 }}><Button size="sm" onClick={() => openEdit(r)}>Edit</Button><Button size="sm" variant="ghost" onClick={() => { setCopySource(r); setCopyTarget(''); setCopyOpen(true); }}>Copy</Button></div> : null,
    },
  ];

  return (
    <div className="stack">
      <PageHeader
        title="Contractor Rules"
        subtitle="Attendance, overtime, wage and bill rules for each contractor, stored per work location."
        actions={canEdit ? <Button variant="primary" onClick={() => openCreate()}>+ New Rule Set</Button> : null}
      />

      <Notice tone="info">
        <strong>Rules only — no bill is calculated in this step.</strong> Values are stored and edited now. The bill step will read them later.
        A worker whose contractor has no rule for the work location uses the rule for <strong>All locations</strong>. If that is also
        missing, the plant defaults apply: present {defaults.presentMinHours ?? 8} h, half day {defaults.halfDayMinHours ?? 4} h,
        grace {defaults.graceMinutes ?? 15} min, weekly off full pay, holiday full pay, OT allowed from {defaults.otMinMinutes ?? 30} min,
        rounded to {defaults.otRounding ?? 15} min, rate x{defaults.otRate ?? 1}.
      </Notice>

      <Card>
        <h3>Designation rates</h3>
        <p className="small muted">Global Security pays each employee at the rate of his own designation. Each contractor keeps its own rows. Two designations can have the same rate and stay separate.</p>
        <div className="filters mt8">
          <Field label="Contractor">
            <Select value={rateContractorId} onChange={(e) => { setRateContractorId(e.target.value); clearRate(); }}>
              {(data?.contractors ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
            </Select>
          </Field>
        </div>
        {ratesForContractor.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Designation</th><th>Rate (NPR)</th><th></th></tr></thead>
              <tbody>
                {ratesForContractor.map((r: any) => (
                  <tr key={r.id}>
                    <td>{r.designation}</td>
                    <td>{money(r.rate)}</td>
                    <td>
                      {canEdit ? <div className="row" style={{ gap: 4 }}><Button size="sm" onClick={() => editRate(r)}>Edit</Button><Button size="sm" variant="ghost" onClick={() => deleteRate(r.id)}>Delete</Button></div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="small muted">No designation rates for this contractor yet.</p>}
        {canEdit ? (
          <div className="row mt8" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 220px' }}><Field label={rateEdit.id ? 'Edit designation' : 'New designation'}><Input value={rateEdit.designation} onChange={(e) => setRateEdit({ ...rateEdit, designation: e.target.value })} placeholder="Guard" /></Field></div>
            <div style={{ flex: '0 0 160px' }}><Field label="Rate (NPR)"><Input type="number" min="0" step="0.01" value={rateEdit.rate} onChange={(e) => setRateEdit({ ...rateEdit, rate: e.target.value })} /></Field></div>
            <Button variant="primary" loading={rateBusy} onClick={saveRate} disabled={!rateEdit.designation}>{rateEdit.id ? 'Save rate' : 'Add rate'}</Button>
            {rateEdit.id ? <Button onClick={clearRate}>Cancel</Button> : null}
          </div>
        ) : null}
      </Card>

      <Card pad={false}>
        <DataTable
          columns={columns}
          rows={data?.rows ?? []}
          loading={loading}
          rowKey={(r) => String(r.id)}
          empty="No contractor rules yet. Create one rule set for each contractor."
        />
      </Card>

      {withoutRules.length ? (
        <Card>
          <h3>Contractors with no rule set</h3>
          <p className="small muted">These contractors use the plant defaults until you add a rule set.</p>
          <div className="row mt8" style={{ flexWrap: 'wrap', gap: 8 }}>
            {withoutRules.map((c: any) => (
              <span key={c.id} className="chip">
                <Link to={`/contractors/${c.id}`}>{c.name}</Link>
                {canEdit ? <Button size="sm" variant="ghost" onClick={() => openCreate(String(c.id))}>Add rules</Button> : null}
              </span>
            ))}
          </div>
        </Card>
      ) : null}

      <Modal
        open={formOpen}
        title={editing ? `Edit rules · ${editing.contractor_name} (${editing.work_location})` : 'New contractor rule set'}
        onClose={() => setFormOpen(false)}
        wide
        footer={
          <>
            <Button onClick={() => setFormOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={save} disabled={!form.contractorId}>
              Save rules
            </Button>
          </>
        }
      >
        <div className="stack">
          <Card>
            <h3>Contractor and attendance method</h3>
            <div className="form-grid mt8">
              <Field label="Contractor" required>
                <Select value={form.contractorId} onChange={(e) => update({ contractorId: e.target.value })}>
                  <option value="">Select contractor</option>
                  {(data?.contractors ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
                </Select>
              </Field>
              <Field label="Work location" hint="All = fallback for Factory and Mines">
                <Select value={form.workLocation} onChange={(e) => update({ workLocation: e.target.value })}>
                  {(data?.locations ?? ['All', 'Factory', 'Mines']).map((l: string) => <option key={l} value={l}>{l}</option>)}
                </Select>
              </Field>
              <Field label="Attendance method">
                <Select value={form.attendanceMethod} onChange={(e) => update({ attendanceMethod: e.target.value })}>
                  <option value="biometric">Biometric</option>
                  <option value="sheet">Contractor sheet</option>
                  <option value="both">Both, with comparison</option>
                </Select>
              </Field>
            </div>
          </Card>

          <Card>
            <h3>Present, half day and pay</h3>
            <div className="form-grid mt8">
              <Field label="Present minimum hours" required><Input type="number" min="0.5" step="0.25" value={form.presentMinHours} onChange={(e) => { const v = e.target.value; update({ presentMinHours: v, halfDayMinHours: String((Number(v) || 0) / 2) }); }} /></Field>
              <Field label="Half-day minimum hours" hint="Always half of the present minimum hours"><Input value={String((Number(form.presentMinHours) || 0) / 2)} disabled /></Field>
              <Field label="Grace minutes"><Input type="number" min="0" step="1" value={form.graceMinutes} onChange={(e) => update({ graceMinutes: e.target.value })} /></Field>
              <Field label="Weekly off pay">
                <Select value={form.weeklyOffPay} onChange={(e) => update({ weeklyOffPay: e.target.value })}>
                  <option value="1">Full day</option>
                  <option value="0.5">Half day</option>
                  <option value="0">No pay</option>
                </Select>
              </Field>
              <Field label="Holiday pay">
                <Select value={form.holidayPay} onChange={(e) => update({ holidayPay: e.target.value })}>
                  <option value="1">Full day</option>
                  <option value="0.5">Half day</option>
                  <option value="0">No pay</option>
                </Select>
              </Field>
            </div>
          </Card>

          <Card>
            <h3>Overtime</h3>
            <div className="form-grid mt8">
              <Field label="OT allowed">
                <Select value={form.otAllowed ? '1' : '0'} onChange={(e) => update({ otAllowed: e.target.value === '1' })}>
                  <option value="1">Yes</option>
                  <option value="0">No</option>
                </Select>
              </Field>
              <Field label="OT minimum minutes"><Input type="number" min="0" step="1" value={form.otMinMinutes} onChange={(e) => update({ otMinMinutes: e.target.value })} /></Field>
              <Field label="OT rounding">
                <Select value={form.otRounding} onChange={(e) => update({ otRounding: e.target.value })}>
                  <option value="15">15 minutes</option>
                  <option value="30">30 minutes</option>
                </Select>
              </Field>
              <Field label="OT rate" hint="1 = single, 2 = double"><Input type="number" min="0.1" step="0.1" value={form.otRate} onChange={(e) => update({ otRate: e.target.value })} /></Field>
              <Field label="Monthly OT limit (hours)" hint="0 = no limit"><Input type="number" min="0" step="0.5" value={form.monthlyOtLimitHours} onChange={(e) => update({ monthlyOtLimitHours: e.target.value })} /></Field>
            </div>
          </Card>

          <Card>
            <h3>Allowed shifts</h3>
            <div className="row mt8" style={{ flexWrap: 'wrap', gap: 10 }}>
              {(data?.shifts ?? []).map((s: any) => (
                <label key={s.id} className="row" style={{ gap: 5 }}>
                  <input type="checkbox" checked={(form.allowedShiftIds ?? []).includes(s.id)} onChange={() => toggleShift(s.id)} />
                  <span>{s.code} · {s.name} ({s.start_time}–{s.end_time})</span>
                </label>
              ))}
            </div>
            <p className="small muted mt8">No tick means every active shift is allowed.</p>
          </Card>

          <Card>
            <h3>Wage basis per skill category</h3>
            <div className="form-grid mt8">
              {skillCategories.map((skill) => (
                <Field key={skill} label={skill}>
                  <Select value={form.wageBasis[skill] ?? 'daily'} onChange={(e) => update({ wageBasis: { ...form.wageBasis, [skill]: e.target.value } })}>
                    <option value="daily">Daily</option>
                    <option value="monthly">Monthly</option>
                    <option value="hourly">Hourly</option>
                  </Select>
                </Field>
              ))}
            </div>
          </Card>

          <Card>
            <h3>Bill components</h3>
            <p className="small muted">These are stored only. The formula is free text, for example: Basic = man-days × wage rate.</p>
            <div className="stack mt8">
              {(form.billComponents ?? []).map((c: any, i: number) => (
                <div key={i} className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div style={{ flex: '0 0 150px' }}><Field label={`Component ${i + 1}`}><Input value={c.name} onChange={(e) => setComponent(i, { name: e.target.value })} placeholder="Basic" /></Field></div>
                  <div style={{ flex: '1 1 260px' }}><Field label="Formula"><Input value={c.formula} onChange={(e) => setComponent(i, { formula: e.target.value })} placeholder="man_days * daily_rate" /></Field></div>
                  <div style={{ flex: '0 0 130px' }}><Field label="On"><Select value={c.base} onChange={(e) => setComponent(i, { base: e.target.value })}><option value="basic">Basic</option><option value="basic_ot">Basic + OT</option></Select></Field></div>
                  <Button variant="ghost" onClick={() => update({ billComponents: form.billComponents.filter((_: any, x: number) => x !== i) })}>Remove</Button>
                </div>
              ))}
              <div><Button onClick={() => update({ billComponents: [...(form.billComponents ?? []), { ...EMPTY_COMPONENT }] })}>+ Add component</Button></div>
            </div>
          </Card>

          <Card>
            <h3>PF, ESI, bonus, service charge and GST</h3>
            <div className="form-grid mt8">
              {[
                ['bonusPercent', 'bonusOn', 'Bonus percent', 'Bonus on'],
                ['serviceChargePercent', 'serviceChargeOn', 'Service charge percent', 'Service charge on'],
                ['gstPercent', 'gstOn', 'GST percent', 'GST on'],
              ].map(([percentKey, onKey, percentLabel, onLabel]) => (
                <div key={percentKey} className="row" style={{ gap: 8 }}>
                  <div style={{ flex: 1 }}><Field label={percentLabel}><Input type="number" min="0" max="100" step="0.01" value={form[percentKey]} onChange={(e) => update({ [percentKey]: e.target.value })} /></Field></div>
                  <div style={{ flex: 1 }}><Field label={onLabel}><Select value={form[onKey]} onChange={(e) => update({ [onKey]: e.target.value })}><option value="basic">Basic</option><option value="basic_ot">Basic + OT</option></Select></Field></div>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <h3>Paid leave</h3>
            <div className="row mt8" style={{ flexWrap: 'wrap', gap: 10 }}>
              {(data?.leaveTypes ?? []).map((t: any) => (
                <label key={t.code} className="row" style={{ gap: 5 }}>
                  <input type="checkbox" checked={(form.leavePaid ?? []).includes(t.code)} onChange={() => toggleLeave(t.code)} />
                  <span>{t.name}</span>
                </label>
              ))}
            </div>
          </Card>

          <Card>
            <h3>Shifts, week and holidays</h3>
            <div className="form-grid mt8">
              <Field label="Weekly off days" hint="0=Sun, 1=Mon … 6=Sat; comma separated">
                <Input value={(form.weeklyOffDays ?? []).join(',')} onChange={(e) => update({ weeklyOffDays: e.target.value.split(',').map((x: string) => Number(x.trim())).filter((n: number) => !Number.isNaN(n)) })} />
              </Field>
              <Field label="Holiday calendar" hint="Name or year of the holiday calendar this contractor uses">
                <Input value={form.holidayCalendar ?? ''} onChange={(e) => update({ holidayCalendar: e.target.value })} />
              </Field>
            </div>
          </Card>

          <Card>
            <h3>Overtime</h3>
            <div className="form-grid mt8">
              <Field label="OT rate basis" hint="What the OT rate is applied to">
                <Select value={form.otRateBasis ?? 'basic'} onChange={(e) => update({ otRateBasis: e.target.value })}>
                  <option value="basic">Basic</option>
                  <option value="gross">Gross</option>
                  <option value="daily_wage">Daily wage</option>
                </Select>
              </Field>
              <Field label="Daily OT limit (hours)" hint="0 = no daily limit">
                <Input type="number" step="0.5" value={form.otDailyLimitHours ?? ''} onChange={(e) => update({ otDailyLimitHours: e.target.value })} />
              </Field>
              <Field label="OT approved by" hint="Who approves overtime for this contractor">
                <Select value={form.otApprovalRole ?? 'hr'} onChange={(e) => update({ otApprovalRole: e.target.value })}>
                  <option value="supervisor">Supervisor</option>
                  <option value="hod">HOD</option>
                  <option value="hr">HR</option>
                  <option value="admin">Admin</option>
                </Select>
              </Field>
            </div>
          </Card>

          <Card>
            <h3>Wage</h3>
            <div className="form-grid mt8">
              <Field label="Daily wage rate (NPR)" hint="Per day, in Nepali rupees">
                <Input type="number" step="0.01" value={form.dailyWageRate ?? ''} onChange={(e) => update({ dailyWageRate: e.target.value })} />
              </Field>

              <Field label="Wage basis" hint="How days are counted for the bill">
                <Select value={form.wageBasisMode ?? 'calendar'} onChange={(e) => update({ wageBasisMode: e.target.value })}>
                  <option value="calendar">Calendar days</option>
                  <option value="paid_days">Paid days</option>
                </Select>
              </Field>
            </div>
          </Card>

          <Card>
            <h3>SSF and gratuity</h3>
            <div className="form-grid mt8">
              {[
                ['billIncludesSsfEmployee', 'ssfEmployeePercent', 'SSF employee'],
                ['billIncludesSsfEmployer', 'ssfEmployerPercent', 'SSF employer'],
                ['billIncludesGratuity', 'gratuityPercent', 'Gratuity (employer)'],
              ].map(([switchKey, percentKey, label]) => (
                <div key={switchKey} className="row" style={{ gap: 8, alignItems: 'center' }}>
                  <label className="row" style={{ gap: 5 }}>
                    <input type="checkbox" checked={!!form[switchKey]} onChange={(e) => update({ [switchKey]: e.target.checked })} />
                    <span>{label}</span>
                  </label>
                  <div style={{ flex: 1 }}><Field label="Percent"><Input type="number" min="0" max="100" step="0.01" value={form[percentKey]} onChange={(e) => update({ [percentKey]: e.target.value })} /></Field></div>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <h3>Invoice service charge</h3>
            <p className="small muted">Bill-level charge. It is added to the bill total after the worker lines, and VAT is charged on the total after this charge. The default is 6.5%.</p>
            <div className="form-grid mt8">
              <Field label="Invoice service charge percent" hint="Percent of the bill subtotal">
                <Input type="number" min="0" max="100" step="0.01" value={form.invoiceServiceChargePercent} onChange={(e) => update({ invoiceServiceChargePercent: e.target.value })} />
              </Field>
            </div>
          </Card>

          <Card>
            <h3>Bill includes</h3>
            <div className="row mt8" style={{ flexWrap: 'wrap', gap: 10 }}>
              {[
                ['billIncludesBonus', 'Bonus'],
                ['billIncludesServiceCharge', 'Service charge'],
                ['billIncludesGst', 'GST'],
              ].map(([key, label]) => (
                <label key={key} className="row" style={{ gap: 5 }}>
                  <input type="checkbox" checked={!!form[key]} onChange={(e) => update({ [key]: e.target.checked })} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </Card>

          <Card>
            <h3>Leave</h3>
            <div className="form-grid mt8">
              <Field label="Paid leave days per year" hint="Count of paid leave days per year">
                <Input type="number" value={form.paidLeaveDaysPerYear ?? ''} onChange={(e) => update({ paidLeaveDaysPerYear: e.target.value })} />
              </Field>
              <Field label="Sick leave days per year" hint="Count of sick leave days per year">
                <Input type="number" value={form.sickLeaveDaysPerYear ?? ''} onChange={(e) => update({ sickLeaveDaysPerYear: e.target.value })} />
              </Field>
              <Field label="Leave allowed before unpaid (days)" hint="Days of leave allowed before they become unpaid">
                <Input type="number" value={form.leaveAllowedBeforeUnpaid ?? ''} onChange={(e) => update({ leaveAllowedBeforeUnpaid: e.target.value })} />
              </Field>
            </div>
          </Card>

        </div>
      </Modal>

      <Modal
        open={copyOpen}
        title="Copy contractor rules"
        onClose={() => setCopyOpen(false)}
        footer={
          <>
            <Button onClick={() => setCopyOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={copyBusy} onClick={async () => {
              if (!copySource || !copyTarget) return;
              setCopyBusy(true);
              try {
                const payload: any = { ...copySource };
                delete payload.id;
                delete payload.contractor_id;
                delete payload.contractor_code;
                delete payload.contractor_name;
                delete payload.contractor_active;
                delete payload.created_at;
                delete payload.updated_at;
                payload.contractorId = Number(copyTarget);
                payload.workLocation = copySource.work_location;
                payload.attendanceMethod = copySource.attendance_method;
                payload.presentMinHours = copySource.present_min_hours;
                payload.halfDayMinHours = copySource.half_day_min_hours;
                payload.graceMinutes = copySource.grace_minutes;
                payload.weeklyOffPay = copySource.weekly_off_pay;
                payload.holidayPay = copySource.holiday_pay;
                payload.allowedShiftIds = copySource.allowed_shift_ids;
                payload.otAllowed = !!copySource.ot_allowed;
                payload.otMinMinutes = copySource.ot_min_minutes;
                payload.otRounding = copySource.ot_rounding;
                payload.otRate = copySource.ot_rate;
                payload.monthlyOtLimitHours = copySource.monthly_ot_limit_hours;
                payload.wageBasis = copySource.wage_basis;
                payload.billComponents = copySource.bill_components;
                payload.pfPercent = copySource.pf_percent;
                payload.esiPercent = copySource.esi_percent;
                payload.bonusPercent = copySource.bonus_percent;
                payload.serviceChargePercent = copySource.service_charge_percent;
                payload.gstPercent = copySource.gst_percent;
                payload.pfOn = copySource.pf_on;
                payload.esiOn = copySource.esi_on;
                payload.bonusOn = copySource.bonus_on;
                payload.serviceChargeOn = copySource.service_charge_on;
                payload.gstOn = copySource.gst_on;
                payload.leavePaid = copySource.leave_paid;
                payload.weeklyOffDays = copySource.weekly_off_days;
                payload.holidayCalendar = copySource.holiday_calendar;
                payload.otRateBasis = copySource.ot_rate_basis;
                payload.otDailyLimitHours = copySource.ot_daily_limit_hours;
                payload.otApprovalRole = copySource.ot_approval_role;
                payload.dailyWageRate = copySource.daily_wage_rate;
                payload.wageBasisMode = copySource.wage_basis_mode;
                payload.billIncludesPf = copySource.bill_includes_pf;
                payload.billIncludesEsi = copySource.bill_includes_esi;
                payload.billIncludesBonus = copySource.bill_includes_bonus;
                payload.billIncludesServiceCharge = copySource.bill_includes_service_charge;
                payload.billIncludesGst = copySource.bill_includes_gst;
                payload.billIncludesSsfEmployee = copySource.bill_includes_ssf_employee;
                payload.billIncludesSsfEmployer = copySource.bill_includes_ssf_employer;
                payload.billIncludesGratuity = copySource.bill_includes_gratuity;
                payload.ssfEmployeePercent = copySource.ssf_employee_percent;
                payload.ssfEmployerPercent = copySource.ssf_employer_percent;
                payload.gratuityPercent = copySource.gratuity_percent;
                payload.invoiceServiceChargePercent = copySource.invoice_service_charge_percent;
                payload.paidLeaveDaysPerYear = copySource.paid_leave_days_per_year;
                payload.sickLeaveDaysPerYear = copySource.sick_leave_days_per_year;
                payload.leaveAllowedBeforeUnpaid = copySource.leave_allowed_before_unpaid;
                await api.post('/contractor-rules', payload);
                toast.success('Rules copied');
                setCopyOpen(false);
                reload();
              } catch (err: any) {
                toast.error(err?.message ?? 'Could not copy rules');
              } finally {
                setCopyBusy(false);
              }
            }} disabled={!copyTarget}>
              Copy rules
            </Button>
          </>
        }
      >
        <div className="stack">
          <p className="small muted">Source: {copySource?.contractor_name} ({copySource?.work_location})</p>
          <Field label="Target contractor">
            <Select value={copyTarget} onChange={(e) => setCopyTarget(e.target.value)}>
              <option value="">Select contractor</option>
              {(data?.contractors ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
            </Select>
          </Field>
          <p className="small muted">Preview: all settings from the source rule will replace the target contractor's rule for the same work location.</p>
        </div>
      </Modal>

    </div>
  );
}
