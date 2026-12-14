# TOP NOTCH PLAN — Surya Cement outsourced workforce and billing system

Status: **analysis and plan only**. No application code and no database changed.
Date: 2026-12-11 (revised after reading `guide_english.txt`)
Owner: HR Officer, Surya Cement Factory (client side)
Guide copy: `docs/guide_english.txt` (English text of the 22-page PDF)

This plan is the build order for the six modules, then hardening C–F. Every
step is small, testable and accepted by HR before the next step starts.

---

## 1. What the current app already does

### 1.1 Stack

| Layer | What is used |
|---|---|
| Server | Node.js 22.13+ (Node 24 LTS on the plant PC), Express 4, TypeScript |
| Database | One SQLite file through the built-in `node:sqlite`, WAL mode, 10 s busy timeout, foreign keys on |
| Client | React 18, Vite 6, React Router 6, shared components in `client/src/ui.tsx` |
| Excel / PDF | ExcelJS, PDFKit, styled single and multi-sheet workbooks |
| Devices | ZKTeco pull (`node-zklib`) and ADMS/PUSH (`/iclock/*`), simulator, sync logs, realtime WebSocket |
| Auth | Session cookie, `scrypt` password hashes, server-side role permissions |
| Dates | AD stored; Bikram Sambat shown and selectable; Nepal time (UTC+05:45) for display |

One backend and one database serve every browser on the LAN (`HOST=0.0.0.0`,
port 3000 by default).

**Stack note.** The guide's enterprise introduction names "Python, SQLite, Git
and Windows Task Scheduler" as open-source tools. The repository and the
standing instruction use Node.js, not Python. Keep Node. The rest (SQLite,
Git, Task Scheduler) already matches.

### 1.2 Folder structure

```
client/src/pages/     one screen per module
client/src/ui.tsx     shared table, modal, toast, badge, filter components
server/src/routes/    HTTP endpoints, permission checks per route
server/src/services/  business logic (attendance, recon, overtime, muster, reports, backup)
server/src/devices/   ZKTeco pull, ADMS push, simulator  <-- do not change
server/src/db/        migrations.ts, seed.ts, index.ts (SQLite wrapper)
server/src/lib/       dates, audit, scope (row-level data scope), http helpers
scripts/              install/start/stop, backup, verify-preview, verify-excel, verify-dup-sync
docs/                 install, LAN, backup, admin guide, code review, testing report, guide, plan, rules
```

### 1.3 Data model (current)

Main tables in `server/src/db/migrations.ts` (10 migrations):

- Organisation: `branches` (HQ, Factory, Mines), `departments`, `designations`,
  `grades`, `employee_categories`, `employee_statuses`.
- People: `employees` (emp code, biometric ID, name, branch, department, shift,
  supervisor, HOD, category, status, DOJ/DOL), `employee_documents`,
  `employee_movements`.
- Time: `shifts`, `roster`, `holidays`, `leave_types`, `leaves`, `leave_balances`,
  `attendance_codes`.
- Punch and day data: `devices`, `device_sync_logs`, `raw_punches` (append-only,
  unique fingerprint), `attendance_daily`, `recon_daily`, `attendance_adjustments`,
  `force_attendance`, `overtime_recon`.
- Bills: **none**.
- Security: `roles`, `role_permissions`, `role_modules`, `modules`, `users`,
  `sessions`, `audit_logs`.
- Operations: `settings`, `import_templates`, `import_batches`, `export_history`,
  `backups`, `device_push_queue`, `adms_heartbeats`, `schema_migrations`.

There is **no contractor table** anywhere. A search for `contractor`,
`contract_worker` and `outsource` in the whole repository returns zero matches.
Contract workers can only be stored as ordinary employees with
`category = 'Contract'`.

### 1.4 Module status at a glance

| # | Module | Status | Short reason |
|---|---|---|---|
| 1 | Employee Master | **Partly** | Full CRUD, masters, documents, import/export. Missing all contractor identity, ID and pay fields, and the verification workflow. |
| 2 | Attendance Reconciliation | **Partly** | Punch reading, day calculation, corrections with reason and audit, day lock, muster grid. Missing contractor rules page, month lock, claim upload, mismatch view, bulk FP and cell popup. |
| 3 | Shift and OT Management | **Partly** | Shift master, roster and bulk roster by employee, OT reconciliation. Missing contractor rules, manual OT, rounding, limit warning, OT amount and drill-down. |
| 4 | Users, Roles and HOD Approval | **Partly** | Server-side role permissions, three data scopes, HOD role, audit page. Missing Security Head, multi-scope, employee-change approval, lockout and login log. |
| 5 | Contractor Bill Verification | **Missing** | No table, route, screen or status workflow for a bill. |
| 6 | Reports and Dashboard | **Partly** | Dashboard plus 20 report definitions and Excel/PDF export. Missing the guide's 10 reports, contractor and bill data, and clickable cards. |

---

## 2. Gap list, rule by rule

Status key: **Yes** = already there, **Partly** = some of it exists, **No** = missing.
Guide reference in brackets.

### 2.1 Rules for all modules (Step 0)

| Requirement | Status | Evidence |
|---|---|---|
| One common sidebar on every page with links to all modules | Yes | `client/src/App.tsx` `NAV`; every route is inside `Shell`. |
| Sidebar left, title top, filters above table, table, actions right | Partly | `PageHeader` and cards do this on most pages. Some pages put actions inside the card header. |
| Employee, contractor and bill names clickable to detail | Partly | Employee row opens a modal (`Employees.tsx`). No contractor or bill. Names elsewhere are plain text. |
| One shared database, no duplicate employees | Yes | One DB in `config.ts`; unique `emp_code` and `biometric_id`; import updates by code. |
| Clear success and error message after every save | Yes | `useToast` used by save handlers. |
| Every table searchable, filterable, exportable to Excel | Partly | Export for employees, attendance, punches, muster, reports, audit, OT. **No export** for shifts, roster, leaves, force attendance, users, masters. |
| Existing biometric punch reading unchanged | Yes | `server/src/devices/*`, `routes/push.ts`. Frozen for this plan. |
| Tell HR what changed and how to test it after each task | Partly | Done in chat, not recorded in the repo. Add to the change process. |

### 2.2 Module 1 — Employee Master (Step 1)

| Requirement | Status | Evidence |
|---|---|---|
| Employee ID, biometric ID, full name | Yes | `employees` table, `routes/employees.ts`. |
| Father's name | No | No column. |
| Contractor dropdown (3 named contractors) | No | No contractor table or field. |
| Work Location dropdown (Factory, Mines) | Partly | `branches` has FAC and MINE and every employee has `branch_id`, but the label is "Branch", not "Work Location". |
| Department, designation | Yes | `departments`, `designations`, employee form. |
| Skill Category (Skilled, Semi-skilled, Unskilled, Security) | No | `grade` and `category` exist but mean something else. |
| Date of joining, date of leaving | Yes | `doj`, `dol`; validated. |
| Aadhaar or ID number | No | No column. |
| Mobile | Yes | `phone`. |
| Bank account | No | No column (only free-text `remarks`). |
| PF number, ESI number | No | No columns. |
| Daily wage rate | No | No column. |
| Status Active or Inactive | Partly | `status` is active/inactive/separated; seeded master. |
| Verification Status (Pending, Verified, Rejected) | No | No column, no history. |
| List with search and filters contractor/location/department/status/verification | Partly | Search and department/branch/shift/status exist. No contractor or verification filter. |
| Add and edit forms | Yes | `Employees.tsx`, server validation. |
| Click name opens detail page with Attendance, Shifts and OT, Verification History tabs | Partly | Detail opens as a modal with profile, "Recent attendance" and documents. No separate URL, no Shifts/OT tab, no verification history. |
| Verify / Reject with remarks; save who and when | No | No verification action. |
| Excel import with preview and error check | Yes | `services/importEngine.ts`, import wizard. |
| Warn for punch ID with no employee, and employee with no punch ID | Partly | Unmapped device users tab exists (`/biometric/unmatched`); unmapped employee count exists. No paired match screen or per-employee warning. |
| Export list to Excel | Yes | `GET /export/employees`. |

