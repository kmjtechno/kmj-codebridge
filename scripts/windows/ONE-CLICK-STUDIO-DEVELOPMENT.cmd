@echo off
setlocal DisableDelayedExpansion
rem Owner-initiated, current-user only. Enroll reviewed development profiles;
rem NEVER auto-restart an agent or calibration job, alter signing, or touch live rig.
set "SETUP=%~dp0ENABLE-CALIBRATION-STUDIO-DEVELOPMENT.ps1"
if not exist "%SETUP%" (
  echo STUDIO_FULL_DEV=BLOCKED:INSTALLER_ABSENT
  exit /b 2
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "%SETUP%" -EnableFullDevelopment -Apply
exit /b %ERRORLEVEL%
