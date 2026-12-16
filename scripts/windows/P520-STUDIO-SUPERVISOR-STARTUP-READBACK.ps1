# Fixed P520 Studio native Supervisor and startup shortcut witness.
# Read-only; no reboot, restart, configuration change or activation authority.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Need([bool]$ok, [string]$reason) {
  if (!$ok) { throw $reason }
}
function Ordinary([string]$value, [bool]$directory, [int64]$maxBytes = 262144) {
  Need ($value -cmatch '^[A-Za-z]:\\' -and
    [IO.Path]::GetFullPath($value) -ieq $value) 'STARTUP_PATH_INVALID'
  $item = Get-Item -LiteralPath $value -Force
  if ($directory) {
    Need ($item -is [IO.DirectoryInfo]) 'STARTUP_DIRECTORY_INVALID'
  } else {
    Need ($item -is [IO.FileInfo] -and $item.Length -gt 0 -and
      $item.Length -le $maxBytes) 'STARTUP_FILE_INVALID'
  }
  while ($null -ne $item) {
    Need (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'STARTUP_REPARSE_DENIED'
    if ($item -is [IO.FileInfo]) { $item = $item.Directory }
    else { $item = $item.Parent }
  }
}
function PrivateAcl([string]$value, [string]$sid, [bool]$protected = $true) {
  $acl = Get-Acl -LiteralPath $value
  Need ($acl.AreAccessRulesCanonical -and
    (!$protected -or $acl.AreAccessRulesProtected)) 'STARTUP_ACL_UNPROTECTED'
  $allowed = @($sid, 'S-1-5-18', 'S-1-5-32-544')
  Need ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $allowed) 'STARTUP_OWNER_UNTRUSTED'
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  Need ($rules.Count -gt 0) 'STARTUP_ACL_EMPTY'
  foreach ($rule in $rules) {
    Need ($rule.IdentityReference.Value -in $allowed) 'STARTUP_ACL_WIDE'
  }
}
function Test-ExactSupervisorCommand([string]$command, [string]$node,
    [string]$entry, [string]$config) {
  if ($command.Length -gt 32768) { return $false }
  $parts = @()
  foreach ($value in @($node, $entry, $config)) {
    $escaped = [regex]::Escape($value)
    if ($value -match '\s') {
      $parts += '(?i:"' + $escaped + '")'
    } else {
      $parts += '(?i:"' + $escaped + '"|' + $escaped + ')'
    }
  }
  return [regex]::IsMatch($command, ('\A' + $parts[0] + '[ \t]+' +
    $parts[1] + '[ \t]+windows-supervisor[ \t]+' + $parts[2] + '[ \t]*\z'))
}
try {
  Need ($env:COMPUTERNAME -ieq 'DESKTOP-5FVJMET' -and
    $env:OS -ceq 'Windows_NT') 'STARTUP_HOST_MISMATCH'
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $device = 'kmj-kmj-calibration-studio-desktop-5fvjmet'
  $base = Join-Path $env:LOCALAPPDATA ('KMJ-CodeBridge\private\devices\' + $device)
  $config = Join-Path $base 'studio-supervisor.json'
  $agent = Join-Path $base 'agent.json'
  $token = Join-Path $base 'studio-supervisor.token'
  Ordinary $base $true
  PrivateAcl $base $sid
  foreach ($file in @($config, $agent, $token)) {
    Ordinary $file $false
    PrivateAcl $file $sid
  }
  $configHash = (Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash
  $agentHash = (Get-FileHash -LiteralPath $agent -Algorithm SHA256).Hash
  $tokenHash = (Get-FileHash -LiteralPath $token -Algorithm SHA256).Hash
  $sup = Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
  $enrolled = Get-Content -LiteralPath $agent -Raw | ConvertFrom-Json
  $studioRoots = @('D:\KMJ Calibration Studio', 'F:\KMJ Calibration Studio')
  $studioRoot = [string]$enrolled.projects[0].root
  Need ($studioRoot -cin $studioRoots) 'STARTUP_AGENT_ROOT_NOT_APPROVED'
  Need ($enrolled.id -ceq $device -and @($enrolled.projects).Count -eq 1 -and
    $enrolled.projects[0].id -ceq 'kmj-calibration-studio' -and
    [string]$enrolled.projects[0].root -ieq $studioRoot -and
    $enrolled.projects[0].writable -ceq $true) 'STARTUP_AGENT_SCOPE_MISMATCH'
  Need ($sup.pipeName -ceq 'kmj-codebridge-supervisor-p520-studio' -and
    [string]$sup.tokenFile -ieq $token -and
    [string]$sup.agent.configPath -ieq $agent -and
    $null -eq $sup.agent.PSObject.Properties['restartTask'] -and
    @($sup.projects).Count -eq 0 -and @($sup.rustProjects).Count -eq 0 -and
    @($sup.readOnlyProjects).Count -eq 1 -and
    $sup.readOnlyProjects[0].id -ceq 'kmj-calibration-studio' -and
    [string]$sup.readOnlyProjects[0].repoRoot -ieq $studioRoot) 'STARTUP_SUPERVISOR_SCOPE_MISMATCH'
  $runtime = [string]$sup.agent.installDir
  $entry = Join-Path $runtime 'src\cli.js'
  Ordinary $runtime $true
  Ordinary $entry $false 4194304
  $entryHash = (Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash

  $startup = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)
  Ordinary $startup $true
  PrivateAcl $startup $sid $false
  $linkPath = Join-Path $startup 'KMJ CodeBridge Studio Supervisor.lnk'
  Ordinary $linkPath $false
  PrivateAcl $linkPath $sid $false
  $linkHash = (Get-FileHash -LiteralPath $linkPath -Algorithm SHA256).Hash
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($linkPath)
  $node = [string]$link.TargetPath
  Ordinary $node $false 268435456
  $nodeHash = (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash
  Need ((Split-Path -Leaf $node) -ieq 'node.exe' -and
    [string]$link.WorkingDirectory -ieq $runtime -and
    [string]$link.Arguments -ceq ('"' + $entry + '" windows-supervisor "' + $config + '"')) 'STARTUP_SHORTCUT_SCOPE_MISMATCH'

  $procs = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -OperationTimeoutSec 5)
  Need ($procs.Count -le 256) 'STARTUP_PROCESS_INVENTORY_UNBOUNDED'
  $matches = @($procs | Where-Object {
    $_.ExecutablePath -and
    (Test-ExactSupervisorCommand ([string]$_.CommandLine) ([string]$_.ExecutablePath) $entry $config)
  })
  Need ($matches.Count -eq 1) 'STARTUP_SUPERVISOR_PROCESS_NOT_UNIQUE'
  $p = $matches[0]
  Need ([int64]$p.ProcessId -gt 4 -and $null -ne $p.CreationDate -and
    [string]$p.ExecutablePath -ieq $node) 'STARTUP_PROCESS_MISMATCH'
  $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -OperationTimeoutSec 5
  Need ($owner.ReturnValue -eq 0 -and [string]$owner.Sid -ceq $sid) 'STARTUP_PROCESS_OWNER_MISMATCH'
  $fresh = @(Get-CimInstance Win32_Process -Filter ("ProcessId = " + [int]$p.ProcessId) -OperationTimeoutSec 5)
  Need ($fresh.Count -eq 1 -and
    [string]$fresh[0].CreationDate -ceq [string]$p.CreationDate -and
    [string]$fresh[0].CommandLine -ceq [string]$p.CommandLine -and
    [string]$fresh[0].ExecutablePath -ieq $node) 'STARTUP_PROCESS_REPLACED'
  Ordinary $base $true
  PrivateAcl $base $sid
  foreach ($file in @($config, $agent, $token)) {
    Ordinary $file $false
    PrivateAcl $file $sid
  }
  Ordinary $runtime $true
  Ordinary $entry $false 4194304
  Ordinary $node $false 268435456
  Ordinary $startup $true
  PrivateAcl $startup $sid $false
  Ordinary $linkPath $false
  PrivateAcl $linkPath $sid $false
  Need ((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -ceq $configHash -and
    (Get-FileHash -LiteralPath $agent -Algorithm SHA256).Hash -ceq $agentHash -and
    (Get-FileHash -LiteralPath $token -Algorithm SHA256).Hash -ceq $tokenHash -and
    (Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash -ceq $entryHash -and
    (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -ceq $nodeHash -and
    (Get-FileHash -LiteralPath $linkPath -Algorithm SHA256).Hash -ceq $linkHash) 'STARTUP_EVIDENCE_CHANGED'
  # Re-observe process after the potentially slow executable hash read.
  $final = @(Get-CimInstance Win32_Process -Filter ("ProcessId = " + [int]$p.ProcessId) -OperationTimeoutSec 5)
  Need ($final.Count -eq 1 -and
    [string]$final[0].CreationDate -ceq [string]$p.CreationDate -and
    [string]$final[0].CommandLine -ceq [string]$p.CommandLine -and
    [string]$final[0].ExecutablePath -ieq $node) 'STARTUP_PROCESS_REPLACED'
  Write-Output 'P520_SUPERVISOR_PROCESS=CORRELATED_READ_ONLY'
  Write-Output 'P520_SUPERVISOR_STARTUP_SHORTCUT=VERIFIED_READ_ONLY'
  Write-Output 'P520_REBOOT_PERSISTENCE=NOT_TESTED'
  Write-Output 'P520_RESTART_AUTHORIZATION=NOT_GRANTED'
  Write-Output 'P520_ACTIVATION=NOT_ATTEMPTED'
} catch {
  $reason = [string]$_.Exception.Message
  if ($reason -cnotmatch '\ASTARTUP_[A-Z0-9_]{3,90}\z') { $reason = 'STARTUP_REVIEW_REQUIRED' }
  Write-Output ('P520_SUPERVISOR_STARTUP=BLOCKED:' + $reason)
  exit 2
}
