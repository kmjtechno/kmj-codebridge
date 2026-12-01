param(
    [Parameter(Mandatory)][ValidateSet('Inspect','Invoke','Capture')][string]$Mode,
    [Parameter(Mandatory)][string]$TargetExe,
    [ValidatePattern('^[A-Za-z0-9_.-]{1,80}$')][string]$AutomationId,
    [ValidatePattern('^[a-f0-9]{64}$')][string]$ExecutableSha256,
    [string]$EvidenceDir,
    [switch]$RecoverForeground
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'

# Only a locally reviewed profile may select the executable and action.
# No arbitrary global mouse/keyboard input, process launch or window activation.
function Require([bool]$Condition,[string]$Code) {
    if(!$Condition){throw $Code}
}
function OrdinaryExe([string]$Path) {
    Require ([IO.Path]::IsPathRooted($Path) -and $Path -match '^[A-Za-z]:\\') 'DESKTOP_TARGET_PATH'
    $file=Get-Item -LiteralPath $Path -Force
    Require ($file -is [IO.FileInfo] -and $file.Extension -ieq '.exe') 'DESKTOP_TARGET_TYPE'
    $cursor=$file
    while($null -ne $cursor){
        Require (!(($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'DESKTOP_REPARSE_DENIED'
        if($cursor -is [IO.FileInfo]){$cursor=$cursor.Directory}
        else{$cursor=$cursor.Parent}
    }
    return $file.FullName
}
function AssertInteractive {
    $session=[Diagnostics.Process]::GetCurrentProcess().SessionId
    Require ($session -gt 0 -and [Environment]::UserInteractive) 'DESKTOP_INTERACTIVE_SESSION_REQUIRED'
    $desktop=[KMJDesktopNative]::OpenInputDesktop(0,$false,1)
    Require ($desktop -ne [IntPtr]::Zero) 'DESKTOP_INPUT_UNAVAILABLE'
    try{
        $name=New-Object Text.StringBuilder 128
        $needed=0
        Require ([KMJDesktopNative]::GetUserObjectInformation($desktop,2,$name,256,[ref]$needed)) 'DESKTOP_NAME_UNVERIFIED'
        Require ($name.ToString() -ieq 'Default') 'DESKTOP_NOT_DEFAULT'
    }finally{[void][KMJDesktopNative]::CloseDesktop($desktop)}
    return $session
}
function TargetWindow([string]$Path,[int]$Session) {
    $handle=[KMJDesktopNative]::GetForegroundWindow()
    Require ($handle -ne [IntPtr]::Zero) 'DESKTOP_FOREGROUND_REQUIRED'
    [uint32]$targetPid=0
    [void][KMJDesktopNative]::GetWindowThreadProcessId($handle,[ref]$targetPid)
    Require ($targetPid -gt 0) 'DESKTOP_PID_UNVERIFIED'
    $p=Get-Process -Id $targetPid -ErrorAction Stop
    Require ($p.SessionId -eq $Session -and $p.Path -ieq $Path) 'DESKTOP_FOREGROUND_NOT_APPROVED_TARGET'
    Require ([KMJDesktopNative]::IsWindowVisible($handle) -and ![KMJDesktopNative]::IsIconic($handle)) 'DESKTOP_WINDOW_NOT_VISIBLE'
    $element=[Windows.Automation.AutomationElement]::FromHandle($handle)
    Require ($null -ne $element -and $element.Current.ProcessId -eq $targetPid) 'DESKTOP_UIA_ROOT_UNVERIFIED'
    return @{Handle=$handle;Pid=$targetPid;Element=$element;Started=$p.StartTime.ToUniversalTime().Ticks}
}
# Recovery only in an owner-admitted fixed profile, on the interactive
# default desktop, with exactly one visible executable-matched top-level window.
function ApprovedAppWindow([string]$Path,[int]$Session) {
    $name=[IO.Path]::GetFileNameWithoutExtension($Path)
    $candidates=@(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object {
        $_.SessionId -eq $Session -and $_.Path -ieq $Path -and
        $_.MainWindowHandle -ne [IntPtr]::Zero
    })
    Require ($candidates.Count -eq 1) 'DESKTOP_APPROVED_WINDOW_NOT_UNIQUE'
    $p=$candidates[0]
    $handle=[IntPtr]$p.MainWindowHandle
    [uint32]$targetPid=0
    [void][KMJDesktopNative]::GetWindowThreadProcessId($handle,[ref]$targetPid)
    Require ($targetPid -eq $p.Id) 'DESKTOP_PID_UNVERIFIED'
    $process=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p.Id)
    Require ($null -ne $process) 'DESKTOP_PID_UNVERIFIED'
    $owner=Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid
    Require ($owner.ReturnValue -eq 0 -and $owner.Sid -ceq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) 'DESKTOP_OWNER_MISMATCH'
    Require ([KMJDesktopNative]::IsWindowVisible($handle) -and ![KMJDesktopNative]::IsIconic($handle)) 'DESKTOP_WINDOW_NOT_VISIBLE'
    $element=[Windows.Automation.AutomationElement]::FromHandle($handle)
    Require ($null -ne $element -and $element.Current.ProcessId -eq $targetPid) 'DESKTOP_UIA_ROOT_UNVERIFIED'
    return @{Handle=$handle;Pid=$targetPid;Element=$element;Started=$p.StartTime.ToUniversalTime().Ticks}
}
# Verify an exact top-level app window without changing desktop focus.
# Read-only Inspect/Capture use this path, never invoke or inject input.
function VerifyApprovedHandle([IntPtr]$Handle,[string]$Path,[int]$Session) {
    Require ($Handle -ne [IntPtr]::Zero) 'DESKTOP_TARGET_CHANGED'
    [uint32]$windowProcessId=0
    [void][KMJDesktopNative]::GetWindowThreadProcessId($Handle,[ref]$windowProcessId)
    Require ($windowProcessId -gt 0) 'DESKTOP_PID_UNVERIFIED'
    $p=Get-Process -Id $windowProcessId -ErrorAction Stop
    Require ($p.SessionId -eq $Session -and $p.Path -ieq $Path) 'DESKTOP_TARGET_CHANGED'
    $process=Get-CimInstance Win32_Process -Filter ('ProcessId='+$windowProcessId)
    Require ($null -ne $process) 'DESKTOP_PID_UNVERIFIED'
    $owner=Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid
    Require ($owner.ReturnValue -eq 0 -and $owner.Sid -ceq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) 'DESKTOP_OWNER_MISMATCH'
    Require ([KMJDesktopNative]::IsWindowVisible($Handle) -and ![KMJDesktopNative]::IsIconic($Handle)) 'DESKTOP_WINDOW_NOT_VISIBLE'
    $ui=[Windows.Automation.AutomationElement]::FromHandle($Handle)
    Require ($null -ne $ui -and $ui.Current.ProcessId -eq $windowProcessId) 'DESKTOP_UIA_ROOT_UNVERIFIED'
    return @{Handle=$Handle;Pid=$windowProcessId;Element=$ui;Started=$p.StartTime.ToUniversalTime().Ticks}
}
# Opt-in selection of a single, visible, same-owner, same-executable window.
# No SetForegroundWindow/ShowWindow, foreground stealing or input injection.
function SelectApprovedWindow([string]$Path,[int]$Session) {
    $matches=New-Object 'System.Collections.Generic.List[object]'
    $observed=0
    foreach($handle in [KMJDesktopNative]::TopLevelWindows()){
        $observed++
        Require ($observed -le 200) 'DESKTOP_WINDOW_ENUM_LIMIT'
        [uint32]$candidatePid=0
        [void][KMJDesktopNative]::GetWindowThreadProcessId($handle,[ref]$candidatePid)
        if($candidatePid -eq 0){continue}
        try{
            $candidate=Get-Process -Id $candidatePid -ErrorAction Stop
            if($candidate.SessionId -ne $Session -or $candidate.Path -ine $Path){continue}
            $verified=VerifyApprovedHandle $handle $Path $Session
            $matches.Add($verified)
        }catch{
            # Ignore unrelated or inaccessible windows without exposing details.
        }
    }
    Require ($matches.Count -eq 1) 'DESKTOP_APPROVED_WINDOW_NOT_UNIQUE'
    $selected=$matches[0]
    # Re-check PID and start-time after enumeration, before exposing metadata.
    $again=VerifyApprovedHandle $selected.Handle $Path (AssertInteractive)
    Require ($again.Handle -eq $selected.Handle -and $again.Pid -eq $selected.Pid -and $again.Started -eq $selected.Started) 'DESKTOP_TARGET_CHANGED'
    return $again
}
# The MCP agent/result transport is capped at 2 MiB JSON; its image payload
# is base64-encoded. Never create a Studio screenshot larger than the
# independently bounded 1,200,000-byte image envelope. Downscale only the
# already-verified app window, never switch to desktop-wide capture.
function EncodeBoundedStudioPng([Drawing.Bitmap]$Source) {
    $width=$Source.Width
    $height=$Source.Height
    for($step=0;$step -le 7;$step++){
        $png=New-Object IO.MemoryStream
        $preview=$null
        $accepted=$false
        try{
            if($step -eq 0){
                $Source.Save($png,[Drawing.Imaging.ImageFormat]::Png)
            }else{
                $preview=New-Object Drawing.Bitmap $width,$height
                $g=[Drawing.Graphics]::FromImage($preview)
                try{
                    $g.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
                    $g.DrawImage($Source,0,0,$width,$height)
                }finally{$g.Dispose()}
                $preview.Save($png,[Drawing.Imaging.ImageFormat]::Png)
            }
            Require ($png.Length -gt 32 -and $png.Length -le 67108864) 'DESKTOP_CAPTURE_ENCODING_INVALID'
            if($png.Length -le 1200000){
                $png.Position=0
                $accepted=$true
                return $png
            }
        }finally{
            if($null -ne $preview){$preview.Dispose()}
            if(!$accepted){$png.Dispose()}
        }
        if($width -eq 1 -and $height -eq 1){break}
        $width=[Math]::Max(1,[int][Math]::Ceiling($width/2.0))
        $height=[Math]::Max(1,[int][Math]::Ceiling($height/2.0))
    }
    throw 'DESKTOP_CAPTURE_TRANSPORT_BUDGET'
}
function CaptureEvidence($Target,[string]$Path,[string]$Directory,[int]$Session) {
    Require ([IO.Path]::IsPathRooted($Directory) -and $Directory -match '^[A-Za-z]:\\') 'DESKTOP_EVIDENCE_PATH'
    $dir=Get-Item -LiteralPath $Directory -Force
    Require ($dir -is [IO.DirectoryInfo]) 'DESKTOP_EVIDENCE_DIRECTORY'
    $cursor=$dir
    while($null -ne $cursor){
        Require (!(($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'DESKTOP_REPARSE_DENIED'
        $cursor=$cursor.Parent
    }
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544')
    $acl=Get-Acl -LiteralPath $dir.FullName
    Require ($acl.AreAccessRulesProtected -and $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $allowed) 'DESKTOP_EVIDENCE_ACL'
    foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
        Require ($rule.IdentityReference.Value -in $allowed) 'DESKTOP_EVIDENCE_ACL'
    }
    Require (@(Get-ChildItem -LiteralPath $dir.FullName -Filter 'kmj-desktop-*.png' -Force).Count -lt 20) 'DESKTOP_EVIDENCE_RETENTION_LIMIT'
    Add-Type -AssemblyName System.Drawing
    $rect=New-Object KMJDesktopNative+RECT
    Require ([KMJDesktopNative]::GetWindowRect($Target.Handle,[ref]$rect)) 'DESKTOP_CAPTURE_RECT_UNVERIFIED'
    $width=$rect.Right-$rect.Left
    $height=$rect.Bottom-$rect.Top
    Require ($width -gt 0 -and $width -le 3840 -and $height -gt 0 -and $height -le 2160) 'DESKTOP_CAPTURE_DIMENSIONS'
    $bitmap=New-Object Drawing.Bitmap $width,$height
    $memory=$null
    try{
        $graphics=[Drawing.Graphics]::FromImage($bitmap)
        try{
            $dc=$graphics.GetHdc()
            try{Require ([KMJDesktopNative]::PrintWindow($Target.Handle,$dc,2)) 'DESKTOP_CAPTURE_FAILED'}
            finally{$graphics.ReleaseHdc($dc)}
        }finally{$graphics.Dispose()}
        $again=VerifyApprovedHandle $Target.Handle $Path (AssertInteractive)
        Require ($again.Handle -eq $Target.Handle -and $again.Pid -eq $Target.Pid -and $again.Started -eq $Target.Started -and $Session -eq [Diagnostics.Process]::GetCurrentProcess().SessionId) 'DESKTOP_TARGET_CHANGED'
        $memory=EncodeBoundedStudioPng $bitmap
        Require ($memory.Length -gt 32 -and $memory.Length -le 1200000) 'DESKTOP_CAPTURE_SIZE'
        # Create a unique owner-only file. Never fall back to screen-wide
        # capture, overwrite evidence, or print image bytes into chat logs.
        $id=[guid]::NewGuid().ToString('N')
        $destination=Join-Path $dir.FullName ('kmj-desktop-'+$id+'.png')
        $fileAcl=New-Object Security.AccessControl.FileSecurity
        $fileAcl.SetAccessRuleProtection($true,$false)
        $fileAcl.SetOwner($sid)
        $fileAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))
        $stream=[IO.FileStream]::new($destination,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::None,$fileAcl)
        try{$memory.Position=0;$memory.CopyTo($stream);$stream.Flush()}
        finally{$stream.Dispose()}
        $hash=(Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
        Write-Output ('DESKTOP_EVIDENCE_ID='+$id)
        Write-Output ('DESKTOP_EVIDENCE_SHA256='+$hash)
        Write-Output ('DESKTOP_EVIDENCE_BYTES='+$memory.Length)
        Write-Output 'DESKTOP_CAPTURE=LOCAL_PNG_ONLY'
        Write-Output 'DESKTOP_VISUAL_EFFECT=NOT_VERIFIED'
        Write-Output 'DESKTOP_SCREENSHOT_TRANSFER=NOT_ATTEMPTED'
    }finally{if($null -ne $memory){$memory.Dispose()};$bitmap.Dispose()}
}
try {
    Require (($Mode -eq 'Inspect' -and !$AutomationId -and !$ExecutableSha256 -and !$EvidenceDir) -or ($Mode -eq 'Invoke' -and $AutomationId -and $ExecutableSha256 -and !$EvidenceDir) -or ($Mode -eq 'Capture' -and !$AutomationId -and !$ExecutableSha256 -and $EvidenceDir)) 'DESKTOP_MODE_SCOPE'
    Require (!$RecoverForeground -or ($Mode -in @('Inspect','Capture'))) 'DESKTOP_FOCUS_SCOPE'
    $approved=OrdinaryExe $TargetExe
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class KMJDesktopNative {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int command);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public delegate bool WindowEnum(IntPtr h,IntPtr state);
  [DllImport("user32.dll")] private static extern bool EnumWindows(WindowEnum callback,IntPtr state);
  public static IntPtr[] TopLevelWindows() {
    var windows = new System.Collections.Generic.List<IntPtr>();
    WindowEnum cb = (h, state) => { if(IsWindowVisible(h)) windows.Add(h); return true; };
    if(!EnumWindows(cb,IntPtr.Zero)) throw new InvalidOperationException("DESKTOP_WINDOW_ENUM_FAILED");
    return windows.ToArray();
  }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left,Top,Right,Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool GetUserObjectInformation(IntPtr h,int index,StringBuilder name,int length,out int needed);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
}
'@
    $session=AssertInteractive
    # Read-only Inspection/Capture first use the uniquely owned Studio window
    # without disturbing an owner's other foreground application. Only a
    # separately reviewed recovery profile may restore an unavailable window.
    if($Mode -eq 'Invoke'){
        $target=TargetWindow $approved $session
    }else{
        try{$target=ApprovedAppWindow $approved $session}
        catch{
            $reason=$_.Exception.Message
            # Recovery is opt-in for Inspect/Capture only. Select the
            # uniquely authorized Studio window without switching focus.
            if(!$RecoverForeground -or $reason -notin @('DESKTOP_APPROVED_WINDOW_NOT_UNIQUE','DESKTOP_WINDOW_NOT_VISIBLE')){throw}
            $target=SelectApprovedWindow $approved $session
        }
    }
    if($Mode -eq 'Capture'){
        CaptureEvidence $target $approved $EvidenceDir $session
        exit 0
    }
    if($Mode -eq 'Invoke'){
        Require ((Get-FileHash -LiteralPath $approved -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $ExecutableSha256) 'DESKTOP_EXECUTABLE_HASH_CHANGED'
    }
    # Enumerate only this exact window's same-process controls, never a
    # desktop-wide tree. Bound work; fail closed on ambiguous action matches.
    $walker=[Windows.Automation.TreeWalker]::ControlViewWalker
    $queue=New-Object 'System.Collections.Generic.Queue[object]'
    $first=$walker.GetFirstChild($target.Element)
    if($null -ne $first){$queue.Enqueue($first)}
    $seen=0
    $invokable=0
    $matches=New-Object 'System.Collections.Generic.List[object]'
    $partial=$false
    while($queue.Count -gt 0){
        if($seen -ge 200){$partial=$true;break}
        $node=$queue.Dequeue()
        $seen++
        $sibling=$walker.GetNextSibling($node)
        if($null -ne $sibling){$queue.Enqueue($sibling)}
        if($node.Current.ProcessId -ne $target.Pid){continue}
        $child=$walker.GetFirstChild($node)
        if($null -ne $child){$queue.Enqueue($child)}
        $pattern=$null
        if($node.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){
            $invokable++
            if($Mode -eq 'Invoke' -and $node.Current.AutomationId -ceq $AutomationId){
                $matches.Add($node)
            }
        }
    }
    if($Mode -eq 'Inspect'){
        $again=VerifyApprovedHandle $target.Handle $approved (AssertInteractive)
        Require ($again.Handle -eq $target.Handle -and $again.Pid -eq $target.Pid -and $again.Started -eq $target.Started) 'DESKTOP_TARGET_CHANGED'
        Write-Output ('DESKTOP_CONTROLS='+$seen)
        Write-Output ('DESKTOP_INVOKABLE_CONTROLS='+$invokable)
        Write-Output ('DESKTOP_COVERAGE_PARTIAL='+[int]$partial)
        Write-Output 'DESKTOP_TARGET_WINDOW=PASS'
        Write-Output 'DESKTOP_INPUT=NOT_ATTEMPTED'
        exit 0
    }
    Require (!$partial -and $matches.Count -eq 1) 'DESKTOP_CONTROL_NOT_UNIQUE'
    $node=$matches[0]
    Require ($node.Current.IsEnabled -and !$node.Current.IsOffscreen -and $node.Current.ProcessId -eq $target.Pid) 'DESKTOP_CONTROL_UNAVAILABLE'
    # Recheck desktop, foreground process lifetime and exact control identity
    # immediately before the single UIA invoke. Never switch focus.
    $again=TargetWindow $approved (AssertInteractive)
    Require ($again.Handle -eq $target.Handle -and $again.Pid -eq $target.Pid -and $again.Started -eq $target.Started) 'DESKTOP_TARGET_CHANGED'
    Require ($node.Current.AutomationId -ceq $AutomationId) 'DESKTOP_CONTROL_CHANGED'
    Require ((Get-FileHash -LiteralPath $approved -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $ExecutableSha256) 'DESKTOP_EXECUTABLE_HASH_CHANGED'
    $pattern=$null
    Require ($node.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) 'DESKTOP_INVOKE_UNAVAILABLE'
    ([Windows.Automation.InvokePattern]$pattern).Invoke()
    Write-Output 'DESKTOP_INVOKE_REQUEST=PASS'
    Write-Output 'DESKTOP_ACTION_EFFECT=NOT_VERIFIED'
}catch{
    # Do not leak window titles, control text, private paths or exception bodies.
    $code=$_.Exception.Message
    if($code -notmatch '^DESKTOP_[A-Z_]+$'){$code='DESKTOP_UIA_UNVERIFIED'}
    Write-Output ('DESKTOP_BLOCKED='+$code)
    exit 1
}
