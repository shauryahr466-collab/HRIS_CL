import { Router } from 'express';
import { all, get, run } from '../db';
import { requirePermission } from '../auth';
import { ah, badRequest, notFound, optStr, str } from '../lib/http';
import { audit } from '../lib/audit';
import { OFFICIAL_CODES } from '../lib/attendanceCodes';

const router = Router();

const LOCATIONS = ['All', 'Factory', 'Mines'];
const METHODS = ['biometric', 'sheet', 'both'];
const BASES = ['daily', 'monthly', 'hourly'];
const ON_VALUES = ['basic', 'basic_ot'];

function num(value: unknown, field: string, min: number, max = 1_000_000): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw badRequest(`${field} must be between ${min} and ${max}`);
  return Math.round(n * 100) / 100;
}

function text(value: unknown, field: string, max = 200): string {
  const s = str(value, max);
  if (!s) throw badRequest(`${field} is required`);
  return s;
}

function jsonArray(value: unknown, field: string): string {
  if (value === undefined || value === null || value === '') return '[]';
  if (!Array.isArray(value)) throw badRequest(`${field} must be a list`);
  if (value.length > 50) throw badRequest(`${field} has too many rows`);
  return JSON.stringify(value);
}

function oneOf(value: unknown, allowed: string[], field: string, fallback?: string): string {
  const s = str(value, 40) || fallback || '';
  if (!allowed.includes(s)) throw badRequest(`${field} must be one of ${allowed.join(', ')}`);
  return s;
}

function parseRow(row: any) {
  if (!row) return row;
  return {
    ...row,
    allowed_shift_ids: JSON.parse(row.allowed_shift_ids || '[]'),
    wage_basis: JSON.parse(row.wage_basis_json || '{}'),
    bill_components: JSON.parse(row.bill_components_json || '[]'),
    leave_paid: JSON.parse(row.leave_paid_json || '[]'),
    weekly_off_days: JSON.parse(row.weekly_off_days || '[]'),
    holiday_calendar: row.holiday_calendar ?? null,
    ot_rate_basis: row.ot_rate_basis ?? 'basic',
    ot_daily_limit_hours: row.ot_daily_limit_hours ?? 0,
    ot_approval_role: row.ot_approval_role ?? 'hr',
    daily_wage_rate: row.daily_wage_rate ?? 0,
    unit_price: row.unit_price ?? 0,
    wage_basis_mode: row.wage_basis ?? 'calendar',
    bill_includes_pf: !!row.bill_includes_pf,
    bill_includes_esi: !!row.bill_includes_esi,
    bill_includes_ssf_employee: !!row.bill_includes_ssf_employee,
    bill_includes_ssf_employer: !!row.bill_includes_ssf_employer,
    bill_includes_gratuity: !!row.bill_includes_gratuity,
    ssf_employee_percent: row.ssf_employee_percent ?? 11,
    ssf_employer_percent: row.ssf_employer_percent ?? 20,
    gratuity_percent: row.gratuity_percent ?? 8.33,
    invoice_service_charge_percent: row.invoice_service_charge_percent ?? 6.5,
    bill_includes_bonus: !!row.bill_includes_bonus,
    bill_includes_service_charge: !!row.bill_includes_service_charge,
    bill_includes_gst: !!row.bill_includes_gst,
    paid_leave_days_per_year: row.paid_leave_days_per_year ?? 0,
    sick_leave_days_per_year: row.sick_leave_days_per_year ?? 0,
    leave_allowed_before_unpaid: row.leave_allowed_before_unpaid ?? 0,
    sandwich_weekly_off: row.sandwich_weekly_off === null ? 1 : !!row.sandwich_weekly_off,
  };
}

