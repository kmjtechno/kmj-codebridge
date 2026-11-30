# Owner-private bootstrap of PUBLIC stable release verification key only.
# Root-custody SPKI fingerprint must be obtained independently on KMJ-elite.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$RootAttestedSpkiSha256,
    [string]$Confirm
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
function Require([bool]$Ok,[string]$Code){if(!$Ok){throw $Code}}
function Ordinary([string]$Path,[bool]$Directory){
    $item=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    Require (($Directory -and $item -is [IO.DirectoryInfo]) -or (!$Directory -and $item -is [IO.FileInfo])) 'RELEASE_KEY_PATH_TYPE'
    $cursor=$item
    while($null -ne $cursor){
        Require (!(($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'RELEASE_KEY_REPARSE_DENIED'
        if($cursor -is [IO.FileInfo]){$cursor=$cursor.Directory}else{$cursor=$cursor.Parent}
    }
}
function PrivateAcl([string]$Path){
    $acl=Get-Acl -LiteralPath $Path
    Require ($acl.AreAccessRulesProtected) 'RELEASE_KEY_ACL_INHERITED'
    Require ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $allowed) 'RELEASE_KEY_OWNER'
    $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    Require ($rules.Count -gt 0) 'RELEASE_KEY_ACL_EMPTY'
    foreach($rule in $rules){Require ($rule.IdentityReference.Value -in $allowed) 'RELEASE_KEY_ACL_WIDE'}
}
function CreatePrivate([string]$Path){
    $acl=New-Object Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true,$false)
    $acl.SetOwner($sid)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))
    $stream=[IO.FileStream]::new($Path,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::None,$acl)
    try{$stream.Flush($true)}finally{$stream.Dispose()}
    PrivateAcl $Path
}
$stage=$null
$stageCreated=$false
try{
    Require ($env:COMPUTERNAME -ieq 'DESKTOP-5FVJMET') 'RELEASE_KEY_HOST'
    Require ($Confirm -ceq 'OWNER_APPROVES_ROOT_ATTESTED_PUBLIC_RELEASE_KEY') 'RELEASE_KEY_CONFIRM_REQUIRED'
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544')
    $device='kmj-kmj-calibration-studio-desktop-5fvjmet'
    $base=Join-Path $env:LOCALAPPDATA ('KMJ-CodeBridge\private\devices\'+$device)
    $config=Join-Path $base 'agent.json'
    $supervisorPath=Join-Path $base 'studio-supervisor.json'
    $target=Join-Path $base 'trusted-stable-release-key.pem'
    Ordinary $base $true
    PrivateAcl $base
    foreach($file in @($config,$supervisorPath)){Ordinary $file $false;PrivateAcl $file}
    Require (!(Test-Path -LiteralPath $target)) 'EXISTING_RELEASE_KEY_REVIEW_REQUIRED'
    $cfg=Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
    Require ($cfg.id -ceq $device) 'RELEASE_KEY_ENROLLMENT_SCOPE'
    $supervisor=Get-Content -LiteralPath $supervisorPath -Raw | ConvertFrom-Json
    Require ($supervisor.agent.configPath -ieq $config) 'RELEASE_KEY_AGENT_SCOPE'
    $runtime=[IO.Path]::GetFullPath([string]$supervisor.agent.installDir)
    Require ((Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) -ieq $runtime) 'RELEASE_KEY_RUNTIME_SCOPE'
    Ordinary $runtime $true
    $helper=Join-Path $PSScriptRoot 'stage-p520-owner-release-public-key.mjs'
    $cli=Join-Path $runtime 'src\cli.js'
    foreach($file in @($helper,$cli)){Ordinary $file $false}
    $agent=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'"|Where-Object {
        $_.CommandLine -and $_.CommandLine -like "*$config*" -and
        $_.CommandLine -like "*$cli*" -and $_.CommandLine -match '\sagent\s'
    })
    Require ($agent.Count -eq 1) 'RELEASE_KEY_AGENT_IDENTITY'
    $owner=Invoke-CimMethod -InputObject $agent[0] -MethodName GetOwnerSid
    Require ($owner.ReturnValue -eq 0 -and $owner.Sid -ceq $sid.Value) 'RELEASE_KEY_AGENT_IDENTITY'
    $node=[string]$agent[0].ExecutablePath
    Ordinary $node $false
    $stage=Join-Path $base ('release-pub-stage-'+[guid]::NewGuid().ToString('N')+'.tmp')
    CreatePrivate $stage
    $stageCreated=$true
    $lines=@(& $node $helper $RootAttestedSpkiSha256 $stage 2>$null)
    Require ($LASTEXITCODE -eq 0 -and $lines.Count -eq 1 -and
        $lines[0] -match '^OWNER_RELEASE_PUBLIC_PEM_SHA256=([a-f0-9]{64})$') 'RELEASE_KEY_ROOT_PROOF_INVALID'
    $expected=$Matches[1]
    Ordinary $stage $false
    PrivateAcl $stage
    Require ((Get-FileHash -LiteralPath $stage -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $expected) 'RELEASE_KEY_FILE_MISMATCH'
    Require (!(Test-Path -LiteralPath $target)) 'EXISTING_RELEASE_KEY_REVIEW_REQUIRED'
    [IO.File]::Move($stage,$target)
    $stageCreated=$false
    Ordinary $target $false
    PrivateAcl $target
    Write-Output 'OWNER_RELEASE_PUBLIC_TRUST=ROOT_ATTESTED_FINGERPRINT_MATCH'
    Write-Output ('OWNER_RELEASE_PUBLIC_PEM_SHA256='+((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()))
    Write-Output 'P520_RELEASE_PUBLIC_KEY=IMPORTED'
    Write-Output 'SIGNED_RELEASE_VERIFIED=NOT_BY_THIS_TOOL'
    Write-Output 'AGENT_RESTARTED=NO'
    Write-Output 'SECRET_OUTPUT=NONE'
}catch{
    Write-Output 'P520_RELEASE_PUBLIC_KEY=BLOCKED'
    Write-Output 'SECRET_OUTPUT=NONE'
    exit 2
}finally{
    if($stageCreated -and $stage -and (Test-Path -LiteralPath $stage -PathType Leaf)){
        Remove-Item -LiteralPath $stage -Force -ErrorAction SilentlyContinue
    }
}
