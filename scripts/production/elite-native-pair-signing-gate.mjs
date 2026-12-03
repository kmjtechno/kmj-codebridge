import { createHash } from "node:crypto";
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const CONSENT = "OWNER_APPROVES_EXACT_NATIVE_PAIR_SIGNATURE";
const HASH = (bytes) => createHash("sha256").update(bytes).digest("hex");
const expectedKeys = [
  "schema",
  "consent",
  "revision",
  "ciRunId",
  "ciArtifactId",
  "ciArtifactDigest",
  "runtimeManifestSha256",
  "runtimeArchiveSha256",
  "supervisorExeSha256",
  "ownerControlExeSha256",
  "issuedAt",
  "expiresAt",
];
function fail() {
  throw new Error("ELITE_NATIVE_PAIR_SIGNING_BLOCKED");
}
export function assessNativePairApproval(p, files, now) {
  if (
    !p ||
    Array.isArray(p) ||
    typeof p !== "object" ||
    Object.keys(p).sort().join("|") !== [...expectedKeys].sort().join("|") ||
    p.schema !== 1 ||
    p.consent !== CONSENT ||
    !SHA.test(p.revision ?? "") ||
    !Number.isSafeInteger(p.ciRunId) ||
    p.ciRunId < 1 ||
    !Number.isSafeInteger(p.ciArtifactId) ||
    p.ciArtifactId < 1 ||
    !DIGEST.test(p.ciArtifactDigest ?? "") ||
    !Number.isSafeInteger(p.issuedAt) ||
    !Number.isSafeInteger(p.expiresAt) ||
    !Number.isSafeInteger(now) ||
    now < p.issuedAt ||
    now >= p.expiresAt ||
    p.expiresAt - p.issuedAt > 86400 ||
    !DIGEST.test(p.runtimeManifestSha256 ?? "") ||
    !DIGEST.test(p.runtimeArchiveSha256 ?? "") ||
    !DIGEST.test(p.supervisorExeSha256 ?? "") ||
    !DIGEST.test(p.ownerControlExeSha256 ?? "") ||
    !Buffer.isBuffer(files?.runtimeManifest) ||
    !Buffer.isBuffer(files?.runtimeArchive) ||
    !Buffer.isBuffer(files?.supervisorExe) ||
    !Buffer.isBuffer(files?.ownerControlExe) ||
    HASH(files.runtimeManifest) !== p.runtimeManifestSha256 ||
    HASH(files.runtimeArchive) !== p.runtimeArchiveSha256 ||
    HASH(files.supervisorExe) !== p.supervisorExeSha256 ||
    HASH(files.ownerControlExe) !== p.ownerControlExeSha256
  )
    fail();
  return true;
}
export function assessNativeMainCi(run, artifact, approval) {
  if (
    run?.repository?.full_name !== "kmjtechno/kmj-codebridge" ||
    run.name !== "CodeBridge CI" ||
    run.event !== "push" ||
    run.head_branch !== "main" ||
    run.head_sha !== approval.revision ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    run.id !== approval.ciRunId ||
    artifact?.id !== approval.ciArtifactId ||
    artifact?.workflow_run?.id !== approval.ciRunId ||
    artifact?.name !== "kmj-native-v2-main-candidate-" + approval.revision ||
    artifact?.expired !== false ||
    artifact?.digest !== "sha256:" + approval.ciArtifactDigest
  )
    fail();
  return true;
}
export function canonicalNativePairForElite(release, artifacts) {
  if (
    !release ||
    !SHA.test(release.revision ?? "") ||
    !Number.isSafeInteger(release.sequence) ||
    release.sequence < 1 ||
    !artifacts ||
    !Buffer.isBuffer(artifacts.runtimeArchive) ||
    !Buffer.isBuffer(artifacts.supervisorExe) ||
    !Buffer.isBuffer(artifacts.ownerControlExe)
  )
    fail();
  const components = {};
  for (const name of ["runtimeArchive", "supervisorExe", "ownerControlExe"]) {
    const bytes = artifacts[name];
    if (
      bytes.length < 1 ||
      bytes.length >
        (name === "runtimeArchive" ? 64 * 1024 * 1024 : 1024 * 1024)
    )
      fail();
    if (name !== "runtimeArchive") {
      if (bytes.length < 128 || bytes.readUInt16LE(0) !== 0x5a4d) fail();
      const off = bytes.readUInt32LE(0x3c);
      if (
        off < 64 ||
        off > bytes.length - 26 ||
        bytes.readUInt32LE(off) !== 0x4550 ||
        bytes.readUInt16LE(off + 4) !== 0x8664 ||
        bytes.readUInt16LE(off + 6) < 1 ||
        bytes.readUInt16LE(off + 20) < 112 ||
        bytes.readUInt16LE(off + 20) > bytes.length - off - 24 ||
        bytes.readUInt16LE(off + 24) !== 0x20b ||
        !(bytes.readUInt16LE(off + 22) & 0x0002) ||
        bytes.readUInt16LE(off + 22) & 0x2000
      )
        fail();
    }
    components[name] = { sha256: HASH(bytes), bytes: bytes.length };
  }
  if (
    components.supervisorExe.sha256 === components.ownerControlExe.sha256 ||
    components.runtimeArchive.sha256 !== release.sha256 ||
    components.runtimeArchive.bytes !== release.bytes
  )
    fail();
  return Buffer.from(
    JSON.stringify({
      schema: 1,
      keyId: "kmj-release-2026",
      platform: "win32-x64",
      sequence: release.sequence,
      revision: release.revision,
      components,
    }),
    "utf8",
  );
}
