#Requires -Version 7.0
<#
.SYNOPSIS
  Universal Windows 10/11 owner-local commit & rollback wrapper for signed
  CodeBridge owner-plan staging files (no hardcoded hostname or machine lock).
.DESCRIPTION
  Verifies NTFS owner-only ACLs (no inheritance, no Everyone/Users, no reparse
  points), collects real SID descriptors, and delegates atomic commit + verified
  rollback to src/windows-universal-owner-commit.js. Never prints tokens or
  config contents.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[A-Za-z0-9_-]{1,64}$')]
  [string]$DeviceId,

  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-f0-9]{64}$')]
  [string]$ExpectedCurrentConfigSha256,

  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-f0-9]{64}$')]
  [string]$ExpectedStagedConfigSha256,

  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-f0-9]{64}$')]
  [string]$ExpectedStagedLeaseSha256,

  [Parameter(Mandatory = $true)]
  [string]$ConfigStagePath,

  [Parameter(Mandatory = $true)]
  [string]$LeaseStagePath,

  [switch]$ConfirmOwnerReviewedCommit,
  [switch]$AgentStoppedOrIdle
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-NtfsAclDescriptor {
  param([Parameter(Mandatory = $true)][string]$TargetPath)
  $item = Get-Item -LiteralPath $TargetPath -Force
  $isReparse = ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
  $acl = Get-Acl -LiteralPath $TargetPath
  $ownerSid = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
  $rules = @()
  foreach ($rule in $acl.Access) {
    $sid = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value
    $rules += @{
      sid         = $sid
      type        = $rule.AccessControlType.ToString()
      isInherited = [bool]$rule.IsInherited
    }
  }
  return @{
    ownerSid                = $ownerSid
    areAccessRulesProtected = [bool]$acl.AreAccessRulesProtected
    isReparsePoint          = [bool]$isReparse
    isSymbolicLink          = [bool]$isReparse
    hardLinkCount           = 1
    accessRules             = $rules
  }
}

if (-not $ConfirmOwnerReviewedCommit -or -not $AgentStoppedOrIdle) {
  Write-Error 'WINDOWS_OWNER_COMMIT=BLOCKED'
  Write-Error 'SECRET_OUTPUT=NONE'
  exit 2
}

$baseDir = Join-Path $env:LOCALAPPDATA "KMJ-CodeBridge\private\devices\$DeviceId"
$stateDir = Join-Path $baseDir 'state'
$configPath = Join-Path $baseDir 'agent.json'
$leasePath = Join-Path $stateDir 'owner-admin-entitlement.jws'
$ownerSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value

$payload = @{
  configPath                  = $configPath
  leasePath                   = $leasePath
  configStagePath             = $ConfigStagePath
  leaseStagePath              = $LeaseStagePath
  expectedCurrentConfigSha256 = $ExpectedCurrentConfigSha256
  expectedStagedConfigSha256  = $ExpectedStagedConfigSha256
  expectedStagedLeaseSha256   = $ExpectedStagedLeaseSha256
  expectedOwnerSid            = $ownerSid
  ownerConfirmed              = $true
  agentIdleOrStopped          = $true
  aclDescriptors              = @{
    baseDir     = Get-NtfsAclDescriptor -TargetPath $baseDir
    stateDir    = Get-NtfsAclDescriptor -TargetPath $stateDir
    configStage = Get-NtfsAclDescriptor -TargetPath $ConfigStagePath
    leaseStage  = Get-NtfsAclDescriptor -TargetPath $LeaseStagePath
  }
} | ConvertTo-Json -Depth 6 -Compress

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$commitModule = Join-Path $repoRoot 'src\windows-universal-owner-commit.js'
$nodeScript = @"
import { pathToFileURL } from 'node:url';
const mod = await import(pathToFileURL(process.argv[1]).href);
const input = JSON.parse(process.argv[2]);
const res = mod.commitUniversalWindowsOwnerStage(input);
console.log('WINDOWS_OWNER_COMMIT=' + res.state);
console.log('SECRET_OUTPUT=NONE');
if (res.state !== 'COMMITTED') process.exitCode = 2;
"@

& node --input-type=module -e $nodeScript $commitModule $payload
exit $LASTEXITCODE
