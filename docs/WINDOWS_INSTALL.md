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
few minutes the first time. The database is created at:

```
%PROGRAMDATA%\AttendanceSystem\data\attendance.db
```

To use another location, create a system environment variable `DATA_DIR`, e.g. `D:\AttendanceData`,
before running the installer. Use a local disk, not a network drive.

## 4. Start

```
scripts\start-server.bat
```

Keep the window open (or run it as a scheduled task / service — see below). Open:

```
http://localhost:3000
```

Log in with `admin` / `Admin@12345`. The system immediately asks you to replace this password.

## 5. Start automatically at boot (recommended)

Use **Task Scheduler**:

1. Create Task → "Run whether user is logged on or not".
2. Trigger: **At startup**, delay 30 seconds.
3. Action: Start a program → `C:\AttendanceSystem\scripts\start-server.bat`
   (or `node.exe` with argument `C:\AttendanceSystem\dist-server\index.js` and "Start in"
   `C:\AttendanceSystem`).
4. Disable "Stop the task if it runs longer than…".

Alternatively use [NSSM](https://nssm.cc) to install `node dist-server\index.js` as a Windows service with
`AppDirectory` set to the project folder and `DATA_DIR` in the environment.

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
