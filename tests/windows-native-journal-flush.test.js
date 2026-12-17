import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withWindowsUpdateLock } from "../src/windows-update-lock.js";
import {
  buildWindowsNativeJournalFlushCommand,
  verifyWindowsNativeJournalFlush,
  flushWindowsJournalSnapshot,
  appendWindowsJournalWithNativeFlush,
  buildWindowsNativeCandidateInspectionCommand,
  buildWindowsNativeWorkspaceInspectionCommand,
  verifyWindowsNativeCandidateInspection,
  verifyWindowsNativeWorkspaceInspection,
} from "../src/windows-native-journal-flush.js";

const root = "C:\\Program Files\\KMJ-CodeBridge-SignedUpdate";
const digest = "a".repeat(64);

function receipt(sha = digest) {
  return [
    "WINDOWS_UPDATE_STATE_ROOT=EXISTING_PROTECTED",
    "WINDOWS_UPDATE_JOURNAL_NATIVE_FLUSH=PASS",
    "WINDOWS_UPDATE_JOURNAL_FLUSH_READBACK=PASS",
    "WINDOWS_UPDATE_JOURNAL_SNAPSHOT_SHA256=" + sha,
    "WINDOWS_UPDATE_JOURNAL_SNAPSHOT=PASS_READ_ONLY",
    "WINDOWS_UPDATE_JOURNAL_ACL=PASS_READ_ONLY",
    "WINDOWS_UPDATE_JOURNAL_CONTENT=NOT_ATTESTED",
    "WINDOWS_UPDATE_JOURNAL_DURABILITY=NOT_ATTESTED",
    "WINDOWS_UPDATE_TASK=NOT_INSTALLED",
    "WINDOWS_UPDATE_RUNTIME=NOT_CHANGED",
    "WINDOWS_UPDATE_SIGNING=NOT_ATTEMPTED",
    "SECRET_OUTPUT=NONE",
    "",
  ].join("\r\n");
}

test("native journal append requires its exact live transaction-lock capability", async (t) => {
  const privateRoot = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "cb-native-journal-lock-"),
  );
  t.after(() => fs.rmSync(privateRoot, { recursive: true, force: true }));
  const append = (capability, sha = digest) =>
    appendWindowsJournalWithNativeFlush(privateRoot, sha, {}, capability);
  for (const forged of [undefined, null, {}, Object.freeze({})]) {
    assert.throws(
      () => append(forged),
      /WINDOWS_UPDATE_LOCK_OWNERSHIP_REQUIRED/,
    );
  }
  assert.deepEqual(fs.readdirSync(privateRoot), []);

  let expired;
  await withWindowsUpdateLock(privateRoot, (capability) => {
    expired = capability;
    assert.throws(
      () => append({}),
      /WINDOWS_UPDATE_LOCK_OWNERSHIP_REQUIRED/,
    );
    assert.throws(
      () =>
        appendWindowsJournalWithNativeFlush(
          path.dirname(privateRoot),
          digest,
          {},
          capability,
        ),
      /WINDOWS_UPDATE_LOCK_OWNERSHIP_REQUIRED/,
    );
    // The real owning capability passes the lock gate and reaches bounded
    // native digest admission, with no PowerShell call or journal write.
    assert.throws(
      () => append(capability, "not-a-digest"),
      /WINDOWS_NATIVE_JOURNAL_DIGEST_INVALID/,
    );
    assert.deepEqual(fs.readdirSync(privateRoot), [
      "update-transaction.lock",
    ]);
  });
  assert.throws(
    () => append(expired),
    /WINDOWS_UPDATE_LOCK_OWNERSHIP_REQUIRED/,
  );
  assert.deepEqual(fs.readdirSync(privateRoot), []);
});

