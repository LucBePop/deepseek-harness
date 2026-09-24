@echo off
setlocal
cd /d "%~dp0"
title DSH Web Launcher

set "PORT=3080"

echo [1/2] Starting DSH web service (or checking if it is already running)...
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0start-dsh.ps1" -Port %PORT% -IdleCount 60 -StartupGrace 60 -BootPatience 180 -OpenBrowser
if errorlevel 1 goto :failed

echo [2/2] DSH web service is ready; the access page was opened when its URL was available.

echo.
echo Done! Later, when you close ALL browser tabs to this page, the
echo service will stop itself after about 60 seconds. You can close
echo this window now.
exit /b 0

:failed
echo.
echo Failed. Check the logs in %USERPROFILE%\.dsh\logs
if /i not "%CI%"=="true" pause
exit /b 1
