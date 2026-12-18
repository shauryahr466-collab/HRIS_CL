import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, today } from '../api';
import { useDebounced, useRealtime } from '../hooks';
import { useAuth } from '../auth';
import { Button, Input, Modal, Notice, Select, useToast } from '../ui';

// ------------------------------------------------------------------ types & constants
interface ShiftRule {
  id: number;
  code: string;
  name: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  min_hours: number;
  half_day_hours: number;
  grace_late_min: number;
  is_active: number;
}

interface DailyRules {
  graceMinutes: number;
  fullShiftHours: number;
  halfDayHours: number;
  shifts: ShiftRule[];
}

interface DailyRow {
  id: number;
  employeeId: number;
  workDate: string;
  empCode: string;
  name: string;
  role: string | null;
  deptId: number | null;
  department: string | null;
  shiftId: number | null;
  shiftCode: string;
  shiftName: string;
  punchIn: string | null;
  punchOut: string | null;
  workedMins: number;
  lateMins: number;
  otMins: number;
  punchCount: number;
  status: string;
  statusCode: string;
  reasonCode: string | null;
  actionState: string;
  hrNote: string | null;
  isLocked: boolean;
  remarks: string | null;
  updatedAt: string | null;
}

type View = 'table' | 'exceptions' | 'rules' | 'guide';

interface DailyPatch {
  shiftCode?: string;
  punchIn?: string | null;
  punchOut?: string | null;
  status?: string;
  reasonCode?: string | null;
  actionState?: string;
  hrNote?: string | null;
}

interface Flash {
  ids: number[] | null;
  n: number;
}

interface UndoChange {
  employeeId: number;
  inverse: DailyPatch;
}

const PRESETS: Record<string, { label: string; start: string | null; end: string | null; short: string }> = {
  MORNING: { label: 'Morning (09:00–18:00)', short: 'Morning · 09:00–18:00', start: '09:00', end: '18:00' },
  GENERAL: { label: 'General (10:00–19:00)', short: 'General · 10:00–19:00', start: '10:00', end: '19:00' },
  EARLY: { label: 'Early (07:00–16:00)', short: 'Early · 07:00–16:00', start: '07:00', end: '16:00' },
  NIGHT: { label: 'Night (22:00–07:00)', short: 'Night · 22:00–07:00', start: '22:00', end: '07:00' },
  FLEXIBLE: { label: 'Flexible (9h)', short: 'Flexible (9h)', start: null, end: null },
};

const STATUS_OPTIONS = [
  { label: 'Present', tone: 'green' },
  { label: 'Late', tone: 'amber' },
  { label: 'Half Day', tone: 'yellow' },
  { label: 'Absent', tone: 'red' },
  { label: 'WFH', tone: 'blue' },
  { label: 'On Leave', tone: 'indigo' },
  { label: 'Holiday', tone: 'purple' },
  { label: 'Comp Off', tone: 'teal' },
] as const;
const STATUS_TONE: Record<string, string> = Object.fromEntries(STATUS_OPTIONS.map((s) => [s.label, s.tone]));

const REASON_OPTIONS = [
  'None', 'Biometric Miss', 'Forgot Punch', 'Approved Late', 'Client Visit',
  'Medical Leave', 'Personal Leave', 'OT Approved', 'System Glitch',
];

const ACTION_OPTIONS = [
  { label: 'Pending', tone: 'slate' },
  { label: 'Verified', tone: 'green' },
  { label: 'Needs Review', tone: 'amber' },
  { label: 'Flagged', tone: 'red' },
  { label: 'Locked', tone: 'navy' },
] as const;
const ACTION_TONE: Record<string, string> = Object.fromEntries(ACTION_OPTIONS.map((a) => [a.label, a.tone]));

const DEFAULT_RULES: DailyRules = { graceMinutes: 15, fullShiftHours: 9, halfDayHours: 4.5, shifts: [] };

const VIEWS: Array<{ key: View; label: string; icon: string }> = [
  { key: 'table', label: 'Daily Reconciliation', icon: '▦' },
  { key: 'exceptions', label: 'Exceptions Queue', icon: '⚠' },
  { key: 'rules', label: 'Shift & Grace Rules', icon: '🕘' },
  { key: 'guide', label: 'Insights & DB Guide', icon: 'ℹ' },
];

// ------------------------------------------------------------------ pure helpers
function toMinutes(time: string | null | undefined): number | null {
  if (!time) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time).trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function computeMetrics(row: { shiftCode: string; punchIn: string | null; punchOut: string | null }, rules: DailyRules) {
  const code = String(row.shiftCode || 'GENERAL').toUpperCase();
  const preset = PRESETS[code];
  const dbShift = rules.shifts.find((s) => String(s.code).toUpperCase() === code);
  let startMins: number | null = null;
  let breakMins = 0;
  let requiredMins = Math.round(rules.fullShiftHours * 60);
  let halfMins = Math.round(rules.halfDayHours * 60);
  let grace = rules.graceMinutes;
  const flexible = code === 'FLEXIBLE';
  if (preset) {
    startMins = toMinutes(preset.start);
  } else if (dbShift) {
    startMins = toMinutes(dbShift.start_time);
    breakMins = Math.max(0, Number(dbShift.break_minutes) || 0);
    requiredMins = Math.round(Number(dbShift.min_hours) * 60);
    halfMins = Math.round(Number(dbShift.min_hours) * 30);
    if (Number(dbShift.grace_late_min) >= 0) grace = Number(dbShift.grace_late_min);
  }
  const inMins = toMinutes(row.punchIn);
  const outMins = toMinutes(row.punchOut);
  let workedMins = 0;
  if (inMins !== null && outMins !== null) {
    // An OUT time not after IN belongs to the next day (night shift wrap).
    const end = outMins <= inMins ? outMins + 24 * 60 : outMins;
    workedMins = Math.max(0, end - inMins - breakMins);
  }
  let lateMins = 0;
  if (!flexible && inMins !== null && startMins !== null) lateMins = Math.max(0, inMins - startMins - grace);
  let otMins = 0;
  const extra = workedMins - requiredMins;
  if (extra >= 30) otMins = extra;
  return { workedMins, lateMins, otMins, requiredMins, halfMins };
}

