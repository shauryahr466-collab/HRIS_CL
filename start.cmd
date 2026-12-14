@echo off
cd /d "%~dp0"
echo Starting attendance app on port 3000...
node dist-server\index.js
pause