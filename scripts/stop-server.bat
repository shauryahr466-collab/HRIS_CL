@echo off
setlocal
cd /d "%~dp0.."

if "%PORT%"=="" set PORT=%APP_PORT%
if "%PORT%"=="" set PORT=3000
if "%DATA_DIR%"=="" set DATA_DIR=%PROGRAMDATA%\AttendanceSystem

rem Stop the self-healing supervisor first; otherwise it would restart the backend
rem that this script is about to kill.
if exist "%DATA_DIR%\run\serve.pid" (
  for /f "tokens=1" %%p in ('type "%DATA_DIR%\run\serve.pid"') do (
    echo Stopping supervisor %%p ...
    taskkill /PID %%p /T /F >nul 2>nul
  )
  del /q "%DATA_DIR%\run\serve.pid" >nul 2>nul
)

echo Looking for the Attendance System server on port %PORT%...
set FOUND=
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do (
  set FOUND=1
  echo Stopping process %%p ...
  taskkill /PID %%p /F >nul 2>nul
)

if defined FOUND (
  echo Server stopped. Restart it with scripts\start-server.bat or "npm run up"
) else (
  echo No server was listening on port %PORT%.
)
echo.
pause
