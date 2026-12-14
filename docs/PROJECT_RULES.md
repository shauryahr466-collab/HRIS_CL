# PROJECT RULES — Surya Cement outsourced workforce and billing system

These are the standing rules for every later chat or tool that changes this
repository. Read this file, `docs/TOP_NOTCH_PLAN.md` and
`docs/guide_english.txt` before any change.

Last updated: 2026-12-11, after reading the full guide.

---

## 1. Context and scope

- Client: Surya Cement Factory. The HR officer on the factory side owns the
  system and accepts each step.
- Workforce: own staff plus outsourced workers from Indra Sarovar Talent Square
  (factory, and 30–35 workers at the Mines), Global Security Service and
  RA Energy.
- The job: verify every contractor employee, reconcile attendance, and
  cross-check each contractor's monthly bill before payment.
- One office LAN. One server PC runs the backend and one SQLite database.
  The boss (Management) and the Security Head open the app in a browser from
  their own computers.
- Biometric punch reading is live. It must not break.
- Build the six modules in this order, one at a time:
  1. Employee Master
  2. Attendance Reconciliation
  3. Shift and OT Management
  4. Users, Roles and HOD Approval (plus LAN access)
  5. Contractor Bill Verification
  6. Reports and Dashboard
- After the six modules, harden in this order:
  C. Git, version, migrations, rollback
  D. Automatic backup
  E. Fine-grained permissions
  F. Documentation
- Optional briefs G–K are separate. Do not build them without a new brief.

## 2. Working rules

1. One step at a time from the plan. HR tests and accepts before the next step.
2. Do not restart the project. Extend the existing code.
3. A schema change needs a new numbered migration, a database backup before it,
   a test on a copy, and a written rollback (restore the backup).
4. Never edit an applied migration. Add a new one.
5. Keep the runtime stack: Node.js, Express, React, one SQLite database through
   `node:sqlite`. The guide's mention of Python does not change this. Do not
   move to Postgres, Prisma or a second database.
6. Keep one database file. No duplicate employee data, no per-module database.
7. `emp_code` and `biometric_id` stay unique. Imports update or skip by employee
   code, never insert a twin.
8. Test with 5–10 fake employees before real data. Take a backup before any
   release, test on fake data, then apply to real data.
9. After each accepted step: copy the project folder, back up the database and
   make a Git tag.
10. After each task, tell HR what changed and how to test it, in simple words.
11. Do not hide a failure. Do not skip a test or weaken an assertion to pass.

## 3. Layout and UI rules

- One common sidebar on every page, with links to all modules.
- Page order: sidebar left; page title at the top; filters above the table;
  table below; action buttons on the right.
- Every employee name, contractor name and bill number in a table is a link to
  its detail page.
- Every table is searchable and filterable.
- Every table exports to Excel, with exactly the rows that match the filter.
  Show the row count and warn when a cap is hit.
- Use the shared components in `client/src/ui.tsx`. Do not add a second table,
  modal or toast style.
- Every save shows a clear success or error message.
- Show the real error in plain words. Log the technical detail.
- English labels in the app. Use the guide's labels: Contractor, Work Location,
  Skill Category, Verification Status, Daily Wage Rate. Do not rename them.

## 4. Employee rules (Module 1)

Every employee record has:

- Employee ID, Biometric Device ID, Full Name, Father's Name.
- Contractor: Indra Sarovar Talent Square, Global Security Service or RA Energy.
- Work Location: Factory or Mines.
- Department, Designation, Skill Category (Skilled, Semi-skilled, Unskilled,
  Security).
- Date of Joining, Date of Leaving.
- Aadhaar or ID number, Mobile, Bank account, PF number, ESI number.
- Daily wage rate.
- Status: Active or Inactive.
- Verification Status: Pending, Verified or Rejected.

Rules:

- Verify and Reject need a remarks box. Save who verified and when, and keep
  the verification history.
