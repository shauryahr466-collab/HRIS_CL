# Backup and restore

## Backup

1. Run `npm run backup`.
2. It writes a dated copy of the database to the backup folder.
3. It keeps 7 daily, 8 weekly and 12 monthly copies.
4. It checks the copy is not corrupt.
5. It copies to a Google Drive folder if one is set in `backup.config.json`.
6. If no folder is set, it skips the copy and prints a message.

## Restore

1. Run `npm run restore -- <backup-file>`.
2. It backs up the current database first.
3. Then it puts the backup in place.
4. Restart the app.

## Weekly export

1. Run `npm run weekly-export`.
2. It saves a weekly Excel file to the backup folder.

## Next day test after a restart

1. Open the app from the boss's computer.
2. Log in.
3. Open the month view.
4. Add one correction without a punch.
5. Save it and check the message.
6. Export one Excel file.

## Automatic daily backup (Windows Task Scheduler)

1. Open Task Scheduler → Create Task.
2. General: Name = "Attendance Backup"; Run whether user is logged on or not; Run with highest privileges.
3. Triggers:
   - Daily at 22:00 for the backup: `npm run backup`.
   - Weekly, Saturday at 23:00 for the export: `npm run weekly-export`.
4. Actions:
   - Program: `cmd.exe`
   - Arguments: `/c cd /d C:\AttendanceApp && npm run backup`
   - Start in: `C:\AttendanceApp`
5. Settings: Allow task to be run on demand; if the task fails, restart every 10 minutes, up to 3 times.

The backup script writes one line to `backups/backup.log` on each run and stores the last successful backup time in the database. You can see the last backup on the Backup & Restore page.
