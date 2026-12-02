@echo off
setlocal
cd /d "%~dp0.."

if not exist dist-server\index.js (
  echo Server build not found. Running installation first...
  call scripts\install.bat
  if errorlevel 1 exit /b 1
)

rem The storage folder comes from attendance.config.json (or the DATA_DIR
rem environment variable), never from a guess. scripts\data-dir.mjs resolves it
rem with the same rule the server uses, including when this file is started by
rem Task Scheduler from another working directory.
set "DATA_FOLDER="
for /f "delims=" %%d in ('node scripts\data-dir.mjs') do set "DATA_FOLDER=%%d"
set "DB_FOLDER="
for /f "delims=" %%d in ('node scripts\data-dir.mjs --db') do set "DB_FOLDER=%%d"

echo ============================================
echo  Attendance System - Server
echo ============================================
echo  Data folder : %DATA_FOLDER%
echo  Database    : %DB_FOLDER%
echo  Web address : http://localhost:3000  (and http://THIS-PC-IP:3000 on the LAN)
echo  Keep this window open. Press Ctrl+C to stop the server.
echo ============================================
echo.

node dist-server\index.js
if errorlevel 1 (
  echo.
  echo [ERROR] The server stopped unexpectedly. Check the messages above.
  pause
)