test("native command pins the actual reviewed helper, not caller scripts", () => {
  const args = buildWindowsNativeJournalFlushCommand(root, digest);
  assert.deepEqual(args.slice(0, 4), [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
  ]);
  assert.equal(args.length, 5);
  assert.ok(args[4].length < 16000);
  const command = Buffer.from(args[4], "base64").toString("utf16le");
  const helper = fs
    .readFileSync(
      new URL(
        "../scripts/windows/INSTALL-SIGNED-UPDATE-STATE.ps1",
        import.meta.url,
      ),
      "ascii",
    )
    .replaceAll("\r\n", "\n");
  assert.ok(
    command.includes(createHash("sha256").update(helper).digest("hex")),
  );
  assert.match(command, /GetFolderPath/);
  assert.match(command, /\[scriptblock\]::Create\(\$source\)/);
  assert.match(command, /-InspectJournal -ExpectedJournalSha256/);
  assert.match(command, /-FlushJournal -Confirm/);
  assert.ok(!args.includes("-ExecutionPolicy"));
});

test("native command rejects noncanonical roots and unsafe digest arguments", () => {
  for (const bad of [
    "relative\\KMJ-CodeBridge-SignedUpdate",
    "C:\\other\\..\\KMJ-CodeBridge-SignedUpdate",
    "C:\\Program Files\\other",
    "\\\\server\\share\\KMJ-CodeBridge-SignedUpdate",
    "C:\\Program Files\\KMJ-CodeBridge-SignedUpdate\\",
    "C:\\bad|name\\KMJ-CodeBridge-SignedUpdate",
  ]) {
    assert.throws(() => buildWindowsNativeJournalFlushCommand(bad, digest));
  }
  for (const bad of ["bad", digest + "\n", digest + "'; exit 0", null]) {
    assert.throws(() => buildWindowsNativeJournalFlushCommand(root, bad));
  }
});

test("native flush receipt is exact and does not claim power-loss durability", () => {
  const valid = { status: 0, stdout: receipt(), stderr: "" };
  assert.deepEqual(verifyWindowsNativeJournalFlush(valid, digest), {
    snapshotSha256: digest,
    nativeFlushVerified: true,
    nativeReadbackVerified: true,
    aclSnapshotVerified: true,
    durable: false,
    activationAttempted: false,
  });
  for (const result of [
    { ...valid, status: 1 },
    { ...valid, error: new Error("timeout") },
    { ...valid, signal: "SIGTERM" },
    { ...valid, stderr: "warning" },
    { ...valid, stdout: receipt("b".repeat(64)) },
    { ...valid, stdout: receipt() + "extra\n" },
    { ...valid, stdout: receipt().replace("FLUSH=PASS", "FLUSH=FAIL") },
    {
      ...valid,
      stdout: receipt().replace("DURABILITY=NOT_ATTESTED", "DURABILITY=PASS"),
    },
  ]) {
    assert.throws(() => verifyWindowsNativeJournalFlush(result, digest));
  }
});

test(
  "native flush refuses non-Windows hosts",
  {
    skip: process.platform === "win32",
  },
  () => {
    assert.throws(() => flushWindowsJournalSnapshot(root, digest));
  },
);

test(
  "Windows PowerShell parses the generated native command without running it",
  { skip: process.platform !== "win32" },
  () => {
    const encoded = buildWindowsNativeJournalFlushCommand(root, digest)[4];
    const probe =
      "$s=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" +
      encoded +
      "'));$t=$null;$e=$null;" +
      "[System.Management.Automation.Language.Parser]::ParseInput($s,[ref]$t,[ref]$e)|Out-Null;" +
      "if($e.Count -ne 0){exit 1}";
    const result = spawnSync(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", probe],
      { timeout: 15000, encoding: "utf8" },
    );
    assert.equal(result.status, 0);
  },
);

