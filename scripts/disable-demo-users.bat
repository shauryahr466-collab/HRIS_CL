@echo off
setlocal
cd /d "%~dp0.."

where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js/npm was not found. Install Node.js 24 LTS and run scripts\install.bat first.
  pause
  exit /b 1
)

echo ============================================
echo  Attendance System - disable demo accounts
echo ============================================
echo.
call npm run demo:off
set CODE=%ERRORLEVEL%
echo.
if not "%CODE%"=="0" (
  echo [ERROR] The cleanup did not complete. Read the messages above.
) else (
  echo Done. Only your administrator account can sign in now.
)
echo.
pause
exit /b %CODE%
