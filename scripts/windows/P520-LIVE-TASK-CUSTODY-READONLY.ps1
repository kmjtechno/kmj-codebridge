# P520 live Task Scheduler custody inventory. Strictly read-only.
# This script does not verify the signed release and cannot authorize restore,
# installation, token change, service start, restart, or privileged activation.
[CmdletBinding()]
param([switch]$SelfTest)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$taskName = 'KMJ-CodeBridge-Supervisor-P520'
$taskPath = '\'
$root = 'C:\ProgramData\KMJ-CodeBridge\P520'

function Mark([string]$name, [string]$value) {
  Write-Output ($name + '=' + $value)
}
function IdentitySid([string]$identity) {
  if ([string]::IsNullOrWhiteSpace($identity)) { throw 'EMPTY_TASK_OWNER' }
  if ($identity -match '^S-\d+-') {
    return ([Security.Principal.SecurityIdentifier]::new($identity)).Value
  }
  return ([Security.Principal.NTAccount]::new($identity)).Translate(
    [Security.Principal.SecurityIdentifier]).Value
}
# Hostnames can be reused. This is an additional read-only scope check,
# not a signed hardware identity, SCM privilege grant or restore approval.
function Test-P520Hardware([object]$Computer) {
  if ($null -eq $Computer) { return $false }
  try {
    $manufacturer = [string]$Computer.Manufacturer
    $model = [string]$Computer.Model
    return ([string]::Equals($manufacturer.Trim(), 'LENOVO',
      [StringComparison]::OrdinalIgnoreCase) -and $model -ceq '30BFS1JG13')
  } catch { return $false }
}
function TaskPolicy([object]$task, [string]$ownerSid) {
  if ($null -eq $task) { return 'TASK_MISSING' }
  if ([string]$task.TaskName -cne $taskName -or
      [string]$task.TaskPath -cne $taskPath) { return 'TASK_NAMESPACE_UNEXPECTED' }
  $principal = $task.Principal
  if ($null -eq $principal) { return 'TASK_PRINCIPAL_MISSING' }
  if ([string]$principal.RunLevel -cnotin @('Limited', 'LeastPrivilege')) {
    return 'TASK_PRIVILEGE_NOT_LIMITED'
  }
  $logon = [string]$principal.LogonType
  if ($logon -cnotin @('Interactive', 'InteractiveToken', 'S4U')) {
    return 'TASK_LOGON_UNRECOGNIZED'
  }
  try {
    if ((IdentitySid ([string]$principal.UserId)) -cne $ownerSid) {
      return 'TASK_OWNER_DIFFERENT'
    }
  } catch { return 'TASK_OWNER_NOT_VERIFIED' }
  $triggers = @($task.Triggers)
  if ($triggers.Count -ne 1) { return 'TASK_TRIGGER_COUNT_DIFFERENT' }
  $kind = [string]$triggers[0].CimClass.CimClassName
  if ($logon -ceq 'S4U') {
    if ($kind -cne 'MSFT_TaskBootTrigger') { return 'TASK_S4U_TRIGGER_DIFFERENT' }
  } else {
    if ($kind -cne 'MSFT_TaskLogonTrigger') { return 'TASK_LOGON_TRIGGER_DIFFERENT' }
    try {
      if ((IdentitySid ([string]$triggers[0].UserId)) -cne $ownerSid) {
        return 'TASK_TRIGGER_OWNER_DIFFERENT'
      }
    } catch { return 'TASK_TRIGGER_OWNER_NOT_VERIFIED' }
  }
  $actions = @($task.Actions)
  if ($actions.Count -ne 1) { return 'TASK_ACTION_COUNT_DIFFERENT' }
  $action = $actions[0]
  $exe = [string]$action.Execute
  if ($exe -cnotmatch '^[A-Za-z]:\\' -or
      [IO.Path]::GetFileName($exe) -ine 'node.exe' -or
      $exe -match '(?:^|\\)\.\.(?:\\|$)' -or
      $exe -match '["\r\n]') { return 'TASK_EXECUTABLE_UNTRUSTED' }
  # The exact command must be a single quoted CLI path under the fixed root,
  # followed by the fixed legacy Supervisor verb and quoted fixed config.
  # This shape check is not executable signature or process custody proof.
  $prefix = [regex]::Escape($root)
  $pattern = '^"' + $prefix + '\\releases\\(?<rev>[a-f0-9]{40})\\src\\cli\.js" windows-supervisor "' +
    $prefix + '\\supervisor\.json"$'
  $match = [regex]::Match([string]$action.Arguments, $pattern,
    [Text.RegularExpressions.RegexOptions]::IgnoreCase)
  if (-not $match.Success) { return 'TASK_ACTION_BINDING_DIFFERENT' }
  $expectedWorkDir = Join-Path $root ('releases\' + $match.Groups['rev'].Value)
  if (-not [string]::Equals([string]$action.WorkingDirectory, $expectedWorkDir,
      [StringComparison]::OrdinalIgnoreCase)) { return 'TASK_WORKDIR_DIFFERENT' }
  if ($null -eq $task.Settings) { return 'TASK_SETTINGS_MISSING' }
  # An S4U boot task is not an interactive, logged-on owner's task.
  # Report it separately instead of presenting it as a disabled/running
  # owner-session recovery candidate. This is observation only, not repair.
  if ($logon -ceq 'S4U') { return 'TASK_S4U_REQUIRES_SEPARATE_REVIEW' }
  if ($task.Settings.Enabled -eq $false -and [string]$task.State -ceq 'Disabled') {
    return 'DISABLED_OWNER_CANDIDATE_UNATTESTED'
  }
  # Running is evidence of task state, never authorization to touch its PID.
  if ($task.Settings.Enabled -eq $true -and [string]$task.State -ceq 'Running') {
    return 'RUNNING_OWNER_CANDIDATE_UNATTESTED'
  }
  return 'TASK_STATE_UNATTESTED'
}
function SyntheticTask([string]$logon = 'Interactive', [string]$trigger = 'MSFT_TaskLogonTrigger',
    [string]$runLevel = 'Limited', [string]$owner = 'S-1-5-21-1-2-3-1001',
    [string]$triggerOwner = 'S-1-5-21-1-2-3-1001', [bool]$enabled = $false,
    [string]$state = 'Disabled') {
  $revision = 'a' * 40
  $dir = Join-Path $root ('releases\' + $revision)
  return [pscustomobject]@{
    TaskName = $taskName; TaskPath = $taskPath; State = $state
    Principal = [pscustomobject]@{ UserId = $owner; LogonType = $logon; RunLevel = $runLevel }
    Triggers = @([pscustomobject]@{
      CimClass = [pscustomobject]@{ CimClassName = $trigger }
      UserId = $triggerOwner
    })
    Actions = @([pscustomobject]@{
      Execute = 'C:\Program Files\nodejs\node.exe'
      Arguments = ('"' + (Join-Path $dir 'src\cli.js') + '" windows-supervisor "' +
        (Join-Path $root 'supervisor.json') + '"')
      WorkingDirectory = $dir
    })
    Settings = [pscustomobject]@{ Enabled = $enabled }
  }
}
if ($SelfTest) {
  # Disposable input only: never inspect or modify host WMI in SelfTest.
  $p520 = [pscustomobject]@{ Manufacturer = 'LENOVO'; Model = '30BFS1JG13' }
  $otherLenovo = [pscustomobject]@{ Manufacturer = 'LENOVO'; Model = '30BFS1JG12' }
  $spoofVendor = [pscustomobject]@{ Manufacturer = 'NotLenovo'; Model = '30BFS1JG13' }
  $hardwareOk = (Test-P520Hardware $p520) -and
    -not (Test-P520Hardware $otherLenovo) -and
    -not (Test-P520Hardware $spoofVendor) -and
    -not (Test-P520Hardware $null)
  $owner = 'S-1-5-21-1-2-3-1001'
  $valid = SyntheticTask
  $running = SyntheticTask -enabled $true -state 'Running'
  $badSid = SyntheticTask -owner 'S-1-5-18'
  $badLogon = SyntheticTask -logon 'Password'
  $badLevel = SyntheticTask -runLevel 'Highest'
  $badTrigger = SyntheticTask -trigger 'MSFT_TaskBootTrigger'
  $badOwnerTrigger = SyntheticTask -triggerOwner 'S-1-5-18'
  $badS4U = SyntheticTask -logon 'S4U'
  $validS4U = SyntheticTask -logon 'S4U' -trigger 'MSFT_TaskBootTrigger'
  $wrongNamespace = SyntheticTask; $wrongNamespace.TaskPath = '\Other\'
  $wrongAction = SyntheticTask; $wrongAction.Actions[0].Arguments += ' --unsafe'
  $wrongExecutable = SyntheticTask; $wrongExecutable.Actions[0].Execute = '\\server\node.exe'
  $wrongWorkDir = SyntheticTask; $wrongWorkDir.Actions[0].WorkingDirectory = 'C:\Other'
  $extraActions = SyntheticTask; $extraActions.Actions = @($extraActions.Actions[0], $extraActions.Actions[0])
  $ok = $hardwareOk -and
    (TaskPolicy $valid $owner) -ceq 'DISABLED_OWNER_CANDIDATE_UNATTESTED' -and
    (TaskPolicy $running $owner) -ceq 'RUNNING_OWNER_CANDIDATE_UNATTESTED' -and
    (TaskPolicy $badSid $owner) -ceq 'TASK_OWNER_DIFFERENT' -and
    (TaskPolicy $badLogon $owner) -ceq 'TASK_LOGON_UNRECOGNIZED' -and
    (TaskPolicy $badLevel $owner) -ceq 'TASK_PRIVILEGE_NOT_LIMITED' -and
    (TaskPolicy $badTrigger $owner) -ceq 'TASK_LOGON_TRIGGER_DIFFERENT' -and
    (TaskPolicy $badOwnerTrigger $owner) -ceq 'TASK_TRIGGER_OWNER_DIFFERENT' -and
    (TaskPolicy $badS4U $owner) -ceq 'TASK_S4U_TRIGGER_DIFFERENT' -and
    (TaskPolicy $validS4U $owner) -ceq 'TASK_S4U_REQUIRES_SEPARATE_REVIEW' -and
    (TaskPolicy $wrongNamespace $owner) -ceq 'TASK_NAMESPACE_UNEXPECTED' -and
    (TaskPolicy $wrongAction $owner) -ceq 'TASK_ACTION_BINDING_DIFFERENT' -and
    (TaskPolicy $wrongExecutable $owner) -ceq 'TASK_EXECUTABLE_UNTRUSTED' -and
    (TaskPolicy $wrongWorkDir $owner) -ceq 'TASK_WORKDIR_DIFFERENT' -and
    (TaskPolicy $extraActions $owner) -ceq 'TASK_ACTION_COUNT_DIFFERENT' -and
    (TaskPolicy $null $owner) -ceq 'TASK_MISSING'
  Mark 'P520_LIVE_TASK_SELFTEST' $(if ($ok) { 'PASS' } else { 'FAIL' })
  if (-not $ok) { exit 2 }
  exit 0
}

try {
  if ($env:OS -cne 'Windows_NT' -or
      $env:COMPUTERNAME -ine 'DESKTOP-5FVJMET') { throw 'WRONG_DEVICE' }
  $pc = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop
  if (-not (Test-P520Hardware $pc)) { throw 'WRONG_HARDWARE' }
  $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  # Windows task ACLs can hide names from an underprivileged caller. Even a
  # successful enumeration is only observed scope, never verified absence.
  $allTasks = @(Get-ScheduledTask -ErrorAction Stop)
  if ($allTasks.Count -gt 4096) { throw 'TASK_INVENTORY_TOO_LARGE' }
  $matching = @($allTasks | Where-Object {
    $null -ne $_ -and [string]$_.TaskName -ieq $taskName
  })
  if ($matching.Count -eq 0) { $status = 'TASK_NOT_OBSERVED_UNATTESTED' }
  elseif ($matching.Count -gt 1) { $status = 'TASK_NAMESPACE_AMBIGUOUS' }
  else { $status = TaskPolicy $matching[0] $owner }
  Mark 'P520_TASK_INVENTORY' 'OBSERVED_NOT_ATTESTED'
  Mark 'P520_TASK_MATCHES' ([string]$matching.Count)
  Mark 'P520_TASK_POLICY' $status
} catch {
  $reason = [string]$_.Exception.Message
  if ($reason -cnotmatch '^[A-Z][A-Z0-9_]{3,79}$') { $reason = 'INVENTORY_NOT_VERIFIED' }
  Mark 'P520_TASK_INVENTORY' 'UNVERIFIED'
  Mark 'P520_TASK_POLICY' $reason
}
# These invariants intentionally remain false for EVERY task state, even a
# perfect synthetic policy match. Only a separately reviewed signed Windows
# backend and original task/process readback can authorize restoration.
Mark 'P520_TASK_SD' 'NOT_ATTESTED'
Mark 'P520_SIGNED_RUNTIME' 'NOT_ATTESTED'
Mark 'P520_PROCESS_IDENTITY' 'NOT_ATTESTED'
Mark 'P520_RESTORE_ELIGIBLE' 'FALSE'
Mark 'P520_AGENT_MUTATION' 'NONE'
exit 2
