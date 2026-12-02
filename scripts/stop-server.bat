@echo off
setlocal
cd /d "%~dp0.."

if "%PORT%"=="" set PORT=%APP_PORT%
if "%PORT%"=="" set PORT=3000

rem Same rule as the server (scripts\data-dir.mjs), so the supervisor's PID file
rem is found even when the server was started from another working directory.
set "DATA_FOLDER="
for /f "delims=" %%d in ('node scripts\data-dir.mjs') do set "DATA_FOLDER=%%d"
if "%DATA_FOLDER%"=="" set "DATA_FOLDER=%PROGRAMDATA%\AttendanceSystem"

rem Stop the self-healing supervisor first; otherwise it would restart the backend
rem that this script is about to kill.
if exist "%DATA_FOLDER%\run\serve.pid" (
  for /f "tokens=1" %%p in ('type "%DATA_FOLDER%\run\serve.pid"') do (
    echo Stopping supervisor %%p ...
    taskkill /PID %%p /T /F >nul 2>nul
  )
  del /q "%DATA_FOLDER%\run\serve.pid" >nul 2>nul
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