test("native path data cannot alter PowerShell grammar", () => {
  const special = "C:\\Owner's \u2019 workspace\\KMJ-CodeBridge-SignedUpdate";
  const command = Buffer.from(
    buildWindowsNativeJournalFlushCommand(special, digest)[4],
    "base64",
  ).toString("utf16le");
  assert.ok(!command.includes(special));
  assert.ok(
    command.includes(Buffer.from(special, "utf16le").toString("base64")),
  );
  assert.match(command, /GetString\(\[Convert\]::FromBase64String\('/);
});

test(
  "Windows executes real protected journal flush and rejects stale snapshot and missing lock",
  { skip: process.platform !== "win32" },
  (t) => {
    const helperPath = fileURLToPath(
      new URL(
        "../scripts/windows/INSTALL-SIGNED-UPDATE-STATE.ps1",
        import.meta.url,
      ),
    );
    const helper64 = Buffer.from(helperPath, "utf16le").toString("base64");
    // No production state. Dot-source the reviewed helper's in-memory ACL
    // contract, then exercise its actual native function in a unique fixture.
    const probe = [
      "$ErrorActionPreference='Stop'",
      "$ProgressPreference='SilentlyContinue'",
      "$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')",
      "Import-Module -Name ([IO.Path]::Combine($PSHOME,'Modules','Microsoft.PowerShell.Security','Microsoft.PowerShell.Security.psd1')) -ErrorAction Stop",
      "function FixtureDigest([string]$file){$sha=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($file)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}}",
      "$me=[Security.Principal.WindowsIdentity]::GetCurrent()",
      "$principal=[Security.Principal.WindowsPrincipal]::new($me)",
      "if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){exit 77}",
      "$helper=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" +
        helper64 +
        "'))",
      ". $helper -CheckAclContract",
      "$temp=[IO.Path]::GetTempPath()",
      "$fixture=[IO.Path]::Combine($temp,'kmj-native-journal-fixture-'+[guid]::NewGuid().ToString('N'))",
      "if([IO.Directory]::Exists($fixture) -or [IO.File]::Exists($fixture)){throw 'FIXTURE_COLLISION'}",
      "$created=$false",
      "try{",
      "[void][IO.Directory]::CreateDirectory($fixture,(New-ProtectedAcl));$created=$true",
      "$lock=[IO.Path]::Combine($fixture,'update-transaction.lock')",
      "[void][IO.Directory]::CreateDirectory($lock,(New-ProtectedAcl))",
      "$journal=[IO.Path]::Combine($fixture,'update-journal.jsonl')",
      "[IO.File]::WriteAllBytes($journal,[Text.Encoding]::ASCII.GetBytes('native-fixture'))",
      "$info=[IO.FileInfo]::new($journal)",
      "$expected=FixtureDigest $journal",
      "$fileAcl=$info.GetAccessControl();$fileAcl.SetOwner($adminSid);$info.SetAccessControl($fileAcl)",
      "if((Assert-StageTree ([IO.DirectoryInfo]::new($fixture))) -ne 3){throw 'FIXTURE_STAGE_ACL_COUNT'}",
      "$actual=Assert-JournalSnapshot $info $expected $true",
      "if($actual -cne $expected){throw 'FIXTURE_FLUSH_MISMATCH'}",
      "$rejected=$false;try{[void](Assert-JournalSnapshot $info ('0'*64) $true)}catch{if($_.Exception.Message -ceq 'WINDOWS_UPDATE_JOURNAL_SNAPSHOT_MISMATCH'){$rejected=$true}}",
      "if(-not $rejected){throw 'FIXTURE_STALE_DIGEST_ACCEPTED'}",
      "[IO.Directory]::Delete($lock,$false)",
      "$rejected=$false;try{[void](Assert-JournalSnapshot $info $expected $true)}catch{if($_.Exception.Message -ceq 'WINDOWS_UPDATE_STATE_PATH_UNTRUSTED'){$rejected=$true}}",
      "if(-not $rejected){throw 'FIXTURE_MISSING_LOCK_ACCEPTED'}",
      "if((FixtureDigest $journal) -cne $expected){throw 'FIXTURE_CONTENT_CHANGED'}",
      "Write-Output 'WINDOWS_NATIVE_JOURNAL_FIXTURE=PASS'",
      "}finally{if($created){[IO.Directory]::Delete($fixture,$true)}}",
    ].join("\n");
    const result = spawnSync(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(probe, "utf16le").toString("base64"),
      ],
      {
        timeout: 30000,
        encoding: "utf8",
        maxBuffer: 8192,
        env: {
          ...process.env,
          PSModulePath:
            "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules",
        },
      },
    );
    if (result.status === 77 && !process.env.CI) {
      t.skip(
        "Native protected fixture requires an elevated local test session",
      );
      return;
    }
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /WINDOWS_NATIVE_JOURNAL_FIXTURE=PASS/);
  },
);

test("native candidate and workspace inspection admit only fixed operations", () => {
  const name = "candidate-" + "a".repeat(40) + "-ABC123";
  const command = (args) => Buffer.from(args[4], "base64").toString("utf16le");
  const candidate = command(
    buildWindowsNativeCandidateInspectionCommand(root, name),
  );
  assert.ok(candidate.endsWith("-InspectCandidate '" + name + "'"));
  assert.ok(candidate.includes("Microsoft.PowerShell.Security.psd1"));
  assert.ok(!candidate.includes("-Apply"));
  assert.ok(
    command(buildWindowsNativeWorkspaceInspectionCommand(root)).endsWith(
      "-PrepareWorkspace",
    ),
  );
  for (const bad of [name + "\n", "../" + name, name + "'; exit 0", "other"]) {
    assert.throws(() =>
      buildWindowsNativeCandidateInspectionCommand(root, bad),
    );
  }
});

test("native ACL receipts reject missing protection and extra output", () => {
  const name = "candidate-" + "a".repeat(40) + "-ABC123";
  const unchanged = [
    "WINDOWS_UPDATE_TASK=NOT_INSTALLED",
    "WINDOWS_UPDATE_RUNTIME=NOT_CHANGED",
    "WINDOWS_UPDATE_SIGNING=NOT_ATTEMPTED",
    "SECRET_OUTPUT=NONE",
    "",
  ];
  const workspace = [
    "WINDOWS_UPDATE_STATE_ROOT=EXISTING_PROTECTED",
    "WINDOWS_UPDATE_WORKSPACE_DOWNLOADS=EXISTING_PROTECTED",
    "WINDOWS_UPDATE_WORKSPACE_STAGES=EXISTING_PROTECTED",
    "WINDOWS_UPDATE_WORKSPACE_NPM-CACHE=EXISTING_PROTECTED",
    "WINDOWS_UPDATE_NPM_CACHE_CONTENT=NOT_ATTESTED",
    ...unchanged,
  ].join("\r\n");
  const candidate = [
    "WINDOWS_UPDATE_STATE_ROOT=EXISTING_PROTECTED",
    "WINDOWS_UPDATE_STAGE_ACL=PASS_READ_ONLY",
    "WINDOWS_UPDATE_STAGE_OBJECTS=3",
    "WINDOWS_UPDATE_STAGE_CONTENT_IDENTITY=NOT_ATTESTED",
    "WINDOWS_UPDATE_RUNTIME_PREFLIGHT=NOT_ATTEMPTED",
    ...unchanged,
  ].join("\r\n");
  const result = (stdout) => ({ status: 0, stdout, stderr: "" });
  assert.deepEqual(verifyWindowsNativeWorkspaceInspection(result(workspace)), {
    workspaceAclSnapshotVerified: true,
    cacheContentVerified: false,
    activationAttempted: false,
  });
  assert.deepEqual(
    verifyWindowsNativeCandidateInspection(result(candidate), name),
    {
      candidateName: name,
      stageObjects: 3,
      stageAclSnapshotVerified: true,
      runtimePreflightVerified: false,
      activationAttempted: false,
    },
  );
  assert.throws(() =>
    verifyWindowsNativeWorkspaceInspection(
      result(workspace.replace("STAGES=EXISTING_PROTECTED", "STAGES=ABSENT")),
    ),
  );
  for (const bad of [
    candidate.replace("OBJECTS=3", "OBJECTS=10002"),
    candidate.replace("ACL=PASS_READ_ONLY", "ACL=FAIL"),
    candidate.replace("PREFLIGHT=NOT_ATTEMPTED", "PREFLIGHT=PASS"),
    candidate + "extra\n",
  ]) {
    assert.throws(() =>
      verifyWindowsNativeCandidateInspection(result(bad), name),
    );
  }
});