- Show warnings for a punch ID with no employee and an employee with no punch
  ID. Do not delete punches to "fix" a mismatch; map the ID and re-link.
- The detail page has tabs: Profile, Attendance, Shifts and OT, Documents,
  Verification History.
- A contractor change or a wage change needs HOD approval before it takes
  effect.

## 5. Attendance rules (Module 2)

- The month grid has one row per employee and one column per day. Each cell is
  P, A, H, WO, PH, L or FP, with a different colour for each.
- Codes: P = present, A = absent, H = half day, WO = weekly off, PH = paid
  holiday, L = leave, FP = force present.
- Old stored codes are never rewritten. HD shows as H, FA as FP, PWO and P+OT
  as P, PPH as PH; MI, MD, SPF and REVIEW show as A; UL shows as L. The one
  mapping is `shared/attendanceCodes.json`, used by the server and the screen.
- Clicking a cell opens a popup to change the status and enter IN/OUT. A reason
  is mandatory. Save who changed it and when. Keep the original biometric value
  visible.
- Force Attendance can mark many employees and many days as FP in one action,
  with one reason.
- Mismatch view shows only the days where biometric, manual and contractor
  claim differ. Biometric means the status before the first manual status
  change. Every row gives a plain reason and the worker name opens the detail
  page.
- The contractor claim upload reads the contractor's own .xlsx or .csv sheet.
  The first upload maps columns and saves that mapping per contractor, so the
  next upload of the same layout needs no mapping. The preview shows the row
  count before the save. Every row is checked first; a bad file, unknown worker
  or wrong column writes nothing. A new upload for the same contractor and month
  replaces the old claim only after full validation. A locked month rejects an
  upload.
- The monthly reconciliation grid has one row per employee and one column per
  day. Filters: contractor, work location, department and name. Every employee
  name links to the employee detail page. Cells show only P, A, H, WO, PH, L and
  FP, and the screen shows a legend.
- Clicking a grid cell opens the same correction popup as the daily screen: it
  shows the original biometric punches, the rule used, status, IN/OUT and a
  mandatory reason. A save writes the old and new values to the audit trail.
- Bulk Force Attendance selects many employees and a date range, one status,
  optional IN/OUT and one reason. It shows a confirm step with the exact number
  of rows, then a success or error message.
- A month lock stops every edit: correction, bulk force attendance and
  reprocessing. The lock is one row per AD year and month (not per contractor).
  The screen shows who locked the month and when. Only HR Administrator may lock
  or unlock a month; Super Admin keeps the system-level override. Unlock needs a
  reason and is audited. A locked day below a month lock still keeps its own day
  lock.
- The monthly summary shows present, absent, half days, weekly offs, paid
  holidays, leave, force present, OT hours and paid days. Excel export writes
  two sheets, Grid and Summary, using the filters on screen.
- Employee names are links to the employee detail page on the month grid, daily
  reconciliation, late/early, muster, biometric, OT reconciliation and force
  attendance tables.

## 6. Per-contractor rules

Every item below is stored in the database, per contractor, and changing one
contractor must never change another. In this step one row may exist per
contractor and work location (All, Factory, Mines); `All` is the fallback. If
no rule exists at all, the plant defaults shown on the page apply.

- attendance method (biometric, contractor sheet, or both with comparison)
- present minimum hours, half-day minimum hours, grace minutes
- weekly-off pay and holiday pay
- allowed shifts
- OT allowed, OT minimum minutes, OT rounding (none / 15 / 30 minutes), OT rate
  (single or double), monthly OT limit
- wage rate basis per skill category (daily, monthly or hourly)
- leave rules: which leaves are paid
- bill components, their order and formula, PF, ESI, bonus, service charge
  percent, GST, and whether each is on basic or basic plus OT
- bill sheet column layout

No contractor rule may be hardcoded in a route, service, report or export.
Read it for the employee's contractor. Own staff use the plant defaults, marked
as such.