### 2.3 Module 2 — Attendance Reconciliation (Step 2)

| Requirement | Status | Evidence |
|---|---|---|
| Monthly grid, one row per employee, one column per day, codes P/A/H/WO/PH/L/FP, colours | Partly | `Muster.tsx` and `attendanceCalendar.ts` build a month grid with the company's current codes (P, PWO, PPH, A, WO, PH, L, MI, MD, SPF, HD, FA). Codes differ; cells are not editable. |
| Filters month, year, contractor, location, department, employee search | Partly | Month/year, branch, department, employee, shift, status exist. No contractor. |
| Auto first IN / last OUT, hours, late, early, missing-punch warning | Yes | `services/attendance.ts`. |
| Rules page: present minimum hours, half-day minimum, grace, shift timings | Partly | Values exist per shift and in Settings, but there is no rules page and no contractor dimension. |
| Click day cell: change status, manual IN/OUT, mandatory reason, keep original, save who/when | Partly | Corrections exist in `Reconciliation.tsx` with reason and audit, but not from the month grid. |
| Force Attendance: many employees and many days, one action, reason | Partly | `force_attendance` is one employee + one day per request; no bulk action. |
| Mismatch view: biometric vs manual/contractor claim | No | No comparison model. |
| Contractor claim upload: Excel, compare, show differences per employee | No | No claim import or comparison. |
| Lock month; nobody except HR can edit; unlock needs reason | No | Day lock only (`attendance_daily.is_locked`, `recon_daily`). No month lock. |
| Monthly summary per employee: present, absent, half, WO, leave, FP, payable days | Partly | Muster totals exist; payable days are computed, but the guide's exact summary and FP are not shown. |
| Export grid and summary to Excel | Yes | `GET /muster/export`, `GET /export/attendance`. |
| Corrected day keeps original biometric value visible | Yes | `attendance_adjustments`; raw punches unchanged. |

### 2.4 Module 3 — Shift and OT Management (Step 3)

| Requirement | Status | Evidence |
|---|---|---|
| Shift master: name, start, end, break, crosses midnight | Yes | `routes/shifts.ts`, `Shifts.tsx`. |
| Start with General 08:00–17:00, A 06–14, B 14–22, C 22–06 | Partly | Seed has A, B, C and a 12-hour Day/Night and General 08:00–18:00 with a 60-min break. **No General 08:00–17:00.** |
| Roster grid, employees × dates, edit cell | Yes | `Roster.tsx`, roster table. |
| Assign to one, many selected, or a whole contractor/department for a date range | Partly | `POST /roster/bulk` accepts a list of employee IDs and a date range. No contractor/department selector. |
| Weekly off per employee or department; holiday calendar | Partly | Weekly off is per shift (`shifts.weekly_offs`) and per roster day; holidays exist. No department weekly off. |
| OT = worked − shift hours, above a minimum; rounding 15 or 30 minutes | Partly | `attendance.ts` uses `ot_after_minutes`; no rounding setting. |
| OT approval Pending/Approved/Rejected, single or many, remarks, counts | Yes | `OvertimeReconciliation.tsx`, `services/overtime.ts`. |
| Manual OT entry with reason, shown separately as Manual OT | No | Manual supervisor OT exists in the comparison, but no separate manual OT with reason and marker. |
| OT limit warning at a monthly limit | No | No monthly limit, no warning. |
| Monthly OT summary per employee and contractor, with OT amount from Employee Master wage rate | Partly | Monthly OT hours exist in reports and muster. No contractor summary, no amount, no wage rate field. |
| Click employee name to detail; click OT total to day-by-day list | Partly | Employee name is plain text. OT rows exist per day but there is no drill-down from a total. |
| Export everything | Yes | OT export, muster, reports. |
| Attendance reads shift from this module for late/early/OT | Yes | `attendance.ts` reads `shifts`. Keep and test after rule changes. |

### 2.5 Module 4 — Users, Roles and HOD Approval (Step 4)

| Requirement | Status | Evidence |
|---|---|---|
| Login, hashed password, logout, change password | Yes | `routes/auth.ts`, `scrypt`, forced first change. |
| Admin, Management, HOD, Security Head, Viewer roles | Partly | Super Admin, HR Administrator, HR Officer, Supervisor, Department HOD, Payroll, Management Viewer, Auditor. **No Security Head.** |
| Users page: create, edit, deactivate, reset password, choose role | Yes | `routes/users.ts`, `Users.tsx`. |
| Choose which contractors, departments and locations a user can see | No | One `data_scope` value and one employee link. No multi-select scope. |
| Every page and button respects role; typing URL cannot bypass | Yes | `requirePermission` on routes; UI hides menu/buttons. |
| Approval flow for employee changes, attendance corrections and OT to HOD | Partly | Reconciliation and OT have approvals. **Employee change approval is missing.** |
| HOD pending list with Approve/Reject and remarks | Yes | Reconciliation and OT pending lists. |
| Admin audit page: who, what, record, old, new, time; filters user/module/date | Yes | `Audit.tsx`, `routes/system.ts`. |
| LAN: other PCs open it by IP and port | Yes | `HOST=0.0.0.0`, LAN docs. |
| Step-by-step IP, firewall, keep running after restart, address for boss | Partly | `docs/WINDOWS_INSTALL.md` and `LAN_DEPLOYMENT.md` cover much of it. Add a single plain-language checklist and test after reboot. |
| Office network only, not internet | Yes | No public tunnel configured. Document the rule. |

### 2.6 Module 5 — Contractor Bill Verification (Step 5)

Every item below is **No**. There is no bill table, route, screen or status.

| Requirement | Status | Evidence |
|---|---|---|
| Bill entry: contractor, month/year, bill no, bill date | No | No table. |
| Claimed man-days, OT hours, basic, OT amount, service charge %, PF, ESI, GST, bonus, total | No | No fields. |
| Upload bill PDF or scan, keep attached | No | No attachment field (employee documents exist, not bill). |
| Our calculation from locked attendance and approved OT, using Employee Master wage rate | No | No wage rate field and no bill calculation. |
| Comparison: claim / ours / difference, red when higher, green when lower | No | No comparison. |
| Employee-wise comparison with billed vs verified days and OT | No | No data. |
| Highlight billed with no punch, billed more days, inactive/not verified, billed twice or under two contractors | No | No checks. |
| Click a figure to open day-by-day records | No | No bill lines. |
| Statuses Draft, Under Verification, Verified, Disputed, Approved for Payment; remark + audit | No | No status model. |
| Payment Recommendation note: bill, verified, hold/deduct, reasons | No | No note. |
| Verify only after attendance month lock | No | No month lock. |
| Export comparison and note to Excel and PDF | No | No export. |

### 2.7 Module 6 — Reports and Dashboard (Step 6)

| Requirement | Status | Evidence |
|---|---|---|
| Cards: total employees, present today, absent today, on OT today, pending verifications, pending OT approvals, bills under verification | Partly | Dashboard has headcount, present, absent, OT and approvals. No verification, no bills. |
| Contractor headcount chart; month-wise bill vs verified chart | No | No contractor or bill data. |
| Alerts: missing punches, biometric ID without employee, over OT limit, bill differences; clickable | Partly | Missing-punch data exists; unmapped users exist. No OT limit or bill alert, and alerts are not links. |
| 10 named reports, each with filters, screen, Excel and PDF | Partly | 20 definitions exist (`reports.ts`), including daily, monthly, absent, late, missing punch, OT, audit, user activity. Missing employee master by contractor/location, contractor manpower, bill comparison, verification pending. |
| PDF header: company, title, filters, generated date, generator name | Partly | `services/export.ts` has company, title, meta and period. Generator name is not always present. |
| Role and data scope respected | Yes | Report queries use `employeeScope`. |

