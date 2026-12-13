@echo off
chcp 65001 >nul
title Cosmos PC Bridge
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.12+ не найден. Установите Node.js и повторите запуск.
  pause
  exit /b 1
)
node -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=12)?0:1)"
if errorlevel 1 (
  echo Требуется Node.js 22.12 или новее. Текущая версия:
  node --version
  pause
  exit /b 1
)
if not exist "node_modules\puppeteer-core\package.json" (
  where npm >nul 2>nul
  if errorlevel 1 (
    echo npm не найден. Установите Node.js с npm и повторите запуск.
    pause
    exit /b 1
  )
  echo Установка Puppeteer Core для управления Edge при первом запуске...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo Не удалось установить Puppeteer Core. Проверьте подключение к интернету и повторите запуск.
    pause
    exit /b 1
  )
)
echo Запуск Cosmos PC Bridge...
node --use-system-ca server.js
pause
