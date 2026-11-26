@echo off
setlocal
cd /d "%~dp0.."
if "%DATA_DIR%"=="" set DATA_DIR=%PROGRAMDATA%\AttendanceSystem

echo Creating a verified database backup...
echo Data folder: %DATA_DIR%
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
