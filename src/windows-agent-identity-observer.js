import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { isSafeAbsolutePath, runBounded } from "./windows-supervisor.js";

const POWERSHELL =
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const EXPECTED = [
  "WINDOWS_AGENT_PROCESS_IDENTITY=CORRELATED_READ_ONLY",
  "WINDOWS_SIGNED_RUNTIME=NOT_ATTESTED",
  "WINDOWS_RESTART_AUTHORIZATION=NOT_GRANTED",
  "WINDOWS_AUTOMATIC_UPDATE=NOT_ACTIVATED",
].join("\n");

// The entire native probe is fixed, built into the reviewed runtime. Never
// execute a script from a mutable project directory or accept remote argv.
// Config is the local Supervisor's own path, not an HMAC request parameter.
const PROBE = String.raw`[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
function Need([bool]$ok) {
  if (-not $ok) { throw 'UNVERIFIED' }
}
function Canonical([string]$value) {
  Need ($value.Length -ge 4 -and $value.Length -le 260 -and
    $value -cmatch '^[A-Za-z]:\\' -and
    $value.Substring(2) -cnotmatch '[<>:"|?*]')
  $full = [IO.Path]::GetFullPath($value)
  Need ($full -ieq $value)
  return $full
}
function Ordinary([string]$value, [bool]$directory, [int64]$limit) {
  $cursor = Get-Item -LiteralPath $value -Force -ErrorAction Stop
  if ($directory) {
    Need ($cursor -is [IO.DirectoryInfo])
  } else {
    Need ($cursor -is [IO.FileInfo] -and $cursor.Length -gt 0 -and
      $cursor.Length -le $limit)
  }
  while ($null -ne $cursor) {
    Need (($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0)
    if ($cursor -is [IO.FileInfo]) { $cursor = $cursor.Directory }
    else { $cursor = $cursor.Parent }
  }
}
function PrivateAcl([string]$value, [string]$sid, [bool]$protected) {
  $acl = Get-Acl -LiteralPath $value -ErrorAction Stop
  Need ($acl.AreAccessRulesCanonical -and
    (-not $protected -or $acl.AreAccessRulesProtected))
  $allow = @($sid, 'S-1-5-18', 'S-1-5-32-544')
  Need ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $allow)
  foreach ($rule in $acl.GetAccessRules($true, $true,
      [Security.Principal.SecurityIdentifier])) {
    Need ($rule.IdentityReference.Value -in $allow)
  }
}
function ExactAgentCommand([string]$line, [string]$node,
    [string]$entry, [string]$configuration) {
  if ($line.Length -gt 32768) { return $false }
  $parts = @()
  foreach ($value in @($node, $entry, $configuration)) {
    $item = [regex]::Escape($value)
    if ($value -match '\s') {
      $parts += '(?i:"' + $item + '")'
    } else {
      $parts += '(?i:"' + $item + '"|' + $item + ')'
    }
  }
  $pattern = '\A' + $parts[0] + '[ \t]+' + $parts[1] +
    '[ \t]+agent[ \t]+' + $parts[2] + '[ \t]*\z'
  return [regex]::IsMatch($line, $pattern)
}
try {
  Need ($env:OS -ceq 'Windows_NT')
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $supFile = Canonical __SUPERVISOR_CONFIG__
  $expectedSupSha = '__CONFIG_SHA256__'
  Ordinary $supFile $false 262144
  PrivateAcl $supFile $sid $true
  Need ((Get-FileHash -LiteralPath $supFile -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $expectedSupSha)
  $sup = Get-Content -LiteralPath $supFile -Raw -ErrorAction Stop |
    ConvertFrom-Json -ErrorAction Stop
  Need ($sup.pipeName -cmatch '^kmj-codebridge-supervisor-[a-z0-9-]{1,40}$')
  $cfgFile = Canonical ([string]$sup.agent.configPath)
  $runtime = Canonical ([string]$sup.agent.installDir)
  Ordinary $cfgFile $false 262144
  PrivateAcl $cfgFile $sid $true
  Ordinary $runtime $true 0
  $cfg = Get-Content -LiteralPath $cfgFile -Raw -ErrorAction Stop |
    ConvertFrom-Json -ErrorAction Stop
  Need ($cfg.id -is [string] -and
    $cfg.id -cmatch '^[A-Za-z0-9_-]{1,64}$' -and
    @($cfg.projects).Count -ge 1 -and @($cfg.projects).Count -le 4)
  $scope = @($sup.projects) + @($sup.rustProjects) + @($sup.readOnlyProjects)
  Need ($scope.Count -ge 1 -and $scope.Count -le 12)
  $matched = @($scope | Where-Object {
    $scopedId = [string]$_.id
    @($cfg.projects | Where-Object { $_.id -ceq $scopedId }).Count -eq 1
  })
  Need ($matched.Count -ge 1)
  $entry = Join-Path $runtime 'src\cli.js'
  Ordinary $entry $false 4194304
  $state = Canonical ([string]$cfg.stateDir)
  Ordinary $state $true 0
  PrivateAcl $state $sid $false
  $lockFile = Join-Path $state 'agent.lock'
  Ordinary $lockFile $false 4096
  PrivateAcl $lockFile $sid $false
  $lockHash = (Get-FileHash -LiteralPath $lockFile -Algorithm SHA256).Hash
  $lock = Get-Content -LiteralPath $lockFile -Raw -ErrorAction Stop |
    ConvertFrom-Json -ErrorAction Stop
  Need ($lock.owner -is [string] -and
    $lock.owner -cmatch '\A[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\z')
  $procs = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -OperationTimeoutSec 5 -ErrorAction Stop)
  Need ($procs.Count -le 256)
  $matching = @($procs | Where-Object {
    $n = [string]$_.ExecutablePath
    $n.Length -ge 4 -and
      (ExactAgentCommand ([string]$_.CommandLine) $n $entry $cfgFile)
  })
  Need ($matching.Count -eq 1)
  $p = $matching[0]
  Need ([int64]$p.ProcessId -gt 4 -and $null -ne $p.CreationDate -and
    [int64]$lock.pid -eq [int64]$p.ProcessId)
  $node = Canonical ([string]$p.ExecutablePath)
  Need ((Split-Path -Leaf $node) -ieq 'node.exe')
  Ordinary $node $false 268435456
  $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -OperationTimeoutSec 5 -ErrorAction Stop
  Need ($owner.ReturnValue -eq 0 -and $owner.Sid -ceq $sid)
  $created = ([datetime]$p.CreationDate).ToUniversalTime()
  $lockTime = (Get-Item -LiteralPath $lockFile -Force).LastWriteTimeUtc
  Need ($lockTime -ge $created.AddSeconds(-2) -and
    $lockTime -le [datetime]::UtcNow.AddSeconds(2))
  $fresh = @(Get-CimInstance Win32_Process -Filter ("ProcessId = " + [int]$p.ProcessId) -OperationTimeoutSec 5 -ErrorAction Stop)
  Need ($fresh.Count -eq 1 -and
    [string]$fresh[0].CreationDate -ceq [string]$p.CreationDate -and
    [string]$fresh[0].ExecutablePath -ieq $node -and
    [string]$fresh[0].CommandLine -ceq [string]$p.CommandLine)
  Ordinary $lockFile $false 4096
  PrivateAcl $lockFile $sid $false
  Need ((Get-FileHash -LiteralPath $lockFile -Algorithm SHA256).Hash -ceq $lockHash)
  Ordinary $supFile $false 262144
  PrivateAcl $supFile $sid $true
  Need ((Get-FileHash -LiteralPath $supFile -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $expectedSupSha)
  Write-Output 'WINDOWS_AGENT_PROCESS_IDENTITY=CORRELATED_READ_ONLY'
  Write-Output 'WINDOWS_SIGNED_RUNTIME=NOT_ATTESTED'
  Write-Output 'WINDOWS_RESTART_AUTHORIZATION=NOT_GRANTED'
  Write-Output 'WINDOWS_AUTOMATIC_UPDATE=NOT_ACTIVATED'
} catch {
  Write-Output 'WINDOWS_AGENT_IDENTITY=UNVERIFIED'
  exit 2
}
`;