### 2.8 Hardening C — Git, version, migrations, rollback

| Requirement | Status | Evidence |
|---|---|---|
| Git repo, .gitignore excludes DB, data, backups, logs, secrets | Partly | Git repo and `.gitignore` exist. Check the data folder and secrets coverage in C1. |
| VERSION file from 1.0.0, version at the bottom of every page | Partly | Sidebar shows hardcoded `v1.0.0`. No VERSION file. |
| CHANGELOG, one line per change | No | No file. |
| Commit after every working change; tag each release | Partly | Git history exists; no release tags. |
| Numbered migrations, table called `schema_version` | Partly | Numbered migrations and `schema_migrations` exist. Table name differs; array is not in numeric order. |
| Automatic DB copy to backups before any migration, version and time in file name | No | No pre-migration hook. |
| Upgrade script (backup + migrate) and rollback script (restore last backup + previous tag) | Partly | `npm run migrate`, backup CLI and restore exist. No combined scripts, no code rollback. |
| Settings page: code version, DB version, backups, Restore with confirmation and reason | Partly | Backup page has restore with a modal and system info, but no code version and no mandatory reason. |

### 2.9 Hardening D — Automatic backup

| Requirement | Status | Evidence |
|---|---|---|
| Safe SQLite backup, not plain copy | Yes | `VACUUM INTO` in `services/backup.ts`. |
| WAL mode and busy timeout | Yes | `db/index.ts`: WAL, 10 000 ms, `synchronous=NORMAL`. |
| Compressed, time-stamped backup | Partly | Timestamped `.db`; **not compressed**. |
| Second-drive folder chosen in a setting | No | One `BACKUP_DIR` from config. |
| Copy to a Google Drive for Desktop synced folder; never live DB there | No | No second target. |
| Retention 7 days / 8 weeks / 12 months, editable | No | Count-based `backup_retention` (30 files). |
| Integrity check and log after each backup | Yes | `integrityOf` + `backups` table + audit. |
| Last backup time/size/status with red warning if none good in 24 h | Partly | Backup page shows list and database health; no 24-hour warning. |
| Backup Now and restore-test button (temporary copy) | Partly | Backup Now and restore exist; no restore-test into a temporary copy. |
| Daily Task Scheduler, including at computer start | Partly | Documented; no installer script or startup task. |
| Weekly Excel/CSV export of all important tables | No | No scheduled export. |

### 2.10 Hardening E — Fine-grained permissions

| Requirement | Status | Evidence |
|---|---|---|
| Levels No Access, View, Add, Edit, Approve, Delete, Export per user per module | Partly | Role permissions use actions (view/create/edit/delete/approve/reject/export). No per-user level and no "No Access" cell. |
| Higher level includes lower, except Delete and Export granted separately | No | No level model. |
| Grid users × modules with level per cell, search | No | Role page only, no user grid. |
| Copy permissions from another user | Partly | A new role can copy another role. No user copy. |
| Data scope per user: contractors, locations, departments (multiple) | Partly | Single scope: all / own department / own team. |
| Field-level hide bank, Aadhaar, wage rate, PF/ESI | No | Not modelled. |
| Templates Admin, Management, HOD, Security Head, Viewer, Data Entry | Partly | Seeded roles exist; no Data Entry, no one-click template apply. |
| Server-side check on every page, button, export, download | Partly | Routes check. Exceptions: `/leave-types`, `/holidays`, `/modules`, `/me`, `/change-password` use login only. |
| Lock after 5 wrong passwords | No | In-memory throttle (10 per 10 min), no account lock. |
| Force first-login change, password expiry option, inactivity timeout | Partly | Forced change and session timeout exist; no expiry option. |
| Log every login and failed login | Partly | Successful login writes audit. Failures are not stored. |
| Audit every permission change | Partly | Role changes are audited; per-user overrides do not exist yet. |

### 2.11 Hardening F — Documentation

| Requirement | Status | Evidence |
|---|---|---|
| README: purpose, stack, folders, install, LAN, upgrade, backup, restore, rollback | Partly | `README.md` is strong on install, LAN and backup; no rollback section, no contractors or bills. |
| ARCHITECTURE: modules, tables with columns, relationships, permission design | No | No file. |
| PROJECT_RULES incl. contractor rules and Excel layouts | Partly | `docs/PROJECT_RULES.md` written now; Excel layouts not known yet. |
| Simple Hindi guide for boss and HODs | No | Admin guide is English. |
| Release test list | Partly | `docs/TESTING_REPORT.md` and `npm test` exist; no HR release checklist. |

---

## 3. Conflicts and recommendations

