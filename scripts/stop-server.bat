@echo off
setlocal
cd /d "%~dp0.."

if "%PORT%"=="" set PORT=%APP_PORT%
if "%PORT%"=="" set PORT=3000

echo Looking for the Attendance System server on port %PORT%...
set FOUND=
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do (
  set FOUND=1
  echo Stopping process %%p ...
  taskkill /PID %%p /F >nul 2>nul
)

if defined FOUND (
  echo Server stopped. Restart it with scripts\start-server.bat
) else (
  echo No server was listening on port %PORT%.
)
echo.
pause
