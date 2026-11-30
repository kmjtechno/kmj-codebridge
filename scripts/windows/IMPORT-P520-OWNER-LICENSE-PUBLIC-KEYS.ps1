# Import only the independently root-attested public Ed25519 issuer.
# Never alters agent enrollment, jobs, signer state or license mode.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$PublicSpkiSha256,
    [string]$Confirm
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
function Require([bool]$Ok,[string]$Code){if(!$Ok){throw $Code}}
function Ordinary([string]$Path,[bool]$Directory){
    $item=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    Require (($Directory -and $item -is [IO.DirectoryInfo]) -or (!$Directory -and $item -is [IO.FileInfo])) 'OWNER_KEYSET_PATH_TYPE'
    $cursor=$item
    while($null -ne $cursor){
        Require (!(($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'OWNER_KEYSET_REPARSE_DENIED'
        if($cursor -is [IO.FileInfo]){$cursor=$cursor.Directory}else{$cursor=$cursor.Parent}
    }
}
function PrivateAcl([string]$Path){
    $acl=Get-Acl -LiteralPath $Path
    Require ($acl.AreAccessRulesProtected) 'OWNER_KEYSET_ACL_INHERITED'
    Require ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $allowed) 'OWNER_KEYSET_ACL_OWNER'
    $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    Require ($rules.Count -gt 0) 'OWNER_KEYSET_ACL_EMPTY'
    foreach($rule in $rules){
        Require ($rule.IdentityReference.Value -in $allowed) 'OWNER_KEYSET_ACL_WIDE'
    }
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
$ownedStage=$false
try{
    Require ($env:COMPUTERNAME -ieq 'DESKTOP-5FVJMET') 'OWNER_KEYSET_HOST'
    Require ($Confirm -ceq 'OWNER_APPROVES_PINNED_PUBLIC_KEY_IMPORT') 'OWNER_KEYSET_CONFIRMATION_REQUIRED'
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544')
    $device='kmj-kmj-calibration-studio-desktop-5fvjmet'
    $base=Join-Path $env:LOCALAPPDATA ('KMJ-CodeBridge\private\devices\'+$device)
    $config=Join-Path $base 'agent.json'
    $sup=Join-Path $base 'studio-supervisor.json'
    $target=Join-Path $base 'owner-public-keys.json'
    Ordinary $base $true
    PrivateAcl $base
    foreach($file in @($config,$sup)){Ordinary $file $false;PrivateAcl $file}
    Require (!(Test-Path -LiteralPath $target)) 'OWNER_EXISTING_PUBLIC_KEYSET_REVIEW_REQUIRED'
    $supervisor=Get-Content -LiteralPath $sup -Raw | ConvertFrom-Json
    $runtime=[IO.Path]::GetFullPath([string]$supervisor.agent.installDir)
    Require ($supervisor.agent.configPath -ieq $config) 'OWNER_KEYSET_AGENT_SCOPE'
    Require ((Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) -ieq $runtime) 'OWNER_KEYSET_RUNTIME_SCOPE'
    Ordinary $runtime $true
    $helper=Join-Path $PSScriptRoot 'import-p520-owner-keyset.mjs'
    $cli=Join-Path $runtime 'src\cli.js'
    foreach($file in @($helper,$cli)){Ordinary $file $false}
    $agent=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'"|Where-Object {
        $_.CommandLine -and $_.CommandLine -like "*$config*" -and
        $_.CommandLine -like "*$cli*" -and $_.CommandLine -match '\sagent\s'
    })
    Require ($agent.Count -eq 1) 'OWNER_KEYSET_AGENT_IDENTITY'
    $owner=Invoke-CimMethod -InputObject $agent[0] -MethodName GetOwnerSid
    Require ($owner.ReturnValue -eq 0 -and $owner.Sid -ceq $sid.Value) 'OWNER_KEYSET_AGENT_IDENTITY'
    $node=[string]$agent[0].ExecutablePath
    Ordinary $node $false
    $stage=Join-Path $base ('owner-keyset-'+[guid]::NewGuid().ToString('N')+'.tmp')
    CreatePrivate $stage
    $ownedStage=$true
    $message=@(& $node $helper $PublicSpkiSha256 $stage 2>$null)
    Require ($LASTEXITCODE -eq 0 -and $message.Count -eq 1 -and
      $message[0] -match '^OWNER_PUBLIC_KEYS_SHA256=([a-f0-9]{64})$') 'OWNER_KEYSET_IMPORT_OR_PIN_FAILED'
    Ordinary $stage $false
    PrivateAcl $stage
    Require ((Get-FileHash -LiteralPath $stage -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $Matches[1]) 'OWNER_KEYSET_HASH_CHANGED'
    Require (!(Test-Path -LiteralPath $target)) 'OWNER_KEYSET_TARGET_CHANGED'
    [IO.File]::Move($stage,$target)
    $ownedStage=$false
    Ordinary $target $false
    PrivateAcl $target
    Write-Output ('OWNER_PUBLIC_KEYS_SHA256='+((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()))
    Write-Output 'OWNER_PUBLIC_KEYSET_IMPORT=PASS'
    Write-Output 'AGENT_RESTARTED=NO'
    Write-Output 'SECRET_OUTPUT=NONE'
}catch{
    Write-Output 'OWNER_PUBLIC_KEYSET_IMPORT=BLOCKED'
    Write-Output 'SECRET_OUTPUT=NONE'
    exit 2
}finally{
    if($ownedStage -and $stage -and (Test-Path -LiteralPath $stage -PathType Leaf)){
        Remove-Item -LiteralPath $stage -Force -ErrorAction SilentlyContinue
    }
}