| # | Conflict | Why it matters | Recommendation |
|---|---|---|---|
| 1 | **No contractor entity.** The guide's first field is a contractor dropdown and every later rule is contractor-wise. | Departments cannot express "Indra Sarovar at Factory" and "at Mines" safely. | Add `contractors` and `employees.contractor_id`. Keep `branch` as Work Location. **Migration + backup first.** |
| 2 | **Attendance codes differ.** App: HD, FA, PWO, PPH, P+OT, MI, MD, SPF, REVIEW. Guide: P, A, H, WO, PH, L, FP. | Muster exports and old rows use the old codes. A blind rename breaks history. | Add H and FP. Map HD→H and FA→FP for display and new rows. Keep old codes readable. HR approves the alias table. |
| 3 | **Rules are per shift and plant-wide.** `shifts.min_hours`, `shifts.ot_after_minutes`, `settings.default_grace_*`. | The guide needs present/half-day hours, grace, weekly off, holiday pay, allowed shifts and OT rules per contractor. | One `contractor_rules` table from Module 2, extended in Module 3. Shift values become defaults for own staff only. |
| 4 | **Shift seed does not match the guide.** App has 12-hour Day 08:00–20:00, Night and General 08:00–18:00 with a 60-min break. Guide asks General 08:00–17:00. | Changing an existing shift's times recalculates late, early and OT for history. | Add a new "General 08:00–17:00" shift. Do not edit or delete existing shifts. For a fresh install, seed the guide's four shifts plus the plant's 12-hour shifts. HR decides which one to use for new rosters. |
| 5 | **Week off and holiday pay are global.** `work_on_weekly_off_status`, `holiday_work_status`. | The guide makes both contractor-wise. | Move them into `contractor_rules`, keep the global value as the fallback for own staff. |
| 6 | **Lock is per day, not per month.** | The guide says "lock month" and "bill only after the month is locked". | Add `attendance_month_locks` per contractor per period. Keep the day lock below it. |
| 7 | **Guide names the migration table `schema_version`; the app uses `schema_migrations`.** | Renaming an existing table needs code changes in every migration and health check. | Keep `schema_migrations` as the table. Add a read-only view `schema_version` with the current version, and document both names. No risky rename. |
| 8 | **Wage rate has two homes in the guide.** Employee Master has "Daily wage rate"; Brief B has "wage rate basis per skill category" per contractor. | The bill must use one agreed rate. Two sources can disagree. | Store `employees.daily_wage_rate` as the worker's rate, and `contractor_skill_rates` for the basis (daily/monthly/hourly) and default. The bill uses the employee rate and shows the basis. HR confirms the rule. |
| 9 | **Permissions are per role; guide wants per user with levels.** | Two HODs or Security Heads may need different rights; "No Access" must override the role. | Add `user_permission_overrides` with levels. Effective permission = role plus override. Delete and Export stay separate. |
| 10 | **Scope is one value; guide wants many contractors, locations and departments.** | A Security Head covers Global Security only; an HOD may cover one contractor and two departments. | Add `user_scope` rows (user, scope type, id). One user can have several. |
| 11 | **No Security Head and no contractor scope.** | Security Head must see only Global Security staff and approve their OT. | Add role, `own_contractor` scope and contractor link. Apply in `lib/scope.ts` to every query, list, export and approval target. |
| 12 | **Guide says OT limit "warn"; the first draft of this plan said "block".** | Blocking OT changes payroll and can stop work. The guide only asks for a warning. | Warn, and let HR see the over-limit rows. Add an optional hard block only after HR asks for it. |
| 13 | **Guide says rounding "nearest 15 or 30 minutes"; app has no rounding.** | OT money depends on it, and each contractor may differ. | Add a rounding setting with exactly 15 and 30 as choices, plus "none". Contractor override. Show the rule on the OT row. |
| 14 | **Manual OT is not modelled separately.** | The guide wants manual OT with a reason, shown separately. | Add `ot_manual` rows or a `source` marker on the day OT, with reason, user, time and audit. Keep it visible beside biometric OT. |
| 15 | **Employee detail is a modal, not a page with tabs.** | The guide wants a clickable detail page with Attendance, Shifts and OT, and Verification History tabs. | Add `/employees/:id` with the three tabs. Keep the quick modal until the page is ready. |
| 16 | **Short labels differ from the guide.** Branch vs Work Location; category vs Skill Category; status vs Verification Status. | HR's team must recognise the screen. | Use the guide's labels in the UI. Reuse `branch` for Work Location. Add `skill_category` and `verification_status` columns; do not overload `category`. |
| 17 | **PDF and scan attachment for a bill is missing.** | The guide wants the contractor's bill kept with the record. | Add a bill attachment with the same safe file handling as employee documents. |
| 18 | **No contractor claim import.** | Module 2 compares biometric with the contractor's own sheet. | **Done in 2.7 and 2.8.** Migration 16 and the Contractor Claims screen add the upload, saved mapping per contractor and mismatch view. |
| 19 | **Backup retention is count-based; guide asks age-based tiers.** | "30 files" can drop the 12-month history. | Replace with 7 daily / 8 weekly / 12 monthly, in separate folders. Keep the count limit as a safety cap. |
| 20 | **Google Drive backup target is absent.** | The guide wants an off-site copy. | Add a configurable Google Drive folder. Never put the live DB there. Use only compressed backup copies. |
| 21 | **Prisma Cloud leftover.** `package.json`, `prisma.config.ts`, `module.mjs`, `.github/workflows/prisma-deploy.yml`. | A push can start an unrelated cloud deploy and confuse rollback. | Remove or disable in C1. Keep the SQLite runtime. |
| 22 | **Migration array is not in numeric order** (1, 3, 4, 2, …). | The guide wants numbered step-by-step upgrades. | Sort by `id`; add a duplicate/gap check. No SQL change. |
| 23 | **Export row caps** (1 000 / 20 000 / 100 000). | A month can be cut silently; totals then do not match the bill. | Show the row count and a cap warning. Add an explicit "all rows" path for bills and month-end. |
| 24 | **Dates: AD stored, BS displayed.** Option K later asks for BS-first. | Building BS-first now would conflict with punch timestamps and the current bill period. | Keep AD storage. Show BS beside AD. Convert to BS-first only under the separate Option K brief. |
| 25 | **Guide's introduction says Python.** The repo is Node. | Mixing stacks is not possible without a rewrite. | Keep Node/Express/React/SQLite. Record this in PROJECT_RULES as the agreed stack. |
| 26 | **`v1.0.0` is hardcoded in the sidebar.** | It will drift from the real release. | Add `VERSION` and serve it from `/api/health` or `/api/app-info`; render it in the sidebar foot. |

---

## 4. Ordered plan

One step = one small change HR can test. Do not start a step until the
previous step is accepted.

Markers:
- **[DB]** changes the schema or data. **Take a database backup and a Git tag first.**
- **[RISK]** can affect live attendance, punches, permissions or money. Test on a copy.
- **[UI]** visible screen change.
- The biometric device code is **frozen** in every step.

### Stage 0 — safety net

| Step | Change | Test | Marker |
|---|---|---|---|
| 0.1 | Take a manual DB backup; copy the project folder separately; make a Git tag `pre-contractor-work`. | Backup shows integrity `ok`; tag exists. | [DB] |
| 0.2 | Show the schema version in System Information (the server already logs it). | UI matches the server log. | [UI] |
| 0.3 | Add `npm run check:migrations`; sort the migration array by id; fail on duplicate or gap. | Command exits 0; server starts. | [DB] |
| 0.4 | Record the test rule: use 5–10 fake employees for a full rehearsal before real data. | A fake-data run of the step is signed off. | — |

### Module 1 — Employee Master (Step 1)

| Step | Change | Test | Marker |
|---|---|---|---|
| 1.1 | Migration: `contractors` (code, name, contact, phone, is_active). Seed the three named contractors as drafts. | Three rows; no worker attached yet. | [DB] |
| 1.2 | Contractor master screen: list, add, edit, deactivate, export. Permission `contractors`. | Add, reload, audit row written. | [UI] |
| 1.3 | Migration 12: `employees.contractor_id`, `work_location` (`Factory`/`Mines`, kept in sync with `branch_id`), `skill_category`, `father_name`, `id_document_type` (`Citizenship`/`Aadhaar`), `id_number` (stored in full), `bank_account`, `pf_number`, `esi_number`, `daily_wage_rate`, `verification_status`, `verification_remarks`, `verified_by`, `verified_at`, `biometric_device_id`, plus `employee_verifications` history. Existing rows are backfilled from the old branch. | Existing employees keep working with nulls and show "Not set". | [DB][RISK] |
| 1.4 | Employee form and list: all Step 1 fields, guide labels, contractor/location/skill/status/verification filters, search. | Each filter returns the right workers; validation messages are clear. | [UI] |
| 1.5 | Verify and Reject actions with a remarks box; save who and when; write audit and verification history. | Pending → Verified and Pending → Rejected both work; history shows both. | [DB] |
| 1.6 | Contractor detail page `/contractors/:id`: worker count, active, locations, rules summary, worker list with links. | Contractor name opens the page; counts match the filtered list. | [UI] |
| 1.7 | Employee detail route `/employees/:id` with tabs: Details, Attendance, Shifts and OT, Verification History. | Deep link survives reload; each tab loads; back works. | [UI] |
| 1.8 | Biometric match screen: unmatched device users, employees with no biometric ID, and a one-click link to map. | Counts match the dashboard; mapping re-links old punches. | [DB][RISK] |
| 1.9 | Excel import: map every new field, validate contractor and skill category, preview errors, save only on confirm. | One bad row blocks the file and shows the row number. | [DB][RISK] |
| 1.10 | Employee export includes every guide field; export follows the filter. | Export rows = filtered table rows. | [UI] |
| 1.11 | Add search, filter and Excel export to the remaining master tables (designations, grades, categories, statuses, codes, contractors). | Every tab exports what it shows. | [UI] |

### Module 2 — Attendance Reconciliation (Step 2)

