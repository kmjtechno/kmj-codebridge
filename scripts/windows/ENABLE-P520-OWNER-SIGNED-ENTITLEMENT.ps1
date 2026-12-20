# Owner-local native NTFS activation. Run only from an independently verified
# signed CodeBridge runtime. No hardware, service restart or project edit.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$PublicKeysSha256,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$ReviewedRuntimeRevision,
    [ValidateSet('D:\KMJ Calibration Studio','F:\KMJ Calibration Studio')][string]$ExpectedProjectRoot='D:\KMJ Calibration Studio',
    [switch]$Apply,
    [string]$Confirm
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
function Require([bool]$Ok,[string]$Code){if(!$Ok){throw $Code}}
function Ordinary([string]$Path,[bool]$Directory){
    $item=Get-Item -LiteralPath $Path -Force
    Require (($Directory -and $item -is [IO.DirectoryInfo]) -or (!$Directory -and $item -is [IO.FileInfo])) 'OWNER_PATH_TYPE'
    $cursor=$item
    while($null -ne $cursor){
        Require (!(($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'OWNER_REPARSE_DENIED'
        if($cursor -is [IO.FileInfo]){$cursor=$cursor.Directory}else{$cursor=$cursor.Parent}
    }
}
function PrivateAcl([string]$Path){
    $acl=Get-Acl -LiteralPath $Path
    Require ($acl.AreAccessRulesProtected) 'OWNER_ACL_INHERITED'
    Require ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $allowed) 'OWNER_ACL_OWNER'
    $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    Require ($rules.Count -gt 0) 'OWNER_ACL_EMPTY'
    foreach($rule in $rules){Require ($rule.IdentityReference.Value -in $allowed) 'OWNER_ACL_WIDE'}
}
function NewPrivateFile([string]$Path){
    $acl=New-Object Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true,$false)
    $acl.SetOwner($sid)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))
    $stream=[IO.FileStream]::new($Path,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::None,$acl)
    try{$stream.Flush($true)}finally{$stream.Dispose()}
    PrivateAcl $Path
}
$stageConfig=$null
$stageLease=$null
$stageConfigCreated=$false
$stageLeaseCreated=$false
$leaseMoved=$false
$configCommitted=$false
try{
    Require ($env:COMPUTERNAME -ieq 'DESKTOP-5FVJMET') 'OWNER_HOST_MISMATCH'
    $device='kmj-kmj-calibration-studio-desktop-5fvjmet'
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544')
    $base=Join-Path $env:LOCALAPPDATA ('KMJ-CodeBridge\private\devices\'+$device)
    $state=Join-Path $base 'state'
    $config=Join-Path $base 'agent.json'
    $keys=Join-Path $base 'owner-public-keys.json'
    $sup=Join-Path $base 'studio-supervisor.json'
    $releasePublicKey=Join-Path $base 'trusted-stable-release-key.pem'
    foreach($dir in @($base,$state)){Ordinary $dir $true;PrivateAcl $dir}
    foreach($file in @($config,$keys,$sup,$releasePublicKey)){Ordinary $file $false;PrivateAcl $file;Require ((Get-Item -LiteralPath $file).Length -le 262144) 'OWNER_FILE_SIZE'}
    Require ((Get-FileHash -LiteralPath $keys -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $PublicKeysSha256) 'OWNER_PUBLIC_KEY_PIN_MISMATCH'
    $cfg=Get-Content -LiteralPath $config -Raw|ConvertFrom-Json
    Require ($cfg.id -ceq $device -and $cfg.license.mode -ceq 'free' -and $cfg.stateDir -ieq $state) 'OWNER_CONFIG_SCOPE'
    Require (@($cfg.projects).Count -eq 1 -and $cfg.projects[0].id -ceq 'kmj-calibration-studio' -and $cfg.projects[0].root -ieq $ExpectedProjectRoot) 'OWNER_PROJECT_SCOPE'
    Ordinary $ExpectedProjectRoot $true
    $supervisor=Get-Content -LiteralPath $sup -Raw|ConvertFrom-Json
    $runtime=[IO.Path]::GetFullPath([string]$supervisor.agent.installDir)
    Require ($supervisor.agent.configPath -ieq $config) 'OWNER_SUPERVISOR_SCOPE'
    Require ((Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) -ieq $runtime) 'OWNER_RUNTIME_SCOPE'
    Ordinary $runtime $true
    $marker=Join-Path $runtime '.codebridge-release.json'
    $helper=Join-Path $PSScriptRoot 'prepare-p520-owner-activation.mjs'
    $cli=Join-Path $runtime 'src\cli.js'
    foreach($file in @($marker,$helper,$cli)){Ordinary $file $false}
    $release=Get-Content -LiteralPath $marker -Raw|ConvertFrom-Json
    Require ($release.schema -eq 1 -and $release.revision -ceq $ReviewedRuntimeRevision) 'OWNER_RUNTIME_REVISION'
    $processes=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'"|Where-Object {
        $_.CommandLine -and $_.CommandLine -like "*$config*" -and $_.CommandLine -like "*$cli*" -and $_.CommandLine -match '\sagent\s'
    })
    Require ($processes.Count -eq 1) 'OWNER_AGENT_IDENTITY'
    $owner=Invoke-CimMethod -InputObject $processes[0] -MethodName GetOwnerSid
    Require ($owner.ReturnValue -eq 0 -and $owner.Sid -ceq $sid.Value) 'OWNER_AGENT_IDENTITY'
    $node=[string]$processes[0].ExecutablePath
    Ordinary $node $false
    $lease=Join-Path $state 'owner-admin-entitlement.jws'
    $backup=Join-Path $base 'agent.json.before-owner-admin.bak'
    foreach($file in @($lease,$backup,(Join-Path $state 'license-state.json'),(Join-Path $state 'license-state.json.tmp'))){
        Require (!(Test-Path -LiteralPath $file)) 'OWNER_EXISTING_ACTIVATION_REVIEW'
    }
    $originalHash=(Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash
    Write-Output 'OWNER_NATIVE_ACL=PASS'
    Write-Output 'OWNER_RUNTIME_MARKER=PASS'
    Write-Output 'OWNER_RUNTIME_SIGNED_SOURCE=REQUIRED_FOR_APPLY'
    if(!$Apply){Write-Output 'OWNER_SIGNED_ACTIVATION=PRECHECK_ONLY';exit 0}
    Require ($Confirm -ceq 'OWNER_APPROVES_IDLE_SIGNED_ACTIVATION') 'OWNER_CONFIRMATION_REQUIRED'
    $nonce=[guid]::NewGuid().ToString('N')
    $stageConfig=Join-Path $base ('owner-stage-'+$nonce+'.json')
    $stageLease=Join-Path $state ('owner-stage-'+$nonce+'.jws')
    NewPrivateFile $stageConfig
    $stageConfigCreated=$true
    NewPrivateFile $stageLease
    $stageLeaseCreated=$true
    & $node $helper $config $keys $PublicKeysSha256 $stageConfig $stageLease $runtime $ReviewedRuntimeRevision $releasePublicKey $ExpectedProjectRoot 2>$null
    Require ($LASTEXITCODE -eq 0) 'OWNER_RENEWAL_OR_SIGNATURE_FAILED'
    Write-Output 'OWNER_RUNTIME_SIGNED_SOURCE=PASS'
    foreach($file in @($stageConfig,$stageLease)){Ordinary $file $false;PrivateAcl $file}
    Require ((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -ceq $originalHash) 'OWNER_CONFIG_CHANGED'
    [IO.File]::Move($stageLease,$lease)
    $leaseMoved=$true
    PrivateAcl $lease
    [IO.File]::Replace($stageConfig,$config,$backup)
    $configCommitted=$true
    PrivateAcl $config
    PrivateAcl $backup
    Require ((Get-FileHash -LiteralPath $backup -Algorithm SHA256).Hash -ceq $originalHash) 'OWNER_BACKUP_MISMATCH'
    Write-Output 'OWNER_SIGNED_ACTIVATION=CONFIG_APPLIED_RESTART_REQUIRED'
    Write-Output 'AGENT_RESTARTED=NO'
    Write-Output 'SECRET_OUTPUT=NONE'
}catch{
    $code=[string]$_.Exception.Message
    if($code -notmatch '^OWNER_[A-Z0-9_]{3,100}$'){$code='OWNER_NATIVE_ACTIVATION_FAILED'}
    Write-Output ('OWNER_SIGNED_ACTIVATION=BLOCKED:'+$code)
    if($configCommitted){Write-Output 'OWNER_CONFIG_COMMIT=REVIEW_REQUIRED'}
    Write-Output 'SECRET_OUTPUT=NONE'
    exit 2
}finally{
    if($stageConfigCreated -and (Test-Path -LiteralPath $stageConfig -PathType Leaf)){Remove-Item -LiteralPath $stageConfig -Force -ErrorAction SilentlyContinue}
    if($stageLeaseCreated -and (Test-Path -LiteralPath $stageLease -PathType Leaf)){Remove-Item -LiteralPath $stageLease -Force -ErrorAction SilentlyContinue}
    if($leaseMoved -and !$configCommitted){
        # Preserve a moved lease on ambiguous failure. Never reset a sequence.
        Write-Output 'OWNER_LEASE_PRESERVED_FOR_REVIEW=YES'
    }
}
