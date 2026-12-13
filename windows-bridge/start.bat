@echo off
setlocal
cd /d "%~dp0"
title Cosmos PC Bridge

where node >nul 2>nul
if errorlevel 1 echo ERROR: Node.js is not installed or is not in PATH.
if errorlevel 1 echo Install Node.js 22.12 or newer, then run this file again.
if errorlevel 1 pause
if errorlevel 1 exit /b 1

if not exist "node_modules\puppeteer-core\package.json" call npm install --omit=dev --no-audit --no-fund

node --use-system-ca server.js
set "BRIDGE_EXIT=%ERRORLEVEL%"
echo.
echo Cosmos PC Bridge stopped. Exit code: %BRIDGE_EXIT%
pause
exit /b %BRIDGE_EXIT%
