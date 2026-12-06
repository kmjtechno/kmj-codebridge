# CI-only native PE import inspection. No install, SCM, token or task operations.
# A clean import table is defense in depth, not runtime identity attestation
# or proof against manually resolved/indirect Windows APIs.
[CmdletBinding()]
param([switch]$SelfTest)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$forbidden = '(?i)(?:^|[^a-z0-9_])(?:__imp_|_)?(?:CreateProcess(?:(?:AsUser|WithToken|WithLogon))?[AW]?|WTSQueryUserToken|ShellExecute(?:Ex)?[AW]?|WinExec|NtCreateUserProcess|ZwCreateUserProcess|RtlCreateUserProcess|CreateRemoteThread(?:Ex)?|NtCreateThreadEx)\b'

function Assert-NativeImportOutput([string]$listing) {
  if ([string]::IsNullOrWhiteSpace($listing) -or $listing.Length -gt 4194304) {
    throw 'NATIVE_IMPORT_LISTING_INVALID'
  }
  # Do not mistake dumpbin stderr, empty output or text for a PE inspection.
  if ($listing -notmatch '(?im)^\s*File Type:\s*EXECUTABLE IMAGE\s*$' -or
      $listing -notmatch '(?im)^\s*Section contains the following imports:?\s*$' -or
      $listing -notmatch '(?im)^\s*[A-Za-z0-9_.-]+\.dll\s*$') {
    throw 'NATIVE_PE_IMPORT_EVIDENCE_MISSING'
  }
  if ($listing -match $forbidden) {
    throw 'NATIVE_PRIVILEGED_OWNER_LAUNCH_IMPORT_FORBIDDEN'
  }
}

function Assert-Rejected([string]$listing, [string]$expected) {
  $rejected = $false
  try {
    Assert-NativeImportOutput $listing
  } catch {
    if ([string]$_.Exception.Message -cne $expected) { throw }
    $rejected = $true
  }
  if (-not $rejected) { throw 'NATIVE_IMPORT_GATE_NEGATIVE_CONTROL_BYPASSED' }
}

if ($SelfTest) {
  $sample = @'
Dump of file C:\CI\kmj-supervisor-v2.exe
File Type: EXECUTABLE IMAGE

  Section contains the following imports:

    KERNEL32.dll
      00000001 GetCurrentProcessId
'@
  Assert-NativeImportOutput $sample
  foreach ($name in @(
    'CreateProcessW',
    'CreateProcessAsUserW',
    'CreateProcessWithTokenW',
    'CreateProcessWithLogonW',
    'WTSQueryUserToken',
    'ShellExecuteExW',
    'WinExec',
    'NtCreateUserProcess',
    'ZwCreateUserProcess',
    'RtlCreateUserProcess',
    'CreateRemoteThread',
    'CreateRemoteThreadEx',
    'NtCreateThreadEx',
    '__imp_CreateProcessAsUserW'
  )) {
    Assert-Rejected ($sample + [Environment]::NewLine + "  00000002 $name") 'NATIVE_PRIVILEGED_OWNER_LAUNCH_IMPORT_FORBIDDEN'
  }
  Assert-Rejected 'not a PE executable' 'NATIVE_PE_IMPORT_EVIDENCE_MISSING'
  Assert-Rejected '' 'NATIVE_IMPORT_LISTING_INVALID'
  Write-Output 'NATIVE_PE_IMPORT_NEGATIVE_CONTROLS=PASS'
  exit 0
}

try {
  if ($env:OS -cne 'Windows_NT' -or [string]::IsNullOrWhiteSpace($env:RUNNER_TEMP)) {
    throw 'NATIVE_IMPORT_CI_HOST_UNVERIFIED'
  }

  # CMake already used MSVC. Resolve Microsoft dumpbin using VS Installer,
  # not a caller-provided tool path or a program in the checkout.
  $programFilesX86 = [Environment]::GetFolderPath('ProgramFilesX86')
  $vswhere = Join-Path $programFilesX86 'Microsoft Visual Studio\Installer\vswhere.exe'
  if (-not (Test-Path -LiteralPath $vswhere -PathType Leaf)) {
    throw 'NATIVE_IMPORT_INSPECTOR_NOT_FOUND'
  }
  $installations = @(& $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)
  if ($LASTEXITCODE -ne 0 -or $installations.Count -ne 1 -or
      [string]::IsNullOrWhiteSpace($installations[0])) {
    throw 'NATIVE_IMPORT_VISUAL_STUDIO_UNVERIFIED'
  }
  $toolsRoot = Join-Path $installations[0] 'VC\Tools\MSVC'
  $versions = @(Get-ChildItem -LiteralPath $toolsRoot -Directory -ErrorAction Stop |
    Sort-Object -Property Name -Descending)
  $dumpbin = $null
  foreach ($version in $versions) {
    $candidate = Join-Path $version.FullName 'bin\Hostx64\x64\dumpbin.exe'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
      $dumpbin = $candidate
      break
    }
  }
  if (-not $dumpbin) { throw 'NATIVE_IMPORT_INSPECTOR_NOT_FOUND' }

  $releaseDir = Join-Path $env:RUNNER_TEMP 'kmj-native-supervisor-v2\Release'
  foreach ($name in @('kmj-supervisor-v2.exe', 'kmj-supervisorctl.exe')) {
    $binary = Join-Path $releaseDir $name
    $file = Get-Item -LiteralPath $binary -ErrorAction Stop
    if ($file.PSIsContainer -or
        ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $file.Length -le 0 -or $file.Length -gt 1048576) {
      throw 'NATIVE_IMPORT_TARGET_UNTRUSTED'
    }
    $listing = @(& $dumpbin /imports $file.FullName 2>&1) -join [Environment]::NewLine
    if ($LASTEXITCODE -ne 0) { throw 'NATIVE_IMPORT_INSPECTOR_FAILED' }
    Assert-NativeImportOutput $listing
    # The CI artifact remains unsigned and not eligible for device activation.
    Write-Output ("NATIVE_NO_PRIVILEGED_OWNER_LAUNCH_IMPORT=" + $name + ":PASS")
  }
  Write-Output 'NATIVE_OWNER_LAUNCH_IMPORT_GATE=PASS'
} catch {
  $reason = [string]$_.Exception.Message
  if ($reason -cnotmatch '^NATIVE_[A-Z0-9_]{8,85}$') {
    $reason = 'NATIVE_IMPORT_GATE_UNVERIFIED'
  }
  Write-Output ('NATIVE_OWNER_LAUNCH_IMPORT_GATE=FAIL ' + $reason)
  exit 2
}
