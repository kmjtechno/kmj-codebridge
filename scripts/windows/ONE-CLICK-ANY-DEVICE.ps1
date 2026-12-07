# KMJ CodeBridge — universal current-user Windows one-click connect and auto-reconnect.
# Browser-approved pairing only for NEW devices; existing credentials are never exported.
[CmdletBinding()]
param(
  [string]$ConfigPath,
  # Optional: the local Git project to connect. Skips the folder picker
  # (also set by dragging a folder onto CONNECT-ANY-DEVICE.cmd).
  [string]$ProjectRoot,
  # Explicit connector preference: reuse its exact standard enrollment, not a guessed folder.
  [ValidatePattern('^[a-z0-9][a-z0-9_-]{0,47}$')][string]$PreferEnrolledProjectId,
  [switch]$AtLogon,
  [switch]$DisableAutoStart,
  [switch]$SelfTest
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$gateway = 'https://kmjtechno.com'
$approvedRuntimeOrigins = @(
  'https://github.com/kmjtechno/kmj-codebridge',
  'https://github.com/kmjtechno/kmj-codebridge.git',
  'git@github.com:kmjtechno/kmj-codebridge.git'
)
$privateRoot = Join-Path $env:LOCALAPPDATA 'KMJ-CodeBridge\private\devices'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$hostSlug = ([string]$env:COMPUTERNAME -replace '[^A-Za-z0-9_-]', '-').ToLowerInvariant()
if ($hostSlug.Length -gt 40) { $hostSlug = $hostSlug.Substring(0,40) }

function Ordinary([string]$Value,[bool]$Dir) {
  if (![IO.Path]::IsPathRooted($Value)) { throw 'DEVICE_PATH_NOT_ABSOLUTE' }
  $item = Get-Item -LiteralPath $Value -ErrorAction Stop
  if (!(($Dir -and $item -is [IO.DirectoryInfo]) -or (!$Dir -and $item -is [IO.FileInfo]))) {
    throw 'DEVICE_PATH_TYPE_MISMATCH'
  }
  $cursor = $item
  while ($null -ne $cursor) {
    if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw 'DEVICE_PATH_REPARSE_DENIED'
    }
    if ($cursor -is [IO.DirectoryInfo]) { $cursor = $cursor.Parent }
    elseif ($cursor -is [IO.FileInfo]) { $cursor = $cursor.Directory }
    else { throw 'DEVICE_PATH_TYPE_MISMATCH' }
  }
}
function PrivateFile([string]$Value) {
  return [IO.Path]::GetFileName($Value) -ceq 'agent.json' -and
    $Value -match '(?i)(^|[\\/])private[\\/]'
}
function ValidScope($Cfg) {
  if ($null -eq $Cfg -or
      [string]$Cfg.id -notmatch '^[A-Za-z0-9_-]{1,64}$' -or
      !([string]$Cfg.id).EndsWith('-' + $hostSlug,[StringComparison]::OrdinalIgnoreCase) -or
      [string]$Cfg.tenant -notmatch '^[A-Za-z0-9_-]{1,64}$' -or
      [string]$Cfg.gateway -cnotin @($gateway,($gateway + '/')) -or
      [string]$Cfg.stateDir -notmatch '(?i)(^|[\\/])private[\\/]' -or
      ![IO.Path]::IsPathRooted([string]$Cfg.stateDir)) { return $false }
  $projects = @($Cfg.projects)
  if ($projects.Count -lt 1 -or $projects.Count -gt 8) { return $false }
  $ids = @{}
  foreach ($project in $projects) {
    if ([string]$project.id -notmatch '^[A-Za-z0-9_-]{1,64}$' -or
        ![IO.Path]::IsPathRooted([string]$project.root) -or
        $ids.ContainsKey([string]$project.id)) { return $false }
    $ids[[string]$project.id] = $true
  }
  $inline = $null -ne $Cfg.PSObject.Properties['token'] -and
    ![string]::IsNullOrEmpty([string]$Cfg.token)
  $tokenFile = $null -ne $Cfg.PSObject.Properties['gatewayTokenFile']
  if ($inline -eq $tokenFile) { return $false }
  if ($inline) { return ([string]$Cfg.token).Length -ge 32 -and ([string]$Cfg.token).Length -le 8192 }
  return [IO.Path]::IsPathRooted([string]$Cfg.gatewayTokenFile) -and
    [string]$Cfg.gatewayTokenFile -match '(?i)(^|[\\/])private[\\/]'
}
function ReadApproved([string]$Value) {
  if (!(PrivateFile $Value)) { throw 'DEVICE_CONFIG_MUST_BE_PRIVATE' }
  Ordinary $Value $false
  $item = Get-Item -LiteralPath $Value
  if ($item.Length -gt 262144) { throw 'DEVICE_CONFIG_OVERSIZED' }
  $cfg = Get-Content -LiteralPath $Value -Raw | ConvertFrom-Json -ErrorAction Stop
  if (!(ValidScope $cfg)) { throw 'DEVICE_ENROLLMENT_OR_HOST_SCOPE_MISMATCH' }
  Ordinary ([string]$cfg.stateDir) $true
  foreach ($pr in @($cfg.projects)) { Ordinary ([string]$pr.root) $true }
  if ($cfg.PSObject.Properties.Name -contains 'gatewayTokenFile') {
    Ordinary ([string]$cfg.gatewayTokenFile) $false
  }
  return $cfg
}
# Customer sees project/device names, not private enrollment paths or tokens.
# The local list never leaves this process. Exact duplicates fail closed.
function ConnectionChoices([object[]]$Candidates,[bool]$AllowNew) {
  $seen=@{}
  $choices=@()
  foreach($candidate in $Candidates){
    if($seen.ContainsKey([string]$candidate.id)){throw 'DEVICE_DUPLICATE_ENROLLMENTS_REVIEW'}
    $seen[[string]$candidate.id]=$true
    $label=(@($candidate.projects | ForEach-Object {[string]$_.id}) -join ', ')
    $choices+= [pscustomobject]@{Label=($label+'  -  '+[string]$candidate.id);Path=[string]$candidate.path;New=$false}
  }
  if($AllowNew){$choices+= [pscustomobject]@{Label='Connect a new project';Path='';New=$true}}
  return $choices
}
function ChooseConnection([string[]]$Known,[bool]$AllowNew) {
  $candidates=@()
  foreach($path in $Known){
    $cfg=ReadApproved $path
    $candidates+= [pscustomobject]@{id=$cfg.id;projects=$cfg.projects;path=$path}
  }
  $choices=@(ConnectionChoices $candidates $AllowNew)
  if($choices.Count -eq 0){throw 'DEVICE_NO_APPROVED_ENROLLMENT'}
  if($choices.Count -eq 1){return $choices[0]}
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $form=New-Object System.Windows.Forms.Form
  $form.Text='KMJ CodeBridge | Connect'
  $form.Size=New-Object System.Drawing.Size(640,250)
  $form.MinimumSize=$form.Size
  $form.StartPosition='CenterScreen'
  $form.FormBorderStyle='FixedDialog'
  $form.MaximizeBox=$false
  $form.MinimizeBox=$false
  $label=New-Object System.Windows.Forms.Label
  $label.Text='Select your project. Existing devices reconnect without pairing.'
  $label.Location=New-Object System.Drawing.Point(20,20)
  $label.Size=New-Object System.Drawing.Size(580,34)
  $list=New-Object System.Windows.Forms.ComboBox
  $list.DropDownStyle='DropDownList'
  $list.Location=New-Object System.Drawing.Point(20,65)
  $list.Size=New-Object System.Drawing.Size(580,32)
  $list.DropDownWidth=580
  foreach($choice in $choices){[void]$list.Items.Add($choice.Label)}
  $list.SelectedIndex=0
  $ok=New-Object System.Windows.Forms.Button
  $ok.Text='Connect'
  $ok.Location=New-Object System.Drawing.Point(394,140)
  $ok.Size=New-Object System.Drawing.Size(100,36)
  $ok.DialogResult=[System.Windows.Forms.DialogResult]::OK
  $cancel=New-Object System.Windows.Forms.Button
  $cancel.Text='Cancel'
  $cancel.Location=New-Object System.Drawing.Point(500,140)
  $cancel.Size=New-Object System.Drawing.Size(100,36)
  $cancel.DialogResult=[System.Windows.Forms.DialogResult]::Cancel
  $form.Controls.AddRange(@($label,$list,$ok,$cancel))
  $form.AcceptButton=$ok
  $form.CancelButton=$cancel
  try{
    if($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK){throw 'DEVICE_OWNER_CANCELLED'}
    return $choices[$list.SelectedIndex]
  }finally{$form.Dispose()}
}
function SelectProject {
  if (![string]::IsNullOrWhiteSpace($ProjectRoot)) {
    if (![IO.Path]::IsPathRooted($ProjectRoot)) { throw 'DEVICE_PROJECT_ROOT_NOT_ABSOLUTE' }
    $given = [IO.Path]::GetFullPath($ProjectRoot.TrimEnd([char]92))
    if (!(Test-Path -LiteralPath $given -PathType Container)) { throw 'DEVICE_PROJECT_ROOT_MISSING' }
    return $given
  }
  Add-Type -AssemblyName System.Windows.Forms
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = 'Select the existing local Git project you want to approve for CodeBridge'
  $dialog.ShowNewFolderButton = $false
  try {
    if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
      throw 'DEVICE_PROJECT_SELECTION_CANCELLED'
    }
    return [IO.Path]::GetFullPath($dialog.SelectedPath)
  } finally { $dialog.Dispose() }
}
function LockedACL([string]$Value,[bool]$Dir) {
  Ordinary $Value $Dir
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $rule = if ($Dir) { '*' + $sid + ':(OI)(CI)F' } else { '*' + $sid + ':F' }
  & icacls.exe $Value '/inheritance:r' '/grant:r' $rule 1>$null 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'DEVICE_PRIVATE_ACL_FAILED' }
}
function KnownGitRoot([string]$Value) {
  Ordinary $Value $true
  $top = [string]((& git.exe -C $Value rev-parse --show-toplevel 2>$null) | Select-Object -First 1)
  if ($LASTEXITCODE -ne 0 -or
      [IO.Path]::GetFullPath($top) -ine [IO.Path]::GetFullPath($Value)) {
    throw 'DEVICE_PROJECT_MUST_BE_GIT_ROOT'
  }
  $origin = [string]((& git.exe -C $Value remote get-url origin 2>$null) | Select-Object -First 1)
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($origin)) {
    throw 'DEVICE_PROJECT_ORIGIN_REQUIRED'
  }
}
# Bounded discovery in known owner-private stores. No token leaves this process.
function FindKnownApproved([string]$ProjectRoot = '',[string]$ProjectId = '') {
  $stores = @(
    (Join-Path $env:LOCALAPPDATA 'KMJ-CodeBridge\private'),
    'D:\KMJ-HyperSpeed\private',
    'E:\KMJ\private',
    'E:\KMJ\CodeBridge-HomeOffice\private'
  )
  $seen = @{}
  foreach ($store in $stores) {
    if (!(Test-Path -LiteralPath $store -PathType Container)) { continue }
    try { Ordinary $store $true } catch { continue }
    $files = @(Get-ChildItem -LiteralPath $store -File -Filter 'agent.json' -Recurse -Depth 6 -ErrorAction SilentlyContinue)
    foreach ($file in $files) {
      if ($file.Length -gt 262144 -or !(PrivateFile $file.FullName)) { continue }
      try {
        $full = [IO.Path]::GetFullPath($file.FullName)
        Ordinary $full $false
        $candidate = Get-Content -LiteralPath $full -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if (!(ValidScope $candidate)) { continue }
        if ($ProjectRoot -ne '') {
          $matching = @($candidate.projects | Where-Object {
            [string]$_.id -ceq $ProjectId -and
            [IO.Path]::GetFullPath([string]$_.root) -ieq $ProjectRoot
          })
          if ($matching.Count -ne 1) { continue }
        }
        $key = $full.ToLowerInvariant()
        if (!$seen.ContainsKey($key)) {
          $seen[$key] = $true
          Write-Output $full
        }
      } catch {
        # Foreign, unreadable, linked or malformed candidates are excluded.
      }
    }
  }
}

