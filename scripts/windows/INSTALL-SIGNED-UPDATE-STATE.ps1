<#
.SYNOPSIS
  Prepare the private Windows signed-updater state root. Default: read-only.
  No agent configuration, task, signer, runtime or project files are changed.
#>
[CmdletBinding()]
param(
  [switch]$Apply,
  [string]$Confirm = '',
  [switch]$CheckAclContract,
  [switch]$PrepareWorkspace,
  [string]$InspectCandidate = '',
  [switch]$InspectJournal,
  [string]$ExpectedJournalSha256 = '',
  [switch]$FlushJournal
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# ACL-at-creation overloads are provided by Windows PowerShell 5.1's
# .NET Framework. PowerShell 7 cannot safely substitute CreateDirectory
# followed by Set-Acl. Fail before filesystem mutation and retain policy.
if ($Apply -and $PSVersionTable.PSEdition -ne 'Desktop') {
  throw 'WINDOWS_UPDATE_SETUP_REQUIRES_WINDOWS_POWERSHELL_51'
}

$adminSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$trustedSids = @($adminSid.Value, $systemSid.Value)
$rights = [Security.AccessControl.FileSystemRights]::FullControl
$inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor
    [Security.AccessControl.InheritanceFlags]::ObjectInherit
$propagation = [Security.AccessControl.PropagationFlags]::None
$allow = [Security.AccessControl.AccessControlType]::Allow

function New-ProtectedAcl {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetOwner($adminSid)
  foreach ($sid in @($adminSid, $systemSid)) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new(
      $sid, $rights, $inherit, $propagation, $allow
    )
    $acl.AddAccessRule($rule)
  }
  return $acl
}

