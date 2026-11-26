# Backup and restore

## How backups work

- Backups are created with SQLite `VACUUM INTO`, so they are consistent even while the server is running.
- Every backup is verified with `PRAGMA integrity_check` before it is recorded. A failed check marks the
  file **corrupt** and it cannot be restored.
- Types: `auto` (scheduler), `manual` (UI or `scripts\backup-now.bat`), `pre-restore` (safety copy made
  automatically before any restore).

Location:

```
%PROGRAMDATA%\AttendanceSystem\backups\attendance-YYYYMMDD-HHMMSSmmm-xxxx-<type>.db
```

Automatic backups are controlled in **System Configuration → Backup & sessions**:
enable/disable, interval in hours, and how many automatic backups to keep. Manual backups are never
pruned automatically. Take one before every Excel bulk import, device change or application update.

## Manual backup

- UI: **Backup & Restore → Create Backup Now** (shows integrity result).
- Command line: `scripts\backup-now.bat` (or `npm run backup` after a build).

Schedule it with Windows Task Scheduler to run daily to a second disk, for example:

```
node C:\AttendanceSystem\dist-server\db\backup-cli.js
```

## Restore

1. **Backup & Restore** → choose a backup → **Restore**.
2. Type `RESTORE` to confirm.
3. The system creates a pre-restore safety copy, verifies the chosen file, replaces the database,
   re-runs migrations and checks integrity.
4. All clients must refresh (sessions refer to the restored data; anyone mid-edit should reload).

Restore is refused if the file is missing or fails integrity verification. Restores are written to the
audit trail together with the safety copy name.

## Disaster recovery (server lost)

1. Install the application on the new server PC (same or newer version).
2. Stop the server.
3. Copy the newest good backup to `%PROGRAMDATA%\AttendanceSystem\data\attendance.db`
   (delete `attendance.db-wal` and `attendance.db-shm` if present).
4. Start the server — migrations run automatically.
5. Check **Backup & Restore → Integrity Check**, then verify a few known days in Reconciliation and the
   muster roll.
6. Log in as Super Admin, confirm users/roles, and re-enter the device IP addresses if the network changed.

## What a backup contains

The complete database: employees, raw punches, attendance, reconciliation and approvals, rosters,
leaves, force attendance, users/roles/permissions, settings and audit history. Uploaded Excel files are
kept separately under `uploads\` and are not inside the `.db` — archive that folder too if you need the
original import files.
