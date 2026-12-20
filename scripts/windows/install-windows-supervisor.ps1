<#
.SYNOPSIS
  Prepares (does NOT activate) the CodeBridge Windows-native supervisor.

.DESCRIPTION
  Dry-run by default. With -Apply it:
    1. backs up the agent config, the supervisor config and the task definition
       into a timestamped folder with SHA-256 hashes;
    2. creates the supervisor secret file (only if missing) and restricts its ACL
       to SYSTEM, Administrators and the service account;
    3. registers a DISABLED scheduled task for the supervisor;
    4. writes agent.json.proposed next to the agent config. agent.json itself is
       never modified, and nothing is started.
  Activation is a separate, manual step (see docs/WINDOWS-SUPERVISOR.md).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$SupervisorConfig,
  [Parameter(Mandatory)][string]$AgentConfig,
  [Parameter(Mandatory)][string]$RuntimeDir,
  [Parameter(Mandatory)][string]$BackupRoot,
  [Parameter(Mandatory)][string]$ServiceAccount,
  [string]$TaskName = 'KMJ-CodeBridge-Supervisor',
  [switch]$Apply,
  # Universal current-owner legacy listener. Existing explicit service-account
  # S4U preparation remains compatible with older pinned recovery scripts.
  [switch]$InteractiveOwner
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-Absolute([string]$Path, [string]$Name) {
  if (-not [System.IO.Path]::IsPathRooted($Path) -or $Path -match '\.\.') {
    throw "$Name must be an absolute path without '..'."
  }
}
function Get-Sha256([string]$Path) {
  (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
}
# Windows Task Scheduler task names can collide in a different TaskPath.
# Get-ScheduledTask -TaskName/-TaskPath with SilentlyContinue also confuses a
# denied/incomplete query with proof of absence. Enumerate the complete task
# catalog with a hard failure on access errors, and compare ALL TaskPaths.
function Assert-NoSupervisorTaskCollision([object[]]$Tasks) {
  if(@($Tasks | Where-Object { $null -ne $_ -and [string]$_.TaskName -ieq $TaskName }).Count -gt 0) {
    throw 'TASK_ALREADY_EXISTS'
  }
}

function Write-Manifest([string]$Path, [object]$Value) {
  # Windows PowerShell 5.1's -Encoding UTF8 prepends EF BB BF. The
  # Node.js verifier uses JSON.parse on this file, which rejects a BOM.
  [System.IO.File]::WriteAllText(
    $Path,
    ($Value | ConvertTo-Json -Depth 8),
    ([System.Text.UTF8Encoding]::new($false))
  )
}

foreach ($pair in @(
    @($SupervisorConfig, 'SupervisorConfig'), @($AgentConfig, 'AgentConfig'),
    @($RuntimeDir, 'RuntimeDir'), @($BackupRoot, 'BackupRoot'))) {
  Assert-Absolute $pair[0] $pair[1]
}
if ($TaskName -notmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$') { throw 'Invalid TaskName.' }
if ($ServiceAccount.Length -gt 64 -or $ServiceAccount -notmatch '^[A-Za-z0-9_.\\-]+(?: [A-Za-z0-9_.\\-]+)*$') { throw 'Invalid ServiceAccount.' }
foreach ($required in @($SupervisorConfig, $AgentConfig, (Join-Path $RuntimeDir 'src\cli.js'))) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Missing required file: $required" }
}
if ($InteractiveOwner) {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $configuredSid = ([Security.Principal.NTAccount]::new($ServiceAccount)).Translate(
    [Security.Principal.SecurityIdentifier]
  ).Value
  if ($configuredSid -cne $identity.User.Value) {
    throw 'SUPERVISOR_INTERACTIVE_OWNER_MISMATCH'
  }
  if (-not [Environment]::UserInteractive) {
    throw 'SUPERVISOR_INTERACTIVE_SESSION_REQUIRED'
  }
}
$node = (Get-Command node.exe -ErrorAction Stop).Source
$nodeMajor = [int]((& $node --version).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 24) { throw "Node 24 or newer is required; found $nodeMajor." }

$cfg = Get-Content -LiteralPath $SupervisorConfig -Raw | ConvertFrom-Json
$tokenFile = $cfg.tokenFile
Assert-Absolute $tokenFile 'tokenFile'
$pipe = "\\.\pipe\$($cfg.pipeName)"
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssfffZ') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$backup = Join-Path $BackupRoot $stamp

# The dry-run must not offer -Apply on a partially enrolled workstation.
# This is read-only screening, NOT permission to install or activate anything.
# In particular, absent Supervisor task + existing token or agent binding is
# preserved for qualified restore-only review, not treated as a fresh install.
function Get-DryRunCollisionReason {
  try {
    if (Test-Path -LiteralPath $tokenFile -ErrorAction Stop) {
      return 'TOKEN_ALREADY_EXISTS'
    }
    if (Test-Path -LiteralPath "$AgentConfig.proposed" -ErrorAction Stop) {
      return 'PROPOSED_AGENT_CONFIG_EXISTS'
    }
    $agentRead = Get-Content -LiteralPath $AgentConfig -Raw -ErrorAction Stop |
      ConvertFrom-Json -ErrorAction Stop
    $keys = @($agentRead.PSObject.Properties.Name)
    if ($keys -contains 'supervisorSocket' -or
        $keys -contains 'supervisorPipe' -or
        $keys -contains 'supervisorTokenFile') {
      return 'AGENT_SUPERVISOR_ALREADY_CONFIGURED'
    }
  } catch {
    return 'LOCAL_STATE_UNVERIFIED'
  }
  try {
    # Enumerate ALL task paths. Access errors are not proof of task absence.
    $allTasks = @(Get-ScheduledTask -ErrorAction Stop)
  } catch {
    return 'TASK_INVENTORY_UNVERIFIED'
  }
  if (@($allTasks | Where-Object {
        $null -ne $_ -and [string]$_.TaskName -ieq $TaskName
      }).Count -gt 0) {
    return 'TASK_ALREADY_EXISTS'
  }
  return $null
}

if (-not $Apply) {
  $collision = Get-DryRunCollisionReason
  if ($null -ne $collision) {
    Write-Output 'SUPERVISOR_INSTALL_DRY_RUN=HOLD'
    Write-Output ('SUPERVISOR_INSTALL_BLOCKER=' + $collision)
    Write-Output 'SUPERVISOR_INSTALL_APPLY=NOT_AUTHORIZED'
    # A blocked dry-run must also return failure to callers that only inspect exit status.
    throw 'SUPERVISOR_INSTALL_DRY_RUN_HOLD'
  }
}

Write-Output "Mode           : $(if ($Apply) { 'APPLY' } else { 'DRY-RUN (no changes)' })"
Write-Output "Node           : $node (v$nodeMajor)"
Write-Output "Backup folder  : $backup"
Write-Output "Token file     : $tokenFile (created only if missing)"
Write-Output "Pipe           : $pipe"
Write-Output "Task (disabled): $TaskName as $ServiceAccount"
if (-not $Apply) {
  Write-Output 'SUPERVISOR_INSTALL_DRY_RUN=NO_KNOWN_COLLISION'
  Write-Output 'SUPERVISOR_INSTALL_APPLY=REQUIRES_SEPARATE_REVIEW'
  Write-Output 'This preview is not installation admission; verify signed runtime and owner authorization.'
  return
}

# Never replace a pre-existing task or proposed configuration. A backup alone
# is not a rollback guarantee for a Windows Scheduled Task.
$allSupervisorTaskNamespaces = @(Get-ScheduledTask -ErrorAction Stop)
Assert-NoSupervisorTaskCollision -Tasks $allSupervisorTaskNamespaces
if (Test-Path -LiteralPath "$AgentConfig.proposed") {
  throw 'PROPOSED_AGENT_CONFIG_EXISTS: refusing to overwrite operator work.'
}

if (Test-Path -LiteralPath $tokenFile) { throw 'TOKEN_ALREADY_EXISTS: refusing to modify an existing token ACL.' }
if ($cfg.pipeName -notmatch '^kmj-codebridge-supervisor-[a-z0-9-]{1,40}$') { throw 'INVALID_PIPE_NAME' }
$json = Get-Content -LiteralPath $AgentConfig -Raw | ConvertFrom-Json
if (@($json.PSObject.Properties.Name) -contains 'supervisorSocket' -or
    @($json.PSObject.Properties.Name) -contains 'supervisorPipe' -or
    @($json.PSObject.Properties.Name) -contains 'supervisorTokenFile') {
  throw 'AGENT_SUPERVISOR_ALREADY_CONFIGURED'
}
if (Test-Path -LiteralPath $backup) { throw 'BACKUP_DESTINATION_EXISTS' }
New-Item -ItemType Directory -Path $backup -ErrorAction Stop | Out-Null
$manifest = [ordered]@{
  schema = 2
  createdUtc = $stamp
  taskName = $TaskName
  tokenFile = $tokenFile
  tokenCreatedByInstaller = $false
  tokenSha256 = $null
  proposedSha256 = $null
  taskExe = $null
  taskArgs = $null
  files = @()
}
foreach ($file in @($AgentConfig, $SupervisorConfig)) {
  $dest = Join-Path $backup ([System.IO.Path]::GetFileName($file))
  Copy-Item -LiteralPath $file -Destination $dest
  $manifest.files += [ordered]@{ source = $file; backup = $dest; sha256 = (Get-Sha256 $file) }
}
$manifestPath = Join-Path $backup 'manifest.json'
Write-Manifest $manifestPath $manifest

$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$hex = -join ($bytes | ForEach-Object { $_.ToString('x2') })
New-Item -ItemType Directory -Path (Split-Path -Parent $tokenFile) -Force | Out-Null
Set-Content -LiteralPath $tokenFile -Value $hex -NoNewline -Encoding ASCII
$manifest.tokenCreatedByInstaller = $true
$manifest.tokenSha256 = Get-Sha256 $tokenFile
Write-Manifest $manifestPath $manifest

# Restrict the secret: no inherited ACEs, only SYSTEM, Administrators and the service account.
& icacls.exe $tokenFile /inheritance:r /grant:r 'NT AUTHORITY\SYSTEM:(F)' 'BUILTIN\Administrators:(F)' "${ServiceAccount}:(R)" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'icacls failed to restrict the token file.' }
# Read the DACL as Windows security identities, not icacls display text.
# The latter starts with C:\Users\... and a bare 'Users' match falsely
# classifies this ordinary filesystem path as an unsafe Users ACE.
# The only permitted ACE principals are SYSTEM, Administrators, and the
# operator-approved service principal. Any other SID fails closed.
$acl = Get-Acl -LiteralPath $tokenFile -ErrorAction Stop
if (-not $acl.AreAccessRulesProtected) {
  throw 'SUPERVISOR_TOKEN_ACL_INHERITANCE_UNSAFE'
}
$serviceSid = ([System.Security.Principal.NTAccount]::new($ServiceAccount)).Translate(
  [System.Security.Principal.SecurityIdentifier]
).Value
$allowedSids = @('S-1-5-18', 'S-1-5-32-544', $serviceSid)
$observedSids = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($entry in @($acl.Access)) {
  $sid = $entry.IdentityReference.Translate(
    [System.Security.Principal.SecurityIdentifier]
  ).Value
  if ($sid -notin $allowedSids -or
      $entry.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) {
    throw 'SUPERVISOR_TOKEN_ACL_UNSAFE_PRINCIPAL'
  }
  [void]$observedSids.Add($sid)
}
foreach ($sid in $allowedSids) {
  if (-not $observedSids.Contains($sid)) {
    throw 'SUPERVISOR_TOKEN_ACL_REQUIRED_PRINCIPAL_MISSING'
  }
}

