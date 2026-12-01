@echo off
setlocal
title KMJ CodeBridge P520 existing Supervisor recovery
echo Run this reviewed signed-release launcher as Administrator.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0ONE-CLICK-P520-SUPERVISOR.ps1" -Apply
if errorlevel 1 (
  echo ONE_CLICK_P520=BLOCKED
) else (
  echo Verify gateway RPC before declaring connection recovered.
)
pause
endlocal
