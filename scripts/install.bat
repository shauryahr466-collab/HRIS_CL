@echo off
setlocal
cd /d "%~dp0.."

echo ============================================
echo  Attendance System - First time installation
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js was not found on this computer.
  echo Install Node.js 24 LTS from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set NODEVER=%%v
echo Node.js %NODEVER% detected.
echo.

if not exist node_modules (
  echo Installing dependencies ^(this can take a few minutes^)...
  call npm ci
  if errorlevel 1 goto :failed
) else (
  echo Dependencies already installed - skipping npm ci.
)

echo.
echo Building server and client...
call npm run build
if errorlevel 1 goto :failed

echo.
echo Preparing database and reference data...
call npm run migrate
if errorlevel 1 goto :failed
call npm run seed
if errorlevel 1 goto :failed

echo.
echo Installation finished.
echo.
echo Start the system with:  scripts\start-server.bat
echo Then open:              http://localhost:3000
echo First login:            admin / Admin@12345  ^(you must change it^)
echo.
pause
exit /b 0

:failed
echo.
echo [ERROR] Installation did not complete. See the messages above.
pause
exit /b 1
