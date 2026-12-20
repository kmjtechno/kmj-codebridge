# Owner-only P520 Calibration Studio development profile admission.
# No private config is printed, no service is installed, no project file is overwritten.
[CmdletBinding()]
param([switch]$Apply,[switch]$EnableHardware,[switch]$EnablePython,[switch]$EnableSupervisor,[switch]$EnablePackaging,[switch]$EnableDesktopUI,[switch]$EnableDesktopCapture,[switch]$EnablePowerShell7,[switch]$EnableFullDevelopment,[string]$ReviewedRuntimeRepo,[string]$ReviewedRuntimeRevision,[switch]$SelfTest,[switch]$SchemaSelfTest)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
# One owner's single opt-in for separately reviewed, bounded development
# profiles. Hardware actions stay excluded, and this does not grant native
# agent restarts, arbitrary desktop input, signed updates or extra job slots.
if($EnableFullDevelopment){
    $EnablePython=$true
    $EnableSupervisor=$true
    $EnablePackaging=$true
    $EnableDesktopUI=$true
    $EnableDesktopCapture=$true
    $EnablePowerShell7=$true
}
$device='kmj-kmj-calibration-studio-desktop-5fvjmet'
$project='kmj-calibration-studio'
$studioOrigins=@('https://github.com/kmjtechno/KMJ-Calibration-Studio','https://github.com/kmjtechno/KMJ-Calibration-Studio.git','git@github.com:kmjtechno/KMJ-Calibration-Studio.git')
$runtimeOrigins=@('https://github.com/kmjtechno/kmj-codebridge','https://github.com/kmjtechno/kmj-codebridge.git','git@github.com:kmjtechno/kmj-codebridge.git')

