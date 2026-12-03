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

Before going live, disable the seeded demo logins (if the demo data was ever loaded) with `npm run demo:off`
or `scripts\disable-demo-users.bat`: it deactivates `hr`, `supervisor`, `hod`, `payroll`, `viewer` and
`auditor` in the configured database, revokes their sessions, writes an audit entry, and refuses to touch
`admin` or any Super Admin account.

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
npm run up              # self-healing detached start (+ heartbeat)
npm run verify:preview  # end-to-end check of the running preview
```

Development with hot reload: `npm run dev` (API on 3000, Vite on 5173).

## Bring the app back with one command

If the browser preview dropped, or the server PC restarted, run one command from the project folder:

```
npm run up
```

`npm run up` (`scripts/up.mjs`) is safe to run at any time: it installs dependencies only when `node_modules`
is missing, rebuilds only when `dist/` or `dist-server/` is missing, starts the backend detached under the
self-healing supervisor (`scripts/serve.mjs`), waits for `/api/health`, and prints the local and LAN URLs.
If a healthy server is already listening it starts nothing. The database is never touched, so no punches,
attendance or settings are lost.

### Why the preview dropped while idle, and what keeps it up

The server never crashed: `<DATA_DIR>/logs/server.log` only ever shows clean `SIGTERM` shutdowns, i.e. the
host or terminal stopped the process, never an application error. Two things made that visible as a dead
preview, and both are handled now:

- **Idle connections.** Node closed an idle keep-alive socket after 5 seconds, so a preview panel, proxy or
tunnel that reused a pooled socket failed to load until it was reloaded. The server now keeps sockets for
65 seconds (`server.keepAliveTimeout`), longer than any intermediary's idle timeout.
- **Nothing restarted the backend.** `npm run up` now launches `scripts/serve.mjs`, a supervisor that
  restarts the backend within seconds if it exits or is killed, checks `/api/health` every 30 seconds, and
  replaces a backend that stops answering. The heartbeat also keeps the preview's path warm, which is what
  an idle proxy or preview panel needs to stay attached. The supervisor survives its terminal window being
  closed (`SIGHUP` is ignored) and records its PID in `<DATA_DIR>/run/serve.pid`.

If the whole machine or cloud sandbox was suspended, the processes are gone and no in-process supervisor can
help; `npm run up` brings everything back in one command. On a normal server PC, keep the supervisor running
and the preview will not need attention at all.

Logs go to `<DATA_DIR>/logs/server.log`. Stop everything with `npm run down` (`scripts/down.mjs`, which stops
the supervisor and its backend) or `scripts\stop-server.bat` (Windows). `scripts\start-server.bat` runs the same
self-healing supervisor in a visible window, so the Windows plant PC gets the same crash recovery and heartbeat.

## Prove the preview works in one command

```
npm run verify:preview
```

`npm run verify:preview` (`scripts/verify-preview.mjs`) is the end-to-end check used to accept the running
app. **It never writes to the plant database**: it snapshots the database read-only (`VACUUM INTO`), starts a
throwaway server on a temporary `DATA_DIR`, runs every check against that copy, and prints the copy it used
(e.g. `/tmp/attendance-preview-…/data/attendance.db`) so the isolated path is visible. It does not trust the
port: it fetches the built `index.html` the way the preview panel does, loads every
asset that page references, signs in as `hr` / `Demo@12345`, and then calls the API behind the Dashboard,
Employees, Biometric, Reconciliation, Import, Settings, Shifts and Muster screens. It fails if any asset is not
200, if the session cookie is missing, if the 15-minute late / 0-minute early-out grace policy is not in force,
if a punch that is already stored is not skipped when it is submitted again, or if the answers do not come from
the single central `attendance.db` (it fails when more than one `.db` file exists in the data folder). The
duplicate-prevention check re-submits one stored punch through the same `INSERT OR IGNORE` on the unique
employee+timestamp fingerprint that device sync and Excel import rely on, then rolls the transaction back, so
no punch, import batch or device status is written and the command can be run repeatedly. Every check
prints `PASS`/`FAIL` and the exit code is non-zero on failure.

To check an already running server (including the plant's real database) set
`PREVIEW_ALLOW_PRODUCTION=1`; a remote preview is checked as it is when `PREVIEW_BASE` is set.

## Prove the storage paths in one command

```
npm run verify:paths
```

`npm run verify:paths` (`scripts/verify-paths.mjs`) starts the resolver and the built server from a throwaway
working directory — the way Task Scheduler, a shortcut or a service start them — with a decoy `.env` in that
folder, and asserts that:

- `attendance.config.json` decides the data folder and database, and `dataDirectorySource` names that file;
- the folders and the database are created there, not in the working directory;
- a `.env` in the installation folder overrides the config file, and one in the working directory is ignored;
- with no config and no `.env` the documented platform default is used;
- an explicit `DATA_DIR` also owns the database path, so an isolated run cannot be pulled back to the plant's
  file by the config's `dbFile`.

It uses an ASCII temporary folder, so it does not need a real `D:` drive.

## Prove duplicate prevention and HR's Excel round trip, one command each

```
npm run verify:dup-sync   # duplicate-proof biometric sync + negative control
npm run verify:excel      # HR-format import, duplicate re-upload, export round trip, grace policy, byte-identical download
```

Both checks build their own throw-away `DATA_DIR` and database under the OS temp folder and start the built
server on it, so the plant's live database is never written to: each one reads it read-only to record its
punch / attendance / import-batch counts and `integrity_check` before and after, and fails if anything changed.
Neither needs a login from the plant — `verify:dup-sync` uses no account at all (the device PUSH endpoint is
not session-authenticated) and `verify:excel` signs in as the `admin` account that the fresh throw-away
database seeds for itself. No demo account is used, so they keep working after `npm run demo:off`.

**`npm run verify:dup-sync`** (`scripts/verify-duplicate-sync.mjs`) sends real ZKTeco ADMS/PUSH payloads to
`POST /iclock/cdata?table=ATTLOG` and proves, against the isolated database:

- a device payload stores its punches once (3 rows, `source = push`);
- replaying the identical payload adds zero rows — the push log records `0 inserted / 3 skipped`;
- a payload mixing known and new punches inserts only the two genuinely new ones;
- every earlier punch is still present, column for column, so a sync never updates or deletes raw data;
- **negative control:** the same replay is then run after rebuilding `raw_punches` without the `UNIQUE`
  constraint on `fingerprint`, and it inserts 3 duplicate rows (5 → 8), so the passing result cannot come from
  an accidentally empty insert.

**`npm run verify:excel`** (`scripts/verify-excel-templates.mjs`) uploads real workbooks through the mapping
templates stored in the database and proves:

- the analysis `tbl_Master` layout (`Emp ID | Name | Department | Shift | Biometric ID`) imports through its
  stored template and creates the employee;
- re-uploading the identical file is detected as a duplicate file and inserts nothing;
- the Bio layout (`Department | Name | No. | Date/Time`) imports its punches through its stored template;
- re-uploading that identical Bio file is detected as a duplicate and inserts 0 punches, 2 skipped — the same
  unique fingerprint that `verify:dup-sync` removes is the guarantee here;
- the app's **own raw-punch export** (title/subtitle/meta rows above the table) is re-imported: the header row is
  found below the banner, 0 punches are inserted and all 2 rows are reported skipped;
- a shift saved **without a grace value** inherits the Settings policy: a 09:10 punch is not late at the
  15-minute default and is 10 minutes late once `default_grace_late` is set to 0 — so changing the policy
  really changes the calculation;
- **“Download original file”** returns the stored upload byte for byte (SHA-256 of the download equals the
  uploaded file), with HR's sheet name, headers and `12/01/2026 08:03:12 AM` date format intact;
- **negative control:** after replacing the stored upload with a re-rendered workbook, the same download no
  longer matches (and the original is restored afterwards), so the byte-identity check proves something.

Both commands need the built backend (`npm run build`), print `PASS`/`FAIL` per check, and exit non-zero on
failure. They are the checks to re-run after any change to sync, import or punching code.

**Before live ZKTeco integration can be validated**, the exact model and firmware of each terminal — and its
ADMS/PUSH version if it pushes — must still be read from the device itself and entered on **ZKTeco Devices**;
see [docs/ZKTECO_INTEGRATION.md](docs/ZKTECO_INTEGRATION.md). The checks above prove the application side
(protocol parsing, deduplication, Excel round trip), not a physical terminal.

Options for `verify:preview` (environment variables):

| Variable | Default | Purpose |
|---|---|---|
| `PREVIEW_BASE` | unset (isolated local copy) | Check that server/deployment instead of a throw-away copy |
| `PREVIEW_ALLOW_PRODUCTION` | unset | `1` checks the running server and its real database, with no copy |
| `PREVIEW_HOST` | unset | Send this `Host` header, as a preview panel or reverse proxy would |
| `PREVIEW_USER` / `PREVIEW_PASSWORD` | `hr` / `Demo@12345` | Account to sign in with |
| `PORT`, `DATA_DIR` | as the server | Port and the data folder whose database is copied and checked |

Example against the published preview hostname:

```
PREVIEW_BASE=https://my-preview.host.com PREVIEW_HOST=my-preview.host.com npm run verify:preview
```

## Where data lives

The paths are set in **`attendance.config.json`** in the application folder — no environment variable or
working directory is needed:

```json
{
  "dataDir": "D:\\AttendanceAppData",
  "dbFile": "D:\\AttendanceAppData\\Database\\attendance.db"
}
```

`dataDir` holds backups, uploads and logs; `dbFile` is the one central database. Relative paths in the file
are relative to the application folder. Resolution order, used identically by the server and every script:

1. the `DATA_DIR` / `DB_FILE` environment variables (and a `.env`, loaded from the application folder);
2. `attendance.config.json` in the application folder;
3. the platform default: `%PROGRAMDATA%\AttendanceSystem` on Windows, `~/.local/share/attendance-system`
   on Linux.

The application folder is used, not the current working directory, so a server started by Task Scheduler,
a shortcut or a service opens the same database as one started from the project folder. A `.env` in the
working directory is deliberately ignored; only the installation folder's `.env` is read.
**System Configuration → System information** shows the data folder, the database file and which setting
chose them.

`attendance.config.json` is **machine-specific, not a secret**: it holds no passwords, only this PC's folder
names, and it is meant to be edited when the folders move. Typical cases:

| Situation | What happens |
|---|---|
| No `attendance.config.json` | The platform default is used: `%PROGRAMDATA%\AttendanceSystem` on Windows, `~/.local/share/attendance-system` on Linux. A fresh install works with nothing to configure. |
| The shipped `D:\AttendanceAppData` config | Database at `D:\AttendanceAppData\Database\attendance.db`; backups, uploads and logs under `D:\AttendanceAppData`. This is this plant's server. |
| Data already exists in `%PROGRAMDATA%\AttendanceSystem` | Copy it once, with the server stopped: `copy "C:\ProgramData\AttendanceSystem\data\attendance.db" "D:\AttendanceAppData\Database\attendance.db"`. Do not run both folders at once. |

After changing the folder, restart the server and confirm the values on **System Configuration → System
information** (`Path set by` names the config file when the file decided them).

```
<dataDir>/database file            SQLite database (WAL)
<dataDir>/backups/                 verified .db backups
<dataDir>/uploads/                 imported Excel files (kept for re-import/audit)
<dataDir>/logs/                    server logs
```

Never copy the database to client PCs and never run a second backend against the same folder.
See [docs/LAN_DEPLOYMENT.md](docs/LAN_DEPLOYMENT.md).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address (keep `0.0.0.0` for LAN) |
| `DATA_DIR` | `attendance.config.json`, then the platform default | Data folder (backups, uploads, logs) |
| `DB_FILE` | `<dataDir>/data/attendance.db` | The central SQLite database file |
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
