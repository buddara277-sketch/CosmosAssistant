@echo off
chcp 65001 >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-cosmos.ps1" %*
if errorlevel 1 (
  echo.
  echo Launch failed. Check the message above and launcher logs.
  pause
)