function derive(row: DailyRow, rules: DailyRules) {
  const m = computeMetrics(row, rules);
  const hasIn = !!row.punchIn;
  const hasOut = !!row.punchOut;
  const code = String(row.statusCode ?? '').toUpperCase();
  const missingPunch = (hasIn && !hasOut) || (!hasIn && hasOut) || ['MI', 'MD', 'SPF'].includes(code);
  const late = m.lateMins > 0;
  const needsReview = row.actionState === 'Needs Review';
  const flagged = row.actionState === 'Flagged';
  const exception = missingPunch || row.status === 'Absent' || late || needsReview || flagged;
  const critical = missingPunch || row.status === 'Absent' || flagged;
  const warn = !critical && (late || needsReview || row.status === 'Half Day' || row.status === 'Late');
  return { ...m, hasIn, hasOut, missingPunch, exception, critical, warn };
}

function localApply(row: DailyRow, patch: DailyPatch, rules: DailyRules): DailyRow {
  const next: DailyRow = { ...row };
  if ('shiftCode' in patch && patch.shiftCode) next.shiftCode = patch.shiftCode.toUpperCase();
  if ('punchIn' in patch) next.punchIn = patch.punchIn ? patch.punchIn : null;
  if ('punchOut' in patch) next.punchOut = patch.punchOut ? patch.punchOut : null;
  if ('status' in patch && patch.status) next.status = patch.status;
  if ('reasonCode' in patch) next.reasonCode = patch.reasonCode && patch.reasonCode !== 'None' ? patch.reasonCode : null;
  if ('actionState' in patch && patch.actionState) next.actionState = patch.actionState;
  if ('hrNote' in patch) next.hrNote = patch.hrNote ? String(patch.hrNote).trim().slice(0, 500) || null : null;
  if ('shiftCode' in patch || 'punchIn' in patch || 'punchOut' in patch) {
    const m = computeMetrics(next, rules);
    next.workedMins = m.workedMins;
    next.lateMins = m.lateMins;
    next.otMins = m.otMins;
    next.punchCount = (next.punchIn ? 1 : 0) + (next.punchOut ? 1 : 0);
  }
  return next;
}

function inverseOf(row: DailyRow, patch: DailyPatch): DailyPatch {
  const inv: DailyPatch = {};
  if ('shiftCode' in patch) inv.shiftCode = row.shiftCode;
  if ('punchIn' in patch) inv.punchIn = row.punchIn;
  if ('punchOut' in patch) inv.punchOut = row.punchOut;
  if ('status' in patch) inv.status = row.status;
  if ('reasonCode' in patch) inv.reasonCode = row.reasonCode;
  if ('actionState' in patch) inv.actionState = row.actionState;
  if ('hrNote' in patch) inv.hrNote = row.hrNote;
  return inv;
}

function fmtHours(mins: number) {
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}

function csvCell(v: unknown) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ------------------------------------------------------------------ frozen table row
interface RowProps {
  row: DailyRow;
  rules: DailyRules;
  selected: boolean;
  flash: boolean;
  canEdit: boolean;
  onToggle: (employeeId: number) => void;
  onPatch: (employeeId: number, patch: DailyPatch) => void;
}

const Row = memo(function Row({ row, rules, selected, flash, canEdit, onToggle, onPatch }: RowProps) {
  const d = useMemo(() => derive(row, rules), [row, rules]);
  const [note, setNote] = useState(row.hrNote ?? '');
  const noteFocused = useRef(false);
  useEffect(() => {
    if (!noteFocused.current) setNote(row.hrNote ?? '');
  }, [row.hrNote]);

  const lockedByState = row.actionState === 'Locked';
  const locked = row.isLocked || lockedByState;
  const disabled = !canEdit || locked;

  const shiftChoices = useMemo(() => {
    const list: Array<{ value: string; label: string }> = Object.keys(PRESETS).map((k) => ({ value: k, label: PRESETS[k].short }));
    for (const s of rules.shifts) {
      const c = String(s.code).toUpperCase();
      if (PRESETS[c]) continue;
      list.push({ value: c, label: `${s.name} (${s.code})` });
    }
    if (!list.some((x) => x.value === row.shiftCode)) {
      list.push({ value: row.shiftCode, label: row.shiftName || row.shiftCode });
    }
    return list;
  }, [rules.shifts, row.shiftCode, row.shiftName]);

  const rowClass = [
    'dr-row',
    d.critical ? 'dr-row-critical' : d.warn ? 'dr-row-warn' : '',
    selected ? 'dr-row-selected' : '',
    flash ? 'dr-flash' : '',
  ].filter(Boolean).join(' ');

  return (
    <tr className={rowClass}>
      <td className="dr-sticky dr-col-check">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggle(row.employeeId)}
          aria-label={`Select ${row.name}`}
        />
      </td>
      <td className="dr-sticky dr-col-emp">
        <Link to={`/employees/${row.employeeId}`} className="dr-emp-name">{row.name}</Link>
        <div className="dr-emp-meta">
          <span className="mono">{row.empCode}</span>{row.role ? ` · ${row.role}` : ''}
        </div>
      </td>
      <td>{row.department || <span className="muted">—</span>}</td>
      <td>
        <select
          className="dr-select dr-tone-slate"
          value={row.shiftCode}
          disabled={disabled}
          onChange={(e) => onPatch(row.employeeId, { shiftCode: e.target.value })}
          aria-label={`Shift for ${row.name}`}
          title={row.shiftName}
        >
          {shiftChoices.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </td>
      <td>
        <input
          type="time"
          className={`dr-time ${d.hasIn !== d.hasOut ? 'missing' : ''}`}
          value={row.punchIn ?? ''}
          disabled={disabled}
          onChange={(e) => onPatch(row.employeeId, { punchIn: e.target.value || null })}
          aria-label={`Punch in for ${row.name}`}
        />
      </td>
      <td>
        <input
          type="time"
          className={`dr-time ${d.hasIn !== d.hasOut ? 'missing' : ''}`}
          value={row.punchOut ?? ''}
          disabled={disabled}
          onChange={(e) => onPatch(row.employeeId, { punchOut: e.target.value || null })}
          aria-label={`Punch out for ${row.name}`}
        />
      </td>
      <td className="right mono nowrap" title={`Required ${fmtHours(d.requiredMins)} · Half day ${fmtHours(d.halfMins)}`}>
        {d.workedMins > 0 ? fmtHours(d.workedMins) : <span className="muted">—</span>}
      </td>
      <td className="nowrap">
        {d.lateMins > 0 ? <span className="dr-min dr-min-late">{d.lateMins}m late</span> : null}
        {d.otMins > 0 ? <span className="dr-min dr-min-ot">OT {fmtHours(d.otMins)}</span> : null}
        {d.lateMins === 0 && d.otMins === 0 ? <span className="muted">—</span> : null}
      </td>
      <td>
        <select
          className={`dr-select dr-tone-${STATUS_TONE[row.status] ?? 'slate'}`}
          value={row.status}
          disabled={disabled}
          onChange={(e) => onPatch(row.employeeId, { status: e.target.value })}
          aria-label={`Status for ${row.name}`}
        >
          {!STATUS_OPTIONS.some((s) => s.label === row.status) ? <option value={row.status}>{row.status}</option> : null}
          {STATUS_OPTIONS.map((s) => <option key={s.label} value={s.label}>{s.label}</option>)}
        </select>
      </td>
      <td>
        <select
          className="dr-select dr-tone-slate"
          value={row.reasonCode ?? 'None'}
          disabled={disabled}
          onChange={(e) => onPatch(row.employeeId, { reasonCode: e.target.value === 'None' ? null : e.target.value })}
          aria-label={`Reason for ${row.name}`}
        >
          {REASON_OPTIONS.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </td>
      <td>
        <select
          className={`dr-select dr-tone-${ACTION_TONE[row.actionState] ?? 'slate'}`}
          value={row.actionState}
          disabled={!canEdit || row.isLocked}
          onChange={(e) => onPatch(row.employeeId, { actionState: e.target.value })}
          aria-label={`Action for ${row.name}`}
        >
          {!ACTION_OPTIONS.some((a) => a.label === row.actionState) ? <option value={row.actionState}>{row.actionState}</option> : null}
          {ACTION_OPTIONS.map((a) => <option key={a.label} value={a.label}>{a.label}</option>)}
        </select>
      </td>
      <td>
        <input
          className="dr-note"
          value={note}
          disabled={disabled}
          placeholder="Add note…"
          onFocus={() => { noteFocused.current = true; }}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => {
            noteFocused.current = false;
            const next = note.trim();
            if (next !== (row.hrNote ?? '')) onPatch(row.employeeId, { hrNote: next || null });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') { setNote(row.hrNote ?? ''); (e.target as HTMLInputElement).blur(); }
          }}
          aria-label={`HR note for ${row.name}`}
        />
      </td>
    </tr>
  );
});