### Rule fallback order (step 2.4)

The attendance engine tries these in order and stops at the first match:

1. `contractor_rules` for the employee's contractor and exact work location
   (Factory or Mines).
2. `contractor_rules` for the same contractor with work location `All`.
3. The plant/shift defaults used before contractor rules existed:
   `shifts.min_hours`, `shifts.half_day_hours`, late grace from the shift or
   `settings.default_grace_late`, and `shifts.ot_after_minutes`.

The order is written in `server/src/services/ruleResolver.ts` and in this file.
A worker with no rule gets exactly the old result: no OT rounding and no
monthly limit.

- Rule grace minutes apply to late arrival only. Early-out keeps the shift
  setting. A stored biometric punch is never changed.
- Allowed shifts and the monthly OT limit are warnings only. They are shown on
  the day and never block processing or reduce OT.
- OT rounding (none / 15 / 30 minutes) applies only when a rule is used.
- Weekly-off and holiday pay come from the rule when one exists; every other
  status keeps the pay factor from the attendance code master.
- Each calculated day stores the rule id, rule source, a snapshot of the values
  used, the paid factor and any warning, so the attendance screen can show why
  the day came out as it did. Corrections keep the reason requirement, the
  original biometric value and the audit row.

## 7. Shift and OT rules (Module 3)

- Shift master: name, start, end, break minutes, crosses midnight.
- Shifts to offer: General 08:00–17:00, A 06:00–14:00, B 14:00–22:00,
  C 22:00–06:00. The plant's 12-hour shifts stay. Do not edit an existing
  shift's times, because that recalculates history.
- Roster: assign a shift to one employee, many employees, a whole contractor, a
  department or a work location for a date range.
- Weekly off can be set per employee or department. Holidays have a calendar.
- OT = worked hours minus shift hours, only above the contractor's minimum,
  then rounded by the contractor's rule.
- OT stays Pending until approved. HR and the HOD approve or reject single or
  many rows with remarks. Show Pending, Approved and Rejected counts.
- Manual OT needs a reason and is shown separately as Manual OT.
- Warn when a worker crosses the monthly OT limit. **Warn, do not block.**
- The monthly OT summary shows hours and amount per employee and per contractor,
  using the employee's daily wage rate and the contractor's basis.
- Attendance Reconciliation reads the shift and OT rules from this module.

## 8. Bill rules (Module 5)

- A bill has: contractor, month and year, bill number, bill date, and the
  contractor's claimed figures for man-days, OT hours, basic, OT amount, service
  charge percent, PF, ESI, GST, bonus and total.
- Keep the contractor's bill PDF or scan attached to the record.
- Our calculation uses the locked attendance, approved OT, the employee wage
  rate and the contractor bill rules, for the same items.
- Show Claim / Our Calculation / Difference side by side. Red when the bill is
  higher, green when lower.
- Employee-wise comparison: billed vs verified days and OT. Flag a worker billed
  with no punch, billed more days than present, inactive, not verified, or
  billed twice / under two contractors.
- Clicking a figure opens the day-by-day records behind it.
- Statuses: Draft, Under Verification, Verified, Disputed, Approved for Payment.
  Every change needs a remark and writes history and audit. No illegal jumps.
- A Payment Recommendation note states the bill amount, verified amount, amount
  to hold or deduct, and the reasons.
- A bill is never created or verified from an unlocked month.
- The verifier and the approver must be different people.
- Export the comparison and the note to Excel and PDF, in the contractor's
  layout.

## 9. Roles and permissions

| Role | Scope | Rights |
|---|---|---|
| Admin (HR officer) | All | Full access, user, rule and backup administration |
| Management (boss) | All | View everything and all reports. No edit, no approve |
| HOD | Own department or contractor | View and approve in that scope |
| Security Head | Global Security Service only | Security staff attendance and OT; approve their OT |
| Viewer | Read only | No edit, no approve, no export unless granted |
| Data Entry | As configured | Add and edit, no approve, no delete |

