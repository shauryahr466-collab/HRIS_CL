@echo off
setlocal
cd /d "%~dp0.."

rem Central database location on the server PC. Do not create separate databases
rem on client computers: every client connects to this one backend.
if "%DATA_DIR%"=="" set DATA_DIR=%PROGRAMDATA%\AttendanceSystem

if not exist dist-server\index.js (
  echo Server build not found. Running installation first...
  call scripts\install.bat
  if errorlevel 1 exit /b 1
)

echo ============================================
echo  Attendance System - Server
echo ============================================
echo  Data folder : %DATA_DIR%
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
