# KMJ P520 native read-only agent process + scheduled-task correlation.
# SOURCE ONLY: does not authorize restart, update, source execution or signing.
# No caller parameters, credentials, process IDs, command lines or paths emitted.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = 'C:\ProgramData\KMJ-CodeBridge\P520'
$supervisorConfig = Join-Path $root 'supervisor.json'

function Need([bool]$ok, [string]$why) {
  if (-not $ok) { throw $why }
}
function FixedPath([string]$s) {
  Need ($s -cmatch '^[A-Za-z]:\\' -and $s.Length -le 260) 'AGENT_PATH_INVALID'
  Need ($s.Substring(2) -cnotmatch '[<>:"|?*]') 'AGENT_PATH_UNSAFE'
  Need (!(($s.Substring(3) -split '\\') | Where-Object { $_ -ceq '..' -or $_ -ceq '.' })) 'AGENT_PATH_TRAVERSAL'
  Need ([IO.Path]::GetFullPath($s) -ieq $s) 'AGENT_PATH_NOT_CANONICAL'
  return $s
}
function Ordinary([string]$s, [bool]$directory, [int64]$maxBytes = 65536) {
  $item = Get-Item -LiteralPath $s -Force -ErrorAction Stop
  Need (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'AGENT_REPARSE_POINT'
  if ($directory) {
    Need ($item -is [IO.DirectoryInfo]) 'AGENT_DIRECTORY_INVALID'
  } else {
    Need ($item -is [IO.FileInfo] -and $item.Length -gt 0 -and $item.Length -le $maxBytes) 'AGENT_FILE_INVALID'
  }
}
function SidOf([string]$principal) {
  Need ($principal.Length -gt 0 -and $principal.Length -le 256) 'AGENT_PRINCIPAL_INVALID'
  if ($principal -match '^S-1-[0-9-]+$') {
    return ([Security.Principal.SecurityIdentifier]::new($principal)).Value
  }
  return ([Security.Principal.NTAccount]::new($principal)).Translate(
    [Security.Principal.SecurityIdentifier]).Value
}
try {
  Need ($env:COMPUTERNAME -ieq 'DESKTOP-5FVJMET') 'AGENT_WRONG_HOST'
  foreach ($p in @('C:\ProgramData', 'C:\ProgramData\KMJ-CodeBridge', $root)) {
    Ordinary $p $true
  }
  Ordinary $supervisorConfig $false
  $acl = Get-Acl -LiteralPath $supervisorConfig -ErrorAction Stop
  Need ($acl.AreAccessRulesProtected) 'AGENT_CONFIG_ACL_UNPROTECTED'
  $cfg = Get-Content -LiteralPath $supervisorConfig -Raw -ErrorAction Stop | ConvertFrom-Json
  Need ($null -ne $cfg.agent) 'AGENT_SUPERVISOR_CONFIG_INVALID'
  $taskName = [string]$cfg.agent.restartTask
  Need ($taskName -cmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$') 'AGENT_RESTART_TASK_NOT_CONFIGURED'
  $runtime = FixedPath ([string]$cfg.agent.installDir)
  $deviceConfig = FixedPath ([string]$cfg.agent.configPath)
  $releases = Join-Path $root 'releases'
  Need ($runtime.StartsWith($releases + '\', [StringComparison]::OrdinalIgnoreCase)) 'AGENT_RUNTIME_SCOPE_INVALID'
  Need ((Split-Path -Leaf $runtime) -cmatch '^[a-f0-9]{40}$') 'AGENT_RUNTIME_REVISION_INVALID'
  Ordinary $runtime $true
  Ordinary $releases $true
  Ordinary $deviceConfig $false
  Ordinary (Join-Path $runtime 'src') $true
  $entry = Join-Path $runtime 'src\cli.js'
  Ordinary $entry $false 4194304
  $task = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction Stop
  Need (@($task).Count -eq 1) 'AGENT_TASK_AMBIGUOUS'
  Need ([string]$task.State -ceq 'Running') 'AGENT_TASK_NOT_RUNNING'
  $actions = @($task.Actions)
  Need ($actions.Count -eq 1) 'AGENT_TASK_ACTION_AMBIGUOUS'
  $taskExe = FixedPath ([string]$actions[0].Execute)
  Ordinary $taskExe $false 268435456
  Need ((Split-Path -Leaf $taskExe) -ieq 'node.exe') 'AGENT_TASK_NOT_NODE'
  $expectedArgs = '"' + $entry + '" agent "' + $deviceConfig + '"'
  Need ([string]$actions[0].Arguments -ceq $expectedArgs) 'AGENT_TASK_ACTION_MISMATCH'
  Need ([string]$actions[0].WorkingDirectory -ieq $runtime) 'AGENT_TASK_WORKDIR_MISMATCH'
  $principalSid = SidOf ([string]$task.Principal.UserId)
  $quoted = '"' + $taskExe + '" ' + $expectedArgs
  $unquoted = $taskExe + ' ' + $expectedArgs
  # Observe only local native process metadata; command line never leaves memory.
  $processes = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -OperationTimeoutSec 5 -ErrorAction Stop)
  Need ($processes.Count -le 256) 'AGENT_PROCESS_INVENTORY_UNBOUNDED'
  # A second process using the same enrollment, even with extra flags or
  # another Node executable, makes the observation ambiguous.
  $nearby = @($processes | Where-Object {
    $_.CommandLine -and
    ([string]$_.CommandLine).IndexOf($deviceConfig, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
    ([string]$_.CommandLine).IndexOf($entry, [StringComparison]::OrdinalIgnoreCase) -ge 0
  })
  Need ($nearby.Count -eq 1) 'AGENT_ENROLLMENT_PROCESS_AMBIGUOUS'
  $matching = @($nearby | Where-Object {
    ([string]$_.ExecutablePath -ieq $taskExe) -and
    (([string]$_.CommandLine -ceq $quoted) -or
     (($taskExe -notmatch '\s') -and ([string]$_.CommandLine -ceq $unquoted)))
  })
  Need ($matching.Count -eq 1) 'AGENT_PROCESS_IDENTITY_NOT_UNIQUE'
  $p = $matching[0]
  Need ([int64]$p.ProcessId -gt 4 -and $null -ne $p.CreationDate) 'AGENT_PROCESS_IDENTITY_INVALID'
  $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -OperationTimeoutSec 5 -ErrorAction Stop
  Need ($owner.ReturnValue -eq 0 -and [string]$owner.Sid -ceq $principalSid) 'AGENT_PROCESS_OWNER_MISMATCH'
  $fresh = @(Get-CimInstance Win32_Process -Filter ("ProcessId = " + [int]$p.ProcessId) -OperationTimeoutSec 5 -ErrorAction Stop)
  Need ($fresh.Count -eq 1) 'AGENT_PROCESS_EXITED'
  Need ([string]$fresh[0].CreationDate -ceq [string]$p.CreationDate) 'AGENT_PROCESS_REPLACED'
  Need ([string]$fresh[0].ExecutablePath -ieq $taskExe) 'AGENT_PROCESS_EXECUTABLE_CHANGED'
  Need (([string]$fresh[0].CommandLine -ceq $quoted) -or
    (($taskExe -notmatch '\s') -and ([string]$fresh[0].CommandLine -ceq $unquoted))) 'AGENT_PROCESS_ARGUMENTS_CHANGED'
  Write-Output 'P520_AGENT_TASK=RUNNING'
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
