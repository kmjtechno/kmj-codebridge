# P520 read-only native Supervisor task + authenticated hardware check.
# No task start/stop, new listener, credential output or configuration mutation.
[CmdletBinding()]
param([switch]$CheckNativePipeContract, [switch]$CheckPermanentLifecycle)
if ($CheckNativePipeContract -and $CheckPermanentLifecycle) { throw 'INCOMPATIBLE_DIAGNOSTIC_MODES' }
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$taskName = 'KMJ-CodeBridge-Supervisor-P520'
$root = 'C:\ProgramData\KMJ-CodeBridge\P520'
$pipeName = 'kmj-codebridge-supervisor-p520'
$tokenFile = Join-Path $root 'supervisor.token'
$configFile = Join-Path $root 'supervisor.json'

function Need([bool]$Condition, [string]$Code) {
  if (-not $Condition) { throw $Code }
}

# The HMAC authenticates the request to the server. Independently bind
# the connected endpoint to the native server PID before sending anything.
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class KmjP520PipeIdentity {
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetNamedPipeServerProcessId(
        SafePipeHandle pipe, out uint processId);
}
'@

function Get-PipeServerPid($Pipe) {
  [uint32]$serverPid = 0
  Need ([KmjP520PipeIdentity]::GetNamedPipeServerProcessId(
    $Pipe.SafePipeHandle, [ref]$serverPid)) 'PIPE_SERVER_PID_UNAVAILABLE'
  Need ($serverPid -gt 4) 'PIPE_SERVER_PID_INVALID'
  return $serverPid
}

function Get-ExpectedPipeServer($Pipe, [string]$Executable, [string]$Arguments, [string]$PrincipalSid) {
  $serverPid = Get-PipeServerPid $Pipe
  $processes = @(Get-CimInstance Win32_Process -Filter "ProcessId = $serverPid" -OperationTimeoutSec 5)
  Need ($processes.Count -eq 1) 'PIPE_SERVER_PROCESS_AMBIGUOUS'
  $process = $processes[0]
  Need ([string]$process.ExecutablePath -ieq $Executable) 'PIPE_SERVER_EXECUTABLE_MISMATCH'
  $command = [string]$process.CommandLine
  $quoted = '"' + $Executable + '" ' + $Arguments
  $unquoted = $Executable + ' ' + $Arguments
  Need ($command -ceq $quoted -or
    ($Executable -notmatch '\s' -and $command -ceq $unquoted)) 'PIPE_SERVER_COMMAND_MISMATCH'
  $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -OperationTimeoutSec 5
  Need ($owner.ReturnValue -eq 0 -and [string]$owner.Sid -ceq $PrincipalSid) 'PIPE_SERVER_OWNER_MISMATCH'
  Need ($null -ne $process.CreationDate) 'PIPE_SERVER_CREATION_UNKNOWN'
  return ([string]$serverPid + ':' + ([datetime]$process.CreationDate).ToUniversalTime().Ticks)
}

