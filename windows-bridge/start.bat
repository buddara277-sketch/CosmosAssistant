@echo off
chcp 65001 >nul
title Cosmos PC Bridge
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ не найден. Установите Node.js и повторите запуск.
  pause
  exit /b 1
)
echo Запуск Cosmos PC Bridge...
node --use-system-ca server.js
pause
