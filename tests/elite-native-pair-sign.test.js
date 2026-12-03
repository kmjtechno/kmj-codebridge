import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  assessNativePairApproval,
  assessNativeMainCi,
  canonicalNativePairForElite,
} from "../scripts/production/elite-native-pair-signing-gate.mjs";
import { prepareWindowsNativePairManifestForSigning } from "../src/windows-native-pair-publication.js";
const rev = "a".repeat(40);
const hash = (x) => createHash("sha256").update(x).digest("hex");
function pe(tag) {
  const b = Buffer.alloc(256);
  b.writeUInt16LE(0x5a4d, 0);
  b.writeUInt32LE(64, 0x3c);
  b.writeUInt32LE(0x4550, 64);
  b.writeUInt16LE(0x8664, 68);
  b.writeUInt16LE(1, 70);
  b.writeUInt16LE(112, 84);
  b.writeUInt16LE(0x0002, 86);
  b.writeUInt16LE(0x20b, 88);
  b[255] = tag;
  return b;
}
const files = {
  runtimeManifest: Buffer.from("{}"),
  runtimeArchive: Buffer.from("runtime"),
  supervisorExe: pe(1),
  ownerControlExe: pe(2),
};
const approval = {
  schema: 1,
  consent: "OWNER_APPROVES_EXACT_NATIVE_PAIR_SIGNATURE",
  revision: rev,
  ciRunId: 47112019333,
  ciArtifactId: 15723926618,
  ciArtifactDigest: "e".repeat(64),
  runtimeManifestSha256: hash(files.runtimeManifest),
  runtimeArchiveSha256: hash(files.runtimeArchive),
  supervisorExeSha256: hash(files.supervisorExe),
  ownerControlExeSha256: hash(files.ownerControlExe),
  issuedAt: 100,
  expiresAt: 300,
};
const plan = {
  state: "NEW_SIGNED_RELEASE_CANDIDATE",
  sequence: 64,
  revision: rev,
  archiveSha256: hash(files.runtimeArchive),
  archiveBytes: files.runtimeArchive.length,
};
test("canonical native pair agrees byte-for-byte with independent production preflight", () => {
  const ours = canonicalNativePairForElite(
    {
      sequence: plan.sequence,
      revision: rev,
      sha256: plan.archiveSha256,
      bytes: plan.archiveBytes,
    },
    files,
  );
  const existing = prepareWindowsNativePairManifestForSigning(plan, {
    runtimeArchive: files.runtimeArchive,
    supervisorExe: files.supervisorExe,
    ownerControlExe: files.ownerControlExe,
  });
  assert.deepEqual(ours, existing.rawManifest);
});
test("exact root approval pins 4 inputs and expires, refusing mutable or missing data", () => {
  assert.equal(assessNativePairApproval(approval, files, 150), true);
  for (const patch of [
    { consent: "AUTO_SIGN_REVIEWED_MAIN_ONLY" },
    { ciRunId: 0 },
    { ciArtifactDigest: "0" },
    { issuedAt: 160 },
    { expiresAt: 150 },
    { runtimeArchiveSha256: "0".repeat(64) },
    { extra: true },
  ]) {
    assert.throws(() =>
      assessNativePairApproval({ ...approval, ...patch }, files, 150),
    );
  }
  assert.throws(() =>
    assessNativePairApproval(
      approval,
      {
        ...files,
        ownerControlExe: pe(3),
      },
      150,
    ),
  );
});
test("CI must be exact protected-main push and uploaded candidate digest", () => {
  const run = {
    id: approval.ciRunId,
    name: "CodeBridge CI",
    event: "push",
    head_branch: "main",
    head_sha: rev,
    status: "completed",
    conclusion: "success",
    repository: { full_name: "kmjtechno/kmj-codebridge" },
  };
  const artifact = {
    id: approval.ciArtifactId,
    workflow_run: { id: approval.ciRunId },
    name: "kmj-native-v2-main-candidate-" + rev,
    expired: false,
    digest: "sha256:" + approval.ciArtifactDigest,
  };
  assert.equal(assessNativeMainCi(run, artifact, approval), true);
  for (const patch of [
    { head_sha: "b".repeat(40) },
    { event: "pull_request" },
    { head_branch: "feature" },
    { conclusion: "failure" },
    { id: 1 },
  ]) {
    assert.throws(() =>
      assessNativeMainCi({ ...run, ...patch }, artifact, approval),
    );
  }
  for (const patch of [
    { digest: "sha256:" + "0".repeat(64) },
    { expired: true },
    { name: "kmj-native-v2-UNSIGNED-review-only" },
    { id: 123 },
  ]) {
    assert.throws(() =>
      assessNativeMainCi(run, { ...artifact, ...patch }, approval),
    );
  }
});
test("reject non PE executable, duplicated roles, invalid source archive", () => {
  assert.throws(() =>
    canonicalNativePairForElite(
      {
        sequence: 64,
        revision: rev,
        sha256: hash(files.runtimeArchive),
        bytes: files.runtimeArchive.length,
      },
      { ...files, supervisorExe: Buffer.alloc(256) },
    ),
  );
  assert.throws(() =>
    canonicalNativePairForElite(
      {
        sequence: 64,
        revision: rev,
        sha256: hash(files.runtimeArchive),
        bytes: files.runtimeArchive.length,
      },
      { ...files, ownerControlExe: files.supervisorExe },
    ),
  );
  assert.throws(() =>
    canonicalNativePairForElite(
      {
        sequence: 64,
        revision: rev,
        sha256: "0".repeat(64),
        bytes: files.runtimeArchive.length,
      },
      files,
    ),
  );
});
