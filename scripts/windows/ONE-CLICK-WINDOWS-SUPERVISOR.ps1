# One-click compatibility recovery for already-enrolled legacy Windows
# Supervisors. Does not install, sign, update or replace any runtime.
# Existing task and agent config remain the source of identity; unknown or
# competing tasks fail closed. Machine-independent Windows 10/11 x64.
[CmdletBinding()]
param([switch]$Apply)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Need([bool]$ok,[string]$reason) {
  if (-not $ok) { throw $reason }
}
function Sid([string]$account) {
  if ($account -match '^S-1-') {
    return ([Security.Principal.SecurityIdentifier]::new($account)).Value
  }
  return ([Security.Principal.NTAccount]::new($account)).Translate(
    [Security.Principal.SecurityIdentifier]).Value
}
function Same([string]$a,[string]$b) {
  return [string]::Equals([IO.Path]::GetFullPath($a),
    [IO.Path]::GetFullPath($b),
    [StringComparison]::OrdinalIgnoreCase)
}
function Ordinary([string]$path) {
  Need ([IO.Path]::IsPathRooted($path) -and $path -notmatch '(^|[\\/])\.\.([\\/]|$)') 'PATH_NOT_ABSOLUTE'
  $file=Get-Item -LiteralPath $path -Force -ErrorAction Stop
  Need (-not $file.PSIsContainer) 'FILE_REQUIRED'
  $cursor=$file
  while($null -ne $cursor) {
    Need (($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'REPARSE_DENIED'
    if($cursor -is [IO.FileInfo]) { $cursor=$cursor.Directory }
    elseif($cursor -is [IO.DirectoryInfo]) { $cursor=$cursor.Parent }
    else { throw 'PATH_TYPE_UNEXPECTED' }
  }
}
function PrincipalAndAction($task,[string]$ownerSid) {
  Need ($task.TaskName -match '^KMJ-CodeBridge-Supervisor(?:-[A-Za-z0-9-]{1,40})?$' -and
    $task.TaskPath -ceq '\') 'TASK_SCOPE_MISMATCH'
  Need ($task.Principal.RunLevel -eq 'Limited' -and
    $task.Principal.LogonType -in @('S4U','Interactive') -and
    (Sid ([string]$task.Principal.UserId)) -ceq $ownerSid) 'TASK_OWNER_MISMATCH'
  Need (@($task.Actions).Count -eq 1) 'TASK_ACTION_AMBIGUOUS'
  $action=$task.Actions[0]
  Need (([IO.Path]::GetFileName([string]$action.Execute)) -ieq 'node.exe') 'NODE_RUNTIME_UNVERIFIED'
  Need ([string]$action.Arguments -cmatch '^"(?<cli>[^"]+)" windows-supervisor "(?<config>[^"]+)"$') 'SUPERVISOR_ACTION_UNVERIFIED'
  $cli=[string]$Matches.cli
  $config=[string]$Matches.config
  Ordinary $action.Execute
  Ordinary $cli
  Ordinary $config
  $scope=Get-Content -LiteralPath $config -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
  Need ([string]$scope.pipeName -cmatch '^kmj-codebridge-supervisor-[a-z0-9-]{1,40}$') 'SUPERVISOR_PIPE_INVALID'
  $root=[string]$scope.agent.installDir
  Need ([IO.Path]::IsPathRooted($root) -and
    (Same $cli (Join-Path $root 'src\cli.js')) -and
    (Same $action.WorkingDirectory $root)) 'RUNTIME_BINDING_MISMATCH'
  Ordinary $scope.tokenFile
  Ordinary $scope.agent.configPath
  $agent=Get-Content -LiteralPath $scope.agent.configPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
  $expectedPipe='\\.\pipe\'+[string]$scope.pipeName
  Need ([string]::Equals([string]$agent.supervisorPipe,
    $expectedPipe,[StringComparison]::Ordinal) -and
    (Same $agent.supervisorTokenFile $scope.tokenFile)) 'AGENT_SUPERVISOR_BINDING_MISMATCH'
  Need ([string]$agent.id -cmatch '^[A-Za-z0-9_-]{1,64}$' -and
    @($agent.projects).Count -ge 1) 'ENROLLMENT_SCOPE_UNVERIFIED'
  $acl=Get-Acl -LiteralPath $scope.tokenFile -ErrorAction Stop
  Need $acl.AreAccessRulesProtected 'TOKEN_ACL_NOT_PROTECTED'
  $allowed=@('S-1-5-18','S-1-5-32-544',$ownerSid)
  $observed=@()
  foreach($entry in @($acl.Access)) {
    $entrySid=Sid ([string]$entry.IdentityReference)
    Need ($entrySid -in $allowed -and
      [string]$entry.AccessControlType -eq 'Allow') 'TOKEN_ACL_UNSAFE'
    $observed+= $entrySid
  }
  Need ($observed -contains $ownerSid) 'TOKEN_OWNER_ACCESS_MISSING'
  return [pscustomobject]@{
    TaskName=[string]$task.TaskName
    Config=[string]$config
    Pipe=[string]$scope.pipeName
    Action=[string]$action.Arguments
    RunFile=[string]$action.Execute
    WorkDir=[string]$action.WorkingDirectory
  }
}
function HasLogon($task,[string]$ownerSid) {
  foreach($trigger in @($task.Triggers)) {
    if ($trigger.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' -and
        $trigger.Enabled -and $trigger.UserId -and
        (Sid ([string]$trigger.UserId)) -ceq $ownerSid) {
      return $true
    }
  }
  return $false
}
function TaskExact([string]$name) {
  $found=@(Get-ScheduledTask -ErrorAction Stop |
    Where-Object { $_.TaskName -ieq $name })
  Need ($found.Count -eq 1 -and $found[0].TaskPath -ceq '\') 'TASK_NAMESPACE_COLLISION'
  return $found[0]
}
$previous=$null
$changed=$false
try {
  Need ($env:OS -ceq 'Windows_NT' -and [Environment]::Is64BitOperatingSystem) 'WINDOWS_X64_REQUIRED'
  $me=[Security.Principal.WindowsIdentity]::GetCurrent()
  $ownerSid=$me.User.Value
  # No hostname or project ID is ever chosen by the caller. Select only
  # exactly one matching current-owner task, not a wildcard mutation.
  $candidates=@(Get-ScheduledTask -ErrorAction Stop |
    Where-Object {
      $_.TaskPath -ceq '\' -and
      $_.TaskName -match '^KMJ-CodeBridge-Supervisor(?:-[A-Za-z0-9-]{1,40})?$' -and
      $_.Principal.RunLevel -eq 'Limited' -and
      $_.Principal.LogonType -in @('S4U','Interactive') -and
      (Sid ([string]$_.Principal.UserId)) -ceq $ownerSid
    })
  Need ($candidates.Count -eq 1) 'ONE_APPROVED_OWNER_TASK_REQUIRED'
  $previous=TaskExact $candidates[0].TaskName
  $scope=PrincipalAndAction $previous $ownerSid
  Need ($previous.State -in @('Ready','Running')) 'TASK_NOT_READY'
  $needsPrincipal=([string]$previous.Principal.LogonType -cne 'Interactive')
  $needsTrigger=-not (HasLogon $previous $ownerSid)
  if (-not $Apply) {
    Write-Output 'UNIVERSAL_OWNER_TASK=VERIFIED'
    Write-Output ('INTERACTIVE_PRINCIPAL_REQUIRED='+$needsPrincipal)
    Write-Output ('OWNER_LOGON_TRIGGER_REQUIRED='+$needsTrigger)
    Write-Output 'ONE_CLICK_WINDOWS_SUPERVISOR=DRY_RUN'
    return
  }
  $admin=[Security.Principal.WindowsPrincipal]::new($me)
  Need ($admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) 'ADMIN_APPROVAL_REQUIRED'
  # Read back once more immediately before modifying this exact task.
  $fresh=TaskExact $previous.TaskName
  $confirm=PrincipalAndAction $fresh $ownerSid
  Need ($confirm.Config -ceq $scope.Config -and
    $confirm.Action -ceq $scope.Action -and
    $confirm.RunFile -ceq $scope.RunFile -and
    $confirm.WorkDir -ceq $scope.WorkDir -and
    $fresh.Principal.LogonType -eq $previous.Principal.LogonType) 'TASK_CHANGED_DURING_CHECK'
  # Never change the principal or triggers of a running Supervisor: it may
  # own active sessions, hardware QA or long-running calibration jobs.
  Need (-not (($needsPrincipal -or $needsTrigger) -and $fresh.State -eq 'Running')) 'ACTIVE_SUPERVISOR_REQUIRES_IDLE_HANDOFF'
  $triggers=@($previous.Triggers)
  if($needsTrigger) {
    $triggers+= @(New-ScheduledTaskTrigger -AtLogOn -User $me.Name)
  }
  if($needsPrincipal -or $needsTrigger) {
    $principal=New-ScheduledTaskPrincipal -UserId $previous.Principal.UserId -LogonType Interactive -RunLevel Limited
    $changed=$true
    Set-ScheduledTask -TaskPath '\' -TaskName $scope.TaskName -Principal $principal -Trigger $triggers -ErrorAction Stop | Out-Null
  }
  $after=TaskExact $scope.TaskName
  $recheck=PrincipalAndAction $after $ownerSid
  Need ($after.Principal.LogonType -eq 'Interactive' -and
    (HasLogon $after $ownerSid) -and
    $recheck.Action -ceq $scope.Action -and
    $recheck.RunFile -ceq $scope.RunFile -and
    $recheck.WorkDir -ceq $scope.WorkDir) 'TASK_READBACK_FAILED'
  if ($after.State -ne 'Running') {
    $changed=$true
    Start-ScheduledTask -TaskName $scope.TaskName -TaskPath '\' -ErrorAction Stop
  }
  Need ((TaskExact $scope.TaskName).State -eq 'Running') 'TASK_START_UNVERIFIED'
  # No secrets are read or printed here. This is only a TCP-free, local
  # named pipe transport check; the connected agent must attest HMAC
  # using its existing enrolled credential.
  $connected=$false
  for($attempt=0;$attempt -lt 8;$attempt++) {
    $pipe=[IO.Pipes.NamedPipeClientStream]::new('.',$scope.Pipe,[IO.Pipes.PipeDirection]::InOut)
    try {
      $pipe.Connect(1000)
      $connected=$true
      break
    } catch [System.TimeoutException] {
      Start-Sleep -Milliseconds 500
    } catch [System.UnauthorizedAccessException] {
      throw 'OWNER_PIPE_ACL_DENIED'
    } catch [System.IO.IOException] {
      Start-Sleep -Milliseconds 500
    } finally { $pipe.Dispose() }
  }
  Need $connected 'OWNER_PIPE_UNAVAILABLE'
  Write-Output 'ONE_CLICK_WINDOWS_SUPERVISOR=LOCAL_PIPE_PASS'
  Write-Output 'AGENT_HMAC_RPC=VERIFY_INDEPENDENTLY'
  Write-Output 'NATIVE_V2_SIGNED_INSTALL=NOT_CLAIMED'
} catch {
  if($changed -and $null -ne $previous) {
    try {
      # Do not stop or restart a task that gained live jobs during recovery.
      $rollbackTarget=TaskExact $previous.TaskName
      Need ($rollbackTarget.State -ne 'Running') 'ACTIVE_SUPERVISOR_ROLLBACK_REQUIRES_REVIEW'
      Set-ScheduledTask -TaskPath '\' -TaskName $previous.TaskName -Principal $previous.Principal -Trigger $previous.Triggers -ErrorAction Stop | Out-Null
      Write-Output 'TASK_ROLLBACK=RESTORED'
    } catch { Write-Output 'TASK_ROLLBACK=MANUAL_REVIEW_REQUIRED' }
  }
  $code=[string]$_.Exception.Message
  if($code -cnotmatch '^[A-Z][A-Z0-9_]{3,80}$') { $code='LOCAL_VERIFICATION_FAILED' }
  Write-Output ('ONE_CLICK_WINDOWS_SUPERVISOR=BLOCKED_'+$code)
  exit 2
}