function validate(body: any, id?: number) {
  const contractorId = Number(body?.contractorId);
  if (!contractorId || !get('SELECT id FROM contractors WHERE id = ?', contractorId)) throw badRequest('Select a valid contractor');
  const workLocation = oneOf(body?.workLocation, LOCATIONS, 'Work location', 'All');
  const attendanceMethod = oneOf(body?.attendanceMethod, METHODS, 'Attendance method', 'biometric');
  const presentMinHours = num(body?.presentMinHours ?? 8, 'Present minimum hours', 0.5, 24);
  const halfDayMinHours = num(body?.halfDayMinHours ?? 4, 'Half-day minimum hours', 0.25, 24);
  if (halfDayMinHours >= presentMinHours) throw badRequest('Half-day hours must be less than present hours');
  const graceMinutes = Math.round(num(body?.graceMinutes ?? 15, 'Grace minutes', 0, 240));
  const weeklyOffPay = num(body?.weeklyOffPay ?? 1, 'Weekly off pay', 0, 1);
  const holidayPay = num(body?.holidayPay ?? 1, 'Holiday pay', 0, 1);
  if (![0, 0.5, 1].includes(weeklyOffPay)) throw badRequest('Weekly off pay must be 0, 0.5 or 1');
  if (![0, 0.5, 1].includes(holidayPay)) throw badRequest('Holiday pay must be 0, 0.5 or 1');

  const allowedShiftIds = Array.isArray(body?.allowedShiftIds) ? body.allowedShiftIds.map(Number).filter(Boolean) : [];
  for (const shiftId of allowedShiftIds) {
    if (!get('SELECT id FROM shifts WHERE id = ?', shiftId)) throw badRequest(`Shift ${shiftId} not found`);
  }
  const otAllowed = body?.otAllowed === false || body?.otAllowed === 0 || body?.otAllowed === '0' ? 0 : 1;
  const otMinMinutes = Math.round(num(body?.otMinMinutes ?? 30, 'OT minimum minutes', 0, 1440));
  const otRounding = Number(body?.otRounding ?? 15);
  if (![15, 30].includes(otRounding)) throw badRequest('OT rounding must be 15 or 30 minutes');
  const otRate = num(body?.otRate ?? 1, 'OT rate', 0.1, 10);
  const monthlyOtLimitHours = num(body?.monthlyOtLimitHours ?? 0, 'Monthly OT limit', 0, 1000);

  const basisInput = body?.wageBasis && typeof body.wageBasis === 'object' ? body.wageBasis : {};
  const wageBasis: Record<string, string> = {};
  for (const [skill, basis] of Object.entries(basisInput)) {
    const key = str(skill, 40);
    if (!key) continue;
    if (!BASES.includes(String(basis))) throw badRequest(`Wage basis for ${key} must be daily, monthly or hourly`);
    wageBasis[key] = String(basis);
  }

  const components = Array.isArray(body?.billComponents) ? body.billComponents : [];
  if (components.length > 30) throw badRequest('Too many bill components');
  const billComponents = components.map((c: any, index: number) => {
    const name = text(c?.name, `Component ${index + 1} name`, 80);
    const formula = text(c?.formula, `Component ${index + 1} formula`, 300);
    const base = ON_VALUES.includes(String(c?.base)) ? String(c.base) : 'basic';
    return { name, formula, base, order: index + 1 };
  });

  const leavePaid = Array.isArray(body?.leavePaid) ? body.leavePaid.map((v: any) => str(v, 40)).filter(Boolean) : [];

  const weeklyOffDays = Array.isArray(body?.weeklyOffDays)
    ? body.weeklyOffDays.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 6)
    : [];
  const holidayCalendar = optStr(body?.holidayCalendar, 120);
  const otRateBasis = oneOf(body?.otRateBasis, ['basic', 'gross', 'daily_wage'], 'OT rate basis', 'basic');
  const otDailyLimitHours = num(body?.otDailyLimitHours ?? 0, 'Daily OT limit', 0, 1000);
  const otApprovalRole = oneOf(body?.otApprovalRole, ['supervisor', 'hod', 'hr', 'admin'], 'OT approver', 'hr');
  const dailyWageRate = num(body?.dailyWageRate ?? 0, 'Daily wage rate', 0, 1000000);
  const unitPrice = num(body?.unitPrice ?? 0, 'Unit price', 0, 1000000);
  const wageBasisMode = oneOf(body?.wageBasisMode, ['calendar', 'paid_days'], 'Wage basis', 'calendar');
  const billIncludesPf = body?.billIncludesPf === false || body?.billIncludesPf === 0 || body?.billIncludesPf === '0' ? 0 : 1;
  const billIncludesEsi = body?.billIncludesEsi === false || body?.billIncludesEsi === 0 || body?.billIncludesEsi === '0' ? 0 : 1;
  const billIncludesBonus = body?.billIncludesBonus === false || body?.billIncludesBonus === 0 || body?.billIncludesBonus === '0' ? 0 : 1;
  const billIncludesServiceCharge = body?.billIncludesServiceCharge === false || body?.billIncludesServiceCharge === 0 || body?.billIncludesServiceCharge === '0' ? 0 : 1;
  const billIncludesGst = body?.billIncludesGst === false || body?.billIncludesGst === 0 || body?.billIncludesGst === '0' ? 0 : 1;
  const billIncludesSsfEmployee = body?.billIncludesSsfEmployee === true || body?.billIncludesSsfEmployee === 1 || body?.billIncludesSsfEmployee === '1' ? 1 : 0;
  const billIncludesSsfEmployer = body?.billIncludesSsfEmployer === true || body?.billIncludesSsfEmployer === 1 || body?.billIncludesSsfEmployer === '1' ? 1 : 0;
  const billIncludesGratuity = body?.billIncludesGratuity === true || body?.billIncludesGratuity === 1 || body?.billIncludesGratuity === '1' ? 1 : 0;
  const paidLeaveDaysPerYear = Math.round(num(body?.paidLeaveDaysPerYear ?? 0, 'Paid leave days per year', 0, 365));
  const sickLeaveDaysPerYear = Math.round(num(body?.sickLeaveDaysPerYear ?? 0, 'Sick leave days per year', 0, 365));
  const leaveAllowedBeforeUnpaid = Math.round(num(body?.leaveAllowedBeforeUnpaid ?? 0, 'Leave allowed before unpaid', 0, 365));

  const percent = (value: unknown, field: string) => num(value ?? 0, field, 0, 100);
  const on = (value: unknown, field: string) => oneOf(value, ON_VALUES, field, 'basic');

  // The invoice service charge belongs to the contractor, not to every bill.
  // ISTS uses 6.5%; Global Security uses 0.
  const contractorCode = get<{ code: string }>('SELECT code FROM contractors WHERE id = ?', contractorId)?.code;
  const defaultInvoiceServiceCharge = contractorCode === 'GSS' ? 0 : 6.5;

  const same = get<{ id: number }>(
    'SELECT id FROM contractor_rules WHERE contractor_id = ? AND work_location = ? AND id <> ?',
    contractorId,
    workLocation,
    id ?? 0,
  );
  if (same) throw badRequest(`This contractor already has a rule for ${workLocation}. Edit that rule instead.`);

  return {
    contractorId,
    workLocation,
    attendanceMethod,
    presentMinHours,
    halfDayMinHours,
    graceMinutes,
    weeklyOffPay,
    holidayPay,
    allowedShiftIds,
    otAllowed,
    otMinMinutes,
    otRounding,
    otRate,
    monthlyOtLimitHours,
    wageBasis,
    billComponents,
    pfPercent: percent(body?.pfPercent, 'PF percent'),
    esiPercent: percent(body?.esiPercent, 'ESI percent'),
    bonusPercent: percent(body?.bonusPercent, 'Bonus percent'),
    serviceChargePercent: percent(body?.serviceChargePercent, 'Service charge percent'),
    gstPercent: percent(body?.gstPercent, 'GST percent'),
    pfOn: on(body?.pfOn, 'PF base'),
    esiOn: on(body?.esiOn, 'ESI base'),
    bonusOn: on(body?.bonusOn, 'Bonus base'),
    onServiceCharge: on(body?.serviceChargeOn, 'Service charge base'),
    gstOn: on(body?.gstOn, 'GST base'),
    leavePaid,
    weeklyOffDays,
    holidayCalendar,
    otRateBasis,
    otDailyLimitHours,
    otApprovalRole,
    dailyWageRate,
    unitPrice,
    wageBasisMode,
    billIncludesPf,
    billIncludesEsi,
    billIncludesBonus,
    billIncludesServiceCharge,
    billIncludesGst,
    billIncludesSsfEmployee,
    billIncludesSsfEmployer,
    billIncludesGratuity,
    ssfEmployeePercent: percent(body?.ssfEmployeePercent ?? 11, 'SSF employee percent'),
    ssfEmployerPercent: percent(body?.ssfEmployerPercent ?? 20, 'SSF employer percent'),
    gratuityPercent: percent(body?.gratuityPercent ?? 8.33, 'Gratuity percent'),
    invoiceServiceChargePercent: percent(
      body?.invoiceServiceChargePercent === '' || body?.invoiceServiceChargePercent == null
        ? defaultInvoiceServiceCharge
        : body.invoiceServiceChargePercent,
      'Invoice service charge percent',
    ),
    paidLeaveDaysPerYear,
    sickLeaveDaysPerYear,
    leaveAllowedBeforeUnpaid,
  };
}

