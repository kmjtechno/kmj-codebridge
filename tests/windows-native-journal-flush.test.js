import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  buildWindowsNativeJournalFlushCommand,
  verifyWindowsNativeJournalFlush,
  flushWindowsJournalSnapshot,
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
