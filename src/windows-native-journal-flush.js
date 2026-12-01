// Local owner updater only. Both manual and automatic activation must use
// the same protected journal. This bridge does NOT grant restart, replace a
// task or claim power-loss durability from a successful Windows file flush.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  appendWindowsUpdateJournalFile,
  readWindowsUpdateJournalFile,
} from "./windows-update-journal-storage.js";

const SCRIPT = fileURLToPath(
  new URL(
    "../scripts/windows/INSTALL-SIGNED-UPDATE-STATE.ps1",
    import.meta.url,
  ),
);
const SCRIPT_SHA256 =
  "d8ba27e68b278bc0e22d4dd4a30182dc94d10197fc54b5fd4bbdd0e7b3d5efa3";
const POWERSHELL =
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const SHA = /^[a-f0-9]{64}$/;

function requireDigest(value) {
  if (typeof value !== "string" || !SHA.test(value) || value.length !== 64)
    throw new Error("WINDOWS_NATIVE_JOURNAL_DIGEST_INVALID");
}

// Treat every path as data, including PowerShell's typographic quotes.
// The ASCII base64 alphabet cannot change the surrounding script grammar.
function encodedPath(value) {
  return (
    "[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" +
    Buffer.from(value, "utf16le").toString("base64") +
    "'))"
  );
}