# Isolated native API regression: a randomly named pipe in this process,
# no production task, token, config, release or endpoint is accessed.
if ($CheckNativePipeContract) {
  $fixtureName = 'kmj-pipe-contract-' + [Guid]::NewGuid().ToString('N')
  $server = $null
  $client = $null
  try {
    $server = [IO.Pipes.NamedPipeServerStream]::new($fixtureName, [IO.Pipes.PipeDirection]::InOut, 1, [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous)
    $waiting = $server.WaitForConnectionAsync()
    $client = [IO.Pipes.NamedPipeClientStream]::new('.', $fixtureName, [IO.Pipes.PipeDirection]::InOut)
    $client.Connect(4000)
    Need ($waiting.Wait(4000)) 'PIPE_CONTRACT_CONNECT_TIMEOUT'
    Need ((Get-PipeServerPid $client) -eq $PID) 'PIPE_CONTRACT_PID_MISMATCH'
    Write-Output 'P520_NATIVE_PIPE_PID_CONTRACT=PASS'
    return
  } finally {
    if ($null -ne $client) { $client.Dispose() }
    if ($null -ne $server) { $server.Dispose() }
  }
}

function Read-BoundedLine($Reader) {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $buffer = [char[]]::new(1)
  $line = [Text.StringBuilder]::new()
  while ($line.Length -le 8192) {
    $remaining = 4000 - [int]$clock.ElapsedMilliseconds
    Need ($remaining -gt 0) 'PIPE_RESPONSE_TIMEOUT'
    $pending = $Reader.ReadAsync($buffer, 0, 1)
    Need ($pending.Wait($remaining)) 'PIPE_RESPONSE_TIMEOUT'
    Need ($pending.Result -eq 1) 'PIPE_RESPONSE_INVALID'
    if ($buffer[0] -eq [char]10) { return $line.ToString() }
    [void]$line.Append($buffer[0])
  }
  throw 'PIPE_RESPONSE_OVERSIZED'
}

function Invoke-Probe([string]$Token, [bool]$Authenticated, [string]$Request, [string]$Executable, [string]$Arguments, [string]$PrincipalSid) {
  $pipe = $null
  $reader = $null
  $writer = $null
  $hmac = $null
  try {
    $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $pipeName, [IO.Pipes.PipeDirection]::InOut)
    $pipe.Connect(4000)
    $before = Get-ExpectedPipeServer $pipe $Executable $Arguments $PrincipalSid
    $utf8 = [Text.UTF8Encoding]::new($false)
    $reader = [IO.StreamReader]::new($pipe, $utf8)
    $writer = [IO.StreamWriter]::new($pipe, $utf8)
    $writer.NewLine = [string][char]10
    $writer.AutoFlush = $true
    $challenge = Read-BoundedLine $reader | ConvertFrom-Json
    Need ([string]$challenge.nonce -cmatch '^[0-9a-f]{32}$') 'PIPE_NONCE_INVALID'
    $mac = '0' * 64
    if ($Authenticated) {
      $hmac = [Security.Cryptography.HMACSHA256]::new()
      $hmac.Key = $utf8.GetBytes($Token)
      $mac = [BitConverter]::ToString($hmac.ComputeHash($utf8.GetBytes($challenge.nonce + [char]10 + $Request))).Replace('-', '').ToLowerInvariant()
    }
    $writer.WriteLine('{"request":' + $Request + ',"mac":"' + $mac + '"}')
    $response = Read-BoundedLine $reader | ConvertFrom-Json
    $after = Get-ExpectedPipeServer $pipe $Executable $Arguments $PrincipalSid
    Need ($before -ceq $after) 'PIPE_SERVER_PROCESS_CHANGED'
    return @{ response = $response; identity = $before }
  } finally {
    if ($null -ne $pipe) { $pipe.Dispose() }
    if ($null -ne $reader) { $reader.Dispose() }
    if ($null -ne $writer) { try { $writer.Dispose() } catch {} }
    if ($null -ne $hmac) { $hmac.Dispose() }
  }
}