function Assert-ProtectedAcl([Security.AccessControl.DirectorySecurity]$Acl) {
  if (-not $Acl.AreAccessRulesProtected -or -not $Acl.AreAccessRulesCanonical) {
    throw 'WINDOWS_UPDATE_STATE_ACL_UNPROTECTED'
  }
  $owner = $Acl.GetOwner([Security.Principal.SecurityIdentifier])
  if ($null -eq $owner -or $owner.Value -notin $trustedSids) {
    throw 'WINDOWS_UPDATE_STATE_OWNER_UNTRUSTED'
  }
  $rules = @($Acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if ($rules.Count -ne 2) { throw 'WINDOWS_UPDATE_STATE_ACL_RULE_COUNT' }
  $seen = @()
  foreach ($rule in $rules) {
    $sid = $rule.IdentityReference.Value
    if ($sid -notin $trustedSids -or $sid -in $seen -or $rule.IsInherited -or
        $rule.AccessControlType -ne $allow -or $rule.FileSystemRights -ne $rights -or
        $rule.InheritanceFlags -ne $inherit -or $rule.PropagationFlags -ne $propagation) {
      throw 'WINDOWS_UPDATE_STATE_ACL_RULE_UNTRUSTED'
    }
    $seen += $sid
  }
}

function Assert-PlainDirectoryChain([IO.DirectoryInfo]$Directory) {
  $cursor = $Directory
  while ($null -ne $cursor) {
    if (-not $cursor.Exists -or
        ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'WINDOWS_UPDATE_STATE_PATH_UNTRUSTED'
    }
    $cursor = $cursor.Parent
  }
}

# Inspect each object independently. ACL snapshot only, not content identity.
function Assert-StageObjectAcl([Security.AccessControl.FileSystemSecurity]$Acl) {
  if (-not $Acl.AreAccessRulesCanonical) { throw 'WINDOWS_UPDATE_STAGE_ACL_UNTRUSTED' }
  $owner = $Acl.GetOwner([Security.Principal.SecurityIdentifier])
  if ($null -eq $owner -or $owner.Value -notin $trustedSids) {
    throw 'WINDOWS_UPDATE_STAGE_OWNER_UNTRUSTED'
  }
  $rules = @($Acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if ($rules.Count -ne 2) { throw 'WINDOWS_UPDATE_STAGE_ACL_UNTRUSTED' }
  $seen = @()
  foreach ($rule in $rules) {
    $sid = $rule.IdentityReference.Value
    if ($sid -notin $trustedSids -or $sid -in $seen -or
        $rule.AccessControlType -ne $allow -or $rule.FileSystemRights -ne $rights -or
        ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) {
      throw 'WINDOWS_UPDATE_STAGE_ACL_UNTRUSTED'
    }
    $seen += $sid
  }
}

function Assert-StageTree([IO.DirectoryInfo]$Candidate) {
  Assert-PlainDirectoryChain $Candidate
  $pending = [Collections.Generic.Queue[IO.FileSystemInfo]]::new()
  $pending.Enqueue($Candidate)
  $count = 0
  while ($pending.Count -gt 0) {
    $item = $pending.Dequeue()
    $item.Refresh()
    $count += 1
    if ($count -gt 10001 -or -not $item.Exists -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'WINDOWS_UPDATE_STAGE_TREE_UNTRUSTED'
    }
    Assert-StageObjectAcl (Get-Acl -LiteralPath $item.FullName)
    if ($item -is [IO.DirectoryInfo]) {
      $remaining = 10001 - $count - $pending.Count
      foreach ($entry in @(Get-ChildItem -LiteralPath $item.FullName -Force |
          Select-Object -First ($remaining + 1))) {
        if ($pending.Count -ge (10001 - $count)) {
          throw 'WINDOWS_UPDATE_STAGE_TREE_UNTRUSTED'
        }
        $pending.Enqueue($entry)
      }
    } elseif (-not ($item -is [IO.FileInfo])) {
      throw 'WINDOWS_UPDATE_STAGE_TREE_UNTRUSTED'
    }
  }
  return $count
}

# Hash the exact bounded journal stream while excluding concurrent writers
# and deletes. The caller still owns the transaction lock and must verify
# content schema and independent power-loss durability. A hash is not either.
function Assert-JournalSnapshot([IO.FileInfo]$Journal, [string]$Expected,
    [bool]$FlushToDisk = $false) {
  $Journal.Refresh()
  if (-not $Journal.Exists -or $Journal.Length -lt 1 -or
      $Journal.Length -gt 1048576 -or
      ($Journal.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'WINDOWS_UPDATE_JOURNAL_FILE_UNTRUSTED'
  }
  $access = [IO.FileAccess]::Read
  $share = [IO.FileShare]::Read
  if ($FlushToDisk) {
    # A native flush is only allowed while the transaction's protected
    # exclusive lock is present. It never creates or removes that lock.
    $lock = [IO.DirectoryInfo]::new([IO.Path]::Combine(
      $Journal.Directory.FullName, 'update-transaction.lock'))
    Assert-PlainDirectoryChain $lock
    Assert-StageObjectAcl (Get-Acl -LiteralPath $lock.FullName)
    $access = [IO.FileAccess]::ReadWrite
    $share = [IO.FileShare]::None
  }
  $stream = [IO.File]::Open($Journal.FullName, [IO.FileMode]::Open,
    $access, $share)
  try {
    $Journal.Refresh()
    if ($stream.Length -lt 1 -or $stream.Length -gt 1048576 -or
        $stream.Length -ne $Journal.Length -or
        ($Journal.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'WINDOWS_UPDATE_JOURNAL_FILE_UNTRUSTED'
    }
    $length = $stream.Length
    $modified = $Journal.LastWriteTimeUtc
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
      $digest = ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
    } finally { $sha.Dispose() }
    $Journal.Refresh()
    if ($stream.Position -ne $length -or $stream.Length -ne $length -or
        $Journal.Length -ne $length -or $Journal.LastWriteTimeUtc -ne $modified -or
        $digest -cne $Expected) {
      throw 'WINDOWS_UPDATE_JOURNAL_SNAPSHOT_MISMATCH'
    }
    Assert-PlainDirectoryChain $Journal.Directory
    Assert-ProtectedAcl (Get-Acl -LiteralPath $Journal.Directory.FullName)
    # FileShare.None precludes a separate path-based ACL open, so do not
    # claim the ACL from a competing handle during the flush. Root and
    # journal ACL are checked by the caller immediately before and after.
    if ($FlushToDisk) {
      $stream.Flush($true)
      $stream.Position = 0
      $again = [Security.Cryptography.SHA256]::Create()
      try {
        $afterDigest = ([BitConverter]::ToString($again.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
      } finally { $again.Dispose() }
      if ($afterDigest -cne $Expected -or $stream.Length -ne $length -or
          $stream.Position -ne $length) {
        throw 'WINDOWS_UPDATE_JOURNAL_FLUSH_READBACK_MISMATCH'
      }
      Assert-PlainDirectoryChain $lock
      Assert-StageObjectAcl (Get-Acl -LiteralPath $lock.FullName)
    } else {
      Assert-StageObjectAcl (Get-Acl -LiteralPath $Journal.FullName)
    }
    return $digest
  } finally { $stream.Dispose() }
}

if ($FlushJournal -and (-not $InspectJournal -or -not $ExpectedJournalSha256 -or
    $Confirm -cne 'OWNER_APPROVES_PROTECTED_JOURNAL_FLUSH')) {
  throw 'WINDOWS_UPDATE_JOURNAL_FLUSH_SCOPE_REQUIRED'
}
if ($ExpectedJournalSha256 -and (-not $InspectJournal -or
    $ExpectedJournalSha256 -cnotmatch '\A[a-f0-9]{64}\z')) {
  throw 'WINDOWS_UPDATE_JOURNAL_EXPECTED_SHA_INVALID'
}

# In-memory Windows-native test only; no path, files or privilege changes.
if ($CheckAclContract) {
  if ($Apply -or $Confirm -or $PrepareWorkspace -or $InspectCandidate -or $InspectJournal) { throw 'WINDOWS_UPDATE_STATE_MODE_CONFLICT' }
  $candidate = New-ProtectedAcl
  Assert-ProtectedAcl $candidate
  Assert-StageObjectAcl $candidate
  $untrusted = [Security.Principal.SecurityIdentifier]::new('S-1-1-0')
  $candidate.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    $untrusted, $rights, $inherit, $propagation, $allow
  ))
  $rejected = $false
  try { Assert-ProtectedAcl $candidate } catch { $rejected = $true }
  if (-not $rejected) { throw 'WINDOWS_UPDATE_STATE_ACL_TEST_FAILED' }
  $rejected = $false
  try { Assert-StageObjectAcl $candidate } catch { $rejected = $true }
  if (-not $rejected) { throw 'WINDOWS_UPDATE_STAGE_ACL_TEST_FAILED' }
  Write-Output 'WINDOWS_UPDATE_STATE_ACL_CONTRACT=PASS'
  return
}

if ($InspectCandidate) {
  if ($Apply -or $Confirm -or $PrepareWorkspace -or $InspectJournal) { throw 'WINDOWS_UPDATE_STATE_MODE_CONFLICT' }
  if ($InspectCandidate -cnotmatch '\Acandidate-[a-f0-9]{40}-[A-Za-z0-9]{6}\z') {
    throw 'WINDOWS_UPDATE_STAGE_NAME_UNTRUSTED'
  }
}

if ($InspectJournal -and ($Apply -or ($Confirm -and -not $FlushJournal) -or $PrepareWorkspace -or $InspectCandidate)) {
  throw 'WINDOWS_UPDATE_STATE_MODE_CONFLICT'
}

if ($Apply -and $Confirm -cne 'OWNER_APPROVES_PROTECTED_UPDATE_STATE') {
  throw 'WINDOWS_UPDATE_STATE_OWNER_CONFIRMATION_REQUIRED'
}
if (-not $Apply -and $Confirm -and -not $FlushJournal) { throw 'WINDOWS_UPDATE_STATE_MODE_CONFLICT' }
if (-not [Environment]::Is64BitProcess) { throw 'WINDOWS_UPDATE_STATE_64BIT_REQUIRED' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'WINDOWS_UPDATE_STATE_ADMIN_REQUIRED'
}
$programFiles = [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)
if ($programFiles -notmatch '^[A-Za-z]:\\[^\\]+(?:\\[^\\]+)*$') {
  throw 'WINDOWS_UPDATE_STATE_PROGRAM_FILES_UNTRUSTED'
}
$parent = [IO.DirectoryInfo]::new($programFiles)
Assert-PlainDirectoryChain $parent
$drive = [IO.DriveInfo]::new($parent.Root.FullName)
if ($drive.DriveType -ne [IO.DriveType]::Fixed -or $drive.DriveFormat -ne 'NTFS') {
  throw 'WINDOWS_UPDATE_STATE_LOCAL_NTFS_REQUIRED'
}
# Use a fixed, separate machine-level name; never accept a caller path.
$name = 'KMJ-CodeBridge-SignedUpdate'
$root = [IO.Path]::Combine($parent.FullName, $name)
# Enumerate with terminating errors rather than treating access denied as absent.
$matches = @(Get-ChildItem -LiteralPath $parent.FullName -Force |
  Where-Object { $_.Name -ieq $name })
if ($matches.Count -gt 1) { throw 'WINDOWS_UPDATE_STATE_PATH_COLLISION' }
if ($matches.Count -eq 1) {
  if (-not ($matches[0] -is [IO.DirectoryInfo])) { throw 'WINDOWS_UPDATE_STATE_PATH_COLLISION' }
  Assert-PlainDirectoryChain $matches[0]
  Assert-ProtectedAcl (Get-Acl -LiteralPath $root)
  Write-Output 'WINDOWS_UPDATE_STATE_ROOT=EXISTING_PROTECTED'
} elseif (-not $Apply) {
  Write-Output 'WINDOWS_UPDATE_STATE_ROOT=ABSENT_READY_FOR_OWNER_SETUP'
} else {
  # The .NET Framework DirectorySecurity overload applies the DACL at
  # creation. Never create an unprotected directory and repair ACLs later.
  $candidate = New-ProtectedAcl
  Assert-ProtectedAcl $candidate
  [void][IO.Directory]::CreateDirectory($root, $candidate)
  Assert-PlainDirectoryChain ([IO.DirectoryInfo]::new($root))
  Assert-ProtectedAcl (Get-Acl -LiteralPath $root)
  Write-Output 'WINDOWS_UPDATE_STATE_ROOT=CREATED_PROTECTED'
}
# Opt-in workspace setup: fixed children, protected at creation, no arbitrary path.
# The root and children remain distinct from the installed agent runtime.
if ($PrepareWorkspace) {
  if (-not $Apply -and $matches.Count -eq 0) {
    Write-Output 'WINDOWS_UPDATE_WORKSPACE=ROOT_SETUP_REQUIRED'
  } else {
    Assert-PlainDirectoryChain ([IO.DirectoryInfo]::new($root))
    Assert-ProtectedAcl (Get-Acl -LiteralPath $root)
    foreach ($childName in @('downloads', 'stages', 'npm-cache')) {
      $child = [IO.Path]::Combine($root, $childName)
      $existing = @(Get-ChildItem -LiteralPath $root -Force |
        Where-Object { $_.Name -ieq $childName })
      if ($existing.Count -gt 1) { throw 'WINDOWS_UPDATE_WORKSPACE_COLLISION' }
      if ($existing.Count -eq 1) {
        if (-not ($existing[0] -is [IO.DirectoryInfo]) -or $existing[0].Name -cne $childName) {
          throw 'WINDOWS_UPDATE_WORKSPACE_COLLISION'
        }
        Assert-PlainDirectoryChain $existing[0]
        Assert-ProtectedAcl (Get-Acl -LiteralPath $child)
        Write-Output "WINDOWS_UPDATE_WORKSPACE_$($childName.ToUpperInvariant())=EXISTING_PROTECTED"
      } elseif (-not $Apply) {
        Write-Output "WINDOWS_UPDATE_WORKSPACE_$($childName.ToUpperInvariant())=ABSENT"
      } else {
        $childAcl = New-ProtectedAcl
        Assert-ProtectedAcl $childAcl
        [void][IO.Directory]::CreateDirectory($child, $childAcl)
        Assert-PlainDirectoryChain ([IO.DirectoryInfo]::new($child))
        Assert-ProtectedAcl (Get-Acl -LiteralPath $child)
        Write-Output "WINDOWS_UPDATE_WORKSPACE_$($childName.ToUpperInvariant())=CREATED_PROTECTED"
      }
    }
  }
}
if ($InspectCandidate) {
  if ($matches.Count -ne 1) { throw 'WINDOWS_UPDATE_STAGE_ROOT_ABSENT' }
  $stages = [IO.DirectoryInfo]::new([IO.Path]::Combine($root, 'stages'))
  Assert-PlainDirectoryChain $stages
  Assert-ProtectedAcl (Get-Acl -LiteralPath $stages.FullName)
  $candidatePath = [IO.Path]::Combine($stages.FullName, $InspectCandidate)
  $candidateDir = [IO.DirectoryInfo]::new($candidatePath)
  $count = Assert-StageTree $candidateDir
  Write-Output 'WINDOWS_UPDATE_STAGE_ACL=PASS_READ_ONLY'
  Write-Output ('WINDOWS_UPDATE_STAGE_OBJECTS=' + $count)
  Write-Output 'WINDOWS_UPDATE_STAGE_CONTENT_IDENTITY=NOT_ATTESTED'
  Write-Output 'WINDOWS_UPDATE_RUNTIME_PREFLIGHT=NOT_ATTEMPTED'
}
# Existing, fixed-name journal only. Do not create a baseline from a
# configured installation marker or claim native crash durability here.
if ($InspectJournal) {
  if ($matches.Count -ne 1) { throw 'WINDOWS_UPDATE_JOURNAL_ROOT_ABSENT' }
  $journalName = 'update-journal.jsonl'
  $journalEntries = @(Get-ChildItem -LiteralPath $root -Force |
    Where-Object { $_.Name -ieq $journalName } | Select-Object -First 2)
  if ($journalEntries.Count -ne 1) { throw 'WINDOWS_UPDATE_JOURNAL_MISSING_OR_COLLISION' }
  $journal = $journalEntries[0]
  $journal.Refresh()
  if (-not ($journal -is [IO.FileInfo]) -or -not $journal.Exists -or
      $journal.Name -cne $journalName -or
      ($journal.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $journal.Length -lt 1 -or $journal.Length -gt 1048576) {
    throw 'WINDOWS_UPDATE_JOURNAL_FILE_UNTRUSTED'
  }
  Assert-StageObjectAcl (Get-Acl -LiteralPath $journal.FullName)
  if ($ExpectedJournalSha256) {
    $digest = Assert-JournalSnapshot $journal $ExpectedJournalSha256 ([bool]$FlushJournal)
    Assert-PlainDirectoryChain $journal.Directory
    Assert-ProtectedAcl (Get-Acl -LiteralPath $journal.Directory.FullName)
    Assert-StageObjectAcl (Get-Acl -LiteralPath $journal.FullName)
    if ($FlushJournal) {
      Write-Output 'WINDOWS_UPDATE_JOURNAL_NATIVE_FLUSH=PASS'
      Write-Output 'WINDOWS_UPDATE_JOURNAL_FLUSH_READBACK=PASS'
    }
    Write-Output ('WINDOWS_UPDATE_JOURNAL_SNAPSHOT_SHA256=' + $digest)
    Write-Output 'WINDOWS_UPDATE_JOURNAL_SNAPSHOT=PASS_READ_ONLY'
  }
  Write-Output 'WINDOWS_UPDATE_JOURNAL_ACL=PASS_READ_ONLY'
  Write-Output 'WINDOWS_UPDATE_JOURNAL_CONTENT=NOT_ATTESTED'
  Write-Output 'WINDOWS_UPDATE_JOURNAL_DURABILITY=NOT_ATTESTED'
}
if ($PrepareWorkspace) {
  Write-Output 'WINDOWS_UPDATE_NPM_CACHE_CONTENT=NOT_ATTESTED'
}
Write-Output 'WINDOWS_UPDATE_TASK=NOT_INSTALLED'
Write-Output 'WINDOWS_UPDATE_RUNTIME=NOT_CHANGED'
Write-Output 'WINDOWS_UPDATE_SIGNING=NOT_ATTEMPTED'
Write-Output 'SECRET_OUTPUT=NONE'
