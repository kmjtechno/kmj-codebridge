@echo off
setlocal EnableExtensions
title KMJ CodeBridge - Universal Windows Supervisor Recovery
echo KMJ Universal Windows Supervisor compatibility recovery
echo Existing enrolled owner only. Administrator approval required.
echo No new token, runtime, installer or release is created.
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "%~dp0ONE-CLICK-WINDOWS-SUPERVISOR.ps1" -Apply
if errorlevel 1 (
  echo ONE_CLICK_WINDOWS_SUPERVISOR=BLOCKED
) else (
  echo Verify authenticated status in CodeBridge.
)
pause
endlocal
