@echo off
setlocal
cd /d "%~dp0\..\.."
where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo Windows PowerShell is unavailable. You can instead run:
  echo python research\binary\fetch_runtime.py
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0fetch-runtime.ps1"
if errorlevel 1 (
  echo The optional runtime could not be installed. See the message above.
  pause
  exit /b 1
)
echo Use 000PLAY.bat, then open the Legacy VST experiment.
pause
