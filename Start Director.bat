@echo off
title Director
cd /d "%~dp0"
set "NODE=node"
where node >nul 2>nul
if not errorlevel 1 goto version
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"& goto version
echo.
echo   Director needs Node.js, and it isn't on this computer yet.
echo.
choice /c YN /m "  Install it now with Windows' own installer (winget)"
if errorlevel 2 goto manual
winget install -e --id OpenJS.NodeJS.LTS
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"& goto version
:manual
echo.
echo   Get the LTS version from https://nodejs.org, then start Director again.
pause
exit /b 1
:version
"%NODE%" -e "process.exit(+process.versions.node.split('.')[0]>=22?0:1)"
if errorlevel 1 (
  echo.
  echo   Director needs Node.js 22 or newer. Update it from https://nodejs.org, then start Director again.
  pause
  exit /b 1
)
echo   Starting Director...
"%NODE%" "server\main.js" --hidden
if errorlevel 1 pause