| Step | Change | Test | Marker |
|---|---|---|---|
| 2.1 | Official codes P, A, H, WO, PH, L, FP. Old HD, FA, PWO, PPH and other stored codes stay in the data and show through one alias map in `shared/attendanceCodes.json`. | Old HD/FA rows show H/FP; muster totals and exports keep paid days. | [DB][RISK] |
| 2.2 | Migration 13: `contractor_rules` per contractor and work location: method, hours, grace, weekly off/holiday pay, allowed shifts, OT rules, wage basis, bill components, PF/ESI/bonus/service charge/GST bases and paid leave. | Save rules for two contractors and two locations; rows are separate. | [DB] |
| 2.3 | Contractor Rules page with save messages, server permission and audit with old and new values. States the fallback and plant defaults when a worker has no rule. | Change contractor A; contractor B is unchanged. | [UI] |
| 2.4 | **Done.** Migration 14 stores the rule used per day. Attendance reads present/half-day hours, grace, weekly off/holiday pay, allowed shifts, OT minimum, rounding and monthly limit through contractor + location, then `All`, then plant/shift defaults. Allowed shifts and the monthly limit warn only. | Same day/month with no rules equals a rule copying plant values; changing one contractor's half-day minimum changes only its rows. | [DB][RISK] |
| 2.5 | **Done.** `/reconciliation/monthly` grid: one row per employee, day columns, seven-code legend, filters year/month/contractor/location/department/name. Employee name links to the detail page. Cell popup shows punches, rule, status, IN/OUT and a mandatory reason. | Grid totals match the list; a saved cell writes old and new values to the audit trail. | [UI] |
| 2.6 | **Done.** Bulk Force Attendance selects employees and a date range, one status, optional IN/OUT and one reason. Shows a confirm count, then a result message. | 2 employees × 3 days confirms 6 rows; one audit row and one reason. | [DB][RISK] |
| 2.7 | **Done.** Migration 16 adds `contractor_claims`, `contractor_claim_rows` and `contractor_claim_mappings`. Upload the contractor sheet, map columns once, save the mapping per contractor, preview the row count, and import all rows or nothing. A bad file, unknown worker or wrong column returns a row-level error and writes nothing. Re-upload replaces the claim for that contractor and month after full validation. | Upload a file with one unknown code: clear error, no claim rows. Re-upload the good file: mapping is already loaded and the old claim is replaced. | [DB][RISK] |
| 2.8 | **Done.** Mismatch view compares biometric (value before the first manual status change), manual attendance and the contractor claim for each worker and day. Only days with a difference are listed, with a reason. Every name links to `/employees/:id`. | A claim that differs on 2 days shows exactly those 2 days. | [UI] |
| 2.9 | **Done.** Monthly summary per employee: P, A, H, WO, PH, L, FP, OT hours and paid days. Export Excel has two sheets, Grid and Summary, and follows the same filters. | Summary totals equal the day cells; export equals screen. | [UI] |
| 2.10 | **Done.** Migration 15: `attendance_month_locks` with AD year/month, status, locked by/at, unlock reason, unlocked by/at, unique per month. The lock is global per month, not per contractor. | Lock a test month; user and time are stored. | [DB] |
| 2.11 | **Done.** Lock and Unlock actions, HR Administrator only (Super Admin override), unlock reason mandatory, both audited. Correction, bulk force and reprocessing are blocked or skipped for a locked month. | Locked month rejects a correction and a bulk action; reprocessing skips it; unlock needs a reason. | [UI][RISK] |
| 2.12 | **Done.** Clickable employee name in the grid, daily reconciliation, late/early, muster, biometric, OT reconciliation and force attendance tables. | Opens `/employees/:id`; filters survive back. | [UI] |

### Module 3 — Shift and OT Management (Step 3)

| Step | Change | Test | Marker |
|---|---|---|---|
| 3.1 | Add the guide's shifts as new rows: General 08:00–17:00, A, B, C if missing. Do not edit existing shift times. | New roster uses General; old attendance is unchanged. | [DB][RISK] |
| 3.2 | Extend `contractor_rules`: allowed_shift_ids, ot_allowed, ot_min_minutes, ot_rounding (none/15/30), ot_rate, ot_monthly_limit_minutes, wage_basis, bill_components_json, pf/esi/bonus/service_charge/gst, leave rules. | Two contractors can hold different OT rules. | [DB] |
| 3.3 | Contractor Settings page: one tab per contractor, sections for attendance, shifts, OT, wage, bill, leave. Copy-from is explicit only. | Change A; B's saved values do not move. | [UI] |
| 3.4 | Enforce allowed shifts in the employee form and roster; server rejects a disallowed shift. | Assign a disallowed shift; clear error, no row written. | [DB][RISK] |
| 3.5 | Roster: bulk assign to a whole contractor, department or work location for a date range; click a cell to change one day. | Bulk by contractor fills only that contractor's active workers. | [UI] |
| 3.6 | Weekly off per employee or department (in addition to shift pattern) and holiday calendar edits. | One department off does not change another department. | [DB][RISK] |
| 3.7 | OT rounding (none/15/30) and minimum minutes from contractor rules, with the applied rule shown on the row. | 47 min with 15-min rounding gives the agreed value. | [RISK] |
| 3.8 | Monthly OT limit warning, not a block. Over-limit employees appear in a warning list and on the dashboard. | A worker over the limit is listed; the OT row is still saved. | [UI] |
| 3.9 | Manual OT entry with reason, user and time; shown separately as Manual OT. | Manual OT appears beside biometric OT and in the audit. | [DB][RISK] |
| 3.10 | Monthly OT summary per employee and per contractor, with hours and amount from the employee wage rate and contractor basis. | Amount equals hours × agreed rate for a test worker. | [DB][RISK] |
| 3.11 | Drill-down: click an OT total to the day-by-day rows behind it. | Total equals the sum of the rows. | [UI] |
| 3.12 | OT approval respects contractor scope; Security Head can approve only Global Security OT. | Other contractors return 403 on a direct API call. | [RISK] |
| 3.13 | Export every OT table and the summary to Excel. | Export equals screen. | [UI] |

### Module 4 — Users, Roles and HOD Approval (Step 4)

| Step | Change | Test | Marker |
|---|---|---|---|
| 4.1 | Seed `Security Head` role with contractor scope and module permissions; seed `Data Entry` for later. | New Security Head sees only GSS staff. | [DB] |
| 4.2 | Migration: `users.contractor_id`; `data_scope` allows `own_contractor`; add `user_scope` rows for many contractors, locations and departments. Apply to every employee query and export. | A user with two departments sees exactly those two; a URL for another department returns 403 or empty. | [DB][RISK] |
| 4.3 | Users page: multi-select contractors, locations and departments. | Reopen the user; the same scope is shown and enforced. | [UI] |
| 4.4 | Employee change approval: submit a changed employee record, HOD pending list, Approve/Reject with remarks, Admin final view. | A changed wage rate or contractor is not live until approved; audit shows both versions. | [DB][RISK] |
| 4.5 | Audit page filters by user, module, record type and date range; export. | Each filter narrows the list correctly. | [UI] |
| 4.6 | Network checklist: fixed IP, Windows Firewall rule for port 3000, start after reboot, the exact address for the boss and Security Head. Test from two other PCs. | Both log in from their own computers. | — |
| 4.7 | Guard the remaining lookup routes (`/leave-types`, `/holidays`, `/modules`) with module view permission. | A user without the module gets 403. | [UI] |

### Module 5 — Contractor Bill Verification (Step 5)

