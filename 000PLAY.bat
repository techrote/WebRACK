@echo off
setlocal
cd /d "%~dp0"
title WebRACK 001 - Experimental evaluator
echo WebRACK / Heterogeneous Audio Renaissance 001
echo Experimental / Draft / HOLD
echo.
echo Starting a loopback-only server using Windows PowerShell.
echo Keep this window open while playing. Close it to stop the server.
echo.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\serve.ps1" -OpenBrowser
if errorlevel 1 (
  echo.
  echo The local server could not start. See the error above.
  echo Alternatives: python tools\serve.py --open OR node tools\serve.mjs --open
  pause
)
endlocal
