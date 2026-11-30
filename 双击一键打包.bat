@echo off
setlocal
chcp 65001 >nul
title Antigravity Neko Builder
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found in PATH. Please install Node.js first.
  echo.
  pause
  exit /b 1
)

node scripts\build.js --interactive --open %*
echo.
pause
endlocal