const DEFAULTS = {
  attendanceMethod: 'biometric',
  presentMinHours: 8,
  halfDayMinHours: 4,
  graceMinutes: 15,
  weeklyOffPay: 1,
  holidayPay: 1,
  otAllowed: 1,
  otMinMinutes: 30,
  otRounding: 15,
  otRate: 1,
  monthlyOtLimitHours: 0,
};

router.get('/contractor-rules', requirePermission('contractors', 'view'), ah((_req, res) => {
  const rows = all<any>(
    `SELECT r.*, c.code AS contractor_code, c.name AS contractor_name, c.is_active AS contractor_active
       FROM contractor_rules r JOIN contractors c ON c.id = r.contractor_id
      ORDER BY c.name COLLATE NOCASE, r.work_location`,
  ).map(parseRow);
  const contractors = all<any>('SELECT id, code, name, is_active FROM contractors ORDER BY name COLLATE NOCASE');
  const shifts = all<any>('SELECT id, code, name, start_time, end_time FROM shifts WHERE is_active = 1 ORDER BY name COLLATE NOCASE');
  const leaveTypes = all<any>('SELECT id, code, name, is_paid FROM leave_types WHERE is_active = 1 ORDER BY name COLLATE NOCASE');
  const designationRates = all<any>(
    `SELECT r.*, c.code AS contractor_code, c.name AS contractor_name
       FROM contractor_designation_rates r JOIN contractors c ON c.id = r.contractor_id
      ORDER BY c.name COLLATE NOCASE, r.designation COLLATE NOCASE`,
  );
  res.json({
    rows,
    designationRates,
    contractors,
    shifts,
    leaveTypes,
    defaults: DEFAULTS,
    locations: LOCATIONS,
    methods: METHODS,
    bases: BASES,
    codes: OFFICIAL_CODES,
  });
}));

