# Existing P520 Supervisor only: no enrollment, token change, agent restart,
# new task, unsigned runtime download or production release.
[CmdletBinding()]
param([switch]$Apply)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$name = 'KMJ-CodeBridge-Supervisor-P520'
function Need([bool]$ok,[string]$code) { if(-not $ok) { throw $code } }
function Same([string]$a,[string]$b) {
  return [string]::Equals([IO.Path]::GetFullPath($a),[IO.Path]::GetFullPath($b),[StringComparison]::OrdinalIgnoreCase)
}
function Sid([string]$name) {
  if($name -match '^S-1-') { return ([Security.Principal.SecurityIdentifier]::new($name)).Value }
  return ([Security.Principal.NTAccount]::new($name)).Translate([Security.Principal.SecurityIdentifier]).Value
}
function Ordinary([string]$p) {
  $item=Get-Item -LiteralPath $p -Force
  Need (-not $item.PSIsContainer -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'FILE_UNTRUSTED'
  $dir=$item.Directory
  while($null -ne $dir) {
    Need (($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'DIRECTORY_REPARSE_POINT'
    $dir=$dir.Parent
  }
}
function Task {
  $items=@(Get-ScheduledTask -ErrorAction Stop | Where-Object { $_.TaskName -ieq $name })
  Need ($items.Count -eq 1 -and $items[0].TaskPath -ceq '\') 'TASK_IDENTITY_UNVERIFIED'
  return $items[0]
}
function HasOwnerLogon($task,[string]$ownerSid) {
  foreach($trigger in @($task.Triggers)) {
    if($trigger.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' -and
       $trigger.Enabled -and $trigger.UserId -and (Sid $trigger.UserId) -eq $ownerSid) { return $true }
  }
  return $false
}
function ReadBoundedLine([IO.Stream]$stream,[int]$limit) {
  $deadline=[Diagnostics.Stopwatch]::StartNew()
  $buffer=New-Object byte[] 1
  $data=[IO.MemoryStream]::new()
  try {
    while($data.Length -lt $limit) {
      $left=3000-[int]$deadline.ElapsedMilliseconds
      Need ($left -gt 0) 'HMAC_READ_TIMEOUT'
      $read=$stream.ReadAsync($buffer,0,1)
      Need ($read.Wait($left) -and $read.Result -eq 1) 'HMAC_READ_INCOMPLETE'
      if($buffer[0] -eq 10) {
        return [Text.UTF8Encoding]::new($false,$true).GetString($data.ToArray())
      }
      $data.WriteByte($buffer[0])
    }
    throw 'HMAC_RESPONSE_TOO_LARGE'
  } finally { $data.Dispose() }
}
function Probe([string]$pipe,[string]$tokenFile) {
  # Read-only legacy HMAC request. No token or response contents printed.
  # This is local evidence, not independent server authentication or a
  # gateway receipt. A restricted agent RPC must also succeed.
  $client=[IO.Pipes.NamedPipeClientStream]::new('.', $pipe, [IO.Pipes.PipeDirection]::InOut)
  try {
    $client.Connect(3000)
    $challenge=(ReadBoundedLine $client 1024) | ConvertFrom-Json
    Need ([string]$challenge.nonce -cmatch '^[a-f0-9]{32}$') 'HMAC_NONCE_INVALID'
    $secret=[IO.File]::ReadAllText($tokenFile).Trim()
    Need ($secret -cmatch '^[a-f0-9]{64}$') 'TOKEN_FORMAT'
    $request='{"op":"status","service":"agent"}'
    $hmac=[Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($secret))
    try {
      $mac=([BitConverter]::ToString($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes($challenge.nonce+[char]10+$request)))).Replace('-','').ToLowerInvariant()
    } finally { $hmac.Dispose(); $secret=$null }
    $bytes=[Text.Encoding]::UTF8.GetBytes('{"request":'+$request+',"mac":"'+$mac+'"}'+[char]10)
    $write=$client.WriteAsync($bytes,0,$bytes.Length)
    Need ($write.Wait(3000)) 'HMAC_WRITE_TIMEOUT'
    $result=(ReadBoundedLine $client 65536) | ConvertFrom-Json
    Need ($result.ok -eq $true -and $result.result.supervisor -ceq 'windows-native' -and $result.result.service -ceq 'agent' -and $result.result.platform -ceq 'win32') 'HMAC_STATUS_UNVERIFIED'
  } finally { $client.Dispose() }
}
$changed=$false
$original=$null
try {
  Need ($env:OS -ceq 'Windows_NT' -and $env:COMPUTERNAME -ieq 'DESKTOP-5FVJMET') 'WRONG_P520_HOST'
  $me=[Security.Principal.WindowsIdentity]::GetCurrent()
  $ownerSid=$me.User.Value
  $original=Task
  Need ((Sid $original.Principal.UserId) -eq $ownerSid -and $original.Principal.RunLevel -eq 'Limited') 'OWNER_IDENTITY_MISMATCH'
  Need ($original.Principal.LogonType -in @('S4U','Interactive')) 'LOGON_TYPE_UNSUPPORTED'
  Need ($original.State -in @('Running','Ready')) 'EXISTING_TASK_NOT_READY'
  Need (@($original.Actions).Count -eq 1) 'TASK_ACTION_NOT_UNIQUE'
  $action=$original.Actions[0]
  $root=Join-Path $env:ProgramData 'KMJ-CodeBridge\P520'
  $runtime=Join-Path $root 'releases\b652b29beafb9b14e42b0078bfb9571fef5b3271'
  $cli=Join-Path $runtime 'src\cli.js'
  $config=Join-Path $root 'supervisor.json'
  $secretFile=Join-Path $root 'supervisor.token'
  Need ([IO.Path]::GetFileName($action.Execute) -ieq 'node.exe' -and
        $action.Arguments -ceq ('"'+$cli+'" windows-supervisor "'+$config+'"') -and
        (Same $action.WorkingDirectory $runtime)) 'TASK_ACTION_PIN_MISMATCH'
  foreach($file in @($action.Execute,$cli,$config,$secretFile)) { Ordinary $file }
  $s=Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
  Need ($s.pipeName -ceq 'kmj-codebridge-supervisor-p520' -and (Same $s.tokenFile $secretFile) -and (Same $s.agent.installDir $runtime)) 'SUPERVISOR_CONFIG_MISMATCH'
  Ordinary $s.agent.configPath
  $a=Get-Content -LiteralPath $s.agent.configPath -Raw | ConvertFrom-Json
  Need ($a.id -ceq 'kmj-kmj-codebridge-desktop-5fvjmet' -and
        $a.supervisorPipe -ceq '\\.\pipe\kmj-codebridge-supervisor-p520' -and
        (Same $a.supervisorTokenFile $secretFile)) 'AGENT_SCOPE_MISMATCH'
  $acl=Get-Acl -LiteralPath $secretFile
  Need $acl.AreAccessRulesProtected 'TOKEN_ACL_INHERITED'
  foreach($ace in @($acl.Access)) {
    Need ((Sid ([string]$ace.IdentityReference)) -in @('S-1-5-18','S-1-5-32-544',$ownerSid) -and $ace.AccessControlType -eq 'Allow') 'TOKEN_ACL_UNTRUSTED'
  }
  $needsPrincipal=$original.Principal.LogonType -ne 'Interactive'
  $needsTrigger=-not (HasOwnerLogon $original $ownerSid)
  $needsStart=$original.State -ne 'Running'
  if(-not $Apply) {
    Write-Output ('PRINCIPAL_REPAIR_REQUIRED='+$needsPrincipal)
    Write-Output ('OWNER_LOGON_TRIGGER_REQUIRED='+$needsTrigger)
    Write-Output ('START_REQUIRED='+$needsStart)
    Write-Output 'ONE_CLICK_P520=DRY_RUN'
    exit 0
  }
  $admin=[Security.Principal.WindowsPrincipal]::new($me)
  Need ($admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) 'ADMIN_REQUIRED'
  # Keep the original action and settings. Do not stop an already healthy
  # interactive task merely to add a missing logon trigger.
  $principal=New-ScheduledTaskPrincipal -UserId $original.Principal.UserId -LogonType Interactive -RunLevel Limited
  $triggers=@($original.Triggers)
  if($needsTrigger) { $triggers+=@(New-ScheduledTaskTrigger -AtLogOn -User $me.Name) }
  if($needsPrincipal -or $needsTrigger) {
    $changed=$true
    if($needsPrincipal -and $original.State -eq 'Running') { Stop-ScheduledTask -TaskName $name -TaskPath '\' }
    Set-ScheduledTask -TaskName $name -TaskPath '\' -Principal $principal -Trigger $triggers | Out-Null
  }
  $now=Task
  Need ($now.Principal.LogonType -eq 'Interactive' -and $now.Principal.RunLevel -eq 'Limited' -and (Sid $now.Principal.UserId) -eq $ownerSid -and (HasOwnerLogon $now $ownerSid)) 'TASK_READBACK_MISMATCH'
  Need (@($now.Actions).Count -eq 1 -and $now.Actions[0].Arguments -ceq $action.Arguments -and (Same $now.Actions[0].Execute $action.Execute) -and (Same $now.Actions[0].WorkingDirectory $action.WorkingDirectory)) 'TASK_ACTION_CHANGED'
  if($now.State -ne 'Running') { $changed=$true; Start-ScheduledTask -TaskName $name -TaskPath '\' }
  $verified=$false
  for($i=0;$i -lt 8;$i++) {
    try { Probe $s.pipeName $secretFile; $verified=$true; break } catch { Start-Sleep -Seconds 1 }
  }
  Need ($verified -and (Task).State -eq 'Running') 'LOCAL_HMAC_NOT_VERIFIED'
  Write-Output 'ONE_CLICK_P520=LOCAL_HMAC_PASS'
  Write-Output 'GATEWAY_RPC=REQUIRES_INDEPENDENT_VERIFICATION'
  Write-Output 'SIGNED_UPDATE_AND_SCM_V2=NOT_INSTALLED'
} catch {
  if($changed -and $null -ne $original) {
    try {
      Stop-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
      Set-ScheduledTask -TaskName $name -TaskPath '\' -Principal $original.Principal -Trigger $original.Triggers | Out-Null
      if($original.State -eq 'Running') { Start-ScheduledTask -TaskName $name -TaskPath '\' }
      Write-Output 'TASK_ROLLBACK=REQUESTED'
    } catch { Write-Output 'TASK_ROLLBACK=REVIEW_REQUIRED' }
  }
  $code=[string]$_.Exception.Message
  if($code -cnotmatch '^[A-Z][A-Z0-9_]{3,80}$') { $code='LOCAL_PRECONDITION_FAILED' }
  Write-Output ('ONE_CLICK_P520=BLOCKED_'+$code)
  exit 2
}