# Only a previous cancelled pairing with an EMPTY state folder may resume.
function AssertEmptyRetryState([string]$Base,[string]$State) {
  Ordinary $Base $true
  $items = @(Get-ChildItem -LiteralPath $Base -Force -ErrorAction Stop)
  if ($items.Count -ne 1 -or $items[0].Name -cne 'state') {
    throw 'DEVICE_EXISTING_PRIVATE_SETUP_REVIEW_REQUIRED'
  }
  Ordinary $State $true
  if (@(Get-ChildItem -LiteralPath $State -Force -ErrorAction Stop).Count -ne 0) {
    throw 'DEVICE_EXISTING_PRIVATE_SETUP_REVIEW_REQUIRED'
  }
}

# Filesystem labels need not match GitHub repository IDs.
# For a folder with spaces, derive a strict canonical GitHub slug only after
# the owner explicitly selects and KnownGitRoot validates the local checkout.
function ProjectIdForRoot([string]$Root) {
  $folderName = [IO.Path]::GetFileName($Root.TrimEnd([char]92))
  # Prefer canonical GitHub repository ID to a user-friendly Windows folder.
  # VIOSO-Clone must map to vioso-clone (owner-approved project grant).
  $origin = [string]((& git.exe -C $Root remote get-url origin 2>$null) | Select-Object -First 1)
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($origin)) {
    throw 'DEVICE_PROJECT_ORIGIN_REQUIRED'
  }
  if ($origin.Trim() -cmatch '\A(?:https://github\.com/|git@github\.com:)[A-Za-z0-9_.-]+/([A-Za-z0-9][A-Za-z0-9_-]{0,47})(?:\.git)?\z') {
    return ([string]$Matches[1]).ToLowerInvariant()
  }
  # Non-GitHub project IDs require an explicitly canonical lowercase label.
  # Mixed-case or spaced folder names cannot silently create wrong grants.
  if ($folderName -cmatch '^[a-z0-9_-]{1,48}$') { return $folderName }
  throw 'DEVICE_PROJECT_ID_UNSUPPORTED'
}
function AssertPinnedProjectRoot([string]$Root,[string]$ProjectId) {
  KnownGitRoot $Root
  $origin = [string]((& git.exe -C $Root remote get-url origin 2>$null) | Select-Object -First 1)
  if ($LASTEXITCODE -ne 0 -or $origin.Trim() -cnotin @(
      "https://github.com/kmjtechno/$ProjectId",
      "https://github.com/kmjtechno/$ProjectId.git",
      "git@github.com:kmjtechno/$ProjectId.git")) {
    throw 'DEVICE_PINNED_PROJECT_ORIGIN_MISMATCH'
  }
}
function PinnedEnrollmentPath([string]$ProjectId,[string]$Base) {
  $prefix = 'kmj-' + $ProjectId
  $maxPrefix = 63 - $hostSlug.Length
  if ($maxPrefix -lt 6) { throw 'DEVICE_HOSTNAME_TOO_LONG' }
  if ($prefix.Length -gt $maxPrefix) { $prefix = $prefix.Substring(0,$maxPrefix) }
  return Join-Path (Join-Path $Base ($prefix + '-' + $hostSlug)) 'agent.json'
}
function AssertPinnedEnrollment($Cfg,[string]$ProjectId,[string]$Value,[string]$Base) {
  $expected = PinnedEnrollmentPath $ProjectId $Base
  $expectedId = [IO.Path]::GetFileName([IO.Path]::GetDirectoryName($expected))
  $projects = @($Cfg.projects)
  if ($Value -ine $expected -or [string]$Cfg.id -cne $expectedId -or
      $projects.Count -ne 1 -or [string]$projects[0].id -cne $ProjectId) {
    throw 'DEVICE_PINNED_ENROLLMENT_SCOPE_MISMATCH'
  }
  AssertPinnedProjectRoot ([string]$projects[0].root) $ProjectId
}
function FirstPair {
  # Manual owner action only; NEVER called by Windows Startup.
  $projectRoot = SelectProject
  KnownGitRoot $projectRoot
  $projectId = ProjectIdForRoot $projectRoot
  if (@(FindKnownApproved $projectRoot $projectId).Count -gt 0) {
    throw 'DEVICE_EXISTING_PROJECT_ENROLLMENT_USE_RECONNECT'
  }
  $prefix = 'kmj-' + $projectId
  $maxPrefix = 63 - $hostSlug.Length
  if ($maxPrefix -lt 6) { throw 'DEVICE_HOSTNAME_TOO_LONG' }
  if ($prefix.Length -gt $maxPrefix) { $prefix = $prefix.Substring(0,$maxPrefix) }
  $id = $prefix + '-' + $hostSlug
  $base = Join-Path $privateRoot $id
  $state = Join-Path $base 'state'
  if (!(Test-Path -LiteralPath $privateRoot)) {
    New-Item -ItemType Directory -Path $privateRoot -ErrorAction Stop | Out-Null
    LockedACL $privateRoot $true
  } else {
    Ordinary $privateRoot $true
  }
  if (Test-Path -LiteralPath $base) {
    AssertEmptyRetryState $base $state
    Write-Host 'KMJ_UNIVERSAL=EMPTY_CANCELLED_PAIRING_RETRY'
  } else {
    New-Item -ItemType Directory -Path $base,$state -ErrorAction Stop | Out-Null
  }
  LockedACL $base $true
  LockedACL $state $true
  $enrollment = Join-Path $base 'enrollment.json'
  $config = Join-Path $base 'agent.json'
  Write-Host 'KMJ_UNIVERSAL=OWNER_BROWSER_APPROVAL_REQUIRED'
  # Use NoNewWindow so owner sees ONLY the official browser URL/short-lived code.
  # Start-Process prevents those native stdout lines entering the function's
  # return value (which must contain only the private config path).
  $tool = Join-Path $repo 'scripts\enroll-device.js'
  $quoted = '"' + $tool + '" "' + $gateway + '" "' + $id + '" "' +
      $projectId + '" "' + $projectRoot + '" "' + $enrollment + '"'
  $worker = Start-Process -FilePath $node -ArgumentList $quoted -WorkingDirectory $repo -Wait -PassThru -NoNewWindow
  if ($worker.ExitCode -ne 0) { throw 'DEVICE_BROWSER_APPROVAL_DENIED_OR_EXPIRED' }
  LockedACL $enrollment $false
  $grant = Get-Content -LiteralPath $enrollment -Raw | ConvertFrom-Json -ErrorAction Stop
  if ([string]$grant.agent.id -cne $id -or
      [string]$grant.agent.tenant -notmatch '^[A-Za-z0-9_-]{1,64}$' -or
      [string]$grant.agent.token -notmatch '^.{32,8192}$' -or
      [string]$grant.gateway -cnotin @($gateway,($gateway + '/')) -or
      @($grant.projects | Where-Object { [string]$_.id -ceq $projectId }).Count -ne 1) {
    throw 'DEVICE_APPROVAL_GRANT_MISMATCH'
  }
  foreach ($action in @('read','write','execute')) {
    if (@($grant.permissions) -cnotcontains $action) { throw 'DEVICE_APPROVAL_PERMISSION_MISMATCH' }
  }
  $cfg = @{
    id = $id
    tenant = [string]$grant.agent.tenant
    token = [string]$grant.agent.token
    gateway = $gateway + '/'
    stateDir = $state
    projects = @(@{ id = $projectId; root = $projectRoot; writable = $true; gates = @{} })
    license = @{ mode = 'free' }
  }
  # An existing agent.json is NEVER overwritten, even on a retry.
  $stream = [IO.File]::Open($config,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try {
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($cfg | ConvertTo-Json -Depth 12))
    $stream.Write($bytes,0,$bytes.Length)
    $stream.Flush($true)
  } finally { $stream.Dispose() }
  LockedACL $config $false
  Write-Host 'KMJ_UNIVERSAL=OWNER_APPROVED_PRIVATE_CONFIG_CREATED'
  return $config
}
function UniqueProcesses([string]$Value) {
  return @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop |
    Where-Object {
      $_.CommandLine -and
      $_.CommandLine.IndexOf($Value,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and
      $_.CommandLine -match 'src[\\/]cli\.js' -and
      $_.CommandLine -match '\bagent\b'
    })
}
function LockOwner([string]$State) {
  $file = Join-Path $State 'agent.lock'
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { return $null }
  Ordinary $file $false
  $raw = Get-Content -LiteralPath $file -Raw
  if ($raw.Length -gt 2048) { throw 'DEVICE_AGENT_LOCK_OVERSIZED' }
  if ($raw.Trim() -match '^[1-9][0-9]*$') { return [int]$raw.Trim() }
  $obj = $raw | ConvertFrom-Json -ErrorAction Stop
  if ([int]$obj.pid -le 0) { throw 'DEVICE_AGENT_LOCK_INVALID' }
  return [int]$obj.pid
}
function FreshConnectionTime([string]$Value,[datetime]$After,[datetime]$Now) {
  $when = [DateTimeOffset]::MinValue
  $style = [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal
  if (![DateTimeOffset]::TryParseExact($Value,"yyyy-MM-ddTHH:mm:ss.fff'Z'",
      [Globalization.CultureInfo]::InvariantCulture,$style,[ref]$when)) { return $false }
  return $when.UtcDateTime -ge $After.AddSeconds(-2) -and $when.UtcDateTime -le $Now.AddSeconds(10)
}
function Heartbeat([string]$State,[datetime]$After) {
  $file = Join-Path $State 'connection.json'
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { return $false }
  Ordinary $file $false
  try {
    if ((Get-Item -LiteralPath $file).Length -gt 65536) { return $false }
    $record = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -ErrorAction Stop
    return FreshConnectionTime ([string]$record.connectedAt) $After ([datetime]::UtcNow)
  } catch {
    # A missing, malformed or transient local receipt is not gateway readiness.
    return $false
  }
}
function AssertOwnedAgent($Process,$Owner) {
  $identity=Invoke-CimMethod -InputObject $Process -MethodName GetOwnerSid -ErrorAction Stop
  if ($identity.ReturnValue -ne 0 -or $identity.Sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
    throw 'DEVICE_AGENT_OWNER_MISMATCH'
  }
  if ($null -eq $Owner -or $Owner -ne [int]$Process.ProcessId) {
    throw 'DEVICE_LOCK_PROCESS_MISMATCH'
  }
}
function RunApprovedAgent([string]$Value,$Cfg,[string]$Node) {
  $existing = @(UniqueProcesses $Value)
  if ($existing.Count -gt 1) { throw 'DEVICE_DUPLICATE_APPROVED_AGENTS' }
  $owner = LockOwner ([string]$Cfg.stateDir)
  if ($existing.Count -eq 1) {
    AssertOwnedAgent $existing[0] $owner
    # Existing PID and lock are not proof of a fresh authenticated heartbeat.
    Write-Host 'KMJ_UNIVERSAL_AGENT=ALREADY_RUNNING_VERIFY_DASHBOARD'
    return 'existing'
  }
  if ($null -ne $owner -and (Get-Process -Id $owner -ErrorAction SilentlyContinue)) {
    throw 'DEVICE_LIVE_LOCK_OWNER_BLOCKS_START'
  }
  $entry = Join-Path $repo 'src\cli.js'
  $n = [guid]::NewGuid().ToString('N')
  $stdout = Join-Path ([string]$Cfg.stateDir) ('oneclick-'+$n+'.out.log')
  $stderr = Join-Path ([string]$Cfg.stateDir) ('oneclick-'+$n+'.err.log')
  $after = [datetime]::UtcNow
  $commandArgs = '"' + $entry + '" agent "' + $Value + '"'
  $child = Start-Process -FilePath $Node -ArgumentList $commandArgs -WorkingDirectory $repo -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  for ($attempt=0; $attempt -lt 40; $attempt++) {
    Start-Sleep -Seconds 2
    $child.Refresh()
    if ($child.HasExited) { throw 'DEVICE_AGENT_EXITED_BEFORE_HEARTBEAT' }
    $peers = @(UniqueProcesses $Value)
    if ($peers.Count -ne 1 -or [int]$peers[0].ProcessId -ne $child.Id) {
      throw 'DEVICE_AGENT_START_RACE_BLOCKED'
    }
    if (Heartbeat ([string]$Cfg.stateDir) $after) {
      AssertOwnedAgent $peers[0] (LockOwner ([string]$Cfg.stateDir))
      Write-Host 'KMJ_UNIVERSAL_AGENT=LOCAL_FRESH_AUTHENTICATED_HEARTBEAT'
      return 'fresh'
    }
  }
  # A live, owned, locked process can connect after the observation window.
  # Do not kill or retry it, assert gateway readiness, or register a new shortcut.
  $child.Refresh()
  $peers = @(UniqueProcesses $Value)
  if ($child.HasExited -or $peers.Count -ne 1 -or [int]$peers[0].ProcessId -ne $child.Id) {
    throw 'DEVICE_FRESH_HEARTBEAT_UNVERIFIED'
  }
  AssertOwnedAgent $peers[0] (LockOwner ([string]$Cfg.stateDir))
  Write-Host 'KMJ_UNIVERSAL_AGENT=RUNNING_HEARTBEAT_PENDING_VERIFY_DASHBOARD'
  return 'pending'
}
function ShortcutArgs([string]$Script,[string]$Config) {
  foreach ($p in @($Script,$Config)) {
    if ($p -notmatch '^[A-Za-z]:\\' -or $p.Contains('"')) {
      throw 'DEVICE_UNSAFE_SHORTCUT_ARGUMENT'
    }
  }
  return '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "' +
    $Script + '" -AtLogon -ConfigPath "' + $Config + '"'
}
function VerifyShortcut($Link,[string]$Target,[string]$Arguments,[string]$Dir) {
  return ([IO.Path]::GetFullPath([string]$Link.TargetPath) -ieq [IO.Path]::GetFullPath($Target)) -and
    ([string]$Link.Arguments -ceq $Arguments) -and
    ([IO.Path]::GetFullPath([string]$Link.WorkingDirectory) -ieq [IO.Path]::GetFullPath($Dir))
}
function ShortcutFile([string]$Value,[string]$Folder) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $key = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value.ToLowerInvariant())) }
  finally { $sha.Dispose() }
  $hash = [BitConverter]::ToString($key).Replace('-','').Substring(0,16).ToLowerInvariant()
  return Join-Path $Folder ('KMJ CodeBridge Device ' + $hash + '.lnk')
}
try {
  if ($env:OS -cne 'Windows_NT') { throw 'DEVICE_WINDOWS_REQUIRED' }
  if ($SelfTest) {
    # Disposable Windows COM .lnk validation. Real user Startup untouched.
    $dir = Join-Path ([IO.Path]::GetTempPath()) ('kmj-universal-test-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $dir -ErrorAction Stop | Out-Null
    try {
      $sh = New-Object -ComObject WScript.Shell
      $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
      $fake = 'C:\KMJ\private\devices\test\agent.json'
      $argv = ShortcutArgs $PSCommandPath $fake
      $file = ShortcutFile $fake $dir
      $link = $sh.CreateShortcut($file)
      $link.TargetPath = $ps
      $link.Arguments = $argv
      $link.WorkingDirectory = $dir
      $link.Save()
      $fresh = $sh.CreateShortcut($file)
      if (!(VerifyShortcut $fresh $ps $argv $dir) -or
          (VerifyShortcut $fresh $ps ($argv + ' extra') $dir)) {
        throw 'DEVICE_TEST_SHORTCUT_VALIDATION_FAILED'
      }
      $fakeCfg = [pscustomobject]@{
        id=('kmj-test-' + $hostSlug); tenant='test'; token=('x' * 32)
        gateway=$gateway; stateDir='C:\KMJ\private\devices\test\state'
        projects=@([pscustomobject]@{id='test';root='C:\KMJ\test'})
      }
      if (!(ValidScope $fakeCfg)) { throw 'DEVICE_TEST_VALID_SCOPE_REJECTED' }
      $fakeCfg.id = 'kmj-device-another-pc'
      if (ValidScope $fakeCfg) { throw 'DEVICE_TEST_FOREIGN_HOST_ALLOWED' }
      # Prove a cancelled empty enrollment can be retried but a credential,
      # log or other content is never deleted or silently resumed.
      $pairBase = Join-Path $dir 'cancelled-pair'
      $pairState = Join-Path $pairBase 'state'
      New-Item -ItemType Directory -Path $pairState -Force -ErrorAction Stop | Out-Null
      AssertEmptyRetryState $pairBase $pairState
      $credentialFixture = Join-Path $pairBase 'enrollment.json'
      [IO.File]::WriteAllText($credentialFixture, 'DO_NOT_OVERWRITE')
      $blocked = $false
      try { AssertEmptyRetryState $pairBase $pairState }
      catch {
        if ($_.Exception.Message -ne 'DEVICE_EXISTING_PRIVATE_SETUP_REVIEW_REQUIRED') { throw }
        $blocked = $true
      }
      if (!$blocked -or [IO.File]::ReadAllText($credentialFixture) -cne 'DO_NOT_OVERWRITE') {
        throw 'DEVICE_TEST_EXISTING_ENROLLMENT_NOT_PRESERVED'
      }
      # A local checkout can have a friendly folder name with spaces.
      $friendly = Join-Path $dir 'KMJ OmniDesk'
      New-Item -ItemType Directory -Path $friendly -ErrorAction Stop | Out-Null
      & git.exe -C $friendly init -q
      if ($LASTEXITCODE -ne 0) { throw 'DEVICE_TEST_GIT_INIT_FAILED' }
      & git.exe -C $friendly remote add origin 'https://github.com/kmjtechno/kmj-omnidesk.git'
      if ($LASTEXITCODE -ne 0 -or (ProjectIdForRoot $friendly) -cne 'kmj-omnidesk') {
        throw 'DEVICE_TEST_SPACE_DIR_PROJECT_ID_FAILED'
      }
      # A friendly mixed-case VIOSO folder must enroll the canonical slug.
      $vioso = Join-Path $dir 'VIOSO-Clone'
      New-Item -ItemType Directory -Path $vioso -ErrorAction Stop | Out-Null
      & git.exe -C $vioso init -q
      if ($LASTEXITCODE -ne 0) { throw 'DEVICE_TEST_VIOSO_INIT_FAILED' }
      & git.exe -C $vioso remote add origin 'https://github.com/kmjtechno/vioso-clone.git'
      if ($LASTEXITCODE -ne 0 -or (ProjectIdForRoot $vioso) -cne 'vioso-clone') {
        throw 'DEVICE_TEST_VIOSO_CANONICAL_ID_FAILED'
      }
      & git.exe -C $vioso remote set-url origin 'https://example.com/evil/vioso-clone.git'
      if ($LASTEXITCODE -ne 0) { throw 'DEVICE_TEST_VIOSO_REMOTE_SWITCH_FAILED' }
      $viosoRejected = $false
      try { $null = ProjectIdForRoot $vioso }
      catch {
        if ($_.Exception.Message -ne 'DEVICE_PROJECT_ID_UNSUPPORTED') { throw }
        $viosoRejected = $true
      }
      if (!$viosoRejected) { throw 'DEVICE_TEST_VIOSO_BAD_ORIGIN_ACCEPTED' }
      Write-Output 'KMJ_UNIVERSAL_VIOSO_CANONICAL_SCOPE_SELFTEST=PASS'
      & git.exe -C $friendly remote set-url origin 'https://example.com/evil/kmj-omnidesk.git'
      if ($LASTEXITCODE -ne 0) { throw 'DEVICE_TEST_REMOTE_SWITCH_FAILED' }
      $rejected = $false
      try { $null = ProjectIdForRoot $friendly }
      catch {
        if ($_.Exception.Message -ne 'DEVICE_PROJECT_ID_UNSUPPORTED') { throw }
        $rejected = $true
      }
      if (!$rejected) { throw 'DEVICE_TEST_UNTRUSTED_PROJECT_ORIGIN_ACCEPTED' }
      # Exercise actual nested DirectoryInfo/FileInfo ancestry in PS 5.1.
      $nested=Join-Path $dir 'safe nested\child'
      [void][IO.Directory]::CreateDirectory($nested)
      $fileFixture=Join-Path $nested 'sample.txt'
      [IO.File]::WriteAllText($fileFixture,'fixture')
      Ordinary $nested $true
      Ordinary $fileFixture $false
      $wrongType=$false
      try{Ordinary $fileFixture $true}catch{$wrongType=$_.Exception.Message -ceq 'DEVICE_PATH_TYPE_MISMATCH'}
      if(!$wrongType){throw 'DEVICE_TEST_PATH_TYPE_NOT_REJECTED'}
      $candidate=[pscustomobject]@{id='fixture-device';projects=@([pscustomobject]@{id='fixture-project'});path='private-fixture'}
      $choices=@(ConnectionChoices @($candidate) $true)
      if($choices.Count -ne 2 -or $choices[0].New -or !$choices[1].New -or $choices[0].Label.Contains('private-fixture')){throw 'DEVICE_TEST_PROJECT_CHOOSER'}
      if(@(ConnectionChoices @() $true).Count -ne 1 -or @(ConnectionChoices @($candidate) $false).Count -ne 1){throw 'DEVICE_TEST_PROJECT_CHOOSER_SINGLE'}
      $duplicate=$false
      try{$null=ConnectionChoices @($candidate,$candidate) $true}catch{$duplicate=$_.Exception.Message -ceq 'DEVICE_DUPLICATE_ENROLLMENTS_REVIEW'}
      if(!$duplicate){throw 'DEVICE_TEST_DUPLICATE_ENROLLMENT'}
      # Exact pinned enrollment accepts a moved but approved Git root; never another repo.
      & git.exe -C $friendly remote set-url origin 'https://github.com/kmjtechno/kmj-omnidesk.git'
      if ($LASTEXITCODE -ne 0) { throw 'DEVICE_TEST_PINNED_REMOTE_FAILED' }
      $pinned = PinnedEnrollmentPath 'kmj-omnidesk' $dir
      $pinnedCfg = [pscustomobject]@{
        id=[IO.Path]::GetFileName([IO.Path]::GetDirectoryName($pinned))
        projects=@([pscustomobject]@{id='kmj-omnidesk';root=$friendly})
      }
      AssertPinnedEnrollment $pinnedCfg 'kmj-omnidesk' $pinned $dir
      $pinnedCfg.projects[0].id='wrong-project'
      $rejected=$false
      try { AssertPinnedEnrollment $pinnedCfg 'kmj-omnidesk' $pinned $dir }
      catch { $rejected=$_.Exception.Message -ceq 'DEVICE_PINNED_ENROLLMENT_SCOPE_MISMATCH' }
      if (!$rejected) { throw 'DEVICE_TEST_PINNED_SCOPE_ACCEPTED' }
      $pinnedCfg.projects[0].id='kmj-omnidesk'
      & git.exe -C $friendly remote set-url origin 'https://github.com/other/kmj-omnidesk.git'
      if ($LASTEXITCODE -ne 0) { throw 'DEVICE_TEST_PINNED_REMOTE_FAILED' }
      $rejected=$false
      try { AssertPinnedEnrollment $pinnedCfg 'kmj-omnidesk' $pinned $dir }
      catch { $rejected=$_.Exception.Message -ceq 'DEVICE_PINNED_PROJECT_ORIGIN_MISMATCH' }
      if (!$rejected) { throw 'DEVICE_TEST_PINNED_FOREIGN_REPO_ACCEPTED' }
      $now=[datetime]::UtcNow
      $format="yyyy-MM-ddTHH:mm:ss.fff'Z'"
      $culture=[Globalization.CultureInfo]::InvariantCulture
      if (!(FreshConnectionTime ($now.ToString($format,$culture)) $now $now) -or
          (FreshConnectionTime ($now.AddMinutes(-5).ToString($format,$culture)) $now $now) -or
          (FreshConnectionTime ($now.AddMinutes(5).ToString($format,$culture)) $now $now) -or
          (FreshConnectionTime 'invalid' $now $now)) {
        throw 'DEVICE_TEST_HEARTBEAT_TIME_VALIDATION_FAILED'
      }
      Write-Output 'KMJ_UNIVERSAL_PINNED_RECONNECT_SELFTEST=PASS'
      Write-Output 'KMJ_UNIVERSAL_HEARTBEAT_TIME_SELFTEST=PASS'
      Write-Output 'KMJ_UNIVERSAL_CUSTOMER_CHOOSER_SELFTEST=PASS'
      Write-Output 'KMJ_UNIVERSAL_SPACE_DIR_SELFTEST=PASS'
      Write-Output 'KMJ_UNIVERSAL_RETRY_SELFTEST=PASS'
      Write-Output 'KMJ_UNIVERSAL_SELFTEST=PASS'
      Write-Output 'REAL_STARTUP_CHANGED=NO'
    } finally { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
    exit 0
  }
  if ([string]::IsNullOrEmpty($hostSlug)) { throw 'DEVICE_HOST_ID_MISSING' }
  Ordinary $repo $true
  Ordinary $PSCommandPath $false
  $git = (Get-Command git.exe -ErrorAction Stop).Source
  $origin = [string]((& $git -C $repo remote get-url origin 2>$null) | Select-Object -First 1)
  if ($LASTEXITCODE -ne 0 -or $origin.Trim() -cnotin $approvedRuntimeOrigins) {
    throw 'DEVICE_CODEBRIDGE_RUNTIME_UNTRUSTED'
  }
  $top = [string]((& $git -C $repo rev-parse --show-toplevel 2>$null) | Select-Object -First 1)
  if ($LASTEXITCODE -ne 0 -or [IO.Path]::GetFullPath($top) -ine $repo) {
    throw 'DEVICE_CODEBRIDGE_ROOT_MISMATCH'
  }
  $dirty = @(& $git --no-optional-locks -C $repo status --porcelain=v1 --untracked-files=no)
  if ($LASTEXITCODE -ne 0 -or $dirty.Count -ne 0) {
    throw 'DEVICE_CODEBRIDGE_RUNTIME_DIRTY_PRESERVED'
  }
  $tracked = @('scripts/windows/ONE-CLICK-ANY-DEVICE.ps1','scripts/enroll-device.js','src/cli.js')
  $null = & $git -C $repo ls-files --error-unmatch -- @tracked 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'DEVICE_UNTRACKED_LAUNCHER_BLOCKED' }
  Ordinary (Join-Path $repo 'src\cli.js') $false
  Ordinary (Join-Path $repo 'node_modules\zod\package.json') $false
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  Ordinary $node $false
  $version = [string](& $node --version)
  if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v([0-9]+)\.' -or [int]$Matches[1] -lt 24) {
    throw 'DEVICE_NODE24_REQUIRED'
  }
  if (![string]::IsNullOrWhiteSpace($PreferEnrolledProjectId)) {
    if ($AtLogon -or $DisableAutoStart -or ![string]::IsNullOrWhiteSpace($ConfigPath)) {
      throw 'DEVICE_PINNED_RECONNECT_ARGUMENT_CONFLICT'
    }
    $pinned = PinnedEnrollmentPath $PreferEnrolledProjectId $privateRoot
    if (Test-Path -LiteralPath $pinned) {
      $pinnedCfg = ReadApproved $pinned
      AssertPinnedEnrollment $pinnedCfg $PreferEnrolledProjectId $pinned $privateRoot
      $actualRoot = [IO.Path]::GetFullPath([string]$pinnedCfg.projects[0].root)
      $matches = @(FindKnownApproved $actualRoot $PreferEnrolledProjectId)
      if ($matches.Count -ne 1 -or $matches[0] -ine $pinned) {
        throw 'DEVICE_DUPLICATE_PROJECT_ENROLLMENTS_REVIEW'
      }
      $ConfigPath = $pinned
      Write-Host 'KMJ_UNIVERSAL=PINNED_EXISTING_PROJECT_ENROLLMENT_SELECTED'
    } else {
      # New pairing still requires the explicitly selected approved Git root.
      if ([string]::IsNullOrWhiteSpace($ProjectRoot)) { throw 'DEVICE_PROJECT_ROOT_MISSING' }
      AssertPinnedProjectRoot (SelectProject) $PreferEnrolledProjectId
    }
  }
  if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    if ($AtLogon) { throw 'DEVICE_UNATTENDED_REQUIRES_EXACT_CONFIG' }
    if ($DisableAutoStart) {
      $selection=ChooseConnection @(FindKnownApproved) $false
      $ConfigPath=$selection.Path
    } elseif (![string]::IsNullOrWhiteSpace($ProjectRoot)) {
      $givenRoot=SelectProject
      KnownGitRoot $givenRoot
      $givenId=ProjectIdForRoot $givenRoot
      $match=@(FindKnownApproved $givenRoot $givenId)
      if ($match.Count -gt 1) { throw 'DEVICE_DUPLICATE_PROJECT_ENROLLMENTS_REVIEW' }
      if ($match.Count -eq 1) {
        $ConfigPath=$match[0]
        Write-Host 'KMJ_UNIVERSAL=EXISTING_PROJECT_AGENT_AUTO_SELECTED'
      } else {
        Write-Host 'KMJ_UNIVERSAL=NEW_PROJECT_AUTO_PAIRING'
        $ConfigPath=FirstPair
      }
    } else {
      $selection=ChooseConnection @(FindKnownApproved) $true
      if ($selection.New) { $ConfigPath=FirstPair }
      else { $ConfigPath=$selection.Path }
    }
  }
  $ConfigPath = [IO.Path]::GetFullPath($ConfigPath)
  $cfg = ReadApproved $ConfigPath
  # No concurrent existing boot manager for legacy P720 enrollment.
  if ([string]$cfg.id -like 'kmj-p720-*') {
    $task = Get-ScheduledTask -TaskName 'KMJ-CodeBridge-P720-Agent' -TaskPath '\' -ErrorAction SilentlyContinue
    if ($task -and [string]$task.State -ne 'Disabled') {
      throw 'DEVICE_EXISTING_P720_STARTUP_OWNER'
    }
  }
  $startup = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)
  Ordinary $startup $true
  $file = ShortcutFile $ConfigPath $startup
  $systemPs = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  Ordinary $systemPs $false
  $params = ShortcutArgs $PSCommandPath $ConfigPath
  $shell = New-Object -ComObject WScript.Shell
  $exists = Test-Path -LiteralPath $file
  if ($exists) {
    Ordinary $file $false
    $existing = $shell.CreateShortcut($file)
    if (!(VerifyShortcut $existing $systemPs $params $repo)) {
      Write-Host 'KMJ_UNIVERSAL_NEXT_ACTION=VERIFY_EXISTING_REGISTERED_RUNTIME'
      throw 'DEVICE_STARTUP_SHORTCUT_CONFLICT'
    }
  }
  if ($DisableAutoStart) {
    if ($exists) { Remove-Item -LiteralPath $file -ErrorAction Stop }
    Write-Output 'KMJ_UNIVERSAL=AUTOSTART_DISABLED'
    exit 0
  }
  $agentState = RunApprovedAgent $ConfigPath $cfg $node
  if ($agentState -eq 'pending') {
    Write-Output 'KMJ_UNIVERSAL=CONNECTION_PENDING'
    Write-Output 'ACCOUNT_READY=CHECK_AUTHENTICATED_CONNECTION_OVERVIEW'
    Write-Output 'PRIVATE_TOKENS_PRINTED=NO'
    exit 3
  }
  if ($agentState -cnotin @('existing','fresh')) { throw 'DEVICE_AGENT_STATE_UNVERIFIED' }
  if (!$AtLogon -and !$exists) {
    $link = $shell.CreateShortcut($file)
    $link.TargetPath = $systemPs
    $link.Arguments = $params
    $link.WorkingDirectory = $repo
    $link.Description = 'KMJ CodeBridge approved per-device startup reconnect'
    $link.WindowStyle = 7
    $link.Save()
    Ordinary $file $false
    $confirm = $shell.CreateShortcut($file)
    if (!(VerifyShortcut $confirm $systemPs $params $repo)) {
      Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue
      throw 'DEVICE_STARTUP_POSTWRITE_CHECK_FAILED'
    }
    Write-Output 'KMJ_UNIVERSAL=ONE_CLICK_CURRENT_USER_AUTOSTART_ENABLED'
  } elseif ($AtLogon) {
    Write-Output 'KMJ_UNIVERSAL=SIGN_IN_RECONNECT_INVOKED'
  } else { Write-Output 'KMJ_UNIVERSAL=AUTOSTART_ALREADY_ENABLED' }
  Write-Output 'OWNER_FILES=UNTOUCHED'
  Write-Output 'ACCOUNT_READY=CHECK_AUTHENTICATED_CONNECTION_OVERVIEW'
} catch {
  $code = [string]$_.Exception.Message
  if ($code -notmatch '^[A-Z][A-Z0-9_]{3,110}$') {
    $code = 'DEVICE_SETUP_OR_RUNTIME_VALIDATION_FAILED'
  }
  Write-Output ('KMJ_UNIVERSAL=BLOCKED:' + $code)
  Write-Output 'PRIVATE_TOKENS_PRINTED=NO'
  exit 2
}