$taskArgs = "`"$RuntimeDir\src\cli.js`" windows-supervisor `"$SupervisorConfig`""
$manifest.taskExe = $node
$manifest.taskArgs = $taskArgs
Write-Manifest $manifestPath $manifest
$action = New-ScheduledTaskAction -Execute $node -Argument $taskArgs -WorkingDirectory $RuntimeDir
# Node's legacy pipe listener may deny access across logon sessions.
# InteractiveOwner explicitly binds to the current authenticated owner on
# any Windows host, never elevates the listener and starts only at sign-in.
# Keep existing S4U callers compatible; this is not native SCM V2.
if ($InteractiveOwner) {
  $principal = New-ScheduledTaskPrincipal -UserId $ServiceAccount -LogonType Interactive -RunLevel Limited
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $ServiceAccount
} else {
  $principal = New-ScheduledTaskPrincipal -UserId $ServiceAccount -LogonType S4U -RunLevel Limited
  $trigger = New-ScheduledTaskTrigger -AtStartup
}
# Task remains DISABLED; activation is a distinct guarded step.
# Register already disabled. Registering an enabled startup task and then
# calling Disable-ScheduledTask leaves a window in which it can run.
$settings = New-ScheduledTaskSettingsSet -Disable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval ([TimeSpan]::FromMinutes(1)) -StartWhenAvailable
if ($settings.Enabled -ne $false) { throw 'SUPERVISOR_DISABLED_SETTINGS_REQUIRED' }
# Recheck all namespaces immediately before registration, without replacing
# a task created by an operator while token preparation was in progress.
Assert-NoSupervisorTaskCollision -Tasks @(Get-ScheduledTask -ErrorAction Stop)
Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $action -Principal $principal -Trigger $trigger -Settings $settings -ErrorAction Stop | Out-Null
$preparedTask = @(Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop)
if ($preparedTask.Count -ne 1 -or $preparedTask[0].Settings.Enabled -ne $false -or
    [string]$preparedTask[0].State -cne 'Disabled') {
  throw 'SUPERVISOR_DISABLED_TASK_READBACK_FAILED'
}
if ($InteractiveOwner) {
  $actualPrincipal = $preparedTask[0].Principal
  $actualSid = if ($actualPrincipal.UserId -match '^S-1-') {
    ([Security.Principal.SecurityIdentifier]::new($actualPrincipal.UserId)).Value
  } else {
    ([Security.Principal.NTAccount]::new($actualPrincipal.UserId)).Translate(
      [Security.Principal.SecurityIdentifier]
    ).Value
  }
  if ($actualSid -cne $identity.User.Value -or
      $actualPrincipal.LogonType -ne 'Interactive' -or
      $actualPrincipal.RunLevel -ne 'Limited') {
    throw 'SUPERVISOR_INTERACTIVE_PRINCIPAL_READBACK_FAILED'
  }
  $logonTriggers = @($preparedTask[0].Triggers)
  if ($logonTriggers.Count -ne 1 -or
      $logonTriggers[0].CimClass.CimClassName -ne 'MSFT_TaskLogonTrigger') {
    throw 'SUPERVISOR_INTERACTIVE_TRIGGER_READBACK_FAILED'
  }
  $triggerUser = [string]$logonTriggers[0].UserId
  $triggerSid = if ($triggerUser -match '^S-1-') {
    ([Security.Principal.SecurityIdentifier]::new($triggerUser)).Value
  } else {
    ([Security.Principal.NTAccount]::new($triggerUser)).Translate(
      [Security.Principal.SecurityIdentifier]
    ).Value
  }
  if ($triggerSid -cne $identity.User.Value) {
    throw 'SUPERVISOR_INTERACTIVE_TRIGGER_OWNER_MISMATCH'
  }
}
$preparedActions = @($preparedTask[0].Actions)
if ($preparedActions.Count -ne 1 -or
    [string]$preparedActions[0].Execute -ine $node -or
    [string]$preparedActions[0].Arguments -cne $taskArgs -or
    [string]$preparedActions[0].WorkingDirectory -ine $RuntimeDir) {
  throw 'SUPERVISOR_TASK_ACTION_READBACK_MISMATCH'
}

$proposed = "$AgentConfig.proposed"
$json | Add-Member -NotePropertyName supervisorPipe -NotePropertyValue $pipe -Force
$json | Add-Member -NotePropertyName supervisorTokenFile -NotePropertyValue $tokenFile -Force
# Node's JSON.parse rejects UTF-8 BOM emitted by Windows PowerShell 5.1.
# Preserve the current agent.json and write only the proposed copy without BOM.
[System.IO.File]::WriteAllText(
  $proposed,
  ($json | ConvertTo-Json -Depth 32),
  ([System.Text.UTF8Encoding]::new($false))
)

$manifest.proposedSha256 = Get-Sha256 $proposed
Write-Manifest $manifestPath $manifest
Write-Output "Prepared. Task '$TaskName' is registered DISABLED and nothing was started."
Write-Output "Proposed agent config: $proposed (agent.json was not modified)."
Write-Output "Rollback: scripts\windows\rollback-windows-supervisor.ps1 -BackupDir `"$backup`" -TaskName $TaskName -Apply"