| Step | Change | Test | Marker |
|---|---|---|---|
| 5.1 | Migration: `contractor_bills` (contractor, period, bill_no, bill_date, claim totals, our totals, status, file attachment, submitted/verified/approved by and at, remarks), `contractor_bill_lines`, `contractor_bill_history`. | Draft saves with lines and history. | [DB][RISK] |
| 5.2 | Bill entry page: contractor, month/year, bill no, bill date, claimed man-days, OT hours, basic, OT amount, service charge %, PF, ESI, GST, bonus, total; upload PDF or scan. | A bill saves with its attachment; a missing required field shows a clear error. | [UI] |
| 5.3 | Bill status rules: Draft → Under Verification → Verified → Disputed → Approved for Payment; every change needs a remark, writes history and audit; illegal jumps rejected. | Draft → Approved is rejected. | [RISK] |
| 5.4 | Hard guard: a bill can be created and verified only for a locked month. | Unlocked month shows "lock the month first". | [RISK] |
| 5.5 | Our calculation from locked attendance and approved OT: man-days, OT hours, basic, OT amount, PF, ESI, bonus, service charge, GST, total, using the employee wage rate and contractor bill rules. | Hand calculation for 10 test workers matches to the rupee. | [RISK] |
| 5.6 | Comparison screen: Claim / Ours / Difference for every item; red when the bill is higher, green when lower. | A claim 5 000 higher shows red on that line and a positive difference in the total. | [UI] |
| 5.7 | Employee-wise comparison: billed vs verified days and OT; flags for no punch, billed more days than present, inactive/not verified, billed twice or under two contractors. | A worker billed under two contractors is flagged once and blocked from verification until resolved. | [DB][RISK] |
| 5.8 | Click any figure to open the day-by-day records behind it. | The figure equals the sum of the days shown. | [UI] |
| 5.9 | Payment Recommendation note: bill amount, verified amount, hold/deduct amount, reasons; save and export to PDF. | The note totals match the comparison screen. | [DB][RISK] |
| 5.10 | Bill list: bill no, contractor, period, status, claim, verified, difference; search, filters, Excel export; bill no and contractor clickable. | List count equals export; links open detail. | [UI] |
| 5.11 | Bill detail page with header, lines, breakdown, formula in words, status timeline, actions by permission. | Management is read-only; Security Head cannot open another contractor's bill. | [UI] |
| 5.12 | Dispute and rework: Disputed needs a reason; rework makes a new version and keeps the old one. | Old version stays viewable in history. | [DB][RISK] |
| 5.13 | Export comparison and note to Excel and PDF, in the contractor's bill layout. | Column order and totals match the supplied sample. | [UI] |

### Module 6 — Reports and Dashboard (Step 6)

| Step | Change | Test | Marker |
|---|---|---|---|
| 6.1 | Dashboard cards: total employees, present today, absent today, on OT today, pending verifications, pending OT approvals, bills under verification. Every card opens its filtered list. | Card number = detail list count for each card. | [UI] |
| 6.2 | Charts: contractor-wise headcount; month-wise bill vs verified amount. Every bar opens the matching list. | Bar value = list total. | [UI] |
| 6.3 | Alerts: missing punches, biometric ID without employee, over OT limit, bills with a large difference; each clickable. | Each alert opens the exact records. | [UI] |
| 6.4 | Report 1 Employee master by contractor/location/department. | Rows and filters are correct; Excel and PDF. | [UI] |
| 6.5 | Report 2 Daily attendance; Report 3 Monthly attendance register. | Totals tie to the grid. | [UI] |
| 6.6 | Report 4 Absentee and late coming; Report 5 Missing punch. | Counts tie to reconciliation filters. | [UI] |
| 6.7 | Report 6 OT by employee and contractor; Report 7 Contractor manpower summary. | Hours tie to OT summary. | [UI] |
| 6.8 | Report 8 Bill vs verified, month-wise and contractor-wise; Report 9 Audit and change log; Report 10 Verification pending. | Bill totals tie to the bill screen. | [UI] |
| 6.9 | PDF header on every report: company, title, filters used, generated date and time, generated by. | Header shows all five items with the signed-in user's name. | [UI] |
| 6.10 | Role and scope test on all reports and exports. | Security Head sees only GSS data; Management sees all, read-only. | [RISK] |

### Stage C — Git, version, migrations, rollback

| Step | Change | Test | Marker |
|---|---|---|---|
| C1 | .gitignore audit: DB, `data/`, real Excel, backups, logs, `.env`, secrets. Remove or disable the Prisma Cloud workflow and unused dependencies. | `git status` shows no data; clean clone builds and tests. | [RISK] |
| C2 | Add `VERSION` (1.0.0), `CHANGELOG.md`; serve the version and show it in the sidebar foot; one line per change. | Version on screen matches VERSION; CHANGELOG has the line. | [DB] |
| C3 | Commit after each accepted step and tag releases (`v1.0.0`, `v1.1.0`, …). Write the rollback steps. | Checkout an old tag and the app starts on the old code. | [RISK] |
| C4 | Keep `schema_migrations`, add a `schema_version` view with the current version; expose both on System Information. | View returns the same number as the table. | [DB] |
| C5 | Pre-migration hook: copy the DB to `backups/pre-migration-<version>-<time>.db`, verify integrity, refuse to migrate if the copy fails. | Broken backup permission stops the migration with a clear message. | [DB][RISK] |
| C6 | `upgrade.bat` (backup then migrate) and `rollback.bat` (restore last backup, checkout previous tag, rebuild); test both on a copy. | Rollback restores data and code, then the app starts. | [DB][RISK] |
| C7 | Settings page: code version, DB version, backup list, Restore button with confirmation **and a reason**; write the reason to audit. | Restore without a reason is refused; with a reason it succeeds. | [DB][RISK] |

### Stage D — Automatic backup

| Step | Change | Test | Marker |
|---|---|---|---|
| D1 | Add a second backup folder setting and a Google Drive folder setting. Never allow the live DB path inside either. | Wrong path is rejected with a clear message. | [DB][RISK] |
| D2 | Compress each backup (`.db.zip` or `.db.gz`), keep the time and version in the name. | A backup restores from the compressed file. | [DB][RISK] |
| D3 | Retention tiers: every backup for 7 days, one per week for 8 weeks, one per month for 12 months; prune by age, not count. | A 13-month-old monthly file is deleted; a 7-day daily is kept. | [DB][RISK] |
| D4 | Integrity log for every backup target and a red dashboard warning if no good backup exists in 24 hours. | Stop backups for 24 h; the warning appears. | [UI] |
| D5 | "Test restore" button: restore into a temporary copy, run integrity and a table count, then delete the copy. | A good backup passes; a corrupted one fails with the reason. | [DB][RISK] |
| D6 | Task Scheduler: install a daily task and an at-startup task with a logged command; document the exact steps. | Task runs with the app closed and writes a log line. | [RISK] |
| D7 | Weekly export pack: all important tables to Excel/CSV in a dated folder. | One command produces every file; row counts match. | [RISK] |
| D8 | Copy the backup set to the Google Drive folder; confirm the live DB is never there. | The file appears in Google Drive; the live DB path is outside. | [RISK] |

### Stage E — Fine-grained permissions

| Step | Change | Test | Marker |
|---|---|---|---|
| E1 | Permission levels: No Access, View, Add, Edit, Approve, Delete, Export. Higher level includes lower, except Delete and Export granted separately. | Add includes View; Delete and Export stay off unless granted. | [DB][RISK] |
| E2 | Migration: `user_permission_overrides` (user, module, level) and `user_field_hidden`. Effective permission = role + override. | "No Access" blocks menu, URL, API and export for that user only. | [DB][RISK] |
| E3 | Permissions grid: users × modules, level per cell, search, "Copy permissions from another user". | Copy fills the grid; save writes audit; other users unchanged. | [UI] |
| E4 | Data scope per user with many contractors, locations and departments (from 4.2), combined with module level. | A user sees only the allowed workers in every screen and export. | [RISK] |
| E5 | Field-level hiding: bank account, Aadhaar/ID, wage rate, PF and ESI. Remove the field from API responses, exports and PDFs, not only the screen. | Search all outputs for the hidden value; zero hits. | [RISK] |
| E6 | Role templates: Admin, Management, HOD, Security Head, Viewer, Data Entry; editable, apply in one click. | Applying a template changes only the new user. | [UI] |
| E7 | Account lock after 5 wrong passwords; HR unlock; forced first change; password expiry option; inactivity timeout. | 5 bad passwords lock; correct password refused until unlock; all audited. | [DB] |
| E8 | Login log: every login and failed login with time, username, IP, user agent; filters and export. | Every attempt appears; export matches the filter. | [UI] |
| E9 | Audit every permission change: who, when, old level, new level. | Each grid save writes one audit row per changed cell. | [RISK] |
| E10 | Server-side permission test script for every protected route and every role. | A Viewer cannot approve or export by URL. | [RISK] |