// Build a small encoded command, not the full script: UTF-16 base64 of the
// reviewed native helper exceeds Windows' process command-line limit. Read
// the fixed release-relative script once inside the native process, hash the
// exact normalized ASCII bytes, then execute those same bytes in memory.
// Neither a gateway request nor a config file can choose the script or argv.
export function buildWindowsNativeJournalFlushCommand(
  privateRoot,
  expectedSha,
) {
  requireDigest(expectedSha);
  if (
    typeof privateRoot !== "string" ||
    privateRoot.length > 260 ||
    !/^[A-Za-z]:\\/.test(privateRoot) ||
    /[\u0000-\u001f<>:"|?*]/.test(privateRoot.slice(2)) ||
    path.win32.resolve(privateRoot) !== privateRoot ||
    path.win32.basename(privateRoot) !== "KMJ-CodeBridge-SignedUpdate"
  )
    throw new Error("WINDOWS_NATIVE_JOURNAL_ROOT_INVALID");
  const source = [
    "$ErrorActionPreference='Stop'",
    "$ProgressPreference='SilentlyContinue'",
    "$root=[IO.Path]::Combine([Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles),'KMJ-CodeBridge-SignedUpdate')",
    "if($root -cne " +
      encodedPath(privateRoot) +
      "){throw 'WINDOWS_NATIVE_JOURNAL_ROOT_MISMATCH'}",
    "$f=[IO.File]::Open(" +
      encodedPath(SCRIPT) +
      ",[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)",
    "try{",
    "if($f.Length -lt 1 -or $f.Length -gt 20000){throw 'WINDOWS_NATIVE_JOURNAL_HELPER_SIZE'}",
    "$bytes=New-Object byte[] ([int]$f.Length)",
    "$offset=0;while($offset -lt $bytes.Length){$n=$f.Read($bytes,$offset,$bytes.Length-$offset);if($n -le 0){throw 'WINDOWS_NATIVE_JOURNAL_HELPER_READ'};$offset+=$n}",
    "}finally{$f.Dispose()}",
    "foreach($b in $bytes){if($b -gt 127){throw 'WINDOWS_NATIVE_JOURNAL_HELPER_ENCODING'}}",
    "$source=[Text.Encoding]::ASCII.GetString($bytes).Replace([string][char]13+[char]10,[string][char]10)",
    "$sha=[Security.Cryptography.SHA256]::Create()",
    "try{$digest=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($source)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}",
    "if($digest -cne '" +
      SCRIPT_SHA256 +
      "'){throw 'WINDOWS_NATIVE_JOURNAL_HELPER_HASH'}",
    "& ([scriptblock]::Create($source)) -InspectJournal -ExpectedJournalSha256 '" +
      expectedSha +
      "' -FlushJournal -Confirm 'OWNER_APPROVES_PROTECTED_JOURNAL_FLUSH'",
  ].join("\n");
  const encoded = Buffer.from(source, "utf16le").toString("base64");
  if (encoded.length > 16000)
    throw new Error("WINDOWS_NATIVE_JOURNAL_COMMAND_TOO_LARGE");
  return [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    encoded,
  ];
}

// Only the exact bounded native helper receipt is accepted. No substring
// matching, extra output, failed child, duplicate marker or wrong snapshot.
export function verifyWindowsNativeJournalFlush(result, expectedSha) {
  requireDigest(expectedSha);
  const expected = [
    "WINDOWS_UPDATE_STATE_ROOT=EXISTING_PROTECTED",
    "WINDOWS_UPDATE_JOURNAL_NATIVE_FLUSH=PASS",
    "WINDOWS_UPDATE_JOURNAL_FLUSH_READBACK=PASS",
    "WINDOWS_UPDATE_JOURNAL_SNAPSHOT_SHA256=" + expectedSha,
    "WINDOWS_UPDATE_JOURNAL_SNAPSHOT=PASS_READ_ONLY",
    "WINDOWS_UPDATE_JOURNAL_ACL=PASS_READ_ONLY",
    "WINDOWS_UPDATE_JOURNAL_CONTENT=NOT_ATTESTED",
    "WINDOWS_UPDATE_JOURNAL_DURABILITY=NOT_ATTESTED",
    "WINDOWS_UPDATE_TASK=NOT_INSTALLED",
    "WINDOWS_UPDATE_RUNTIME=NOT_CHANGED",
    "WINDOWS_UPDATE_SIGNING=NOT_ATTEMPTED",
    "SECRET_OUTPUT=NONE",
  ].join("\n");
  if (
    result?.status !== 0 ||
    result.error ||
    result.signal ||
    typeof result.stdout !== "string" ||
    result.stdout.length > 4096 ||
    result.stderr !== "" ||
    result.stdout.replaceAll("\r\n", "\n").replace(/\n$/, "") !== expected
  )
    throw new Error("WINDOWS_NATIVE_JOURNAL_FLUSH_UNVERIFIED");
  return {
    snapshotSha256: expectedSha,
    nativeFlushVerified: true,
    nativeReadbackVerified: true,
    aclSnapshotVerified: true,
    durable: false,
    activationAttempted: false,
  };
}

export function flushWindowsJournalSnapshot(privateRoot, expectedSha) {
  if (process.platform !== "win32")
    throw new Error("WINDOWS_NATIVE_JOURNAL_PLATFORM_REQUIRED");
  const args = buildWindowsNativeJournalFlushCommand(privateRoot, expectedSha);
  const result = spawnSync(POWERSHELL, args, {
    shell: false,
    windowsHide: true,
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 4096,
    env: {
      SystemRoot: "C:\\Windows",
      windir: "C:\\Windows",
      PATH: "C:\\Windows\\System32",
      PSModulePath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules",
    },
  });
  return verifyWindowsNativeJournalFlush(result, expectedSha);
}

// The native owner transaction must already hold its exclusive protected
// lock. Flush the existing expected snapshot BEFORE appending to establish
// native root/file/lock admission. Flush the exact newly appended snapshot
// AFTER fsync. A failure leaves journal/lock untouched for reconciliation;
// do not retry or truncate, or infer authorization to stop an agent.
export function appendWindowsJournalWithNativeFlush(
  privateRoot,
  expectedSha,
  next,
) {
  flushWindowsJournalSnapshot(privateRoot, expectedSha);
  const appended = appendWindowsUpdateJournalFile(
    privateRoot,
    expectedSha,
    next,
  );
  const native = flushWindowsJournalSnapshot(privateRoot, appended.sha256);
  const after = readWindowsUpdateJournalFile(privateRoot);
  if (
    after.sha256 !== appended.sha256 ||
    after.records !== appended.records ||
    JSON.stringify(after.row) !== JSON.stringify(appended.row)
  )
    throw new Error("WINDOWS_NATIVE_JOURNAL_CHANGED");
  return { ...appended, ...native };
}