// ------------------------------------------------------------------ rules view
function RulesView({
  rules,
  setRules,
  savedJson,
  onSave,
  saving,
  canEdit,
}: {
  rules: DailyRules;
  setRules: (next: DailyRules) => void;
  savedJson: string;
  onSave: () => void;
  saving: boolean;
  canEdit: boolean;
}) {
  const dirty = JSON.stringify(rules) !== savedJson;
  return (
    <div className="stack">
      <div className="dr-panel-head">
        <div>
          <h2>Shift &amp; Grace Rules</h2>
          <p className="small muted">Change a value to see the Daily Reconciliation metrics recalculate immediately. Save to keep the rule for everyone.</p>
        </div>
        <div className="row">
          {dirty ? <span className="badge tone-amber">Unsaved changes</span> : <span className="badge tone-green">Saved</span>}
          <Button variant="primary" loading={saving} disabled={!canEdit || !dirty} onClick={onSave}>Save rules</Button>
        </div>
      </div>
      <div className="dr-rules-grid">
        <div className="card card-pad">
          <h3>Default rules</h3>
          <p className="small muted mb8">Used by the preset shifts and by any shift without its own grace value.</p>
          <div className="form-grid">
            <label className="field">
              <span className="field-label">Grace minutes</span>
              <Input
                type="number" min={0} max={180} disabled={!canEdit}
                value={rules.graceMinutes}
                onChange={(e) => setRules({ ...rules, graceMinutes: Number(e.target.value) })}
              />
              <span className="field-hint">Late up to this many minutes is on time.</span>
            </label>
            <label className="field">
              <span className="field-label">Full-shift standard hours</span>
              <Input
                type="number" min={1} max={24} step="0.5" disabled={!canEdit}
                value={rules.fullShiftHours}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setRules({ ...rules, fullShiftHours: n, halfDayHours: Math.round((n / 2) * 100) / 100 });
                }}
              />
              <span className="field-hint">Worked minutes above this count as OT (30 min minimum).</span>
            </label>
            <label className="field">
              <span className="field-label">Half-day hours</span>
              <Input
                type="number" min={0.5} max={12} step="0.5" disabled={!canEdit}
                value={rules.halfDayHours}
                onChange={(e) => setRules({ ...rules, halfDayHours: Number(e.target.value) })}
              />
              <span className="field-hint">Half of the full shift by default.</span>
            </label>
          </div>
        </div>
        <div className="card card-pad">
          <h3>Shift presets in the grid</h3>
          <p className="small muted mb8">The Shift dropdown offers these five presets plus your Shift Master shifts.</p>
          <table className="dr-mini-table">
            <thead><tr><th>Preset</th><th>Start</th><th>End</th><th>Required</th></tr></thead>
            <tbody>
              {Object.entries(PRESETS).map(([code, p]) => (
                <tr key={code}>
                  <td><strong>{p.label}</strong></td>
                  <td>{p.start ?? 'Any'}</td>
                  <td>{p.end ?? 'Any'}</td>
                  <td>{code === 'FLEXIBLE' ? '9h' : `${rules.fullShiftHours}h`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="card card-pad">
        <h3>Shift Master rules</h3>
        <p className="small muted mb8">Half day is always half of the full hours. Leave grace empty to inherit the default grace.</p>
        <div className="table-wrap" style={{ maxHeight: 360 }}>
          <table className="data-table">
            <thead>
              <tr><th>Code</th><th>Shift</th><th>Timing</th><th>Full hours</th><th>Half day</th><th>Late grace (min)</th><th>Status</th></tr>
            </thead>
            <tbody>
              {rules.shifts.map((s, idx) => (
                <tr key={s.id}>
                  <td className="mono"><strong>{s.code}</strong></td>
                  <td>{s.name}</td>
                  <td className="mono nowrap">{s.start_time}–{s.end_time}</td>
                  <td style={{ width: 110 }}>
                    <Input
                      type="number" min={1} max={24} step="0.5" disabled={!canEdit}
                      value={s.min_hours}
                      onChange={(e) => {
                        const next = [...rules.shifts];
                        next[idx] = { ...s, min_hours: Number(e.target.value), half_day_hours: Number(e.target.value) / 2 };
                        setRules({ ...rules, shifts: next });
                      }}
                    />
                  </td>
                  <td className="mono">{Number(s.min_hours) / 2}h</td>
                  <td style={{ width: 130 }}>
                    <Input
                      type="number" min={0} max={180} disabled={!canEdit}
                      placeholder={`Default (${rules.graceMinutes})`}
                      value={Number(s.grace_late_min) >= 0 ? s.grace_late_min : ''}
                      onChange={(e) => {
                        const next = [...rules.shifts];
                        next[idx] = { ...s, grace_late_min: e.target.value === '' ? -1 : Number(e.target.value) };
                        setRules({ ...rules, shifts: next });
                      }}
                    />
                  </td>
                  <td>{s.is_active ? <span className="badge tone-green">Active</span> : <span className="badge tone-slate">Inactive</span>}</td>
                </tr>
              ))}
              {rules.shifts.length === 0 ? <tr><td colSpan={7} className="table-state">No shifts configured</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ guide view
function GuideView() {
  return (
    <div className="stack">
      <div className="dr-panel-head">
        <div>
          <h2>Insights &amp; DB Guide</h2>
          <p className="small muted">How the daily workflow runs, and where the data lives.</p>
        </div>
      </div>
      <div className="dr-rules-grid">
        <div className="card card-pad">
          <h3>Daily workflow</h3>
          <ol className="dr-guide-list">
            <li><strong>Pick the date</strong> in the top bar. Every active employee shows one row for that day. A row is saved only when you edit it.</li>
            <li><strong>Fix the punches</strong> inline: Punch In, Punch Out and Shift. Work hours, late minutes and OT recalculate on that row only.</li>
            <li><strong>Set Status, Reason and HR Note</strong> directly in the row. Notes save when you press Enter or leave the field.</li>
            <li><strong>Work the Exceptions Queue</strong> (left menu). It collects missing punches, light late rows, absences and flagged rows; the badge shows the live count.</li>
            <li><strong>Verify clean rows</strong> with Verify All Clean, or mark single rows Verified in the Action column.</li>
            <li><strong>Undo</strong> the last 30 edits with the button or Ctrl+Z. Undo does not fire while you type inside an input.</li>
          </ol>
        </div>
        <div className="card card-pad">
          <h3>Exception rules</h3>
          <ul className="dr-guide-list">
            <li><span className="badge tone-red">Rose row</span> Missing punch, absent, or Flagged. Check the punch times first.</li>
            <li><span className="badge tone-amber">Amber row</span> Late beyond grace, Half Day, or Needs Review.</li>
            <li><strong>Missing punch</strong> One of IN/OUT is empty, or the stored code is MI, MD or SPF.</li>
            <li><strong>Late</strong> IN time minus shift start minus grace is more than zero.</li>
            <li><strong>Night shifts</strong> An OUT time not after IN is treated as the next day. Example: 22:00 to 07:00 is 9 hours.</li>
            <li><strong>OT</strong> Minutes worked above the required shift hours, when at least 30 minutes extra.</li>
            <li><strong>Global Security</strong> Required hours come from the shift (12h, half day 6h) and the Global Security rule.</li>
          </ul>
        </div>
      </div>
      <div className="card card-pad">
        <h3>Database guide</h3>
        <div className="dr-rules-grid">
          <div>
            <p className="strong mb8">One summary row per day</p>
            <p className="small muted">
              The daily summary lives in the existing <code>attendance_daily</code> table (not a duplicate table).
              One row per <code>(employee_id, work_date)</code> with a UNIQUE constraint.
              New columns: <code>shift_code</code>, <code>reason_code</code>, <code>action_state</code>, <code>hr_note</code>.
              Indexes: <code>idx_da_date_status_action (work_date, status_code, action_state)</code> and
              <code> idx_da_date_action (work_date, action_state)</code>.
            </p>
            <p className="small muted mt8">
              The page reads this summary only. It never aggregates <code>raw_punches</code> on load. Raw punches stay append-only;
              duplicate events with the same employee and timestamp are skipped at insert.
            </p>
            <p className="small muted mt8">
              <strong>2-minute double-tap dedupe is not applied.</strong> The module brief asked for it, but project rule 13
              (Do not touch: punch insert and fingerprint logic, existing raw punch rows) wins. A 2-minute window would also drop
              real punches, such as IN and OUT close together. Exact repeats at the same second are still skipped by the
              deterministic fingerprint. To change this rule, update <code>docs/PROJECT_RULES.md</code> first, then change
              <code> insertPunches</code> in <code>server/src/services/punches.ts</code>.
            </p>
          </div>
          <div>
            <p className="strong mb8">Fast endpoints</p>
            <ul className="dr-guide-list">
              <li><code>GET /api/attendance/daily?date=YYYY-MM-DD</code> Loads the day rows, rules and departments in one call. It never writes. Employees with no stored row get a virtual row (id -employeeId).</li>
              <li><code>PATCH /api/attendance/:id</code> Updates only the changed fields and recomputed minutes; one audit row per edit. A negative id creates the stored row on the first edit.</li>
              <li><code>PATCH /api/attendance/bulk</code> Updates Status, Action, Reason or Note for one date and a list of employee ids in one transaction. Locked rows come back in skippedIds.</li>
              <li><code>GET /api/attendance/daily/rules</code> Reads the grace and shift rules.</li>
              <li><code>PUT /api/attendance/daily/rules</code> Saves the grace, half-day, full-shift and shift rules.</li>
            </ul>
            <p className="small muted mt8">
              Each edit is optimistic: the row changes on screen at once, the PATCH runs in the background, and the row rolls back
              with an error toast if the server rejects it. Locked rows and locked months are rejected by the server.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ main page
export default function Reconciliation() {
  const toast = useToast();
  const { has } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const canEdit = has('reconciliation', 'edit');
  const canExport = has('reconciliation', 'export') || canEdit;

  const rawView = searchParams.get('view') as View | null;
  const view: View = rawView && ['table', 'exceptions', 'rules', 'guide'].includes(rawView) ? rawView : 'table';
  function setView(v: View) {
    const next = new URLSearchParams(searchParams);
    if (v === 'table') next.delete('view');
    else next.set('view', v);
    setSearchParams(next, { replace: true });
  }

  const initialDate = /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('date') ?? '') ? (searchParams.get('date') as string) : today();
  const [date, setDate] = useState(initialDate);
  const [rows, setRows] = useState<Map<number, DailyRow>>(new Map());
  const rowsRef = useRef<Map<number, DailyRow>>(new Map());
  const [order, setOrder] = useState<number[]>([]);
  const [rules, setRulesState] = useState<DailyRules>(DEFAULT_RULES);
  const rulesRef = useRef<DailyRules>(DEFAULT_RULES);
  const [savedRulesJson, setSavedRulesJson] = useState(JSON.stringify(DEFAULT_RULES));
  const [departments, setDepartments] = useState<Array<{ id: number; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingRules, setSavingRules] = useState(false);

  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search, 100);
  const [deptFilter, setDeptFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [exceptionsOnly, setExceptionsOnly] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [visibleLimit, setVisibleLimit] = useState(150);

  const [bulkStatus, setBulkStatus] = useState('');
  const [bulkAction, setBulkAction] = useState('');
  const [verifyOpen, setVerifyOpen] = useState(false);

  const [undoCount, setUndoCount] = useState(0);
  const undoRef = useRef<Array<{ changes: UndoChange[] }>>([]);

  const [sync, setSync] = useState<{ saving: boolean; latency: number | null; at: string | null }>({ saving: false, latency: null, at: null });
  const savingRef = useRef(0);
  const pendingByRow = useRef<Map<number, number>>(new Map());
  const flashCounter = useRef(0);
  const [flash, setFlash] = useState<Flash | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [subCollapsed, setSubCollapsed] = useState(() => {
    try { return localStorage.getItem('dr.subnavCollapsed') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('dr.subnavCollapsed', subCollapsed ? '1' : '0'); } catch { /* optional */ }
  }, [subCollapsed]);

  const setRules = useCallback((next: DailyRules) => {
    rulesRef.current = next;
    setRulesState(next);
  }, []);

  const updateRows = useCallback((fn: (m: Map<number, DailyRow>) => Map<number, DailyRow>) => {
    const next = fn(rowsRef.current);
    rowsRef.current = next;
    setRows(next);
  }, []);

  const applyServerRows = useCallback((list: DailyRow[], nextRules: DailyRules, nextDepts: Array<{ id: number; name: string }>) => {
    const map = new Map<number, DailyRow>();
    for (const r of list) map.set(r.employeeId, r);
    rowsRef.current = map;
    setRows(map);
    setOrder(list.map((r) => r.employeeId));
    rulesRef.current = nextRules;
    setRulesState(nextRules);
    const json = JSON.stringify(nextRules);
    setSavedRulesJson(json);
    setDepartments(nextDepts);
  }, []);

  const load = useCallback(async (d: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.get<any>(`/attendance/daily?date=${encodeURIComponent(d)}`);
      applyServerRows(res.rows ?? [], res.rules ?? DEFAULT_RULES, res.departments ?? []);
      setSelected(new Set());
      undoRef.current = [];
      setUndoCount(0);
      pendingByRow.current.clear();
    } catch (err: any) {
      setLoadError(err?.message ?? 'Could not load attendance');
    } finally {
      setLoading(false);
    }
  }, [applyServerRows]);

  const dateRef = useRef(date);
  dateRef.current = date;
  useEffect(() => { load(date); }, [date, load]);

  useRealtime((event, payload) => {
    if (savingRef.current > 0) return;
    if (event === 'attendance.processed' || event === 'dashboard.refresh' || event === 'rulesSaved') {
      if (payload?.date && payload.date !== dateRef.current) return;
      load(dateRef.current);
    }
  });

  // ---------------------------------------------------------------- optimistic edits
  const triggerFlash = useCallback((ids: number[] | null) => {
    const n = ++flashCounter.current;
    setFlash({ ids, n });
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => {
      setFlash((prev) => (prev && prev.n === n ? null : prev));
    }, 900);
  }, []);

  const pushUndo = useCallback((entry: { changes: UndoChange[] }) => {
    undoRef.current.push(entry);
    if (undoRef.current.length > 30) undoRef.current.shift();
    setUndoCount(undoRef.current.length);
  }, []);

  const removeUndo = useCallback((entry: { changes: UndoChange[] }) => {
    const idx = undoRef.current.indexOf(entry);
    if (idx >= 0) undoRef.current.splice(idx, 1);
    setUndoCount(undoRef.current.length);
  }, []);

  const revertRows = useCallback((items: UndoChange[]) => {
    if (!items.length) return;
    updateRows((prev) => {
      const m = new Map(prev);
      for (const ch of items) {
        const cur = m.get(ch.employeeId);
        if (cur) m.set(ch.employeeId, localApply(cur, ch.inverse, rulesRef.current));
      }
      return m;
    });
  }, [updateRows]);

  const sendQueues = useRef<Map<number, Promise<unknown>>>(new Map());

  const applyPatch = useCallback(async (
    employeeId: number,
    patch: DailyPatch,
    opts?: { noUndo?: boolean },
  ): Promise<boolean> => {
    const current = rowsRef.current.get(employeeId);
    if (!current) return false;
    const inverse = inverseOf(current, patch);
    updateRows((prev) => {
      const m = new Map(prev);
      m.set(employeeId, localApply(current, patch, rulesRef.current));
      return m;
    });
    if (!opts?.noUndo) pushUndo({ changes: [{ employeeId, inverse }] });
    pendingByRow.current.set(employeeId, (pendingByRow.current.get(employeeId) ?? 0) + 1);
    savingRef.current++;
    setSync((s) => ({ ...s, saving: true }));
    const started = performance.now();
    // Saves for the same row run in order, so the last response matches the last edit.
    const previous = sendQueues.current.get(employeeId) ?? Promise.resolve();
    const request = previous.catch(() => undefined).then(() =>
      api.patch<DailyRow>(`/attendance/${current.id}`, { ...patch, workDate: current.workDate }),
    );
    sendQueues.current.set(employeeId, request);
    try {
      const serverRow = await request;
      const latency = Math.round(performance.now() - started);
      const remaining = (pendingByRow.current.get(employeeId) ?? 1) - 1;
      pendingByRow.current.set(employeeId, remaining);
      if (remaining <= 0 && serverRow?.id) {
        updateRows((prev) => {
          const m = new Map(prev);
          m.set(employeeId, serverRow);
          return m;
        });
      }
      triggerFlash([employeeId]);
      setSync((s) => ({ ...s, latency, at: new Date().toLocaleTimeString() }));
      return true;
    } catch (err: any) {
      pendingByRow.current.set(employeeId, Math.max(0, (pendingByRow.current.get(employeeId) ?? 1) - 1));
      revertRows([{ employeeId, inverse }]);
      toast.error(err?.message ?? 'Could not save the change. The row was put back.');
      return false;
    } finally {
      savingRef.current = Math.max(0, savingRef.current - 1);
      if (savingRef.current === 0) setSync((s) => ({ ...s, saving: false }));
    }
  }, [pushUndo, revertRows, toast, triggerFlash, updateRows]);

  const applyBulk = useCallback(async (
    employeeIds: number[],
    patch: DailyPatch,
    opts?: { noUndo?: boolean },
  ): Promise<{ ok: boolean; updated: number; skipped: number }> => {
    if (!employeeIds.length) return { ok: true, updated: 0, skipped: 0 };
    const changes: UndoChange[] = [];
    updateRows((prev) => {
      const m = new Map(prev);
      for (const employeeId of employeeIds) {
        const row = m.get(employeeId);
        if (!row) continue;
        changes.push({ employeeId, inverse: inverseOf(row, patch) });
        m.set(employeeId, localApply(row, patch, rulesRef.current));
      }
      return m;
    });
    if (!changes.length) return { ok: true, updated: 0, skipped: 0 };
    const entry = { changes };
    if (!opts?.noUndo) pushUndo(entry);
    savingRef.current++;
    setSync((s) => ({ ...s, saving: true }));
    const started = performance.now();
    try {
      const res = await api.patch<{ updated: number; skipped: number; skippedIds?: number[] }>('/attendance/bulk', {
        date: dateRef.current,
        employeeIds,
        patch,
      });
      const latency = Math.round(performance.now() - started);
      const skipped = new Set(res.skippedIds ?? []);
      if (skipped.size) {
        revertRows(changes.filter((c) => skipped.has(c.employeeId)));
        entry.changes = entry.changes.filter((c) => !skipped.has(c.employeeId));
        if (entry.changes.length === 0) removeUndo(entry);
      }
      triggerFlash(employeeIds.filter((id) => !skipped.has(id)));
      setSync((s) => ({ ...s, latency, at: new Date().toLocaleTimeString() }));
      return { ok: true, updated: res.updated ?? 0, skipped: res.skipped ?? skipped.size };
    } catch (err: any) {
      revertRows(changes);
      removeUndo(entry);
      toast.error(err?.message ?? 'Bulk update failed. Changes were rolled back.');
      return { ok: false, updated: 0, skipped: 0 };
    } finally {
      savingRef.current = Math.max(0, savingRef.current - 1);
      if (savingRef.current === 0) setSync((s) => ({ ...s, saving: false }));
    }
  }, [pushUndo, removeUndo, revertRows, toast, triggerFlash, updateRows]);

  const undo = useCallback(async () => {
    const entry = undoRef.current.pop();
    setUndoCount(undoRef.current.length);
    if (!entry) {
      toast.info('Nothing to undo');
      return;
    }
    const timeChanges: UndoChange[] = [];
    const groups = new Map<string, { patch: DailyPatch; ids: number[] }>();
    for (const ch of entry.changes) {
      if ('shiftCode' in ch.inverse || 'punchIn' in ch.inverse || 'punchOut' in ch.inverse) {
        timeChanges.push(ch);
        continue;
      }
      const key = JSON.stringify(ch.inverse);
      const g = groups.get(key) ?? { patch: ch.inverse, ids: [] };
      g.ids.push(ch.employeeId);
      groups.set(key, g);
    }
    let ok = true;
    for (const g of groups.values()) {
      const res = await applyBulk(g.ids, g.patch, { noUndo: true });
      ok = ok && res.ok;
    }
    for (const ch of timeChanges) {
      ok = (await applyPatch(ch.employeeId, ch.inverse, { noUndo: true })) && ok;
    }
    if (ok) toast.info('Last change undone');
  }, [applyBulk, applyPatch, toast]);
  const undoFnRef = useRef(undo);
  undoFnRef.current = undo;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undoFnRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---------------------------------------------------------------- derived data
  const exceptionsCount = useMemo(() => {
    let n = 0;
    for (const r of rows.values()) if (derive(r, rules).exception) n++;
    return n;
  }, [rows, rules]);

  const kpi = useMemo(() => {
    const total = rows.size;
    let presentWfh = 0;
    let lateHalf = 0;
    let absentMissing = 0;
    let leaveOff = 0;
    let verified = 0;
    for (const r of rows.values()) {
      const d = derive(r, rules);
      if (r.status === 'Present' || r.status === 'WFH') presentWfh++;
      if (r.status === 'Late' || r.status === 'Half Day') lateHalf++;
      if (r.status === 'Absent' || d.missingPunch) absentMissing++;
      if (r.status === 'On Leave' || r.status === 'Holiday' || r.status === 'Comp Off') leaveOff++;
      if (r.actionState === 'Verified' || r.actionState === 'Locked') verified++;
    }
    return {
      total,
      presentWfh,
      lateHalf,
      absentMissing,
      leaveOff,
      verifiedPct: total ? Math.round((verified / total) * 100) : 0,
    };
  }, [rows, rules]);

  const filteredIds = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    const onlyExceptions = view === 'exceptions' || exceptionsOnly;
    const ids: number[] = [];
    for (const id of order) {
      const r = rows.get(id);
      if (!r) continue;
      if (onlyExceptions && !derive(r, rules).exception) continue;
      if (deptFilter && String(r.deptId ?? '') !== deptFilter) continue;
      if (statusFilter && r.status !== statusFilter) continue;
      if (actionFilter && r.actionState !== actionFilter) continue;
      if (q) {
        const hay = `${r.empCode} ${r.name} ${r.department ?? ''} ${r.role ?? ''} ${r.hrNote ?? ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      ids.push(id);
    }
    return ids;
  }, [order, rows, rules, view, exceptionsOnly, deptFilter, statusFilter, actionFilter, debouncedSearch]);

  useEffect(() => { setVisibleLimit(150); }, [date, view, exceptionsOnly, deptFilter, statusFilter, actionFilter, debouncedSearch]);

  const visibleIds = useMemo(() => filteredIds.slice(0, visibleLimit), [filteredIds, visibleLimit]);

  const allFilteredSelected = filteredIds.length > 0 && filteredIds.every((id) => selected.has(id));
  const toggleSelect = useCallback((id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const toggleSelectAll = () => {
    setSelected((prev) => {
      if (allFilteredSelected) return new Set();
      const next = new Set(prev);
      for (const id of filteredIds) next.add(id);
      return next;
    });
  };

  const resetFilters = useCallback(() => {
    setSearch('');
    setDeptFilter('');
    setStatusFilter('');
    setActionFilter('');
    setExceptionsOnly(false);
    setSelected(new Set());
  }, []);

  const exportCsv = useCallback(() => {
    if (!canExport) {
      toast.error('Your role cannot export attendance');
      return;
    }
    const header = ['Date', 'Employee ID', 'Employee Name', 'Role', 'Department', 'Shift', 'Punch In', 'Punch Out', 'Work Hrs', 'Late Mins', 'OT Mins', 'Status', 'Reason', 'Action', 'HR Note'];
    const lines = [header.map(csvCell).join(',')];
    for (const id of filteredIds) {
      const r = rows.get(id);
      if (!r) continue;
      const d = derive(r, rules);
      lines.push([
        r.workDate, r.empCode, r.name, r.role ?? '', r.department ?? '',
        PRESETS[r.shiftCode]?.short ?? r.shiftName ?? r.shiftCode,
        r.punchIn ?? '', r.punchOut ?? '', fmtHours(d.workedMins), d.lateMins, d.otMins,
        r.status, r.reasonCode ?? 'None', r.actionState, r.hrNote ?? '',
      ].map(csvCell).join(','));
    }
    const blob = new Blob([`\ufeff${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `daily-reconciliation-${date}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast.success(`Exported ${filteredIds.length} row(s) to CSV`);
  }, [canExport, date, filteredIds, rows, rules, toast]);

  const applyBulkSelection = async () => {
    if (!selected.size) return;
    const patch: DailyPatch = {};
    if (bulkStatus) patch.status = bulkStatus;
    if (bulkAction) patch.actionState = bulkAction;
    if (!patch.status && !patch.actionState) {
      toast.error('Choose a Status or an Action first');
      return;
    }
    const ids = [...selected];
    setSelected(new Set());
    setBulkStatus('');
    setBulkAction('');
    const res = await applyBulk(ids, patch);
    if (res.ok && res.updated) toast.success(`Updated ${res.updated} selected row(s)`);
    if (res.ok && res.skipped) toast.info(`${res.skipped} row(s) were locked or unchanged and stayed as they were`);
  };

  const cleanIds = useMemo(() => {
    const ids: number[] = [];
    for (const id of order) {
      const r = rows.get(id);
      if (!r) continue;
      if (r.actionState === 'Locked' || r.isLocked || r.actionState === 'Verified') continue;
      if (derive(r, rules).exception) continue;
      ids.push(id);
    }
    return ids;
  }, [order, rows, rules]);

  const confirmVerifyClean = async () => {
    setVerifyOpen(false);
    const ids = cleanIds;
    if (!ids.length) return;
    const res = await applyBulk(ids, { actionState: 'Verified' });
    if (res.ok && res.updated) toast.success(`${res.updated} clean row(s) marked Verified`);
  };

  const saveRules = async () => {
    setSavingRules(true);
    try {
      const payload = {
        graceMinutes: rules.graceMinutes,
        fullShiftHours: rules.fullShiftHours,
        halfDayHours: rules.halfDayHours,
        shifts: rules.shifts.map((s) => ({
          id: s.id,
          minHours: s.min_hours,
          graceLate: Number(s.grace_late_min) >= 0 ? Number(s.grace_late_min) : null,
        })),
      };
      const res = await api.put<DailyRules>('/attendance/daily/rules', payload);
      setRules(res);
      setSavedRulesJson(JSON.stringify(res));
      toast.success('Shift and grace rules saved');
    } catch (err: any) {
      toast.error(err?.message ?? 'Could not save rules');
    } finally {
      setSavingRules(false);
    }
  };

  const showTopbar = view === 'table' || view === 'exceptions';
  const syncLabel = sync.saving ? 'Saving…' : sync.latency !== null ? `Synced • ${sync.latency}ms` : 'Synced';

  return (
    <div className={`dr-shell ${subCollapsed ? 'dr-sub-collapsed' : ''}`}>
      {/* left module menu */}
      <aside className="dr-subnav">
        <div className="dr-subnav-head">
          {!subCollapsed ? <span className="dr-subnav-title">Reconciliation</span> : null}
          <button className="icon-btn" onClick={() => setSubCollapsed((v) => !v)} title={subCollapsed ? 'Expand menu' : 'Collapse menu'} aria-label={subCollapsed ? 'Expand menu' : 'Collapse menu'}>
            {subCollapsed ? '»' : '«'}
          </button>
        </div>
        <nav className="dr-subnav-links">
          {VIEWS.map((v) => (
            <button
              key={v.key}
              className={`dr-subnav-link ${view === v.key ? 'active' : ''}`}
              onClick={() => setView(v.key)}
              title={v.label}
              aria-label={v.label}
            >
              <span className="dr-subnav-icon" aria-hidden>{v.icon}</span>
              {!subCollapsed ? <span className="dr-subnav-label">{v.label}</span> : null}
              {v.key === 'exceptions' && exceptionsCount > 0 ? <span className="dr-nav-badge">{exceptionsCount}</span> : null}
            </button>
          ))}
        </nav>
        <div className="dr-subnav-actions">
          <button className="dr-subnav-link" onClick={exportCsv} disabled={!canExport} title="Export filtered rows to CSV">
            <span className="dr-subnav-icon" aria-hidden>⇩</span>
            {!subCollapsed ? <span className="dr-subnav-label">Export CSV</span> : null}
          </button>
          <button className="dr-subnav-link" onClick={resetFilters} title="Reset all filters">
            <span className="dr-subnav-icon" aria-hidden>↺</span>
            {!subCollapsed ? <span className="dr-subnav-label">Reset Filters</span> : null}
          </button>
        </div>
      </aside>

      <div className="dr-main">
        {showTopbar ? (
          <div className="dr-topbar">
            <div className="dr-topbar-left">
              <label className="dr-date-wrap">
                <span className="small muted">Date</span>
                <input type="date" className="input dr-date" value={date} onChange={(e) => { if (e.target.value) setDate(e.target.value); }} />
              </label>
            </div>
            <div className="dr-topbar-right">
              <Button onClick={undo} disabled={undoCount === 0} title="Undo last edit (Ctrl+Z)">Undo{undoCount ? ` (${undoCount})` : ''}</Button>
              {canEdit ? (
                <Button variant="primary" onClick={() => (cleanIds.length ? setVerifyOpen(true) : toast.info('No clean unverified rows on this date'))}>
                  Verify All Clean
                </Button>
              ) : null}
              <span className={`dr-sync ${sync.saving ? 'saving' : ''}`} title={sync.at ? `Last saved ${sync.at}` : 'Live sync'}>
                <span className={`live-dot ${sync.saving ? 'off' : ''}`} /> {syncLabel}
              </span>
            </div>
          </div>
        ) : null}

        {view === 'rules' ? (
          <RulesView rules={rules} setRules={setRules} savedJson={savedRulesJson} onSave={saveRules} saving={savingRules} canEdit={canEdit} />
        ) : view === 'guide' ? (
          <GuideView />
        ) : (
          <>
            {/* KPI strip */}
            <div className="dr-kpi-strip">
              <div className="dr-kpi"><span>Total Staff</span><strong>{kpi.total}</strong></div>
              <div className="dr-kpi dr-kpi-green"><span>Present / WFH</span><strong>{kpi.presentWfh}</strong></div>
              <div className="dr-kpi dr-kpi-amber"><span>Late / Half Day</span><strong>{kpi.lateHalf}</strong></div>
              <div className="dr-kpi dr-kpi-red"><span>Absent / Missing Punch</span><strong>{kpi.absentMissing}</strong></div>
              <div className="dr-kpi dr-kpi-blue"><span>Leave / Off</span><strong>{kpi.leaveOff}</strong></div>
              <div className="dr-kpi dr-kpi-teal"><span>Verified %</span><strong>{kpi.verifiedPct}%</strong></div>
            </div>

            {/* toolbar */}
            <div className="dr-toolbar">
              <Input
                className="dr-search"
                placeholder="Search ID, name, department, role or note"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search rows"
              />
              <label className="dr-filter">
                <span className="small muted">Department</span>
                <Select value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
                  <option value="">All</option>
                  {departments.map((d) => <option key={d.id} value={String(d.id)}>{d.name}</option>)}
                </Select>
              </label>
              <label className="dr-filter">
                <span className="small muted">Status</span>
                <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="">All</option>
                  {STATUS_OPTIONS.map((s) => <option key={s.label} value={s.label}>{s.label}</option>)}
                </Select>
              </label>
              <label className="dr-filter">
                <span className="small muted">Action</span>
                <Select value={actionFilter} onChange={(e) => setActionFilter(e.target.value)}>
                  <option value="">All</option>
                  {ACTION_OPTIONS.map((a) => <option key={a.label} value={a.label}>{a.label}</option>)}
                </Select>
              </label>
              {view !== 'exceptions' ? (
                <label className="dr-ex-toggle">
                  <input type="checkbox" checked={exceptionsOnly} onChange={(e) => setExceptionsOnly(e.target.checked)} />
                  Exceptions only
                </label>
              ) : (
                <span className="badge tone-red">Exceptions queue</span>
              )}
              <span className="dr-count small muted">
                {filteredIds.length === rows.size ? `${rows.size} staff` : `${filteredIds.length} of ${rows.size} staff`}
              </span>
            </div>

            {/* bulk bar */}
            {selected.size > 0 ? (
              <div className="dr-bulkbar">
                <strong>{selected.size} selected</strong>
                <Select value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value)} aria-label="Bulk status">
                  <option value="">Set Status…</option>
                  {STATUS_OPTIONS.map((s) => <option key={s.label} value={s.label}>{s.label}</option>)}
                </Select>
                <Select value={bulkAction} onChange={(e) => setBulkAction(e.target.value)} aria-label="Bulk action">
                  <option value="">Set Action…</option>
                  {ACTION_OPTIONS.map((a) => <option key={a.label} value={a.label}>{a.label}</option>)}
                </Select>
                <Button variant="primary" size="sm" disabled={!canEdit} onClick={applyBulkSelection}>Apply to selected</Button>
                <Button size="sm" variant="ghost" onClick={() => { setSelected(new Set()); setBulkStatus(''); setBulkAction(''); }}>Clear selection</Button>
              </div>
            ) : null}

            {loadError ? <Notice tone="danger">{loadError}</Notice> : null}

            <div className="dr-rule-note" role="note">
              <strong>Double-tap dedupe is off by design.</strong> Project rule 13 forbids changes to punch insert and fingerprint logic.
              Raw punches stay append-only. Only an exact repeat (same employee, same second) is skipped at insert.
              Two punches 2 minutes apart stay as two raw events. Use the Punch In / Punch Out fields to correct a row.
            </div>

            {/* frozen table */}
            <div className="dr-table-wrap">
              <table className="dr-table">
                <thead>
                  <tr>
                    <th className="dr-sticky dr-col-check">
                      <input type="checkbox" checked={allFilteredSelected} onChange={toggleSelectAll} aria-label="Select all visible rows" />
                    </th>
                    <th className="dr-sticky dr-col-emp">Employee</th>
                    <th>Department</th>
                    <th>Shift</th>
                    <th>Punch In</th>
                    <th>Punch Out</th>
                    <th className="right">Work Hrs</th>
                    <th>Late / OT</th>
                    <th>Status</th>
                    <th>Reason</th>
                    <th>Action</th>
                    <th>HR Note</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && rows.size === 0 ? (
                    <tr><td colSpan={12} className="table-state"><span className="btn-spinner dark" /> Loading…</td></tr>
                  ) : visibleIds.length === 0 ? (
                    <tr><td colSpan={12} className="table-state">{rows.size === 0 ? 'No staff found for this date.' : 'No rows match these filters.'}</td></tr>
                  ) : (
                    visibleIds.map((id) => {
                      const row = rows.get(id);
                      if (!row) return null;
                      const flashOn = !!flash && (flash.ids === null || flash.ids.includes(id));
                      return (
                        <Row
                          key={id}
                          row={row}
                          rules={rules}
                          selected={selected.has(id)}
                          flash={flashOn}
                          canEdit={canEdit}
                          onToggle={toggleSelect}
                          onPatch={applyPatch}
                        />
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {filteredIds.length > visibleIds.length ? (
              <div className="dr-more">
                <span className="small muted">Showing {visibleIds.length} of {filteredIds.length} rows</span>
                <Button size="sm" onClick={() => setVisibleLimit((n) => n + 200)}>Show 200 more</Button>
                <Button size="sm" variant="ghost" onClick={() => setVisibleLimit(filteredIds.length)}>Show all</Button>
              </div>
            ) : (
              <div className="dr-more"><span className="small muted">Showing {visibleIds.length} of {filteredIds.length} rows</span></div>
            )}
          </>
        )}
      </div>

      <Modal
        open={verifyOpen}
        title="Verify all clean rows"
        onClose={() => setVerifyOpen(false)}
        footer={
          <>
            <Button onClick={() => setVerifyOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={confirmVerifyClean}>Mark {cleanIds.length} row(s) Verified</Button>
          </>
        }
      >
        <Notice tone="info">
          {cleanIds.length} row(s) on {date} have no exception and are not verified yet. They will be marked Verified.
          You can undo this with the Undo button or Ctrl+Z.
        </Notice>
      </Modal>
    </div>
  );
}