### Stage F — Documentation

| Step | Change | Test | Marker |
|---|---|---|---|
| F1 | README: contractors, bills, month lock, roles, upgrade, backup, restore, rollback, LAN. | A new installer follows it start to finish. | — |
| F2 | `docs/ARCHITECTURE.md`: modules, every table and column, relationships, request flow, device flow, permission design. | A new developer can locate every rule and table. | — |
| F3 | `docs/PROJECT_RULES.md`: keep current, add the final Excel layouts and contractor rule values. | Rules match the code at release. | — |
| F4 | Hindi user guide for boss and HODs: login, view, approve, reports, do's and don'ts, with screenshots. | Boss completes one approval using only the guide. | — |
| F5 | Release test list and sign-off sheet per module, including the fake-data rehearsal. | HR runs it on a copy and signs. | — |
| F6 | Operations runbook: start/stop, Task Scheduler, backup targets, restore, rollback, what to do after a PC restart. | The plant IT person follows it once. | — |

---

## 5. Rules for implementation

1. One step at a time. HR tests and accepts before the next step.
2. A schema change always has a numbered migration, a pre-migration backup, a
   test on a copy and a written rollback.
3. Never edit an applied migration. Add a new one.
4. Never hardcode a contractor rule. Read it per contractor from the database.
5. Never change `server/src/devices/*`, `routes/push.ts` or the raw punch write
   path without a separate brief and a `verify:dup-sync` run.
6. Every new table gets search, filters and Excel export; every save shows a
   success or error message; every name gets a link.
7. Every new route uses `requirePermission`; every query uses the shared data
   scope. Hiding a button is not a permission check.
8. Money is stored with one written rounding rule; screen, export and bill must
   agree.
9. Audit is append-only. Corrections keep the original biometric value visible.
10. A bill is never generated or verified from an unlocked month.
11. Test with 5–10 fake employees before real data.
12. Tell HR what changed and how to test it after each step.

---

## 6. Open decisions

Resolved by the guide (no longer open):

- **Contractor identity:** one contractor record, with Work Location as a
  separate dropdown (Factory or Mines). The guide says this in Step 1.
- **Wage rates:** stored in the system. Employee Master holds the daily wage
  rate; the contractor holds the basis (daily/monthly/hourly) per skill category.
- **Attendance code set:** P, A, H, WO, PH, L, FP exactly.
- **Shift list to offer:** General 08:00–17:00, A, B, C.

Still open:

1. Do contractor workers punch on the same biometric devices as own staff?
   Which biometric IDs belong to them today?
2. For old rows: may I keep HD/FA/PWO/PPH under legacy codes and show them as
   H/FP/WO/PH, or must old rows be rewritten? Do your muster exports depend on
   the old codes?
3. Can you give one real monthly bill sheet from each contractor, with the
   formulas and the PF, ESI, bonus, service charge and GST rules?
4. Is the bill period the AD month, the BS month, or the contractor's own cycle?
5. Who may unlock a locked month, and who may move a bill to Verified and to
   Approved for Payment? The guide says only the HR officer can edit a locked
   month, but does not name the bill approver. Is the verifier always different
   from the approver?
6. Is Google Drive for Desktop installed on the server PC? Which folder should
   receive the backup copies?
7. Should Aadhaar and bank account be stored in full, or only the last four
   digits? The guide asks for the fields and also asks to hide them from some
   users.
8. Which shift should new contractor rosters use: the new General 08:00–17:00,
   or the existing 12-hour Day 08:00–20:00?

---

## 7. Definition of done for a module

- HR's checklist for the module passes on a copy of the real database with
  fake data first.
- No change to raw punches; `npm run verify:dup-sync` passes.
- `npm run verify:excel` passes.
- `npm test` passes, with new tests for each new rule.
- Permission test: every role gets the right 200/403 on every new route.
- Export rows equal the on-screen filtered rows.
- Audit rows exist for create, edit, approve, reject, lock, unlock, verify and
  every status change.
- A backup exists from before the change and a restore was tested when the
  schema changed.
- `docs/PROJECT_RULES.md` and the Hindi guide are updated if the rule is new.

---

## 8. Progress log

### 2026-12-11 — Stage 0 and Module 1 steps 1.1–1.2

- **0.1** Git tag `pre-contractor-work` created on commit `08bf0a8`.
  A baseline database was built in an isolated folder and backed up with
  `VACUUM INTO`; integrity check returned `ok`. The plant database is not
  reachable from this workspace, so run `npm run backup` on the server PC
  before deploying this change.
- **1.1** Migration 11 creates `contractors` and grants the new module to HR
  Administrator (full), HR Officer (view), Management Viewer (view) and
  Auditor (view). The three contractors are seeded as inactive drafts.
- **1.2** API and screen built: list, search, status filter, add, edit,
  deactivate, Excel export, audit. Permission checks run on the server.
- **Checks:** `npm run build` passes. `npm test` is 44 passed, 1 failed; the
  same overtime-to-muster test fails on the baseline tag, so it is not caused
  by this change. API checks passed for create, edit, duplicate-code error,
  deactivate, export, search, HR Officer 200/403 and audit rows. The screen
  loaded and showed the three contractors.
- **Status:** waiting for HR to test and accept 1.1–1.2 before step 1.3.

### 2026-12-11 — Module 1 steps 1.3–1.7 (Employee Master)

- **1.3** Migration 12 adds the contractor, identity, wage, verification and
  biometric-device columns, creates `employee_verifications`, backfills Work
  Location from the old branch (`FAC` → Factory, `MINE` → Mines; Head Office
  stays null for HR to set), and grants `employees:approve` to HR
  Administrator and HR Officer. A test DB backup was taken before the
  migration; integrity `ok`.
- **1.4** Employee list and form use the new fields: search by ID number, and
  filters for contractor, work location, status and verification. The form is
  grouped into Identity, Contractor, Employment, Bank & PF, Reporting and
  Contact steps. Contractor, work location, skill, ID type and ID number are
  required on create; legacy rows can still be edited.
- **1.5** Verify and Reject are server-checked with `employees:approve`. A
  reject requires a remark. Each decision writes `employee_verifications` and
  an audit row with the old and new verification values.
- **1.6** `/contractors/:id` shows counts and the contractor's workers; names
  link to employee details.
- **1.7** `/employees/:id` has Details, Attendance, Shifts & OT and
  Verification History tabs. Employee names and contractor names are links.
- **1.10 (partial)** Employee Excel export includes every new field and follows
  the contractor, location and verification filters.
- **Checks:** `npm run build` passes. `npm test` is 44 passed, 1 failed; the
  same overtime-to-muster test fails on the baseline tag, so it is not caused
  by this step. API checks passed for create validation, duplicate biometric,
  filters, detail, verify/reject with history and audit, contractor detail,
  and export. A read-only Auditor could read but not create, verify or export
  (403); an HR Officer could create and verify (201/200). The list, detail
  tabs, edit form and contractor detail were viewed in the browser.
- **Status:** ready for HR to test. The live plant database still needs
  `npm run backup` on the server PC before deploying migration 12.

### 2026-12-11 — Module 2 steps 2.1–2.3 (codes and contractor rules)

- **2.1** Migration 13 adds H and FP, makes only P, A, H, WO, PH, L and FP
  active, and leaves every old code and attendance row unchanged. A test row
  with HD, FA, PWO and PPH returned H, FP, P and PH in the muster, with paid
  days 3.5. The Excel and PDF legend and tally columns use the seven codes.
  The single alias map is `shared/attendanceCodes.json`; the server reads it at
  runtime and the screen imports it at build time.
