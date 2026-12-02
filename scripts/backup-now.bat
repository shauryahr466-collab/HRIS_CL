@echo off
setlocal
cd /d "%~dp0.."

set "DATA_FOLDER="
for /f "delims=" %%d in ('node scripts\data-dir.mjs') do set "DATA_FOLDER=%%d"

echo Creating a verified database backup...
echo Data folder: %DATA_FOLDER%
echo.
node dist-server\db\backup-cli.js
set CODE=%ERRORLEVEL%
echo.
if not "%CODE%"=="0" (
  echo [ERROR] Backup failed. Do not continue until this is resolved.
) else (
  echo Backup completed successfully.
)
echo.
pause
exit /b %CODE%
