# Windows 10/11 x64 existing-owner Supervisor recovery launcher.
# Read-only qualification ALWAYS precedes a local user's explicit UAC decision.
# Neither preflight nor this launcher installs a service, signs a runtime,
# changes an enrollment, or grants authenticated Supervisor capabilities.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Need([bool]$condition, [string]$code) {
  if (-not $condition) { throw $code }
}
# This review-bound digest is for ONE public legacy repair script, not a
# signature or a trust grant. Refresh it only with reviewed source changes.
# Canonical LF bytes allow Windows Git checkout CRLF without widening the code.
$reviewedRepairSha256 = '584B075CDFB305DD86416D7DAD0CF4D23A45E40CFEE83FF1C2CB5AE0C55D0D5D'
function Sha256Hex([byte[]]$bytes) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '') }
  finally { $sha.Dispose() }
}
function ReviewedRepairHash([byte[]]$bytes) {
  $strictUtf8 = [Text.UTF8Encoding]::new($false, $true)
  $content = $strictUtf8.GetString($bytes)
  $normalized = $content.Replace("`r`n", "`n")
  Need (-not $normalized.Contains("`r")) 'OWNER_REPAIR_SOURCE_LINE_ENDING_INVALID'
  return Sha256Hex ($strictUtf8.GetBytes($normalized))
}
function OrdinaryTree([string]$candidate) {
  Need ([IO.Path]::IsPathRooted($candidate)) 'LAUNCHER_SCRIPT_PATH_UNVERIFIED'
  $cursor = Get-Item -LiteralPath $candidate -Force -ErrorAction Stop
  Need ($cursor -is [IO.FileInfo] -and $cursor.Length -gt 0 -and
        $cursor.Length -le 65536) 'LAUNCHER_SCRIPT_UNTRUSTED'
  while ($null -ne $cursor) {
    Need (($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'LAUNCHER_SCRIPT_REPARSE_DENIED'
    if ($cursor -is [IO.FileInfo]) { $cursor = $cursor.Directory }
    elseif ($cursor -is [IO.DirectoryInfo]) { $cursor = $cursor.Parent }
    else { throw 'LAUNCHER_SCRIPT_UNTRUSTED' }
  }
}
try {
  Need ($env:OS -ceq 'Windows_NT' -and
        [Environment]::Is64BitOperatingSystem) 'WINDOWS_X64_REQUIRED'
  $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $repair = Join-Path $PSScriptRoot 'ONE-CLICK-WINDOWS-SUPERVISOR.ps1'
  OrdinaryTree $repair
  # Hold the reviewed file open against writes, renames and deletes until
  # the elevated subprocess has exited. Both preflight and -Apply read it.
  $held = [IO.File]::Open($repair, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    OrdinaryTree $repair
    $originalBytes = [IO.File]::ReadAllBytes($repair)
  $original = Sha256Hex $originalBytes
  # Crucial: self-consistency alone would allow a modified local script to
  # pass both preflight and the UAC handoff. Pin independently reviewed bytes.
  Need ((ReviewedRepairHash $originalBytes) -ceq $reviewedRepairSha256) 'OWNER_REPAIR_SOURCE_UNREVIEWED'
  Need ((Get-FileHash -LiteralPath $repair -Algorithm SHA256 -ErrorAction Stop).Hash -ceq $original) 'OWNER_REPAIR_SOURCE_CHANGED'
  # Never ask for elevation if the owner, task, ACL, agent or pipe fail
  # the existing protected read-only qualification.
  $preflight = @(& $powershell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $repair 2>&1)
  $preflightExit = $LASTEXITCODE
  Need ($preflightExit -eq 0 -and
        $preflight -ccontains 'UNIVERSAL_OWNER_TASK=VERIFIED' -and
        $preflight -ccontains 'ONE_CLICK_WINDOWS_SUPERVISOR=DRY_RUN') 'OWNER_SUPERVISOR_PREFLIGHT_BLOCKED'
  Need ((Get-FileHash -LiteralPath $repair -Algorithm SHA256 -ErrorAction Stop).Hash -ceq $original) 'OWNER_REPAIR_SOURCE_CHANGED'
  Write-Output 'UNIVERSAL_WINDOWS_SUPERVISOR_PREFLIGHT=PASS'
  Write-Output 'SUPERVISOR_SIGNED_NATIVE_V2=NOT_ATTESTED'
  $answer = Read-Host 'Apply existing-owner legacy recovery on this PC with Windows Administrator approval? [Y/N]'
  if ($answer -cnotin @('Y','y')) {
    Write-Output 'UNIVERSAL_WINDOWS_SUPERVISOR=OWNER_DECLINED_NO_CHANGES'
    exit 0
  }
  # A different Administrator account does not inherit owner consent: the
  # protected repair rechecks the SAME task owner SID before any task change.
  # UAC never silently elevates or grants privileges.
  Need ((Get-FileHash -LiteralPath $repair -Algorithm SHA256 -ErrorAction Stop).Hash -ceq $original) 'OWNER_REPAIR_SOURCE_CHANGED'
  $arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "' + $repair + '" -Apply'
  $me = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]::new($me)
  if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    & $powershell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $repair -Apply
    $childExit = $LASTEXITCODE
  } else {
    $child = Start-Process -FilePath $powershell -ArgumentList $arguments -Verb RunAs -Wait -PassThru -ErrorAction Stop
    $childExit = $child.ExitCode
  }
  Need ($null -ne $childExit -and [int]$childExit -eq 0) 'OWNER_REPAIR_ELEVATED_STEP_FAILED'
  Write-Output 'UNIVERSAL_WINDOWS_SUPERVISOR=LOCAL_REPAIR_EXIT_0'
  Write-Output 'AUTHENTICATED_HMAC_STATUS=VERIFY_INDEPENDENTLY'
  Write-Output 'SIGNED_NATIVE_V2_UPDATE=NOT_INSTALLED_BY_LAUNCHER'
  } finally { $held.Dispose() }
} catch {
  $code = [string]$_.Exception.Message
  if ($code -cnotmatch '^[A-Z][A-Z0-9_]{3,80}$') {
    $code = 'LOCAL_VERIFICATION_FAILED'
  }
  Write-Output ('UNIVERSAL_WINDOWS_SUPERVISOR=BLOCKED_' + $code)
  exit 2
}
