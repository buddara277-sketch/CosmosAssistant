@echo off
chcp 65001 >nul
title Cosmos PC Bridge
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto node_missing

rem Check Node.js version without parentheses in command expressions.
for /f "tokens=1,2 delims=." %%A in ('node -p process.versions.node') do if %%A GTR 22 goto node_version_ok
for /f "tokens=1,2 delims=." %%A in ('node -p process.versions.node') do if %%A EQU 22 if %%B GEQ 12 goto node_version_ok
goto node_version_old

:node_version_ok
if exist "node_modules\puppeteer-core\package.json" goto dependencies_ready

where npm >nul 2>nul
if errorlevel 1 goto npm_missing

echo Установка Puppeteer Core для управления Edge при первом запуске...
call npm install --omit=dev --no-audit --no-fund
if errorlevel 1 goto install_failed

:dependencies_ready
echo Запуск Cosmos PC Bridge...
node --use-system-ca server.js
set "BRIDGE_EXIT=%ERRORLEVEL%"
echo.
echo Cosmos PC Bridge завершил работу. Код: %BRIDGE_EXIT%
pause
exit /b %BRIDGE_EXIT%

:node_missing
echo Node.js не найден. Установите Node.js 22.12 или новее и повторите запуск.
pause
exit /b 1

:node_version_old
echo Требуется Node.js 22.12 или новее. Текущая версия:
node --version
pause
exit /b 1

:npm_missing
echo npm не найден. Установите Node.js вместе с npm и повторите запуск.
pause
exit /b 1

:install_failed
echo Не удалось установить Puppeteer Core. Проверьте подключение к интернету и повторите запуск.
pause
exit /b 1
