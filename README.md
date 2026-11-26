# Employee Attendance, Muster Roll & Daily Reconciliation System

A LAN-based attendance system for a multi-unit industrial plant (Factory, Mines, HR, ISTS office).
One Node.js backend + one SQLite database serve every client computer. ZKTeco terminals are read over
the LAN (pull) or can push through ADMS; Excel is a first-class import/export format.

## What it does

- **Biometric data** — raw punches are stored permanently and immutably; re-syncing or re-importing never duplicates a punch.
- **Devices** — multiple ZKTeco terminals, pull and ADMS/PUSH, configurable intervals, per-device sync logs, never shows "Connected" without a verified connection.
- **Attendance engine** — shifts and roster, first IN / last OUT, overnight shifts, punch buffers, late/early grace, overtime, missing-punch and single-punch detection.
- **Reconciliation** — correct a day with a mandatory reason; Draft → Supervisor → HOD → HR → Finalized; finalized days lock; reopening requires a reason and is audited.
- **Muster roll** — month grid with the company's own codes (`P, PWO, P+OT, PPH, A, WO, PH, L, MI, MD, SPF, REVIEW`) plus totals, Bikram Sambat display, Excel and PDF with signatures.
- **Excel** — import employees, punches and roster using existing column layouts (`Department | Name | No. | Date/Time`, `tbl_Master`, `tbl_Bio`); those three layouts ship as ready-made templates in the import screen, and any other layout can be
  saved as a reusable template. Duplicate files are detected.
- **RBAC** — unlimited custom roles, module + action permissions enforced on the server, module enable/disable.
- **Audit, backup, restore** — append-only audit trail, verified SQLite backups, guarded restore with pre-restore safety copy.
- **Reports** — 18 operational reports with filters and Excel/PDF export.

## Requirements

- Node.js **22.13 or newer** (production: Node 24 LTS). `better-sqlite3` is **not** used; the system uses the built-in `node:sqlite`.
- Windows 10/11 or Windows Server for the server PC; any modern browser on client PCs.
- The server PC must keep a fixed LAN IP or a DNS name.

## Quick start (Windows)

1. Install Node.js 24 LTS.
2. Double-click `scripts\install.bat` (installs dependencies, builds, migrates and seeds).
3. Double-click `scripts\start-server.bat`.
4. Open `http://localhost:3000` (or `http://<server-ip>:3000` from other PCs).
5. Log in as `admin` / `Admin@12345` — you are forced to set a new password.

If the server is ever stopped or the PC restarts, `npm run up` brings it back with one command
(see [Bring the app back with one command](#bring-the-app-back-with-one-command)).

For a realistic demo dataset (49 employees, demo users, simulated punches):

```
npm run seed -- --demo
```

Demo role users: `hr`, `supervisor`, `hod`, `payroll`, `viewer`, `auditor` — password `Demo@12345`.

## Quick start (Linux / development)

```bash
npm ci
npm run build
npm run migrate
npm run seed            # add --demo for sample data
npm start               # http://localhost:3000
npm test                # 24 automated acceptance tests
```

Development with hot reload: `npm run dev` (API on 3000, Vite on 5173).

## Bring the app back with one command

If the browser preview drops while the server was idle, or the server PC restarted, run one command from the
project folder:

```
npm run up
```

`npm run up` (`scripts/up.mjs`) is safe to run at any time: it installs dependencies only when `node_modules`
is missing, rebuilds only when `dist/` or `dist-server/` is missing, starts the backend detached, waits for
`/api/health`, and prints the local and LAN URLs. If a healthy server is already listening it starts nothing.
The database is never touched, so no punches, attendance or settings are lost.

Logs go to `<DATA_DIR>/logs/server.log`. The detached server is stopped by `scripts\stop-server.bat` (or the
printed process ID on Linux); `scripts\start-server.bat` still runs the server in a visible window instead.

## Where data lives

Everything persistent is **outside** the source folder:

| Platform | Default |
|---|---|
| Windows | `%PROGRAMDATA%\AttendanceSystem` |
| Linux | `~/.local/share/attendance-system` |

Override with the `DATA_DIR` environment variable.

```
<DATA_DIR>/data/attendance.db      SQLite database (WAL)
<DATA_DIR>/backups/                verified .db backups
<DATA_DIR>/uploads/                imported Excel files (kept for re-import/audit)
<DATA_DIR>/logs/                   server logs
```

Never copy the database to client PCs and never run a second backend against the same folder.
See [docs/LAN_DEPLOYMENT.md](docs/LAN_DEPLOYMENT.md).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address (keep `0.0.0.0` for LAN) |
| `DATA_DIR` | see above | Database, backups, uploads |
| `SESSION_HOURS` | `12` | Session lifetime |
| `DEVICE_SYNC_MINUTES` | `5` | Default device polling interval |
| `DISABLE_SCHEDULER` | unset | Set `1` to disable automatic sync/backup |

Policy values (15-minute late grace, 0-minute early-out grace, weekly-off/holiday statuses, workflow
stages, backup interval/retention, muster signatories) are editable in **System Configuration** and are
stored in the database, not hard-coded.

## Documentation

- [Windows installation](docs/WINDOWS_INSTALL.md)
- [LAN deployment & security](docs/LAN_DEPLOYMENT.md)
- [Backup & restore](docs/BACKUP_RESTORE.md)
- [Administrator guide](docs/ADMIN_GUIDE.md)
- [ZKTeco integration status](docs/ZKTECO_INTEGRATION.md)
- [Testing report](docs/TESTING_REPORT.md)

## Important limitation

The three plant terminals (`MB2000/ID` at 192.168.117.200 and .201, `MB2000` at 192.168.13.103) are
registered as **disabled placeholders**. They are enabled only after the exact model, firmware and
protocol are confirmed on site — see [docs/ZKTECO_INTEGRATION.md](docs/ZKTECO_INTEGRATION.md).
