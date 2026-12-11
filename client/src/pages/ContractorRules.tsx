import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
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
      render: (r) => canEdit ? <Button size="sm" onClick={() => openEdit(r)}>Edit</Button> : null,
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
              <Field label="Present minimum hours" required><Input type="number" min="0.5" step="0.25" value={form.presentMinHours} onChange={(e) => update({ presentMinHours: e.target.value })} /></Field>
              <Field label="Half-day minimum hours" required><Input type="number" min="0.25" step="0.25" value={form.halfDayMinHours} onChange={(e) => update({ halfDayMinHours: e.target.value })} /></Field>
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
                ['pfPercent', 'pfOn', 'PF percent', 'PF on'],
                ['esiPercent', 'esiOn', 'ESI percent', 'ESI on'],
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

        </div>
      </Modal>
    </div>
  );
}
