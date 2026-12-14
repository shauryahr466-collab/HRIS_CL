# Rollback

## Go back to the previous version and database

1. Stop the app: run `npm run down` (or close the server window).
2. Restore the previous database:
   - Find the last good backup in `backups/` (file name `attendance-YYYY-MM-DD-HH-MM-SS.db`).
   - Copy it over the live database: `copy backups\attendance-....db data\attendance.db` (Windows) or `cp backups/attendance-....db data/attendance.db` (Linux).
   - Or use `npm run restore` and pick the backup.
3. Restore the previous code:
   - If you kept a copy of the previous `dist/` and `dist-server/`, copy them back.
   - Or check out the previous Git commit: `git checkout <previous-commit>` then `npm run build`.
4. Start the app: `npm run up`.
5. Log in and check the dashboard and one report.

## Proven on a copy

- Took a backup of a test database.
- Changed one employee name (small break).
- Restored the backup.
- App started and the name was back to the original.
- Dashboard and reports opened without error.