# Administrator guide

## Daily routine

1. **Dashboard** — confirm each device shows a recent verified sync. A device is "Connected" only after a
   successful communication attempt; stale devices are shown as offline/failed, never green by default.
2. **Biometric Data** — spot-check new punches and resolve any unmatched device user IDs.
3. **Processing** — run attendance for yesterday/last night shift (usually automatic after each sync).
4. **Reconciliation** — review missing punches, single punches and late/early cases; correct with a
   reason, then approve through the workflow.
5. **Muster Roll** — review the month and export Excel/PDF once HR ends the period.

## Attendance rules used by the engine

- Punches are paired per shift instance: **first IN** and **last OUT** inside the shift window plus the
  configured in/out punch buffers.
- Overnight shifts: the working day is the **shift start date**; the OUT punch after midnight belongs to
  that same day.
- Late-in and early-out are calculated against shift start/end, then reduced by the configured grace.
  Initial policy: **15 minutes late grace, 0 minutes early-out grace**.
- Overtime is counted only when the employee and shift are OT eligible, after the shift's OT threshold.
- Working on a weekly off produces `PWO`; working on a holiday produces `PPH`.
- One punch produces `MI`/`MD`/`SPF` (as configured) — never a silent `P`.
- Approved leave produces `L` (paid) or `UL` (unpaid); approved force attendance fills a missing punch
  and is marked as forced.
- A finalized day is locked. Reopening needs a reason and is audited.
- Correcting a record never edits or deletes the raw biometric punch.

## Status codes

| Code | Meaning |
|---|---|
| P | Present |
| PWO | Present in weekly off |
| P+OT | Present with overtime |
| PPH | Present in public holiday |
| A | Absent |
| WO | Weekly off |
| PH | Public holiday |
| L / UL | Approved paid / unpaid leave |
| MI / MD | Missed IN / missed OUT |
| SPF | Single punch |
| REVIEW | Requires HR verification |
| OD / FD / FA / HD | Official duty / full day / force attendance / half day |

## Excel import

**Import / Export → Import Wizard**:

1. Choose the data type (employees, punches, roster).
2. Upload `.xlsx`/`.csv`. If the workbook has several sheets, pick the sheet.
3. Check the automatic column mapping against the first rows. Save it as a template so next month is one
   click. Existing company formats are supported without renaming columns:
   - bio export: `Department | Name | No. | Date/Time` (12-hour timestamps such as `11/15/2026 11:37:19 AM`)
   - analysis workbook: `tbl_Master` for employees, `tbl_Bio` for punches
4. Review Ready / Rejected counts and the row-level messages, then confirm.
5. A file that was already imported is flagged; re-importing skips duplicates instead of creating
   duplicate punches or employees.
6. For existing employees choose **update mapped fields** or **skip existing** — nothing is overwritten
   silently, and every update is audited.

Files with rejected rows are listed in **Import History → Details**; correct them and import again.

## Users, roles and modules

- Create one account per person; never share accounts (the audit trail must identify the real user).
- Roles are unlimited. For each role tick modules, then actions (`view`, `create`, `edit`, `approve`, …).
  Set the **data scope** so a supervisor only sees their own team.
- Turn a whole module off in **Module Management** to remove it from the application for non-Super-Admins.
- Resetting a password forces a change at next login and ends existing sessions.
- The Super Admin role always keeps full access and cannot be reduced by other roles.

## Devices (ZKTeco)

Register each terminal with name, serial number, IP, port (default 4370) and model. Keep a new device
**disabled** until it is reachable. Use **Test connection**, then **Sync now** and confirm the fetched
count and new/duplicate split before enabling automatic sync. PUSH/ADMS devices appear automatically in
the heartbeat list but are created disabled until you approve them.

Attendance is never invented: if a device cannot be reached, the system records a failed sync and keeps
the previous checkpoint, so the next successful sync re-reads the overlap window and skips duplicates.

## Reports and muster roll

Reports share filters (date/range, department, branch, employee) and export to Excel/PDF. The muster roll
shows one row per employee and one column per day with codes plus totals (`P, PWO, P+OT, PPH, A, WO, PH,
MI, MD, SPF, OT Hrs`). Signatories are configured in System Configuration.

## Troubleshooting

| Symptom | Check |
|---|---|
| Clients cannot open the page | Server running? Firewall port 3000? Correct IP? |
| Device shows failed | Ping the terminal, port 4370, device enabled, comm key, device network settings |
| Punches missing | Sync log message; device user ID mapped to an employee; date range processed |
| Employee absent but punched | Biometric ID mismatch, wrong shift roster for that date, punch outside buffers |
| Cannot approve | Workflow stage disabled, wrong role, previous stage not completed |
| Cannot edit a day | It is finalized — use Reopen with a reason |
| Login locked | Wait for the lockout window; Super Admin can reset the password |
| Slow reports | Narrow the date range/department; check disk space and database size |
