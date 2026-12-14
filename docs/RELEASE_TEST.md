# Release Test Checklist

Follow these steps before every deploy. Tick each box.

## Build and tests

- [ ] `npm run build` finishes with no errors.
- [ ] `npm test` reports all tests passed, 0 failed.

## Start

- [ ] `npm run up` (or `scripts\\start-server.bat`) starts the server.
- [ ] `http://localhost:3000` opens the login page.

## Login and roles

- [ ] Log in as `admin` / your password; the dashboard opens.
- [ ] A user with a limited role sees only the modules that role allows.

## Core flow

- [ ] Biometric records page shows punches for today.
- [ ] Daily Reconciliation shows rows for today.
- [ ] Monthly Reconciliation grid shows the month with correct dates.
- [ ] Muster Roll exports Excel and PDF without error.
- [ ] Reports page: Excel and PDF buttons work on at least three reports.

## Strips

- [ ] Dashboard strip numbers on Monthly Reconciliation, Contractor Bill, Daily Reconciliation, Late/Early, OT Grid, Roster Grid, Force Attendance, Biometric, Employees, Contractor Claims match the list behind them.

## Backup

- [ ] `npm run backup` creates a file in `backups/`.
- [ ] Restore from that backup works (test on a copy of the database).

## Done

- [ ] No console errors in the browser.
- [ ] Stop the test server and start the production one.
## New parts (pre-deploy checks)

- [ ] Payroll Sheet: one line per employee, correct BS month days, P=1 H=0.5, OT and SSF shown.
- [ ] SSF: employee 11%, company 20%, editable; bill/PDF/Excel show SSF employee, SSF company, total SSF cost.
- [ ] OT Grid: hours only, total OT hours, OT days divider line.
- [ ] OT Grid: BS date range from/to with English date beside; both end days included; month quick-pick fills range.
- [ ] Daily Reconciliation: Shift, Supervisor OT, Force attendance row buttons save and refresh the row.
- [ ] Calendar: day actions save, changed-day mark, author and time shown.
- [ ] Viewer login: own calendar only, no buttons, no wages or bills.
- [ ] Weekly off: sandwich absent-absent shows A; present next to it stays WO; night punch on weekly off shows WO.

### Contractor worker sheet bill
- [ ] Import beta worker sheet; verify 256 workers and grand total 8,790,107.30
- [ ] Mines bill gross 1,037,928.62 for 980 payable days and 33 workers
- [ ] Comparison report shows differences and blocks Verified without reason
