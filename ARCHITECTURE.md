# Architecture

## Folder layout

- `client/` — React + Vite single-page app. Pages live in `client/src/pages/`. Shared UI in `client/src/ui.tsx`. API client in `client/src/api.ts`.
- `server/src/` — Express + TypeScript backend.
  - `server/src/index.ts` — entry point, HTTP server, WebSocket.
  - `server/src/routes/` — one router per module (attendance, employees, devices, etc.).
  - `server/src/services/` — business logic (monthlyGrid, contractorBill, etc.).
  - `server/src/db/` — SQLite schema, migrations, seed data.
  - `server/src/lib/` — helpers (scope, dates, http, pdf, excel).
- `dist/` — built client (Vite output).
- `dist-server/` — compiled server (tsc output).
- `docs/` — guides and reports.
- `scripts/` — install, start, backup, restore scripts.

## Database tables

Core tables (schema version 22):

- `employees` — employee master (code, name, contractor, location, department, status).
- `contractors` — contractor master.
- `departments`, `branches` — organisation units.
- `shifts`, `roster` — shift definitions and daily roster.
- `attendance_daily` — per-employee per-day summary (first_in, last_out, late_minutes, early_minutes, status).
- `attendance_adjustments` — correction audit rows (field, old/new value, reason, user, timestamp).
- `recon_daily` — daily reconciliation stage (draft/supervisor/hod/hr/finalized, lock flag).
- `attendance_month_locks` — month lock state (year, month, status, locked_at).
- `raw_punches` — immutable biometric punch store.
- `devices` — ZKTeco device registry.
- `force_attendance` — manually forced attendance entries.
- `overtime_recon` — OT calculation and approval.
- `contractor_claims`, `contractor_claim_rows` — contractor claim uploads.
- `contractor_bills`, `contractor_bill_workers`, `contractor_bill_status_history` — contractor billing.
- `leaves`, `holidays` — leave and holiday records.
- `users`, `roles`, `permissions` — RBAC.
- `audit_log` — append-only audit trail.

## Module list

- Dashboard, Biometric, Processing, Daily Reconciliation, Monthly Reconciliation, Contractor Claims, OT Reconciliation, OT Grid, Late/Early, Calendar, Muster, Employees, Contractors, Shifts, Roster, Holidays, Leaves, Force Attendance, Reports, Import/Export, Users, Roles, Audit, Backup, Settings, Masters.

## How a punch becomes a status

1. Raw punch arrives from a device (pull or push) and is stored in `raw_punches` (immutable).
2. The attendance engine groups punches by employee and day, applies shift and roster rules, and computes first IN / last OUT.
3. Late, early, overtime and missing-punch flags are calculated using shift grace and buffers.
4. A daily summary row is written to `attendance_daily` with a status (P, A, H, WO, PH, L, etc.).
5. Reconciliation lets HR correct a day with a mandatory reason; the correction is stored in `attendance_adjustments` and the stage moves Draft → Supervisor → HOD → HR → Finalized.
6. Finalized days lock the month; reopening requires a reason and is audited.
## Migrations

All migrations are version-gated: each runs once per database. Re-running `npm run migrate` on an already-migrated database does nothing. Running them on a fresh (empty) database builds the full schema.

| # | Name | What it does | Safe to run twice |
|---|------|--------------|-------------------|
| 1 | core_schema | Base tables: employees, devices, raw_punches, attendance_daily, recon_daily, shifts, roster, users, roles, audit_log | Yes (version-gated) |
| 2 | company_policy_codes_and_buffers | Company policy codes and punch buffers | Yes |
| 3 | overtime_reconciliation | OT calculation and approval tables | Yes |
| 4 | adms_heartbeats | Device heartbeat tracking | Yes |
| 5 | leave_entitlements_and_balances | Leave types, entitlements, balances | Yes |
| 6 | employee_master_references | Employee master reference data | Yes |
| 7 | device_integration_details | Device integration fields | Yes |
| 8 | enforce_site_details_before_enabling | Site detail validation | Yes |
| 9 | shifts_inherit_grace_policy | Shift grace inheritance | Yes |
| 10 | employee_documents | Employee document storage | Yes |
| 11 | contractors | Contractor master table | Yes |
| 12 | employee_master_contractor_fields | Contractor fields on employees | Yes |
| 13 | contractor_rules_and_official_attendance_codes | Contractor rules and attendance codes | Yes |
| 14 | attendance_rule_provenance | Rule provenance tracking | Yes |
| 15 | attendance_month_locks | Month lock table | Yes |
| 16 | contractor_claims_and_mappings | Contractor claims and row mapping | Yes |
| 17 | module3_shift_master_and_contractor_settings | Shift master and contractor settings | Yes |
| 18 | module3_holiday_calendar | Holiday calendar | Yes |
| 19 | module3_weekly_off | Weekly off rules | Yes |
| 20 | ot_approver_level | OT approver levels | Yes |
| 21 | module4_users_scope | User scope and RBAC | Yes |
| 22 | module5_contractor_bills | Contractor bills, workers, status history | Yes |

### Proven
- Fresh install: created an empty database, ran `npm run migrate`, schema version 22 reached, app started.
- Re-run on existing: `npm run migrate` on the current database reported "already at version 22", no changes.

## New tables and fields
- contractor_rules: ssf_employee_percent, ssf_employer_percent, gratuity_percent, bill_includes_ssf_employee, bill_includes_ssf_employer, bill_includes_gratuity, sandwich_weekly_off.
- contractor_bill_workers: ssf_employee, ssf_employer, gratuity.
- employees: required_hours_per_day, weekly_off_days.
- users: employee_id (link to employee for viewer login).
- attendance_daily: bio_ot_minutes, rule provenance fields.

## New rules
- SSF only: PF and ESI switches default off; migration 23 sets existing rules off.
- Supervisor OT override: stored in ot_minutes, bio value kept in bio_ot_minutes.
- Sandwich weekly off: absent on both sides makes the weekly off absent (paid 0).
- Night punch on weekly off: single punch stays WO.
- Auto shift assignment: nearest shift start within the allowed window; gap in minutes recorded.
- OT display: minutes stored, decimal hours shown.

## Contractor worker sheet fields (migration 26)

Employees table gained: monthly_gross, weekly_off_day, asl, days_in_month, working_hours, payable_days, ot_hours, adj_hours, adj_amount, gate_pass_hours, allowances, advance, bank_name, account_name, account_number, pan_number, ssf_name, ssf_number, nationality, marital_status, ssf_implemented, centre_code, centre_name, field_department. Importer maps the beta worker-sheet headers to these fields.

## Expanded attendance codes (migration 27)

Attendance codes now include P, A, WO, PH, PPH, P+OT, PWO, HD, A.WO, G.WO, FW, OT, OD, OSBL, TMSBL, SBL, ASL, NPD, TDM, CSL, WH and R. Each code carries a paid_factor used by bill calculation.
