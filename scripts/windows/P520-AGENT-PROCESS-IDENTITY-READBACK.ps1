# KMJ P520 Studio: owner-private native Supervisor and live process correlation.
# Read-only. Does not attest a signed release, grant restart, or enable updates.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$device = 'kmj-kmj-calibration-studio-desktop-5fvjmet'
$project = 'kmj-calibration-studio'
$pipe = 'kmj-codebridge-supervisor-p520-studio'
$studioRoot = 'D:\KMJ Calibration Studio'

function Need([bool]$ok, [string]$why) {
  if (-not $ok) { throw $why }
}
function Canonical([string]$value) {
  Need ($value.Length -gt 3 -and $value.Length -le 260 -and
    $value -cmatch '^[A-Za-z]:\\' -and
    $value.Substring(2) -cnotmatch '[<>:"|?*]') 'AGENT_PATH_INVALID'
  $full = [IO.Path]::GetFullPath($value)
  Need ($full -ieq $value) 'AGENT_PATH_NOT_CANONICAL'
  return $full
}
function Ordinary([string]$value, [bool]$directory, [int64]$maxBytes = 65536) {
  $cursor = Get-Item -LiteralPath $value -Force -ErrorAction Stop
  if ($directory) {
    Need ($cursor -is [IO.DirectoryInfo]) 'AGENT_DIRECTORY_INVALID'
  } else {
    Need ($cursor -is [IO.FileInfo] -and $cursor.Length -gt 0 -and
      $cursor.Length -le $maxBytes) 'AGENT_FILE_INVALID'
  }
  while ($null -ne $cursor) {
    Need (($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'AGENT_REPARSE_POINT'
    if ($cursor -is [IO.FileInfo]) { $cursor = $cursor.Directory }
    elseif ($cursor -is [IO.DirectoryInfo]) { $cursor = $cursor.Parent }
    else { throw 'AGENT_PATH_TYPE_INVALID' }
  }
}
function PrivateAcl([string]$value, [string]$sid) {
  $acl = Get-Acl -LiteralPath $value -ErrorAction Stop
  Need ($acl.AreAccessRulesProtected) 'AGENT_CONFIG_ACL_UNPROTECTED'
  $allow = @($sid, 'S-1-5-18', 'S-1-5-32-544')
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  Need ($owner -in $allow) 'AGENT_CONFIG_OWNER_UNTRUSTED'
  foreach ($rule in $acl.GetAccessRules($true, $true,
      [Security.Principal.SecurityIdentifier])) {
    Need ($rule.IdentityReference.Value -in $allow) 'AGENT_CONFIG_ACL_WIDE'
  }
}
try {
  Need ($env:OS -ceq 'Windows_NT' -and
    $env:COMPUTERNAME -ieq 'DESKTOP-5FVJMET') 'AGENT_WRONG_HOST'
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $local = Canonical ([string]$env:LOCALAPPDATA)
  $base = Canonical (Join-Path $local ('KMJ-CodeBridge\private\devices\' + $device))
  $supervisorConfig = Join-Path $base 'studio-supervisor.json'
  $agentConfig = Join-Path $base 'agent.json'
  $token = Join-Path $base 'studio-supervisor.token'
  Ordinary $base $true
  foreach ($file in @($supervisorConfig, $agentConfig, $token)) {
    Ordinary $file $false 262144
    PrivateAcl $file $sid
  }
  PrivateAcl $base $sid
  $sup = Get-Content -LiteralPath $supervisorConfig -Raw -ErrorAction Stop |
    ConvertFrom-Json -ErrorAction Stop
  $agent = Get-Content -LiteralPath $agentConfig -Raw -ErrorAction Stop |
    ConvertFrom-Json -ErrorAction Stop
  Need ($sup.pipeName -ceq $pipe -and
    [string]$sup.tokenFile -ieq $token -and
    @($sup.projects).Count -eq 0 -and
    @($sup.rustProjects).Count -eq 0 -and
    @($sup.readOnlyProjects).Count -eq 1 -and
    $sup.readOnlyProjects[0].id -ceq $project -and
    [string]$sup.readOnlyProjects[0].repoRoot -ieq $studioRoot) 'AGENT_SUPERVISOR_CONFIG_INVALID'
  # The installed Studio Supervisor deliberately has NO scheduled restart task.
  Need ($null -eq $sup.agent.PSObject.Properties['restartTask']) 'AGENT_RESTART_SCOPE_UNEXPECTED'
  Need ($agent.id -ceq $device -and
    [string]$agent.gateway -cin @('https://kmjtechno.com','https://kmjtechno.com/') -and
    @($agent.projects).Count -eq 1 -and
    $agent.projects[0].id -ceq $project -and
    $agent.projects[0].writable -ceq $true -and
    [string]$agent.projects[0].root -ieq $studioRoot) 'AGENT_ENROLLMENT_SCOPE_MISMATCH'
  $runtime = Canonical ([string]$sup.agent.installDir)
  $configured = Canonical ([string]$sup.agent.configPath)
  Need ($configured -ieq $agentConfig) 'AGENT_CONFIG_PATH_MISMATCH'
  Ordinary $runtime $true
  $entry = Join-Path $runtime 'src\cli.js'
  Ordinary $entry $false 4194304

  # Only the existing interactive agent's actual native process is observed.
  # This is not a task restart authorization or signed archive attestation.
  $procs = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -OperationTimeoutSec 5 -ErrorAction Stop)
  Need ($procs.Count -le 256) 'AGENT_PROCESS_INVENTORY_UNBOUNDED'
  $match = @($procs | Where-Object {
    $cmd = [string]$_.CommandLine
    $cmd.Length -le 32768 -and
    $cmd.IndexOf($configured, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
    $cmd.IndexOf($entry, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
    $cmd -match '(?i)src[\\/]+cli[.]js"?\s+agent(?:\s|$)'
  })
  Need ($match.Count -eq 1) 'AGENT_PROCESS_IDENTITY_NOT_UNIQUE'
  $p = $match[0]
  Need ([int64]$p.ProcessId -gt 4 -and $null -ne $p.CreationDate) 'AGENT_PROCESS_IDENTITY_INVALID'
  $node = Canonical ([string]$p.ExecutablePath)
  Need ((Split-Path -Leaf $node) -ieq 'node.exe') 'AGENT_EXECUTABLE_INVALID'
  Ordinary $node $false 268435456
  $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -OperationTimeoutSec 5 -ErrorAction Stop
  Need ($owner.ReturnValue -eq 0 -and [string]$owner.Sid -ceq $sid) 'AGENT_PROCESS_OWNER_MISMATCH'
  $fresh = @(Get-CimInstance Win32_Process -Filter ("ProcessId = " + [int]$p.ProcessId) -OperationTimeoutSec 5 -ErrorAction Stop)
  Need ($fresh.Count -eq 1 -and
    [string]$fresh[0].CreationDate -ceq [string]$p.CreationDate -and
    [string]$fresh[0].ExecutablePath -ieq $node -and
    [string]$fresh[0].CommandLine -ceq [string]$p.CommandLine) 'AGENT_PROCESS_REPLACED'
  Write-Output 'P520_AGENT_TASK=NOT_REQUIRED_OWNER_SCOPE'
  Write-Output 'P520_AGENT_PROCESS_IDENTITY=CORRELATED_READ_ONLY'
  Write-Output 'P520_SIGNED_RUNTIME=NOT_ATTESTED'
  Write-Output 'P520_RESTART_AUTHORIZATION=NOT_GRANTED'
  Write-Output 'P520_AUTOMATIC_UPDATE=NOT_ACTIVATED'
} catch {
  $reason = [string]$_.Exception.Message
  if ($reason -cnotmatch '^[A-Z][A-Z0-9_]{3,90}$') { $reason = 'AGENT_IDENTITY_REVIEW_REQUIRED' }
  Write-Output ('P520_AGENT_IDENTITY=BLOCKED:' + $reason)
  exit 2
}