function fixedCommand(configFile, configSha256) {
  if (
    typeof configSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(configSha256) ||
    !isSafeAbsolutePath(configFile) ||
    !/^[A-Za-z]:\\/.test(configFile) ||
    configFile.includes("'") ||
    configFile.length > 260
  )
    throw new Error("WINDOWS_IDENTITY_PROBE_UNVERIFIED");
  const source = PROBE.replace(
    "__SUPERVISOR_CONFIG__",
    "'" + configFile + "'",
  ).replace("__CONFIG_SHA256__", configSha256);
  if (
    source.includes("__SUPERVISOR_CONFIG__") ||
    source.includes("__CONFIG_SHA256__")
  )
    throw new Error("WINDOWS_IDENTITY_PROBE_UNVERIFIED");
  const encoded = Buffer.from(source, "utf16le").toString("base64");
  if (encoded.length > 40000)
    throw new Error("WINDOWS_IDENTITY_PROBE_UNVERIFIED");
  return encoded;
}

// Fixed read-only local probe; never grants restart or update. A returned
// correlation does NOT attest the signed runtime image, service or journal.
// Run only for a separately admitted local Supervisor configuration.
export function createWindowsAgentIdentityObserver({
  configFile,
  config,
  configSha256,
  runner = runBounded,
  platform = process.platform,
  now = Date.now,
}) {
  if (
    platform !== "win32" ||
    !config ||
    typeof config.pipeName !== "string" ||
    !/^kmj-codebridge-supervisor-[a-z0-9-]{1,40}$/.test(config.pipeName) ||
    typeof runner !== "function"
  )
    return null;
  let encoded;
  try {
    encoded = fixedCommand(configFile, configSha256);
  } catch {
    return null;
  }
  let pending = false;
  let latest = null;
  const status = (state, ageMs = null) => ({
    state,
    observationAgeMs: ageMs,
    processIdentityCorrelated: state === "CORRELATED_READ_ONLY",
    signedRuntimeVerified: false,
    restartAuthorized: false,
    updateActivated: false,
  });
  return () => {
    const age = latest === null ? null : now() - latest.at;
    if (latest && age >= 0 && age <= 5000) return status(latest.state, age);
    if (!pending) {
      pending = true;
      Promise.resolve()
        .then(() =>
          runner(
            POWERSHELL,
            [
              "-NoLogo",
              "-NoProfile",
              "-NonInteractive",
              "-EncodedCommand",
              encoded,
            ],
            { timeoutMs: 12000, maxBytes: 4096 },
          ),
        )
        .then((result) => {
          const valid =
            result?.exitCode === 0 &&
            result.spawnFailed !== true &&
            result.timedOut !== true &&
            result.truncated !== true &&
            result.terminationUnverified !== true &&
            typeof result.output === "string" &&
            result.output.replaceAll("\r\n", "\n").trimEnd() === EXPECTED;
          latest = {
            state: valid ? "CORRELATED_READ_ONLY" : "UNVERIFIED",
            at: now(),
          };
        })
        .catch(() => {
          latest = { state: "UNVERIFIED", at: now() };
        })
        .finally(() => {
          pending = false;
        });
    }
    return status("OBSERVATION_PENDING");
  };
}

// Expose only public digest for deterministic source review, never local
// paths, process arguments, identity tokens or raw native output.
export const WINDOWS_IDENTITY_PROBE_SOURCE_SHA256 = createHash("sha256")
  .update(PROBE, "utf8")
  .digest("hex");
