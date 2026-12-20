@echo off
setlocal EnableExtensions DisableDelayedExpansion
title KMJ CodeBridge - Universal Windows Supervisor Recovery
echo KMJ Universal Windows 10/11 existing-owner Supervisor recovery
echo Read-only owner and task preflight runs before any Administrator request.
echo No enrollment, token, native V2 installation or signed release is created.
set "KMJ_PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%KMJ_PS%" (
  echo UNIVERSAL_WINDOWS_SUPERVISOR=BLOCKED_POWERSHELL_NOT_FOUND
  endlocal & exit /b 2
)
"%KMJ_PS%" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0ONE-CLICK-WINDOWS-SUPERVISOR-LAUNCH.ps1"
set "KMJ_RC=%ERRORLEVEL%"
if not "%KMJ_RC%"=="0" (
  echo UNIVERSAL_WINDOWS_SUPERVISOR=BLOCKED
)
echo Verify independent authenticated Supervisor HMAC status before claiming LIVE.
pause
endlocal & exit /b %KMJ_RC%
