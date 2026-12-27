@echo off
chcp 65001 >nul
cd /d %~dp0
git pull
if errorlevel 1 goto :end
call npm install
if errorlevel 1 goto :end
call npm run build
:end
pause