- Permission levels per module: No Access, View, Add, Edit, Approve, Delete,
  Export.
- A higher level includes the lower levels, **except Delete and Export**, which
  are granted separately.
- Effective permission = role permission plus per-user override.
- Scope can include many contractors, work locations and departments per user.
- Hide bank account, Aadhaar/ID, wage rate, PF and ESI from selected users. Hide
  them in the API response, exports and PDFs, not only on screen.
- Every page, button, export and download checks permission on the server.
  Typing a URL or using browser tools must not bypass it.
- A user with No Access cannot see the menu, open the URL, call the API or
  export.
- Lock an account after 5 wrong passwords. HR unlocks it. Force a password
  change on first login. Offer password expiry and inactivity timeout.
- Log every login and every failed login. Audit every permission change with
  who, when, old and new level.
- Do not weaken the login rate limit or the `scrypt` password hashing.

## 10. Backup and version rules

- Backups use `VACUUM INTO`, never a plain file copy of a live database.
- WAL mode and the busy timeout stay on.
- A backup is compressed, time-stamped and written to the chosen second drive.
  A copy also goes to the Google Drive for Desktop folder.
- Never put the live database in Google Drive. Only backup copies.
- Retention: every backup for 7 days, one per week for 8 weeks, one per month
  for 12 months. Delete older ones by age.
- Check integrity after every backup and write the result to the log. Warn in
  red if no good backup exists in the last 24 hours.
- Keep a `VERSION` file and a `CHANGELOG`. Show the version at the bottom of
  every page. One changelog line per change.
- Numbered migrations. The guide calls the table `schema_version`; the app uses
  `schema_migrations`. Keep the table and expose a `schema_version` view. Do not
  rename an applied table.
- Before any migration, copy the database to the backups folder with the
  version and time in the name. Refuse to migrate if that copy fails.
- Provide `upgrade` and `rollback` scripts for Windows, and test rollback.
- The Settings page shows the code version, database version and backups, and a
  Restore button that asks for confirmation and a reason.
- Export all important tables to Excel or CSV once a week.

## 11. Data safety and privacy

- Real employee data stays on the plant PC. Never put it in Git, an AI tool or
  any online service.
- Keep `data/` and real Excel files out of Git. Keep the repository Private.
- Never commit the database, backups, logs, `.env` or passwords.
- Keep two-factor authentication on GitHub and on the Google Drive backup
  account.
- Before sharing a screenshot or sample file, hide or blur names, Aadhaar, bank
  accounts, wage rates and the company name.
- Never test on the live database. Use a copy or fake data.

## 12. Change process

1. Read the plan, these rules and the guide.
2. Pick the next unaccepted step. Do not skip ahead.
3. Take a backup and a Git tag if the step changes schema or data.
4. Make the smallest change that completes the step.
5. Run `npm run build`, `npm test`, and the related verifier
   (`verify:dup-sync`, `verify:excel`, `verify:preview`).
6. Check the permission matrix for the routes touched.
7. Update the plan (mark the step done), the CHANGELOG and these rules if a rule
   changed.
8. Tell HR what changed and how to test it. Record the result and date.

## 13. Do not touch

- Biometric device reading, ADMS push, punch insert and fingerprint logic.
- Existing raw punch rows.
- The single database path resolution.
- Applied migrations.
- The Super Admin account in a way that can lock the HR officer out.
- The live database during a test.

## 14. Definition of done

- HR's checklist passes on a copy of the real database, with fake data first.
- No duplicate punches or employees.
- Correct 200/403 for every role on every new route.
- Export rows equal the filtered table rows.
- Audit rows exist for every state change.
- Backup taken before the change; restore tested when the schema changed.
- Docs updated: plan step, CHANGELOG, rules, Hindi guide if the rule is new.