function Require([bool]$Ok,[string]$Code) { if(!$Ok){throw $Code} }
function Ordinary([string]$Path,[bool]$Directory) {
    Require ([IO.Path]::IsPathRooted($Path)) 'STUDIO_PATH_NOT_ABSOLUTE'
    $item=Get-Item -LiteralPath $Path -Force
    Require ((($Directory -and $item -is [IO.DirectoryInfo]) -or (!$Directory -and $item -is [IO.FileInfo]))) 'STUDIO_PATH_TYPE'
    $cursor=$item
    while($null -ne $cursor) {
        Require (!(($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'STUDIO_REPARSE_DENIED'
        if($cursor -is [IO.DirectoryInfo]){$cursor=$cursor.Parent}
        elseif($cursor -is [IO.FileInfo]){$cursor=$cursor.Directory}
        else{throw 'STUDIO_PATH_TYPE'}
    }
}
function PrivateAcl([string]$Path) {
    $acl=Get-Acl -LiteralPath $Path
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    Require ($acl.AreAccessRulesProtected) 'STUDIO_PRIVATE_ACL_INHERITED'
    $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    Require ($owner -in @($sid,'S-1-5-18','S-1-5-32-544')) 'STUDIO_PRIVATE_OWNER_INVALID'
    foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        Require ($rule.IdentityReference.Value -in @($sid,'S-1-5-18','S-1-5-32-544')) 'STUDIO_PRIVATE_ACL_WIDE'
    }
}
function GitScope([string]$Root,[string[]]$Origins) {
    Ordinary $Root $true
    $top=[string]((& git.exe -C $Root rev-parse --show-toplevel 2>$null)|Select-Object -First 1)
    Require ($LASTEXITCODE -eq 0 -and [IO.Path]::GetFullPath($top).TrimEnd('\') -ieq [IO.Path]::GetFullPath($Root).TrimEnd('\')) 'STUDIO_GIT_ROOT_MISMATCH'
    $origin=[string]((& git.exe -C $Root remote get-url origin 2>$null)|Select-Object -First 1)
    Require ($LASTEXITCODE -eq 0 -and $origin.Trim() -cin $Origins) 'STUDIO_GIT_ORIGIN_DENIED'
}
# Owner-local archive profile admission; marker alone is not provenance.
# Compare the executable source roots with a separately reviewed exact Git
# commit. This does not verify the release signature or native process health.
function GitBlobHash([string]$File) {
    Ordinary $File $false
    Require ((Get-Item -LiteralPath $File).Length -le 16777216) 'STUDIO_RUNTIME_FILE_TOO_LARGE'
    $bytes=[IO.File]::ReadAllBytes($File)
    $header=[Text.Encoding]::ASCII.GetBytes(('blob '+$bytes.Length+[char]0))
    $sha=[Security.Cryptography.SHA1]::Create()
    try{
        [void]$sha.TransformBlock($header,0,$header.Length,$header,0)
        [void]$sha.TransformFinalBlock($bytes,0,$bytes.Length)
        return [BitConverter]::ToString($sha.Hash).Replace('-','').ToLowerInvariant()
    }finally{$sha.Dispose()}
}
function VerifyReviewedRuntimeTree([string]$Runtime,[string[]]$Rows) {
    Ordinary $Runtime $true
    Require ($Rows.Count -ge 5 -and $Rows.Count -le 10000) 'STUDIO_RUNTIME_TREE_SIZE'
    $expected=[System.Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    $names=[System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach($row in $Rows){
        $m=[regex]::Match($row,'^100(?:644|755) blob ([a-f0-9]{40})\t((?:src|scripts)/[A-Za-z0-9_./-]+|package(?:-lock)?\.json)$')
        Require $m.Success 'STUDIO_RUNTIME_TREE_ENTRY'
        $relative=$m.Groups[2].Value
        Require (@($relative.Split('/') | Where-Object {$_ -in @('','.','..')}).Count -eq 0) 'STUDIO_RUNTIME_TREE_ENTRY'
        Require ($names.Add($relative)) 'STUDIO_RUNTIME_CASE_COLLISION'
        $expected.Add($relative,$m.Groups[1].Value)
    }
    foreach($required in @('src/config.js','src/cli.js','package.json','package-lock.json')){
        Require ($expected.ContainsKey($required)) 'STUDIO_RUNTIME_REQUIRED_FILE'
    }
    $seen=[System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach($rootName in @('src','scripts')){
        $rootPath=Join-Path $Runtime $rootName
        Ordinary $rootPath $true
        $pending=New-Object 'System.Collections.Generic.Stack[string]'
        $pending.Push($rootPath)
        $objects=0
        while($pending.Count -gt 0){
            $dir=$pending.Pop()
            foreach($entry in (Get-ChildItem -LiteralPath $dir -Force)){
                $objects++
                Require ($objects -le 20000 -and (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0)) 'STUDIO_RUNTIME_TREE_UNTRUSTED'
                $relative=$entry.FullName.Substring($Runtime.TrimEnd('\').Length+1).Replace('\','/')
                if($entry -is [IO.DirectoryInfo]){
                    Require (@($expected.Keys | Where-Object {$_.StartsWith($relative+'/',[StringComparison]::Ordinal)} | Select-Object -First 1).Count -eq 1) 'STUDIO_RUNTIME_EXTRA_DIRECTORY'
                    $pending.Push($entry.FullName)
                }else{
                    Require ($entry -is [IO.FileInfo] -and $expected.ContainsKey($relative) -and $seen.Add($relative)) 'STUDIO_RUNTIME_EXTRA_FILE'
                    Require ((GitBlobHash $entry.FullName) -ceq $expected[$relative]) 'STUDIO_RUNTIME_SOURCE_DRIFT'
                }
            }
        }
    }
    foreach($relative in @('package.json','package-lock.json')){
        Require ((GitBlobHash (Join-Path $Runtime $relative)) -ceq $expected[$relative]) 'STUDIO_RUNTIME_SOURCE_DRIFT'
        [void]$seen.Add($relative)
    }
    Require ($seen.Count -eq $expected.Count) 'STUDIO_RUNTIME_SOURCE_MISSING'
    return ,$expected
}
function ReviewedArchiveRuntime([string]$Runtime,[string]$Repo,[string]$Revision) {
    Require ($Revision -cmatch '^[a-f0-9]{40}$' -and ![string]::IsNullOrWhiteSpace($Repo)) 'STUDIO_REVIEWED_RUNTIME_REFERENCE_REQUIRED'
    $Repo=[IO.Path]::GetFullPath($Repo)
    Require ($Repo -ine $Runtime) 'STUDIO_REVIEWED_RUNTIME_REFERENCE_REQUIRED'
    GitScope $Repo $runtimeOrigins
    $markerPath=Join-Path $Runtime '.codebridge-release.json'
    Ordinary $markerPath $false
    Require ((Get-Item -LiteralPath $markerPath).Length -le 4096) 'STUDIO_RUNTIME_MARKER_INVALID'
    $marker=Get-Content -LiteralPath $markerPath -Raw|ConvertFrom-Json
    Require ($marker.schema -eq 1 -and $marker.revision -ceq $Revision) 'STUDIO_RUNTIME_MARKER_MISMATCH'
    $kind=[string](& git.exe --no-replace-objects -C $Repo cat-file -t $Revision 2>$null)
    Require ($LASTEXITCODE -eq 0 -and $kind -ceq 'commit') 'STUDIO_REVIEWED_RUNTIME_COMMIT_MISSING'
    $rows=@(& git.exe --no-replace-objects -C $Repo ls-tree -r --full-tree $Revision -- src scripts package.json package-lock.json 2>$null)
    Require ($LASTEXITCODE -eq 0) 'STUDIO_REVIEWED_RUNTIME_TREE_FAILED'
    return ,(VerifyReviewedRuntimeTree $Runtime $rows)
}
function RequireReviewedHelper([string]$Runtime,[string]$Relative,$ReviewedTree,[string]$ErrorCode) {
    Ordinary (Join-Path $Runtime $Relative) $false
    if($null -ne $ReviewedTree){
        Require ($ReviewedTree.ContainsKey($Relative) -and (GitBlobHash (Join-Path $Runtime $Relative)) -ceq $ReviewedTree[$Relative]) $ErrorCode
    }else{
        $null=& git.exe -C $Runtime ls-files --error-unmatch -- $Relative 2>$null
        Require ($LASTEXITCODE -eq 0) $ErrorCode
    }
}

# PowerShell 5.1's native -e quoting loses embedded JavaScript quotes.
# Send fixed source via stdin, use an ordinary file argument, and never surface
# child stderr (which may contain private paths or schema values).
function InvokeNodeInput([string]$Node,[string]$Runtime,[string]$InputFile,[string]$Source) {
    Ordinary $Node $false
    Ordinary $Runtime $true
    Ordinary $InputFile $false
    Require (!$InputFile.Contains('"')) 'STUDIO_SCHEMA_PATH_UNSAFE'
    $start=New-Object Diagnostics.ProcessStartInfo
    $start.FileName=$Node
    $start.WorkingDirectory=$Runtime
    $start.Arguments='--input-type=module - "'+$InputFile+'"'
    $start.UseShellExecute=$false
    $start.CreateNoWindow=$true
    $start.RedirectStandardInput=$true
    $start.RedirectStandardOutput=$true
    $start.RedirectStandardError=$true
    # Do not inherit Node injection/debug settings from the owner environment.
    foreach($name in @('NODE_OPTIONS','NODE_PATH','NODE_DEBUG','NODE_DEBUG_NATIVE')){
        $start.EnvironmentVariables.Remove($name)
    }
    $child=New-Object Diagnostics.Process
    $child.StartInfo=$start
    try {
        Require ($child.Start()) 'STUDIO_SCHEMA_PROCESS_START_FAILED'
        $outputTask=$child.StandardOutput.ReadToEndAsync()
        $errorTask=$child.StandardError.ReadToEndAsync()
        $child.StandardInput.Write($Source)
        $child.StandardInput.Close()
        if(!$child.WaitForExit(15000)){
            $child.Kill()
            $null=$child.WaitForExit(3000)
            throw 'STUDIO_SCHEMA_PROCESS_TIMEOUT'
        }
        Require ($outputTask.Wait(2000) -and $errorTask.Wait(2000)) 'STUDIO_SCHEMA_PIPE_TIMEOUT'
        # Only known fixed status codes are ever printed by the caller.
        $out=$outputTask.Result
        Require ($out.Length -le 64) 'STUDIO_SCHEMA_OUTPUT_INVALID'
        return [pscustomobject]@{ExitCode=$child.ExitCode;Marker=$out}
    }finally{$child.Dispose()}
}
function ValidateStagedConfig([string]$Node,[string]$Runtime,[string]$InputFile) {
    $source='import fs from "node:fs"; let schema; try { ({agentSchema:schema}=await import("./src/config.js")); } catch {process.stdout.write("SCHEMA_IMPORT_FAILED");process.exit(3);} try {schema.parse(JSON.parse(fs.readFileSync(process.argv[2],"utf8")));process.stdout.write("SCHEMA_PASS");} catch {process.stdout.write("SCHEMA_REJECTED");process.exit(2);}'
    $result=InvokeNodeInput $Node $Runtime $InputFile $source
    if($result.ExitCode -eq 3 -and $result.Marker -ceq 'SCHEMA_IMPORT_FAILED'){throw 'STUDIO_RUNTIME_SCHEMA_IMPORT_FAILED'}
    if($result.ExitCode -eq 2 -and $result.Marker -ceq 'SCHEMA_REJECTED'){throw 'STUDIO_CONFIG_SCHEMA_REJECTED'}
    Require ($result.ExitCode -eq 0 -and $result.Marker -ceq 'SCHEMA_PASS') 'STUDIO_SCHEMA_PROCESS_FAILED'
}
# Owner-scoped native supervisor: no elevated service, restart task or other
# project authority. The existing interactive launcher remains the agent owner.
$studioPipeName='kmj-codebridge-supervisor-p520-studio'
function StudioSupervisorConfig([string]$Runtime,[string]$Root,[string]$Config,[string]$Token) {
    return [ordered]@{
        pipeName=$studioPipeName
        tokenFile=$Token
        agent=@{installDir=$Runtime;configPath=$Config}
        projects=@()
        rustProjects=@()
        readOnlyProjects=@(@{id=$project;repoRoot=$Root})
    }
}
function WritePrivateNew([string]$File,[string]$Content) {
    $bytes=[Text.UTF8Encoding]::new($false).GetBytes($Content)
    $stream=[IO.File]::Open($File,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & "$env:SystemRoot\System32\icacls.exe" $File '/inheritance:r' '/grant:r' ('*'+$sid+':F') 1>$null 2>$null
    Require ($LASTEXITCODE -eq 0) 'STUDIO_PRIVATE_FILE_ACL_FAILED'
    PrivateAcl $File
}
function ValidateSupervisorFile([string]$Node,[string]$Runtime,[string]$File) {
    $source='import fs from "node:fs";import {createWindowsSupervisorConfigSchema} from "./src/windows-supervisor.js";try{createWindowsSupervisorConfigSchema().parse(JSON.parse(fs.readFileSync(process.argv[2],"utf8")));process.stdout.write("SUPERVISOR_SCHEMA_PASS")}catch{process.exit(2)}'
    $result=InvokeNodeInput $Node $Runtime $File $source
    Require ($result.ExitCode -eq 0 -and $result.Marker -ceq 'SUPERVISOR_SCHEMA_PASS') 'STUDIO_SUPERVISOR_SCHEMA_REJECTED'
}
function ProbeStudioSupervisor([string]$Node,[string]$Runtime,[string]$File) {
    $source='import fs from "node:fs";import {windowsSupervisorRequest} from "./src/supervisor-client.js";const c=JSON.parse(fs.readFileSync(process.argv[2],"utf8"));try{const o=await windowsSupervisorRequest({pipePath:"\\\\.\\pipe\\"+c.pipeName,tokenFile:c.tokenFile},{op:"status",service:"agent"},{timeoutMs:1500});if(o.supervisor==="windows-native"&&o.service==="agent"&&o.restart.supported===false){process.stdout.write("SUPERVISOR_HMAC_PASS")}else{process.exit(3)}}catch{process.exit(2)}'
    $result=InvokeNodeInput $Node $Runtime $File $source
    return ($result.ExitCode -eq 0 -and $result.Marker -ceq 'SUPERVISOR_HMAC_PASS')
}
function InstallStudioSupervisor([string]$Node,[string]$Cli,[string]$Runtime,[string]$Root,[string]$Config,[string]$SupFile,[string]$Token,[string]$Shortcut) {
    foreach($file in @($SupFile,$Token,$Shortcut)){Require (!(Test-Path -LiteralPath $file)) 'STUDIO_SUPERVISOR_EXISTING_REVIEW'}
    $createdToken=$false
    $createdConfig=$false
    $createdShortcut=$false
    $child=$null
    $success=$false
    try{
        # Parent directory was already validated private; token is random and
        # written once with a protected owner-only ACL. Never reuse a secret.
        $random=New-Object byte[] 32
        $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
        try{$rng.GetBytes($random)}finally{$rng.Dispose()}
        $secret=[BitConverter]::ToString($random).Replace('-','').ToLowerInvariant()
        # Mark ownership only after a successful exclusive create.
        WritePrivateNew $Token $secret
        $createdToken=$true
        $secret=$null
        $supervisor=StudioSupervisorConfig $Runtime $Root $Config $Token
        WritePrivateNew $SupFile ($supervisor|ConvertTo-Json -Depth 8)
        $createdConfig=$true
        ValidateSupervisorFile $Node $Runtime $SupFile
        $argv='"'+$Cli+'" windows-supervisor "'+$SupFile+'"'
        $child=Start-Process -FilePath $Node -ArgumentList $argv -WorkingDirectory $Runtime -WindowStyle Hidden -PassThru
        $verified=$false
        for($i=0;$i -lt 5;$i++){
            Start-Sleep -Milliseconds 500
            $child.Refresh()
            Require (!$child.HasExited) 'STUDIO_SUPERVISOR_EXITED'
            if(ProbeStudioSupervisor $Node $Runtime $SupFile){$verified=$true;break}
        }
        Require $verified 'STUDIO_SUPERVISOR_HMAC_FAILED'
        $child.Refresh()
        Require (!$child.HasExited) 'STUDIO_SUPERVISOR_EXITED'
        Require (!(Test-Path -LiteralPath $Shortcut)) 'STUDIO_SUPERVISOR_SHORTCUT_COLLISION'
        $shell=New-Object -ComObject WScript.Shell
        $link=$shell.CreateShortcut($Shortcut)
        $link.TargetPath=$Node
        $link.Arguments=$argv
        $link.WorkingDirectory=$Runtime
        $link.WindowStyle=7
        $link.Description='KMJ Studio project-only native supervisor'
        $link.Save()
        $createdShortcut=$true
        Ordinary $Shortcut $false
        $confirm=$shell.CreateShortcut($Shortcut)
        Require ($confirm.TargetPath -ieq $Node -and $confirm.Arguments -ceq $argv -and $confirm.WorkingDirectory -ieq $Runtime) 'STUDIO_SUPERVISOR_SHORTCUT_VERIFY_FAILED'
        $success=$true
        Write-Output 'STUDIO_SUPERVISOR_HMAC=PASS'
        Write-Output 'STUDIO_SUPERVISOR_STARTUP=OWNER_SHORTCUT'
    }finally{
        if(!$success){
            if($null -ne $child){
                $child.Refresh()
                if(!$child.HasExited){$child.Kill();$null=$child.WaitForExit(3000)}
            }
            # Only exact files created by this attempt; never touch prior files.
            if($createdShortcut){Remove-Item -LiteralPath $Shortcut -ErrorAction SilentlyContinue}
            if($createdConfig){Remove-Item -LiteralPath $SupFile -ErrorAction SilentlyContinue}
            if($createdToken){Remove-Item -LiteralPath $Token -ErrorAction SilentlyContinue}
        }
        if($null -ne $child){$child.Dispose()}
    }
}
function ExtraStudioProfiles([string]$Root,[string]$Python,[string]$Git) {
    $extra=[ordered]@{}
    $extra.studio_git_read=Profile 'inspect' 'Inspect the current project Git HEAD and status without changing the index or source.' $Git ([ordered]@{
        head=(Variant @('--no-optional-locks','-C',$Root,'rev-parse','HEAD') 10000)
        status=(Variant @('--no-optional-locks','-C',$Root,'status','--short','--untracked-files=normal') 15000)
    })
    if($Python){
        $extra.studio_python=Profile 'build' 'Run selected offline Python calibration regressions; no dependency installation or hardware access requested.' $Python ([ordered]@{
            version=(Variant @('--version') 10000)
            regression=(Variant @('-B','-m','pytest','-p','no:cacheprovider','-q','tests/test_fisheye_calibration.py','tests/test_calibration_map_integrity.py','tests/test_relative_surface.py','tests/test_projector_coverage.py') 300000)
        })
    }
    return $extra
}
# Reserved calibration_studio_qt_qa ID already enforces a detached exact HEAD
# on older agents; the bundled first-party script executes all three phases
# in one job because subsequent jobs refuse a dirty generated worktree.
function ExactStudioProfiles([string]$Node,[string]$Runtime,[string]$State,[string]$Cmake,[string]$Ctest,[string]$Qt,[bool]$Hardware) {
    $extra=[ordered]@{}
    $helper=Join-Path $Runtime 'scripts\studio-exact-head-qa.mjs'
    $extra.calibration_studio_qt_qa=Profile 'build' 'Build and run required offline Qt CTests in an exact-head private lane only; no hardware or release.' $Node ([ordered]@{
        full=(Variant @($helper,$State,$Cmake,$Ctest,$Qt) 300000)
    })
    if($Hardware){
        $extra.studio_hardware_evidence=Profile 'inspect' 'Hash existing local camera QA evidence; no new camera or projector activation.' $Cmake ([ordered]@{
            camera=(Variant @('-E','sha256sum','.kmj-codebridge-studio-qa/artifacts/camera-probe.txt','.kmj-codebridge-studio-qa/artifacts/camera-readonly-result.json','.kmj-codebridge-studio-qa/artifacts/standalone-camera-live.png') 15000)
        })
    }
    return $extra
}
# This fixed probe admits no script body, command expression or caller arguments.
function StudioPowerShell7Profile([string]$PowerShell) {
    return (Profile 'inspect' 'Inspect the owner-admitted PowerShell 7 executable version only.' $PowerShell ([ordered]@{version=(Variant @('--version') 10000)}))
}
function StudioPackageProfile([string]$Node,[string]$Runtime,[string]$State,[string]$Git,[string]$PowerShell,[string]$Qt) {
    return (Profile 'build' 'Run exact-head locked acceptance and build an isolated Windows ZIP candidate; never install, sign or publish.' $Node ([ordered]@{
        candidate=(Variant @((Join-Path $Runtime 'scripts\studio-locked-package.mjs'),$State,$Git,$PowerShell,$Qt) 300000)
    }))
}
function StudioDesktopProfile([string]$Runtime,[string]$Root,[string]$PowerShell) {
    $helper=Join-Path $Runtime 'scripts\windows\PROJECT-DESKTOP-UI.ps1'
    $build=Join-Path $Root '.kmj-codebridge-studio-build'
    return (Profile 'inspect' 'Inspect the approved Studio window with bounded focus recovery in the interactive Default desktop.' $PowerShell ([ordered]@{
        debug=(Variant @('-NoProfile','-NonInteractive','-STA','-File',$helper,'-Mode','Inspect','-TargetExe',(Join-Path $build 'Debug\KJApp.exe'),'-RecoverForeground') 15000)
        release=(Variant @('-NoProfile','-NonInteractive','-STA','-File',$helper,'-Mode','Inspect','-TargetExe',(Join-Path $build 'Release\KJApp.exe'),'-RecoverForeground') 15000)
    }))
}
function StudioDesktopCaptureProfile([string]$Runtime,[string]$Root,[string]$PowerShell,[string]$PrivateState) {
    $helper=Join-Path $Runtime 'scripts\windows\PROJECT-DESKTOP-UI.ps1'
    $build=Join-Path $Root '.kmj-codebridge-studio-build'
    return (Profile 'inspect' 'Capture the uniquely approved Studio window with bounded focus recovery; never transfer image bytes.' $PowerShell ([ordered]@{
        debug=(Variant @('-NoProfile','-NonInteractive','-STA','-File',$helper,'-Mode','Capture','-TargetExe',(Join-Path $build 'Debug\KJApp.exe'),'-EvidenceDir',$PrivateState,'-RecoverForeground') 20000)
        release=(Variant @('-NoProfile','-NonInteractive','-STA','-File',$helper,'-Mode','Capture','-TargetExe',(Join-Path $build 'Release\KJApp.exe'),'-EvidenceDir',$PrivateState,'-RecoverForeground') 20000)
    }))
}
function Variant([string[]]$ArgumentList,[int]$TimeoutMs) {
    return [ordered]@{args=@($ArgumentList);timeoutMs=$TimeoutMs}
}
function Profile([string]$Category,[string]$Description,[string]$Exe,$Variants) {
    return [ordered]@{category=$Category;description=$Description;command=$Exe;variants=$Variants}
}
function Profiles([string]$Root,[string]$Cmake,[string]$Ctest,[string]$Qt,[string]$Evidence,[bool]$Hardware) {
    $build=Join-Path $Root '.kmj-codebridge-studio-build'
    $qtbin=Join-Path $Qt 'bin'
    $envPath='PATH='+$qtbin+';'+$env:SystemRoot+'\System32;'+$env:SystemRoot
    $result=[ordered]@{}
    $result.studio_toolchain=Profile 'inspect' 'Inspect the selected CMake toolchain.' $Cmake ([ordered]@{version=(Variant @('--version') 10000)})
    $result.studio_configure=Profile 'build' 'Configure the current Studio checkout into a separate Qt build directory.' $Cmake ([ordered]@{qt=(Variant @('-S',$Root,'-B',$build,'-G','Visual Studio 18 2026','-A','x64',('-DCMAKE_PREFIX_PATH='+$Qt),'-DBUILD_TESTING=ON') 300000)})
    $result.studio_build=Profile 'build' 'Build the current Studio checkout; do not deploy or install.' $Cmake ([ordered]@{debug=(Variant @('--build',$build,'--config','Debug','--parallel','4') 300000);release=(Variant @('--build',$build,'--config','Release','--parallel','4') 300000)})
    $result.studio_test=Profile 'build' 'Run the existing offline CTest suite with failure output.' $Cmake ([ordered]@{
        debug=(Variant @('-E','env',$envPath,'--',$Ctest,'--test-dir',$build,'-C','Debug','--output-on-failure','--no-tests=error','-R','^(desktop-smoke|independent-engine|media-control)$') 300000)
        release=(Variant @('-E','env',$envPath,'--',$Ctest,'--test-dir',$build,'-C','Release','--output-on-failure','--no-tests=error','-R','^(desktop-smoke|independent-engine|media-control)$') 300000)
    })
    $result.studio_run=Profile 'build' 'Launch a bounded Studio development instance in a dedicated QA directory.' $Cmake ([ordered]@{
        debug=(Variant @('-E','chdir',$Evidence,$Cmake,'-E','env',$envPath,'--',(Join-Path $build 'Debug\KJApp.exe')) 300000)
        release=(Variant @('-E','chdir',$Evidence,$Cmake,'-E','env',$envPath,'--',(Join-Path $build 'Release\KJApp.exe')) 300000)
    })
    if($Hardware){
        # These existing project-owned native tests may open the camera and
        # display calibration patterns. Only admit with explicit local consent.
        # Evidence goes to a disposable QA directory, not the owner's live maps.
        $smoke=Join-Path $build 'Release\KJUiSmoke.exe'
        $result.studio_hardware=Profile 'build' 'Owner-consented camera preview or two-projector calibration smoke. Run only with the rig idle.' $Cmake ([ordered]@{
            camera=(Variant @('-E','chdir',$Evidence,$Cmake,'-E','env',$envPath,'--',$smoke,'--camera-readonly') 45000)
            scan=(Variant @('-E','chdir',$Evidence,$Cmake,'-E','env',$envPath,'--',$smoke,'--hardware-scan') 240000)
        })
    }
    return $result
}
function AddProfiles($Project,$Profiles) {
    if($Project.PSObject.Properties.Name -cnotcontains 'commands'){
        $Project|Add-Member -MemberType NoteProperty -Name commands -Value ([pscustomobject]@{})
    }
    $changed=$false
    foreach($name in $Profiles.Keys){
        $old=$Project.commands.PSObject.Properties[$name]
        if($null -ne $old){
            Require (($old.Value|ConvertTo-Json -Depth 16 -Compress) -ceq ($Profiles[$name]|ConvertTo-Json -Depth 16 -Compress)) 'STUDIO_PROFILE_CONFLICT'
        }else{
            $Project.commands|Add-Member -MemberType NoteProperty -Name $name -Value $Profiles[$name]
            $changed=$true
        }
    }
    return $changed
}

try {
    Require (!$SchemaSelfTest -or $SelfTest) 'STUDIO_SCHEMA_SELFTEST_SCOPE'
    if($SelfTest){
        # Exercise actual filesystem ancestor traversal, not just profile data.
        $fixture=Join-Path ([IO.Path]::GetTempPath()) ('kmj-studio-path-'+[guid]::NewGuid().ToString('N'))
        try {
            $nested=Join-Path $fixture 'nested'
            [void][IO.Directory]::CreateDirectory($nested)
            $leaf=Join-Path $nested 'fixture.txt'
            [IO.File]::WriteAllText($leaf,'fixture')
            Ordinary $nested $true
            Ordinary $leaf $false
            $wrongTypeDenied=$false
            try{Ordinary $leaf $true}catch{$wrongTypeDenied=$_.Exception.Message -ceq 'STUDIO_PATH_TYPE'}
            Require $wrongTypeDenied 'STUDIO_SELFTEST_PATH_TYPE'
            Write-Output 'STUDIO_PATH_TRAVERSAL_SELFTEST=PASS'
            $archiveFixture=Join-Path $fixture 'archive-runtime'
            [void][IO.Directory]::CreateDirectory((Join-Path $archiveFixture 'src'))
            [void][IO.Directory]::CreateDirectory((Join-Path $archiveFixture 'scripts'))
            $rows=@()
            foreach($relative in @('src/config.js','src/cli.js','scripts/helper.mjs','package.json','package-lock.json')){
                $file=Join-Path $archiveFixture $relative
                [IO.File]::WriteAllText($file,'fixture-'+$relative,[Text.UTF8Encoding]::new($false))
                $hash=GitBlobHash $file
                $rows+=('100644 blob '+$hash+[char]9+$relative)
                $gitHash=[string](& git.exe hash-object --no-filters -- $file)
                Require ($LASTEXITCODE -eq 0 -and $gitHash -ceq $hash) 'STUDIO_RUNTIME_BLOB_SELFTEST_FAILED'
            }
            $tree=VerifyReviewedRuntimeTree $archiveFixture $rows
            Require ($tree.Count -eq 5) 'STUDIO_RUNTIME_TREE_SELFTEST_FAILED'
            RequireReviewedHelper $archiveFixture 'scripts/helper.mjs' $tree 'STUDIO_RUNTIME_HELPER_SELFTEST_FAILED'
            $extra=Join-Path $archiveFixture 'src\extra.js'
            [IO.File]::WriteAllText($extra,'unreviewed')
            $denied=$false
            try{$null=VerifyReviewedRuntimeTree $archiveFixture $rows}catch{$denied=$_.Exception.Message -ceq 'STUDIO_RUNTIME_EXTRA_FILE'}
            Require $denied 'STUDIO_RUNTIME_EXTRA_SELFTEST_FAILED'
            [IO.File]::Delete($extra)
            [IO.File]::WriteAllText((Join-Path $archiveFixture 'scripts/helper.mjs'),'tampered')
            $denied=$false
            try{$null=VerifyReviewedRuntimeTree $archiveFixture $rows}catch{$denied=$_.Exception.Message -ceq 'STUDIO_RUNTIME_SOURCE_DRIFT'}
            Require $denied 'STUDIO_RUNTIME_DRIFT_SELFTEST_FAILED'
            Write-Output 'STUDIO_REVIEWED_ARCHIVE_TREE_SELFTEST=PASS'
        }finally{
            if([IO.Directory]::Exists($fixture)){[IO.Directory]::Delete($fixture,$true)}
        }
        $nodeFixture=(Get-Command node.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source
        $transportFixture=Join-Path ([IO.Path]::GetTempPath()) ('kmj studio schema '+[guid]::NewGuid().ToString('N'))
        try {
            [void][IO.Directory]::CreateDirectory($transportFixture)
            $json=Join-Path $transportFixture 'fixture config.json'
            [IO.File]::WriteAllText($json,'{"fixture":"quoted value"}',[Text.UTF8Encoding]::new($false))
            $transport='import fs from "node:fs";const data=JSON.parse(fs.readFileSync(process.argv[2],"utf8"));if(data.fixture!=="quoted value")process.exit(4);process.stdout.write("TRANSPORT_PASS");'
            $result=InvokeNodeInput $nodeFixture $transportFixture $json $transport
            Require ($result.ExitCode -eq 0 -and $result.Marker -ceq 'TRANSPORT_PASS') 'STUDIO_SELFTEST_NODE_TRANSPORT'
            $negative=InvokeNodeInput $nodeFixture $transportFixture $json 'process.stderr.write("FIXTURE_PRIVATE_STDERR");process.stdout.write("REJECTED");process.exit(2);'
            Require ($negative.ExitCode -eq 2 -and $negative.Marker -ceq 'REJECTED') 'STUDIO_SELFTEST_NODE_NEGATIVE'
            Write-Output 'STUDIO_NODE_TRANSPORT_SELFTEST=PASS'
            if($SchemaSelfTest){
                $runtimeFixture=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
                $synthetic=[ordered]@{id=$device;tenant='fixture';gateway='https://kmjtechno.com';token=('x'*32);stateDir=$transportFixture;license=@{mode='free'};projects=@(@{id=$project;root=$transportFixture;writable=$true;commands=(Profiles $transportFixture 'C:\cmake.exe' 'C:\ctest.exe' 'C:\Qt' $transportFixture $true)})}
                [IO.File]::WriteAllText($json,($synthetic|ConvertTo-Json -Depth 32),[Text.UTF8Encoding]::new($false))
                ValidateStagedConfig $nodeFixture $runtimeFixture $json
                $extra=ExtraStudioProfiles $transportFixture 'C:\Python\python.exe' 'C:\Git\git.exe'
                foreach($name in $extra.Keys){$synthetic.projects[0].commands[$name]=$extra[$name]}
                $exact=ExactStudioProfiles $nodeFixture $runtimeFixture $transportFixture 'C:\cmake.exe' 'C:\ctest.exe' 'C:\Qt' $true
                Require ($exact.Count -eq 2 -and $exact.calibration_studio_qt_qa.variants.full.args[0] -ieq (Join-Path $runtimeFixture 'scripts\studio-exact-head-qa.mjs')) 'STUDIO_EXACT_PROFILE_SCOPE'
                foreach($name in $exact.Keys){$synthetic.projects[0].commands[$name]=$exact[$name]}
                $package=StudioPackageProfile $nodeFixture $runtimeFixture $transportFixture 'C:\git.exe' 'C:\powershell.exe' 'C:\Qt'
                Require ($package.variants.candidate.args[0] -ieq (Join-Path $runtimeFixture 'scripts\studio-locked-package.mjs')) 'STUDIO_PACKAGE_PROFILE_SCOPE'
                $synthetic.projects[0].commands.calibration_studio_package=$package
                $pwshProbe=StudioPowerShell7Profile 'C:\Program Files\PowerShell\7\pwsh.exe'
                Require ($pwshProbe.category -ceq 'inspect' -and $pwshProbe.variants.Count -eq 1 -and $pwshProbe.variants.version.args.Count -eq 1 -and $pwshProbe.variants.version.args[0] -ceq '--version' -and $pwshProbe.variants.version.timeoutMs -eq 10000) 'STUDIO_PWSH7_PROFILE_SCOPE'
                $synthetic.projects[0].commands.studio_pwsh7=$pwshProbe
                Write-Output 'STUDIO_PWSH7_PROFILE_SELFTEST=PASS'
                $desktop=StudioDesktopProfile $runtimeFixture $transportFixture 'C:\powershell.exe'
                Require ($desktop.category -ceq 'inspect' -and $desktop.variants.release.args -ccontains 'Inspect' -and !($desktop.variants.release.args -ccontains 'Invoke')) 'STUDIO_DESKTOP_PROFILE_SCOPE'
                $synthetic.projects[0].commands.studio_desktop_ui=$desktop
                $desktopScript=Join-Path $runtimeFixture 'scripts\windows\PROJECT-DESKTOP-UI.ps1'
                $parseTokens=$null
                $parseErrors=$null
                $null=[Management.Automation.Language.Parser]::ParseFile($desktopScript,[ref]$parseTokens,[ref]$parseErrors)
                Require ($parseErrors.Count -eq 0) 'STUDIO_DESKTOP_HELPER_PARSE_FAILED'
                $capture=StudioDesktopCaptureProfile $runtimeFixture $transportFixture 'C:\powershell.exe' $transportFixture
                Require ($capture.category -ceq 'inspect' -and $capture.variants.release.args -ccontains 'Capture' -and !($capture.variants.release.args -ccontains 'Invoke') -and $capture.variants.release.args[-2] -ieq $transportFixture -and $capture.variants.release.args[-1] -ceq '-RecoverForeground') 'STUDIO_DESKTOP_CAPTURE_PROFILE_SCOPE'
                $synthetic.projects[0].commands.studio_desktop_capture=$capture
                Write-Output 'STUDIO_DESKTOP_CAPTURE_PROFILE_SELFTEST=PASS'
                Write-Output 'STUDIO_DESKTOP_PROFILE_SELFTEST=PASS'
                Write-Output 'STUDIO_PACKAGE_PROFILE_SELFTEST=PASS'
                Write-Output 'STUDIO_EXACT_PROFILE_SELFTEST=PASS'
                $supervisorFixture=StudioSupervisorConfig $runtimeFixture $transportFixture $json (Join-Path $transportFixture 'fixture.token')
                $supervisorFile=Join-Path $transportFixture 'supervisor fixture.json'
                [IO.File]::WriteAllText($supervisorFile,($supervisorFixture|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
                ValidateSupervisorFile $nodeFixture $runtimeFixture $supervisorFile
                $synthetic.supervisorPipe='\\.\pipe\'+$studioPipeName
                $synthetic.supervisorTokenFile=$supervisorFixture.tokenFile
                [IO.File]::WriteAllText($json,($synthetic|ConvertTo-Json -Depth 32),[Text.UTF8Encoding]::new($false))
                ValidateStagedConfig $nodeFixture $runtimeFixture $json
                Require ($supervisorFixture.projects.Count -eq 0 -and $supervisorFixture.readOnlyProjects.Count -eq 1 -and !$supervisorFixture.agent.ContainsKey('restartTask')) 'STUDIO_SELFTEST_SUPERVISOR_SCOPE'
                Write-Output 'STUDIO_SUPERVISOR_SCHEMA_SELFTEST=PASS'
                $synthetic.projects[0].commands.studio_build.variants.debug.timeoutMs=300001
                [IO.File]::WriteAllText($json,($synthetic|ConvertTo-Json -Depth 32),[Text.UTF8Encoding]::new($false))
                $schemaDenied=$false
                try{ValidateStagedConfig $nodeFixture $runtimeFixture $json}catch{$schemaDenied=$_.Exception.Message -ceq 'STUDIO_CONFIG_SCHEMA_REJECTED'}
                Require $schemaDenied 'STUDIO_SELFTEST_SCHEMA_NEGATIVE'
                Write-Output 'STUDIO_REAL_SCHEMA_SELFTEST=PASS'
            }
        }finally{
            if([IO.Directory]::Exists($transportFixture)){[IO.Directory]::Delete($transportFixture,$true)}
        }
        $p=[pscustomobject]@{id=$project;root='C:\fixture';writable=$true;label='preserve'}
        $profiles=Profiles 'C:\fixture' 'C:\cmake.exe' 'C:\ctest.exe' 'C:\Qt' 'C:\fixture\qa' $false
        Require ($profiles.Count -eq 5 -and !$profiles.Contains('studio_hardware')) 'STUDIO_SELFTEST_DEFAULT_SCOPE'
        Require (AddProfiles $p $profiles) 'STUDIO_SELFTEST_FIRST'
        Require (!(AddProfiles $p $profiles)) 'STUDIO_SELFTEST_IDEMPOTENCE'
        Require ($p.label -ceq 'preserve') 'STUDIO_SELFTEST_UNRELATED'
        $hardware=Profiles 'C:\fixture' 'C:\cmake.exe' 'C:\ctest.exe' 'C:\Qt' 'C:\fixture\qa' $true
        Require ($hardware.Count -eq 6 -and $hardware.Contains('studio_hardware')) 'STUDIO_SELFTEST_HARDWARE'
        foreach($name in @('camera','scan')){
            $argv=$hardware.studio_hardware.variants[$name].args
            Require ($argv[0] -ceq '-E' -and $argv[1] -ceq 'chdir' -and $argv[3] -ceq 'C:\cmake.exe' -and $argv[4] -ceq '-E' -and $argv[5] -ceq 'env') 'STUDIO_SELFTEST_NESTED_CMAKE'
        }
        Require ($profiles.studio_run.variants.debug.args[3] -ceq 'C:\cmake.exe') 'STUDIO_SELFTEST_RUN_NESTED_CMAKE'
        Require (AddProfiles $p $hardware) 'STUDIO_SELFTEST_HARDWARE_ADMISSION'
        $p.commands.studio_build.variants.debug.timeoutMs=11
        $denied=$false
        try{$null=AddProfiles $p (Profiles 'C:\fixture' 'C:\cmake.exe' 'C:\ctest.exe' 'C:\Qt' 'C:\fixture\qa' $true)}catch{$denied=$_.Exception.Message -ceq 'STUDIO_PROFILE_CONFLICT'}
        Require $denied 'STUDIO_SELFTEST_CONFLICT'
        if($EnableFullDevelopment){
            Require ([bool]$EnablePython -and [bool]$EnableSupervisor -and [bool]$EnablePackaging -and [bool]$EnableDesktopUI -and [bool]$EnableDesktopCapture -and [bool]$EnablePowerShell7 -and !([bool]$EnableHardware)) 'STUDIO_FULL_DEVELOPMENT_SCOPE'
            Write-Output 'STUDIO_FULL_DEVELOPMENT_BUNDLE_SELFTEST=PASS'
        }
        Write-Output 'STUDIO_DEV_SELFTEST=PASS'
        exit 0
    }
    Require ($env:OS -ceq 'Windows_NT' -and $env:COMPUTERNAME -ieq 'DESKTOP-5FVJMET') 'STUDIO_WRONG_HOST'
    $base=Join-Path $env:LOCALAPPDATA ('KMJ-CodeBridge\private\devices\'+$device)
    $config=Join-Path $base 'agent.json'
    Ordinary $base $true
    Ordinary $config $false
    PrivateAcl $base
    PrivateAcl $config
    Require ((Get-Item -LiteralPath $config).Length -le 262144) 'STUDIO_CONFIG_TOO_LARGE'
    $original=[IO.File]::ReadAllBytes($config)
    $originalHash=(Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash
    $cfg=[Text.Encoding]::UTF8.GetString($original).TrimStart([char]0xFEFF)|ConvertFrom-Json
    Require ($cfg.id -ceq $device -and $cfg.gateway -cin @('https://kmjtechno.com','https://kmjtechno.com/')) 'STUDIO_DEVICE_SCOPE_MISMATCH'
    Require (@($cfg.projects).Count -eq 1 -and $cfg.projects[0].id -ceq $project -and $cfg.projects[0].writable -ceq $true) 'STUDIO_PROJECT_SCOPE_MISMATCH'
    $p=$cfg.projects[0]
    $root=[IO.Path]::GetFullPath([string]$p.root)
    Require ($root -in @('D:\KMJ Calibration Studio', 'F:\KMJ Calibration Studio')) 'STUDIO_ROOT_MISMATCH'
    GitScope $root $studioOrigins

    # The actual, already enrolled agent must identify exactly one active
    # Node/CLI process for this config. Never display process command lines.
    $agentProcesses=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
        $_.CommandLine -and $_.CommandLine.IndexOf($config,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        $_.CommandLine -match '(?i)src[\\/]cli\.js"?\s+agent(?:\s|$)'
    })
    Require ($agentProcesses.Count -eq 1) 'STUDIO_AGENT_PROCESS_NOT_UNIQUE'
    $ownerResult=Invoke-CimMethod -InputObject $agentProcesses[0] -MethodName GetOwnerSid
    Require ($ownerResult.ReturnValue -eq 0 -and $ownerResult.Sid -ceq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) 'STUDIO_AGENT_OWNER_MISMATCH'
    $node=[string]$agentProcesses[0].ExecutablePath
    Ordinary $node $false
    $cliMatch=[regex]::Match([string]$agentProcesses[0].CommandLine,'(?i)(?:"(?<cli>[^"]+[\\/]src[\\/]cli\.js)"|(?<cli>[A-Z]:[\\/][^"\s]+[\\/]src[\\/]cli\.js))\s+agent(?:\s|$)')
    Require $cliMatch.Success 'STUDIO_RUNTIME_PATH_UNVERIFIED'
    $cli=[IO.Path]::GetFullPath($cliMatch.Groups['cli'].Value)
    Ordinary $cli $false
    $runtime=Split-Path -Parent (Split-Path -Parent $cli)
    $reviewedTree=$null
    if(Test-Path -LiteralPath (Join-Path $runtime '.git')){
        Require (!$ReviewedRuntimeRepo -and !$ReviewedRuntimeRevision) 'STUDIO_RUNTIME_REFERENCE_MODE_CONFLICT'
        GitScope $runtime $runtimeOrigins
        $dirty=@(& git.exe -C $runtime status --porcelain --untracked-files=no)
        Require ($LASTEXITCODE -eq 0 -and $dirty.Count -eq 0) 'STUDIO_RUNTIME_TRACKED_DIRTY'
    }else{
        $reviewedTree=ReviewedArchiveRuntime $runtime $ReviewedRuntimeRepo $ReviewedRuntimeRevision
        Write-Output 'STUDIO_RUNTIME_REVIEWED_SOURCE=PASS'
        Write-Output 'STUDIO_RUNTIME_SIGNATURE_INDEPENDENT_PROOF_REQUIRED=YES'
    }
    Ordinary (Join-Path $runtime 'src\config.js') $false

    $cmake=(Get-Command cmake.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source
    $ctest=(Get-Command ctest.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source
    Ordinary $cmake $false
    Ordinary $ctest $false
    $qt='C:\Qt\6.12.0\msvc2022_64'
    Ordinary (Join-Path $qt 'bin\Qt6Core.dll') $false
    Ordinary (Join-Path $root 'CMakeLists.txt') $false
    $smoke=Join-Path $root 'tests\UiSmoke.cpp'
    Ordinary $smoke $false
    if($EnableHardware){
        $body=[IO.File]::ReadAllText($smoke)
        Require ($body.Contains('"--camera-readonly"') -and $body.Contains('"--hardware-scan"')) 'STUDIO_HARDWARE_ENTRYPOINT_MISSING'
        Require ([Environment]::UserInteractive) 'STUDIO_INTERACTIVE_SESSION_REQUIRED'
    }
    $build=Join-Path $root '.kmj-codebridge-studio-build'
    $evidence=Join-Path $root '.kmj-codebridge-studio-qa'
    $hadProfile=($p.PSObject.Properties.Name -ccontains 'commands') -and ($p.commands.PSObject.Properties.Name -ccontains 'studio_build')
    foreach($folder in @($build,$evidence)){
        if(Test-Path -LiteralPath $folder){
            Require $hadProfile 'STUDIO_PREEXISTING_OUTPUT_REVIEW'
            Ordinary $folder $true
        }
    }
    $wanted=Profiles $root $cmake $ctest $qt $evidence ([bool]$EnableHardware)
    $git=(Get-Command git.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source
    Ordinary $git $false
    $python=''
    if($EnablePython){
        $python=(Get-Command python.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source
        Ordinary $python $false
        foreach($test in @('test_fisheye_calibration.py','test_calibration_map_integrity.py','test_relative_surface.py','test_projector_coverage.py')){
            Ordinary (Join-Path $root ('tests\'+$test)) $false
        }
    }
    $extra=ExtraStudioProfiles $root $python $git
    foreach($name in $extra.Keys){$wanted[$name]=$extra[$name]}
    # Admit these extra profiles only when the running, tracked-clean
    # CodeBridge runtime actually contains the reviewed bundled helper.
    $qaHelper=Join-Path $runtime 'scripts\studio-exact-head-qa.mjs'
    if(Test-Path -LiteralPath $qaHelper -PathType Leaf){
        Ordinary $qaHelper $false
        RequireReviewedHelper $runtime 'scripts/studio-exact-head-qa.mjs' $reviewedTree 'STUDIO_QA_HELPER_UNTRACKED'
        $state=[IO.Path]::GetFullPath([string]$cfg.stateDir)
        Require ($state -ieq (Join-Path $base 'state')) 'STUDIO_QA_STATE_SCOPE_MISMATCH'
        Ordinary $state $true
        PrivateAcl $state
        $exact=ExactStudioProfiles $node $runtime $state $cmake $ctest $qt ([bool]$EnableHardware)
        foreach($name in $exact.Keys){$wanted[$name]=$exact[$name]}
        Write-Output 'STUDIO_EXACT_QA_PROFILE=READY'
    }else{
        Write-Output 'STUDIO_EXACT_QA_PROFILE=NEW_RUNTIME_REQUIRED'
    }
    if($EnablePackaging){
        $packageHelper=Join-Path $runtime 'scripts\studio-locked-package.mjs'
        Ordinary $packageHelper $false
        Ordinary $qaHelper $false
        RequireReviewedHelper $runtime 'scripts/studio-locked-package.mjs' $reviewedTree 'STUDIO_PACKAGE_HELPER_UNTRACKED'
        RequireReviewedHelper $runtime 'scripts/studio-exact-head-qa.mjs' $reviewedTree 'STUDIO_PACKAGE_HELPER_UNTRACKED'
        $packageState=[IO.Path]::GetFullPath([string]$cfg.stateDir)
        Require ($packageState -ieq (Join-Path $base 'state')) 'STUDIO_PACKAGE_STATE_SCOPE_MISMATCH'
        Ordinary $packageState $true
        PrivateAcl $packageState
        $ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        Ordinary $ps $false
        $wanted.calibration_studio_package=StudioPackageProfile $node $runtime $packageState $git $ps $qt
        Write-Output 'STUDIO_PACKAGE_PROFILE=READY'
    }
    if($EnableDesktopUI){
        $desktopHelper=Join-Path $runtime 'scripts\windows\PROJECT-DESKTOP-UI.ps1'
        Ordinary $desktopHelper $false
        RequireReviewedHelper $runtime 'scripts/windows/PROJECT-DESKTOP-UI.ps1' $reviewedTree 'STUDIO_DESKTOP_HELPER_UNTRACKED'
        $desktopPs=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        Ordinary $desktopPs $false
        $wanted.studio_desktop_ui=StudioDesktopProfile $runtime $root $desktopPs
        Write-Output 'STUDIO_DESKTOP_PROFILE=INSPECT_READY'
    }
    if($EnableDesktopCapture){
        $desktopHelper=Join-Path $runtime 'scripts\windows\PROJECT-DESKTOP-UI.ps1'
        Ordinary $desktopHelper $false
        RequireReviewedHelper $runtime 'scripts/windows/PROJECT-DESKTOP-UI.ps1' $reviewedTree 'STUDIO_DESKTOP_HELPER_UNTRACKED'
        $desktopState=[IO.Path]::GetFullPath([string]$cfg.stateDir)
        Require ($desktopState -ieq (Join-Path $base 'state')) 'STUDIO_DESKTOP_STATE_SCOPE_MISMATCH'
        Ordinary $desktopState $true
        PrivateAcl $desktopState
        $desktopPs=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        Ordinary $desktopPs $false
        $wanted.studio_desktop_capture=StudioDesktopCaptureProfile $runtime $root $desktopPs $desktopState
        Write-Output 'STUDIO_DESKTOP_CAPTURE_PROFILE=LOCAL_ONLY_READY'
    }
    if($EnablePowerShell7){
        # Do not discover a PATH shim or install another executable. Owner-only
        # profile admission uses the native Program Files installation.
        $programFiles=[Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)
        Require (![string]::IsNullOrWhiteSpace($programFiles) -and [Environment]::Is64BitProcess) 'STUDIO_PWSH7_PROGRAMFILES_UNVERIFIED'
        $pwsh=Join-Path $programFiles 'PowerShell\7\pwsh.exe'
        Ordinary $pwsh $false
        $signature=Get-AuthenticodeSignature -LiteralPath $pwsh
        Require ($signature.Status -eq [System.Management.Automation.SignatureStatus]::Valid -and $null -ne $signature.SignerCertificate -and $signature.SignerCertificate.Subject -match '(?i)(^|,\s*)O=Microsoft Corporation(,|$)') 'STUDIO_PWSH7_SIGNATURE_UNVERIFIED'
        Require ((Get-Item -LiteralPath $pwsh).VersionInfo.ProductMajorPart -eq 7) 'STUDIO_PWSH7_MAJOR_MISMATCH'
        $wanted.studio_pwsh7=StudioPowerShell7Profile $pwsh
        Write-Output 'STUDIO_PWSH7_PROFILE=VERSION_ONLY_READY'
    }
    $changed=AddProfiles $p $wanted
    $newSupervisor=$false
    if($EnableSupervisor){
        $supFile=Join-Path $base 'studio-supervisor.json'
        $token=Join-Path $base 'studio-supervisor.token'
        $startup=[Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)
        Ordinary $startup $true
        $shortcut=Join-Path $startup 'KMJ CodeBridge Studio Supervisor.lnk'
        $pipe='\\.\pipe\'+$studioPipeName
        Require ($null -eq $cfg.PSObject.Properties['supervisorSocket']) 'STUDIO_SUPERVISOR_SOCKET_CONFLICT'
        $bound=($null -ne $cfg.PSObject.Properties['supervisorPipe']) -or ($null -ne $cfg.PSObject.Properties['supervisorTokenFile'])
        if($bound){
            Require ($null -ne $cfg.PSObject.Properties['supervisorPipe'] -and $null -ne $cfg.PSObject.Properties['supervisorTokenFile']) 'STUDIO_SUPERVISOR_BINDING_INCOMPLETE'
            Require ($cfg.supervisorPipe -ceq $pipe -and $cfg.supervisorTokenFile -ieq $token) 'STUDIO_SUPERVISOR_BINDING_CONFLICT'
            Ordinary $supFile $false
            Ordinary $token $false
            PrivateAcl $supFile
            PrivateAcl $token
            Ordinary $shortcut $false
            Require (ProbeStudioSupervisor $node $runtime $supFile) 'STUDIO_SUPERVISOR_EXISTING_NOT_VERIFIED'
            Write-Output 'STUDIO_SUPERVISOR_HMAC=PASS'
        }else{
            foreach($file in @($supFile,$token,$shortcut)){Require (!(Test-Path -LiteralPath $file)) 'STUDIO_SUPERVISOR_EXISTING_REVIEW'}
            $cfg|Add-Member -MemberType NoteProperty -Name supervisorPipe -Value $pipe
            $cfg|Add-Member -MemberType NoteProperty -Name supervisorTokenFile -Value $token
            $newSupervisor=$true
            $changed=$true
        }
    }
    Write-Output ('STUDIO_DEV_PROFILES='+$wanted.Count)
    Write-Output ('STUDIO_HARDWARE_OPTIN='+[int][bool]$EnableHardware)
    if(!$changed){
        Write-Output 'STUDIO_DEV=ALREADY_CONFIGURED_VERIFY_AGENT'
        exit 0
    }
    if(!$Apply){
        Write-Output 'STUDIO_DEV=READY_FOR_OWNER_APPLY'
        Write-Output 'PRIVATE_CONFIG_CHANGED=NO'
        exit 0
    }
    $nonce=[guid]::NewGuid().ToString('N')
    $tmp=Join-Path $base ('agent.studio-stage-'+$nonce+'.json')
    $backup=Join-Path $base ('agent.studio-backup-'+$nonce+'.json')
    try {
        $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($cfg|ConvertTo-Json -Depth 32))
        Require ($bytes.Length -le 262144) 'STUDIO_CONFIG_TOO_LARGE'
        $stream=[IO.File]::Open($tmp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
        $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        & "$env:SystemRoot\System32\icacls.exe" $tmp '/inheritance:r' '/grant:r' ('*'+$sid+':F') 1>$null 2>$null
        Require ($LASTEXITCODE -eq 0) 'STUDIO_STAGE_ACL_FAILED'
        PrivateAcl $tmp
        if($null -ne $reviewedTree){
            $null=ReviewedArchiveRuntime $runtime $ReviewedRuntimeRepo $ReviewedRuntimeRevision
        }
        ValidateStagedConfig $node $runtime $tmp
        Write-Output 'STUDIO_STAGED_SCHEMA=PASS'
        Require ((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -ceq $originalHash) 'STUDIO_CONFIG_MOVED'
        if(!(Test-Path -LiteralPath $evidence)){
            New-Item -ItemType Directory -Path $evidence|Out-Null
        }
        Ordinary $evidence $true
        if($newSupervisor){
            InstallStudioSupervisor $node $cli $runtime $root $config $supFile $token $shortcut
            Require ((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -ceq $originalHash) 'STUDIO_CONFIG_MOVED_AFTER_SUPERVISOR'
        }
        [IO.File]::Replace($tmp,$config,$backup)
        PrivateAcl $config
        PrivateAcl $backup
        $check=Get-Content -LiteralPath $config -Raw|ConvertFrom-Json
        Require ($check.id -ceq $device -and @($check.projects).Count -eq 1 -and $check.projects[0].id -ceq $project) 'STUDIO_CONFIG_POSTWRITE_SCOPE'
        foreach($name in $wanted.Keys){
            Require ($check.projects[0].commands.PSObject.Properties.Name -ccontains $name) 'STUDIO_CONFIG_POSTWRITE_PROFILE'
        }
        if($EnableSupervisor){
            Require ($check.supervisorPipe -ceq $pipe -and $check.supervisorTokenFile -ieq $token) 'STUDIO_SUPERVISOR_POSTWRITE_BINDING'
            Write-Output 'STUDIO_SUPERVISOR_BINDING=CONFIG_APPLIED'
        }
        Write-Output 'STUDIO_DEV=CONFIG_APPLIED_RESTART_REQUIRED'
        Write-Output 'AGENT_RESTARTED=NO'
        Write-Output 'PROJECT_SOURCE_CHANGED=NO'
        Write-Output 'PRIVATE_BACKUP=OWNER_ONLY'
        Write-Output 'SECRET_OUTPUT=NONE'
    }finally{
        if(Test-Path -LiteralPath $tmp -PathType Leaf){Remove-Item -LiteralPath $tmp -Force}
    }
}catch{
    if($SelfTest){
        # Fixture-only diagnostics; never expose real owner-config exceptions.
        Write-Output ('STUDIO_SELFTEST_ERROR_LINE='+$_.InvocationInfo.ScriptLineNumber)
        Write-Output ('STUDIO_SELFTEST_ERROR_TYPE='+$_.Exception.GetType().Name)
        Write-Output ('STUDIO_SELFTEST_ERROR='+[string]$_.Exception.Message)
    }
    # Bounded, non-secret local diagnostics for the real preflight as well.
    Write-Output ('STUDIO_ERROR_LINE='+$_.InvocationInfo.ScriptLineNumber)
    Write-Output ('STUDIO_ERROR_TYPE='+$_.Exception.GetType().Name)
    $code=[string]$_.Exception.Message
    if($code -notmatch '^STUDIO_[A-Z0-9_]{3,100}$'){$code='STUDIO_LOCAL_PRECONDITION_FAILED'}
    Write-Output ('STUDIO_DEV=BLOCKED:'+$code)
    Write-Output 'SECRET_OUTPUT=NONE'
    exit 2
}
