@echo off
chcp 65001 >nul
setlocal
title CosmosAssistant — Deepin 27 Edition
echo.
echo ============================================
echo   COSMOS ASSISTANT — DEEPIN 27 EDITION
echo   Windows Bridge + GigaChat Proxy + Mastra
echo ============================================
echo.
where node.exe >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22.12+ is required.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-cosmos.ps1" %*
if errorlevel 1 (
  echo.
  echo Launch failed. Check cosmos-mastra-bridge-integration\workspace\launcher-logs.
  pause
  exit /b 1
)
endlocal