router.post('/contractor-rules', requirePermission('contractors', 'edit'), ah((req, res) => {
  const v = validate(req.body);
  const result = run(
    `INSERT INTO contractor_rules
      (contractor_id, work_location, attendance_method, present_min_hours, half_day_min_hours, grace_minutes,
       weekly_off_pay, holiday_pay, allowed_shift_ids, ot_allowed, ot_min_minutes, ot_rounding, ot_rate,
       monthly_ot_limit_hours, wage_basis_json, bill_components_json, pf_percent, esi_percent, bonus_percent,
       service_charge_percent, gst_percent, pf_on, esi_on, bonus_on, service_charge_on, gst_on,
       leave_paid_json, weekly_off_days, holiday_calendar, ot_rate_basis, ot_daily_limit_hours, ot_approval_role,
       daily_wage_rate, wage_basis, bill_includes_pf, bill_includes_esi, bill_includes_bonus,
       bill_includes_service_charge, bill_includes_gst, bill_includes_ssf_employee, bill_includes_ssf_employer,
       bill_includes_gratuity, ssf_employee_percent, ssf_employer_percent, gratuity_percent,
       invoice_service_charge_percent, paid_leave_days_per_year, sick_leave_days_per_year, leave_allowed_before_unpaid, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v.contractorId,
    v.workLocation,
    v.attendanceMethod,
    v.presentMinHours,
    v.halfDayMinHours,
    v.graceMinutes,
    v.weeklyOffPay,
    v.holidayPay,
    JSON.stringify(v.allowedShiftIds),
    v.otAllowed,
    v.otMinMinutes,
    v.otRounding,
    v.otRate,
    v.monthlyOtLimitHours,
    JSON.stringify(v.wageBasis),
    JSON.stringify(v.billComponents),
    v.pfPercent,
    v.esiPercent,
    v.bonusPercent,
    v.serviceChargePercent,
    v.gstPercent,
    v.pfOn,
    v.esiOn,
    v.bonusOn,
    v.onServiceCharge,
    v.gstOn,
    JSON.stringify(v.leavePaid),
    JSON.stringify(v.weeklyOffDays),
    v.holidayCalendar,
    v.otRateBasis,
    v.otDailyLimitHours,
    v.otApprovalRole,
    v.dailyWageRate,
    v.wageBasisMode,
    v.billIncludesPf,
    v.billIncludesEsi,
    v.billIncludesBonus,
    v.billIncludesServiceCharge,
    v.billIncludesGst,
    v.billIncludesSsfEmployee,
    v.billIncludesSsfEmployer,
    v.billIncludesGratuity,
    v.ssfEmployeePercent,
    v.ssfEmployerPercent,
    v.gratuityPercent,
    v.invoiceServiceChargePercent,
    v.paidLeaveDaysPerYear,
    v.sickLeaveDaysPerYear,
    v.leaveAllowedBeforeUnpaid,
    req.user!.id,
    req.user!.id,
  );
  run('UPDATE contractor_rules SET unit_price = ? WHERE id = ?', v.unitPrice, result.lastInsertRowid);
  audit(req, {
    module: 'contractors',
    action: 'rules_create',
    recordType: 'contractor_rules',
    recordId: result.lastInsertRowid,
    after: v,
  });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/contractor-rules/:id', requirePermission('contractors', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const beforeRaw = get<any>('SELECT * FROM contractor_rules WHERE id = ?', id);
  if (!beforeRaw) throw notFound('Contractor rule not found');
  const before = parseRow(beforeRaw);
  const v = validate(
    {
      ...beforeRaw,
      ...req.body,
      contractorId: req.body?.contractorId ?? beforeRaw.contractor_id,
      workLocation: req.body?.workLocation ?? beforeRaw.work_location,
      attendanceMethod: req.body?.attendanceMethod ?? beforeRaw.attendance_method,
      presentMinHours: req.body?.presentMinHours ?? beforeRaw.present_min_hours,
      halfDayMinHours: req.body?.halfDayMinHours ?? beforeRaw.half_day_min_hours,
      graceMinutes: req.body?.graceMinutes ?? beforeRaw.grace_minutes,
      weeklyOffPay: req.body?.weeklyOffPay ?? beforeRaw.weekly_off_pay,
      holidayPay: req.body?.holidayPay ?? beforeRaw.holiday_pay,
      allowedShiftIds: req.body?.allowedShiftIds ?? before.allowed_shift_ids,
      otAllowed: req.body?.otAllowed ?? beforeRaw.ot_allowed,
      otMinMinutes: req.body?.otMinMinutes ?? beforeRaw.ot_min_minutes,
      otRounding: req.body?.otRounding ?? beforeRaw.ot_rounding,
      otRate: req.body?.otRate ?? beforeRaw.ot_rate,
      monthlyOtLimitHours: req.body?.monthlyOtLimitHours ?? beforeRaw.monthly_ot_limit_hours,
      wageBasis: req.body?.wageBasis ?? before.wage_basis,
      billComponents: req.body?.billComponents ?? before.bill_components,
      pfPercent: req.body?.pfPercent ?? beforeRaw.pf_percent,
      esiPercent: req.body?.esiPercent ?? beforeRaw.esi_percent,
      bonusPercent: req.body?.bonusPercent ?? beforeRaw.bonus_percent,
      serviceChargePercent: req.body?.serviceChargePercent ?? beforeRaw.service_charge_percent,
      gstPercent: req.body?.gstPercent ?? beforeRaw.gst_percent,
      pfOn: req.body?.pfOn ?? beforeRaw.pf_on,
      esiOn: req.body?.esiOn ?? beforeRaw.esi_on,
      bonusOn: req.body?.bonusOn ?? beforeRaw.bonus_on,
      serviceChargeOn: req.body?.serviceChargeOn ?? beforeRaw.service_charge_on,
      gstOn: req.body?.gstOn ?? beforeRaw.gst_on,
      leavePaid: req.body?.leavePaid ?? before.leave_paid,
      weeklyOffDays: req.body?.weeklyOffDays ?? before.weekly_off_days,
      holidayCalendar: req.body?.holidayCalendar ?? before.holiday_calendar,
      otRateBasis: req.body?.otRateBasis ?? before.ot_rate_basis,
      otDailyLimitHours: req.body?.otDailyLimitHours ?? before.ot_daily_limit_hours,
      otApprovalRole: req.body?.otApprovalRole ?? before.ot_approval_role,
      dailyWageRate: req.body?.dailyWageRate ?? before.daily_wage_rate,
      unitPrice: req.body?.unitPrice ?? before.unit_price,
      wageBasisMode: req.body?.wageBasisMode ?? before.wage_basis_mode,
      billIncludesPf: req.body?.billIncludesPf ?? before.bill_includes_pf,
      billIncludesEsi: req.body?.billIncludesEsi ?? before.bill_includes_esi,
      billIncludesBonus: req.body?.billIncludesBonus ?? before.bill_includes_bonus,
      billIncludesServiceCharge: req.body?.billIncludesServiceCharge ?? before.bill_includes_service_charge,
      billIncludesGst: req.body?.billIncludesGst ?? before.bill_includes_gst,
      billIncludesSsfEmployee: req.body?.billIncludesSsfEmployee ?? before.bill_includes_ssf_employee,
      billIncludesSsfEmployer: req.body?.billIncludesSsfEmployer ?? before.bill_includes_ssf_employer,
      billIncludesGratuity: req.body?.billIncludesGratuity ?? before.bill_includes_gratuity,
      ssfEmployeePercent: req.body?.ssfEmployeePercent ?? before.ssf_employee_percent,
      ssfEmployerPercent: req.body?.ssfEmployerPercent ?? before.ssf_employer_percent,
      gratuityPercent: req.body?.gratuityPercent ?? before.gratuity_percent,
      invoiceServiceChargePercent: req.body?.invoiceServiceChargePercent ?? beforeRaw.invoice_service_charge_percent,
      paidLeaveDaysPerYear: req.body?.paidLeaveDaysPerYear ?? before.paid_leave_days_per_year,
      sickLeaveDaysPerYear: req.body?.sickLeaveDaysPerYear ?? before.sick_leave_days_per_year,
      leaveAllowedBeforeUnpaid: req.body?.leaveAllowedBeforeUnpaid ?? before.leave_allowed_before_unpaid,
    },
    id,
  );
  run(
    `UPDATE contractor_rules SET
       contractor_id = ?, work_location = ?, attendance_method = ?, present_min_hours = ?, half_day_min_hours = ?,
       grace_minutes = ?, weekly_off_pay = ?, holiday_pay = ?, allowed_shift_ids = ?, ot_allowed = ?,
       ot_min_minutes = ?, ot_rounding = ?, ot_rate = ?, monthly_ot_limit_hours = ?, wage_basis_json = ?,
       bill_components_json = ?, pf_percent = ?, esi_percent = ?, bonus_percent = ?, service_charge_percent = ?,
       gst_percent = ?, pf_on = ?, esi_on = ?, bonus_on = ?, service_charge_on = ?, gst_on = ?,
       leave_paid_json = ?, weekly_off_days = ?, holiday_calendar = ?, ot_rate_basis = ?, ot_daily_limit_hours = ?,
       ot_approval_role = ?, daily_wage_rate = ?, wage_basis = ?, bill_includes_pf = ?, bill_includes_esi = ?,
       bill_includes_bonus = ?, bill_includes_service_charge = ?, bill_includes_gst = ?,
       bill_includes_ssf_employee = ?, bill_includes_ssf_employer = ?, bill_includes_gratuity = ?,
       ssf_employee_percent = ?, ssf_employer_percent = ?, gratuity_percent = ?,
       invoice_service_charge_percent = ?, paid_leave_days_per_year = ?, sick_leave_days_per_year = ?, leave_allowed_before_unpaid = ?,
       updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`,
    v.contractorId,
    v.workLocation,
    v.attendanceMethod,
    v.presentMinHours,
    v.halfDayMinHours,
    v.graceMinutes,
    v.weeklyOffPay,
    v.holidayPay,
    JSON.stringify(v.allowedShiftIds),
    v.otAllowed,
    v.otMinMinutes,
    v.otRounding,
    v.otRate,
    v.monthlyOtLimitHours,
    JSON.stringify(v.wageBasis),
    JSON.stringify(v.billComponents),
    v.pfPercent,
    v.esiPercent,
    v.bonusPercent,
    v.serviceChargePercent,
    v.gstPercent,
    v.pfOn,
    v.esiOn,
    v.bonusOn,
    v.onServiceCharge,
    v.gstOn,
    JSON.stringify(v.leavePaid),
    JSON.stringify(v.weeklyOffDays),
    v.holidayCalendar,
    v.otRateBasis,
    v.otDailyLimitHours,
    v.otApprovalRole,
    v.dailyWageRate,
    v.wageBasisMode,
    v.billIncludesPf,
    v.billIncludesEsi,
    v.billIncludesBonus,
    v.billIncludesServiceCharge,
    v.billIncludesGst,
    v.billIncludesSsfEmployee,
    v.billIncludesSsfEmployer,
    v.billIncludesGratuity,
    v.ssfEmployeePercent,
    v.ssfEmployerPercent,
    v.gratuityPercent,
    v.invoiceServiceChargePercent,
    v.paidLeaveDaysPerYear,
    v.sickLeaveDaysPerYear,
    v.leaveAllowedBeforeUnpaid,
    req.user!.id,
    id,
  );
  run('UPDATE contractor_rules SET unit_price = ? WHERE id = ?', v.unitPrice, id);
  audit(req, {
    module: 'contractors',
    action: 'rules_edit',
    recordType: 'contractor_rules',
    recordId: id,
    before,
    after: v,
  });
  res.json({ ok: true });
}));

// ------------------------------------------------- designation rates
// One rate per designation for each contractor. Global Security uses Commander,
// Shift Commander and Guard. Each row is editable and can be deleted.
router.get('/contractor-designation-rates', requirePermission('contractors', 'view'), ah((req, res) => {
  const contractorId = Number(req.query.contractorId ?? 0);
  const rows = all<any>(
    `SELECT r.*, c.code AS contractor_code, c.name AS contractor_name
       FROM contractor_designation_rates r JOIN contractors c ON c.id = r.contractor_id
      WHERE (? = 0 OR r.contractor_id = ?)
      ORDER BY c.name COLLATE NOCASE, r.designation COLLATE NOCASE`,
    contractorId,
    contractorId,
  );
  res.json({ rows });
}));

router.post('/contractor-designation-rates', requirePermission('contractors', 'edit'), ah((req, res) => {
  const contractorId = Number(req.body?.contractorId);
  if (!contractorId || !get('SELECT id FROM contractors WHERE id = ?', contractorId)) throw badRequest('Select a valid contractor');
  const designation = text(req.body?.designation, 'Designation', 80);
  const rate = num(req.body?.rate ?? 0, 'Rate', 0, 1000000);
  if (get('SELECT id FROM contractor_designation_rates WHERE contractor_id = ? AND designation = ? COLLATE NOCASE', contractorId, designation)) {
    throw badRequest(`This contractor already has a rate for ${designation}`);
  }
  const result = run('INSERT INTO contractor_designation_rates (contractor_id, designation, rate) VALUES (?, ?, ?)', contractorId, designation, rate);
  audit(req, { module: 'contractors', action: 'designation_rate_create', recordType: 'contractor_designation_rate', recordId: result.lastInsertRowid, after: { contractorId, designation, rate } });
  res.status(201).json({ id: result.lastInsertRowid });
}));

router.put('/contractor-designation-rates/:id', requirePermission('contractors', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const before = get<any>('SELECT * FROM contractor_designation_rates WHERE id = ?', id);
  if (!before) throw notFound('Designation rate not found');
  const designation = text(req.body?.designation ?? before.designation, 'Designation', 80);
  const rate = num(req.body?.rate ?? before.rate, 'Rate', 0, 1000000);
  if (get('SELECT id FROM contractor_designation_rates WHERE contractor_id = ? AND designation = ? COLLATE NOCASE AND id <> ?', before.contractor_id, designation, id)) {
    throw badRequest(`This contractor already has a rate for ${designation}`);
  }
  run('UPDATE contractor_designation_rates SET designation = ?, rate = ?, updated_at = datetime(\'now\') WHERE id = ?', designation, rate, id);
  audit(req, { module: 'contractors', action: 'designation_rate_edit', recordType: 'contractor_designation_rate', recordId: id, before, after: { designation, rate } });
  res.json({ ok: true });
}));

router.delete('/contractor-designation-rates/:id', requirePermission('contractors', 'edit'), ah((req, res) => {
  const id = Number(req.params.id);
  const before = get<any>('SELECT * FROM contractor_designation_rates WHERE id = ?', id);
  if (!before) throw notFound('Designation rate not found');
  run('DELETE FROM contractor_designation_rates WHERE id = ?', id);
  audit(req, { module: 'contractors', action: 'designation_rate_delete', recordType: 'contractor_designation_rate', recordId: id, before });
  res.json({ ok: true });
}));

export default router;
