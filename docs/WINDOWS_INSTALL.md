# Windows installation

## 1. Prepare the server PC

- Windows 10/11 or Windows Server, 4 GB RAM minimum, 2 GB free disk (plus room for backups).
- A **fixed LAN IP** for the server (ask IT), e.g. `192.168.1.10`.
- Node.js **24 LTS** (minimum 22.13) from <https://nodejs.org>. During setup keep "Add to PATH" enabled.
- The server PC must stay powered on during working hours and must not sleep.

Verify Node.js in Command Prompt:

```
node -v
```

## 2. Copy the application

Copy the whole project folder to a simple path such as `C:\AttendanceSystem`. Do not run it from a
network share or a USB drive, and do not keep the database inside this folder.

## 3. Install

Double-click:

```
scripts\install.bat
```

It performs `npm ci`, builds server and client, runs migrations and seeds reference data. This takes a
few minutes the first time. Where the database and the other data live is set in
`attendance.config.json` in the application folder:

```json
{
  "dataDir": "D:\\AttendanceAppData",
  "dbFile": "D:\\AttendanceAppData\\Database\\attendance.db"
}
```

`dataDir` holds `backups\`, `uploads\` and `logs\`; `dbFile` is the one central database. Edit the file
before the first start, use a local disk (not a network drive or OneDrive), and keep the folder out of the
application folder so program updates never touch data. If the file is missing, the program falls back to
`%PROGRAMDATA%\AttendanceSystem`; the `DATA_DIR` / `DB_FILE` environment variables override the file.

**System Configuration → System information** shows the data folder, the database file and which of these
settings chose them, so you can confirm the server is on `D:\AttendanceAppData` rather than the fallback.

The file is **machine-specific, not a secret**: it contains no passwords, only this PC's folder names, and it
is safe to edit when the folders move. A machine without the file simply uses the
`%PROGRAMDATA%\AttendanceSystem` default.

If this PC already has data in the old default folder, copy it **once**, with the server stopped, before the
first start on the new configuration:

```bat
mkdir "D:\AttendanceAppData\Database"
copy "C:\ProgramData\AttendanceSystem\data\attendance.db" "D:\AttendanceAppData\Database\attendance.db"
```

Do not run the server against both folders. Start it once, then confirm the database file size and row counts
on System Configuration → System information.

## Remove the demo sign-in accounts (go live)

If the demo dataset was ever seeded, six sample logins exist (`hr`, `supervisor`, `hod`, `payroll`,
`viewer`, `auditor`, all with `Demo@12345`). Disable them with one command from the project folder:

```
npm run demo:off
```

or double-click `scripts\disable-demo-users.bat`. It uses the application's own data path, so it changes
the database named in `attendance.config.json` (`D:\AttendanceAppData\Database\attendance.db` here) and
prints the file it opened. For each demo account it deactivates the account, revokes any active session,
and writes an audit entry; it refuses to touch `admin` or any Super Admin account, and it is safe to run
while the server is running and to run again later.

## Automated checks never write to live data

`npm test` uses a throw-away `DATA_DIR`/`DB_FILE` under the temp folder, and `npm run verify:preview` snapshots
the database read-only into a temporary copy and checks a throwaway server on it. `npm run verify:paths` proves
the resolution above from an unrelated working directory with a temporary folder. `npm run verify:dup-sync` and
`npm run verify:excel` build a fresh throw-away database (no demo or plant login needed) and only read the live
file to compare its counts and integrity check before and after. None of them writes to
`D:\AttendanceAppData\Database\attendance.db`, even with `attendance.config.json` present.

## 4. Start

```
scripts\start-server.bat
```

This runs `scripts\serve.mjs`, the self-healing supervisor: it restarts the backend within seconds if it crashes
or is killed, probes `/api/health` every 30 seconds, and records its PID in `<DATA_DIR>\run\serve.pid`. Closing
the window does not stop it (`SIGHUP` is ignored); run `scripts\stop-server.bat` or `npm run down` to stop
everything. Keep the window open to watch the logs (or run it as a scheduled task / service — see below). Open:

```
http://localhost:3000
```

Log in with `admin` / `Admin@12345`. The system immediately asks you to replace this password.

## 5. Start automatically at boot (recommended)

Use **Task Scheduler**:

1. Create Task → "Run whether user is logged on or not".
2. Trigger: **At startup**, delay 30 seconds.
3. Action: Start a program → `D:\AttendanceApp\scripts\start-server.bat`
   (or `node.exe` with argument `D:\AttendanceApp\scripts\serve.mjs` — the supervisor, never `dist-server\index.js`
   directly, so the task keeps its crash recovery and heartbeat).
4. Disable "Stop the task if it runs longer than…".

"Start in" does not matter: the data folder comes from `attendance.config.json` in the application folder,
never from the working directory.

Alternatively use [NSSM](https://nssm.cc) to install `node scripts\serve.mjs` (the supervisor) as a Windows
service with `AppDirectory` set to the project folder and `DATA_DIR` in the environment.

## 6. Windows Firewall

Allow inbound TCP **3000** on the server PC so client computers can connect:

```
netsh advfirewall firewall add rule name="Attendance System" dir=in action=allow protocol=TCP localport=3000
```

Run this in an elevated Command Prompt.

## 7. First-run checklist

- [ ] Change the `admin` password.
- [ ] System Configuration → company name, address, phone.
- [ ] Verify late grace = 15 minutes and early-out grace = 0 minutes.
- [ ] Create branches, departments and shifts (or import the employee master).
- [ ] Import the existing employee master Excel (`tbl_Master` layout) and review rejected rows.
- [ ] Create real user accounts and assign roles — never share the `admin` account.
- [ ] Run `npm run demo:off` (or `scripts\disable-demo-users.bat`) to disable the seeded demo logins.
- [ ] Register devices, but keep them disabled until connectivity is verified (see ZKTECO_INTEGRATION.md).
- [ ] Confirm automatic backups are enabled and run one manual backup.
- [ ] Point the existing ZKTeco software and this system at the same terminals without double-counting
      (only this system should be the attendance record).

## Updating the application

1. `scripts\stop-server.bat`
2. Replace program files (never the data folder).
3. `scripts\install.bat` (or `npm ci && npm run build`), then `npm run migrate`.
4. `scripts\start-server.bat`

Migrations are additive and safe to re-run. Take a backup before every update
(`scripts\backup-now.bat`).
