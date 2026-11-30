@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found in PATH. Please install Node.js first.
  pause
  exit /b 1
)

if exist "%USERPROFILE%\node_modules\electron\dist\electron.exe" (
  start "" /b node scripts\launch.js --detached
) else if exist "%~dp0node_modules\electron\dist\electron.exe" (
  start "" /b node scripts\launch.js --detached
) else (
  echo Downloading Electron runtime for first launch...
  node scripts\launch.js --detached
  if errorlevel 1 pause
)
endlocal