- **2.2** Migration 13 creates `contractor_rules`, one row per contractor and
  work location (All, Factory, Mines). It stores method, present/half-day
  hours, grace, weekly off and holiday pay, allowed shifts, OT settings, wage
  basis, bill components with formulas, PF, ESI, bonus, service charge, GST,
  their bases, and paid leave. No bill is calculated.
- **2.3** `/contractor-rules` uses the common sidebar, links every contractor
  name to its detail page, shows the All fallback and plant defaults, and saves
  with a success or error message. Writes need `contractors:edit`; reads need
  `contractors:view`. Each save writes an audit row with old and new values.
- **Checks:** `npm run build` passes. `npm test` is 44 passed, 1 failed; the
  same overtime-to-muster test fails on the baseline. API checks passed for
  create, edit, duplicate contractor/location, hour validation, OT rounding
  validation, separate Factory and Mines rows, audit old/new, muster mapping
  and exports. Auditor and HR Officer could read but not write (403); HR
  Administrator could write (201). The rules page and edit form were viewed;
  save showed "Contractor rules updated". A fresh test database had exactly the
  seven active codes.
- **Status:** ready for HR to test. Run `npm run backup` on the plant PC before
  migration 13.

### 2026-12-11 — Module 2 step 2.4 (attendance uses contractor rules)

- **Fallback:** contractor + exact location, then contractor `All`, then the
  plant/shift defaults. The order is in `ruleResolver.ts` and
  `docs/PROJECT_RULES.md`.
- **Engine:** present and half-day hours, late grace, weekly-off and holiday
  pay, allowed shifts, OT minimum, OT rounding 15/30 and the monthly OT limit
  now come from the resolved rule. Allowed shifts and the monthly limit add a
  warning only; OT is never blocked or reduced. Rule grace applies to late
  only. Raw punches are not touched.
- **Migration 14:** `attendance_daily` gains `rule_id`, `rule_source`,
  `rule_snapshot_json`, `paid_factor` and `rule_warning`. Old rows keep NULL.
  The muster uses `paid_factor` when present and otherwise the code master.
- **Proof:** on a copy of the test database, the same 4 days and the same
  December muster were run twice. No rules gave Plant/shift defaults; the rule
  copied from the shift values (8/4 hours, grace 15, OT from 30, round 15, no
  limit, all shifts) gave the same status, worked minutes, OT, late and early
  minutes and the same month totals (paid days 7.5, OT 120). Raw punch times
  were byte-identical. A changed rule (14/7 hours, round 30, limit 1 h, allowed
  shift 2) produced HD, weekly-off pay 0.5, holiday pay 0.75, the two warnings,
  and 40 minutes of OT with no rule against 30 minutes with 30-minute rounding.
- **Screen:** the reconciliation day popup shows "Calculation rule" with the
  source, hours, grace, OT settings and any warning. Corrections are unchanged.
- **Checks:** `npm run build` passes. `npm test` is 44 passed, 1 failed; the
  pre-existing approved-OT muster test still fails (177 !== 75) and was not
  touched.
- **Status:** ready for HR to test. The live plant database still needs
  `npm run backup` on the server PC before migration 14.

### 2026-12-11 — Module 2 steps 2.5–2.7 (grid, bulk force, month lock)

- **2.5** `/reconciliation/monthly` shows one row per employee and one column
  per day for the selected AD month. Filters cover contractor, work location,
  department and name. Every employee name links to `/employees/:id`. Cells use
  only P, A, H, WO, PH, L and FP, with a legend. A cell popup shows the raw
  biometric punches, the rule snapshot, the stored IN/OUT and a mandatory reason.
  Saving writes an attendance adjustment and an audit row with old and new values.
  A day with no row can be marked; the save creates a manual row.
- **2.6** Bulk Force Attendance selects many employees and a date range, one
  status, optional IN/OUT and one reason. It shows the exact row count before
  the save and a result message after. Each row is manual, an FP row sets the
  force flag, a status adjustment and one `bulk_force` audit row are written.
- **2.7** Migration 15 adds `attendance_month_locks`, one row per AD month. The
  grid shows who locked the month and when. Lock and unlock are limited to HR
  Administrator (Super Admin override) because the guide says only the HR
  officer may edit a locked month. Unlock needs a reason. Correction, bulk force
  and reprocessing are refused or skipped for a locked month.
- **Checks:** `npm run build` passes. `npm test` is 44 passed, 1 failed; the
  pre-existing approved-OT muster test still fails (177 !== 75) and was not
  touched. On a copy of the test database, the punch count and bytes were
  identical before and after a cell save and a bulk save. A locked month
  returned 409 for correction and bulk, and reprocessing skipped all 15 days.
  HR Administrator lock/unlock returned 200; HR Officer and read-only roles
  returned 403. The grid, cell popup and bulk confirm step were viewed.
- **Status:** ready for HR to test. Run `npm run backup` on the plant PC before
  migration 15.

### 2026-12-11 — Module 2 steps 2.7–2.9 and 2.12 (claims, mismatch, summary, links)

- **2.7** Migration 16 adds `contractor_claim_mappings`, `contractor_claims` and
  `contractor_claim_rows`. The Contractor Claims screen uploads the contractor's
  own .xlsx or .csv sheet for an AD month. The first upload maps the columns;
  the mapping is saved per contractor after a successful import, so the next
  upload needs no mapping. The preview shows rows in file, ready rows and row
  errors before the save. All rows are validated before one transaction: unknown
  worker, unknown status, duplicate worker/day, date outside the month or a wrong
  column returns a clear row error and nothing is written. A new upload replaces
  the same contractor and month only after validation. The upload is refused
  with 409 when the month is locked.
- **2.8** Mismatch view lists only worker-days where biometric, manual and claim
  differ. Biometric is the stored value before the first manual status change.
  Each row shows the three values, claim IN/OUT and OT, and plain reasons.
  Worker names link to the detail page. The view is read-only, so a locked month
  still shows the comparison and changes nothing.
- **2.9** The month grid API now returns a summary per employee: P, A, H, WO,
  PH, L, FP, OT hours and paid days, plus totals. The Monthly Reconciliation page
  shows this summary under the grid. Export Excel writes two sheets, Monthly Grid
  and Monthly Summary, and uses the same filters as the screen. Paid days use
  the stored paid factor for each day, with the code master as fallback for old
  rows.
- **2.12** Employee names now link to `/employees/:id` on daily reconciliation,
  late/early, muster, biometric, OT reconciliation and force attendance, as well
  as the monthly grid and summary.
- **Checks:** backup before migration 16 is
  `/tmp/contractor-check/backups/attendance-20261211-101350091-2sqf-manual.db`
  (schema 15, integrity `ok`). `npm run build` passes. `npm test` is 44 passed,
  1 failed; the pre-existing approved-OT muster test still fails (177 !== 75)
  and was not touched. On the test database, a claim with an unknown worker
  returned 400 and the claim, row and mapping counts stayed at zero. A wrong
  status column returned 400 and wrote nothing. The good file imported 7 rows;
  the next preview reported the saved mapping and 7 ready rows. The mismatch
  view returned 8 differences across 2 workers, including present days with no claim row. A locked month returned 409 for
  upload and kept the claim row count and upload time unchanged; the mismatch
  view and export still returned 200. Read-only user: mismatch 200, upload
  preview 403, export 403. HR Officer: mismatch 200, claim preview 200. The
  upload mapping, saved result, mismatch table and summary/export screens were
  viewed.
- **Status:** Module 2 is complete against this plan. Run `npm run backup` on
  the plant PC before migration 16.