try {
  $task = Get-ScheduledTask -TaskName $taskName -TaskPath '\'
  Need (@($task).Count -eq 1) 'TASK_IDENTITY_INVALID'
  Need ([string]$task.State -eq 'Running') 'SUPERVISOR_TASK_NOT_RUNNING'
  Write-Output 'P520_SUPERVISOR_TASK=RUNNING'
  if ($CheckPermanentLifecycle) {
    $boot = @($task.Triggers | Where-Object {
      $_.CimClass.CimClassName -ceq 'MSFT_TaskBootTrigger' -and
      $_.Enabled -eq $true
    })
    Need ($boot.Count -ge 1) 'SUPERVISOR_BOOT_TRIGGER_NOT_VERIFIED'
    $settings = $task.Settings
    Need ([string]$settings.MultipleInstances -ceq 'IgnoreNew') 'SUPERVISOR_MULTI_INSTANCE_POLICY_UNVERIFIED'
    Need ([int]$settings.RestartCount -ge 1 -and
      [int]$settings.RestartCount -le 10) 'SUPERVISOR_RESTART_COUNT_UNVERIFIED'
    $interval = [string]$settings.RestartInterval
    Need ($interval -match '^PT(?:[1-9]|[1-5][0-9])M$') 'SUPERVISOR_RESTART_BACKOFF_UNVERIFIED'
  }
  foreach ($p in @('C:\ProgramData', 'C:\ProgramData\KMJ-CodeBridge', $root, $configFile, $tokenFile)) {
    $item = Get-Item -LiteralPath $p -Force
    Need (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'SUPERVISOR_REPARSE_POINT_DENIED'
  }
  $cfg = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
  Need ([string]$cfg.pipeName -ceq $pipeName) 'PIPE_CONFIG_MISMATCH'
  Need ([IO.Path]::GetFullPath([string]$cfg.tokenFile) -ieq $tokenFile) 'TOKEN_PATH_MISMATCH'
  $installDir = [IO.Path]::GetFullPath([string]$cfg.agent.installDir)
  Need ($installDir.StartsWith((Join-Path $root 'releases') + '\', [StringComparison]::OrdinalIgnoreCase)) 'TASK_RUNTIME_SCOPE_INVALID'
  Need ((Split-Path -Leaf $installDir) -cmatch '^[a-f0-9]{40}$') 'TASK_RUNTIME_REVISION_INVALID'
  $actions = @($task.Actions)
  Need ($actions.Count -eq 1) 'TASK_ACTION_COUNT_INVALID'
  $action = $actions[0]
  $expectedArgs = '"' + (Join-Path $installDir 'src\cli.js') + '" windows-supervisor "' + $configFile + '"'
  Need ([string]$action.Arguments -ceq $expectedArgs) 'TASK_ARGUMENTS_MISMATCH'
  Need ([string]$action.WorkingDirectory -ieq $installDir) 'TASK_WORKING_DIRECTORY_MISMATCH'
  $executable = [string]$action.Execute
  Need ($executable -match '^[A-Za-z]:\\[^\\]+(?:\\[^\\]+)*$' -and
    [IO.Path]::GetFullPath($executable) -ceq $executable -and
    (Split-Path -Leaf $executable) -ieq 'node.exe') 'TASK_EXECUTABLE_MISMATCH'
  $node = Get-Item -LiteralPath $executable -Force
  Need ($node -is [IO.FileInfo] -and
    ($node.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'TASK_EXECUTABLE_UNTRUSTED'
  $acl = Get-Acl -LiteralPath $tokenFile
  Need ($acl.AreAccessRulesProtected) 'TOKEN_ACL_NOT_PROTECTED'
  $principalId = [string]$task.Principal.UserId
  if ($principalId -match '^S-1-[0-9-]+$') {
    $principalSid = [Security.Principal.SecurityIdentifier]::new($principalId).Value
  } else {
    $principal = [Security.Principal.NTAccount]::new($principalId)
    $principalSid = $principal.Translate([Security.Principal.SecurityIdentifier]).Value
  }
  $allowed = @('S-1-5-18', 'S-1-5-32-544', $principalSid)
  $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  foreach ($rule in $rules) {
    Need ($rule.IdentityReference.Value -in $allowed -and $rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow) 'TOKEN_ACL_UNSAFE_PRINCIPAL'
  }
  Need ((Get-Item -LiteralPath $tokenFile).Length -le 4096) 'TOKEN_SIZE_INVALID'
  $token = [IO.File]::ReadAllText($tokenFile).Trim()
  Need ($token.Length -ge 32) 'TOKEN_SIZE_INVALID'
  $statusRequest = '{"op":"status","service":"agent"}'
  $negative = Invoke-Probe $token $false $statusRequest $executable $expectedArgs $principalSid
  Need ($negative.response.ok -eq $false -and $negative.response.error -ceq 'SUPERVISOR_UNAUTHENTICATED') 'NEGATIVE_HMAC_CHECK_FAILED'
  $status = Invoke-Probe $token $true $statusRequest $executable $expectedArgs $principalSid
  Need ($status.response.ok -eq $true -and $status.response.result.supervisor -ceq 'windows-native') 'AUTHENTICATED_STATUS_FAILED'
  Need ($negative.identity -ceq $status.identity) 'PIPE_SERVER_PROCESS_CHANGED'
  Write-Output 'P520_HMAC_STATUS=PASS'
  $device = Invoke-Probe $token $true '{"op":"device_status"}' $executable $expectedArgs $principalSid
  Need ($device.identity -ceq $status.identity) 'PIPE_SERVER_PROCESS_CHANGED'
  Need ($device.response.ok -eq $true -and [int]$device.response.result.cpuCount -gt 0) 'HARDWARE_STATUS_FAILED'
  Write-Output 'P520_PIPE_SERVER_PROCESS=CORRELATED_LOCAL_ONLY'
  Write-Output 'P520_AGENT_PROCESS_IDENTITY=NOT_ATTESTED'
  Write-Output ('P520_CPU_COUNT=' + [int]$device.response.result.cpuCount)
  Write-Output 'P520_HARDWARE_RPC=PASS_LOCAL_ONLY'
  if ($CheckPermanentLifecycle) {
    Write-Output 'P520_SUPERVISOR_BOOT_TRIGGER=PASS_CONFIG_ONLY'
    Write-Output 'P520_SUPERVISOR_SINGLE_INSTANCE=PASS_CONFIG_ONLY'
    Write-Output 'P520_SUPERVISOR_CRASH_BACKOFF=PASS_CONFIG_ONLY'
    Write-Output 'P520_REBOOT_RECOVERY=NOT_TESTED'
    Write-Output 'P520_CRASH_RECOVERY=NOT_TESTED'
    Write-Output 'P520_FRAMEWORK_UPDATE_SURVIVAL=NOT_TESTED'
  }
  Write-Output 'P520_SETUP=REMOTE_AGENT_READBACK_REQUIRED'
} catch {
  $reason = [string]$_.Exception.Message
  if ($reason -cnotmatch '^[A-Z][A-Z0-9_]{3,90}$') { $reason = 'REVIEW_REQUIRED' }
  Write-Output ('P520_SETUP_BLOCKER=' + $reason)
  exit 2
} finally {
  Remove-Variable token -ErrorAction SilentlyContinue
}
