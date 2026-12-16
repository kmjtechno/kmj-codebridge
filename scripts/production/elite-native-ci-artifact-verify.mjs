import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";

const HASH = (bytes) => createHash("sha256").update(bytes).digest("hex");
const NAMES = [
  "kmj-supervisor-v2.exe",
  "kmj-supervisorctl.exe",
  "NATIVE-MAIN-CANDIDATE.json",
];
const LIMITS = [1024 * 1024, 1024 * 1024, 4096];
const DIGEST = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;

function reject() {
  throw new Error("ELITE_NATIVE_CI_ARTIFACT_UNVERIFIED");
}
function requireSpan(bytes, offset, length) {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset + length > bytes.length
  )
    reject();
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++)
      crc = ((crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// The reviewed main workflow emits exactly these three ordinary files.
// Never extract to disk, follow symlinks, accept ZIP64, paths, duplicate
// members, appended data, gaps, size amplification or encrypted entries.
function exactThreeMembers(archive) {
  if (
    !Buffer.isBuffer(archive) ||
    archive.length < 22 ||
    archive.length > 5 * 1024 * 1024
  )
    reject();
  const end = archive.length - 22;
  if (
    archive.readUInt32LE(end) !== 0x06054b50 ||
    archive.readUInt16LE(end + 4) !== 0 ||
    archive.readUInt16LE(end + 6) !== 0 ||
    archive.readUInt16LE(end + 8) !== 3 ||
    archive.readUInt16LE(end + 10) !== 3 ||
    archive.readUInt16LE(end + 20) !== 0
  )
    reject();
  const centralLength = archive.readUInt32LE(end + 12);
  const centralStart = archive.readUInt32LE(end + 16);
  if (centralStart < 30 || centralStart + centralLength !== end) reject();
  let offset = centralStart;
  const entries = [];
  for (let i = 0; i < 3; i++) {
    requireSpan(archive, offset, 46);
    if (archive.readUInt32LE(offset) !== 0x02014b50) reject();
    const flags = archive.readUInt16LE(offset + 8);
    const method = archive.readUInt16LE(offset + 10);
    const crc = archive.readUInt32LE(offset + 16);
    const compressed = archive.readUInt32LE(offset + 20);
    const uncompressed = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const disk = archive.readUInt16LE(offset + 34);
    const attrs = archive.readUInt32LE(offset + 38);
    const localOffset = archive.readUInt32LE(offset + 42);
    if (
      nameLength !== NAMES[i].length ||
      extraLength !== 0 ||
      commentLength !== 0 ||
      disk !== 0 ||
      (flags !== 0 && flags !== 8) ||
      method !== 8 ||
      uncompressed < 1 ||
      uncompressed > LIMITS[i] ||
      compressed < 1 ||
      compressed > LIMITS[i] ||
      (attrs >>> 16) >>> 12 !== 8
    )
      reject();
    requireSpan(archive, offset + 46, nameLength);
    const name = archive.toString(
      "ascii",
      offset + 46,
      offset + 46 + nameLength,
    );
    if (name !== NAMES[i]) reject();
    entries.push({
      name,
      flags,
      method,
      crc,
      compressed,
      uncompressed,
      localOffset,
    });
    offset += 46 + nameLength;
  }
  if (
    offset !== end ||
    entries.some((e, i) => i > 0 && e.localOffset <= entries[i - 1].localOffset)
  )
    reject();
  let next = 0;
  const members = new Map();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.localOffset !== next) reject();
    requireSpan(archive, next, 30 + e.name.length);
    if (
      archive.readUInt32LE(next) !== 0x04034b50 ||
      archive.readUInt16LE(next + 6) !== e.flags ||
      archive.readUInt16LE(next + 8) !== e.method ||
      archive.readUInt16LE(next + 26) !== e.name.length ||
      archive.readUInt16LE(next + 28) !== 0 ||
      archive.toString("ascii", next + 30, next + 30 + e.name.length) !== e.name
    )
      reject();
    const start = next + 30 + e.name.length;
    requireSpan(archive, start, e.compressed);
    let data;
    try {
      data = inflateRawSync(archive.subarray(start, start + e.compressed), {
        maxOutputLength: LIMITS[i],
      });
    } catch {
      reject();
    }
    if (data.length !== e.uncompressed || crc32(data) !== e.crc) reject();
    next = start + e.compressed;
    if (e.flags === 8) {
      requireSpan(archive, next, 16);
      if (
        archive.readUInt32LE(next) !== 0x08074b50 ||
        archive.readUInt32LE(next + 4) !== e.crc ||
        archive.readUInt32LE(next + 8) !== e.compressed ||
        archive.readUInt32LE(next + 12) !== e.uncompressed
      )
        reject();
      next += 16;
    } else if (
      archive.readUInt32LE(e.localOffset + 14) !== e.crc ||
      archive.readUInt32LE(e.localOffset + 18) !== e.compressed ||
      archive.readUInt32LE(e.localOffset + 22) !== e.uncompressed
    ) {
      reject();
    }
    members.set(e.name, data);
  }
  if (next !== centralStart) reject();
  return members;
}

// GitHub artifact metadata by itself cannot prove the bytes independently
// staged for signing. Verify the exact ZIP digest, pinned main/run identity
// and byte-for-byte copies of BOTH exe inputs before accessing private keys.
// This neither approves signing nor authorizes publication/activation.
export function verifyEliteNativeCiArtifact(archive, approval, binaries) {
  if (
    !approval ||
    !DIGEST.test(approval.ciArtifactDigest ?? "") ||
    !REVISION.test(approval.revision ?? "") ||
    !Number.isSafeInteger(approval.ciRunId) ||
    approval.ciRunId < 1 ||
    !Buffer.isBuffer(archive) ||
    HASH(archive) !== approval.ciArtifactDigest ||
    !Buffer.isBuffer(binaries?.supervisorExe) ||
    !Buffer.isBuffer(binaries?.ownerControlExe)
  )
    reject();
  const members = exactThreeMembers(archive);
  let manifest;
  try {
    manifest = JSON.parse(
      members.get("NATIVE-MAIN-CANDIDATE.json").toString("utf8"),
    );
  } catch {
    reject();
  }
  if (
    manifest.schema !== "kmj-native-v2-main-candidate-v1" ||
    manifest.repository !== "kmjtechno/kmj-codebridge" ||
    manifest.sourceRef !== "refs/heads/main" ||
    manifest.checkoutSha !== approval.revision ||
    manifest.runId !== String(approval.ciRunId) ||
    !/^[1-9]\d{0,5}$/.test(manifest.runAttempt ?? "") ||
    manifest.platform !== "win32-x64" ||
    manifest.signed !== false ||
    manifest.ownerApproved !== false ||
    manifest.eligibleForSigning !== false ||
    manifest.installationAuthorized !== false ||
    manifest.activationVerified !== false ||
    !Array.isArray(manifest.components) ||
    manifest.components.length !== 2
  )
    reject();
  const binaryNames = [
    ["kmj-supervisor-v2.exe", "supervisorExe"],
    ["kmj-supervisorctl.exe", "ownerControlExe"],
  ];
  for (let i = 0; i < binaryNames.length; i++) {
    const [name, key] = binaryNames[i];
    const data = members.get(name);
    const record = manifest.components[i];
    if (
      !record ||
      record.name !== name ||
      record.bytes !== data.length ||
      record.sha256 !== HASH(data) ||
      !data.equals(binaries[key])
    )
      reject();
  }
  return {
    artifactDigestVerified: true,
    mainCommitAndRunVerified: true,
    nativeBinaryContentVerified: true,
    eliteSignatureVerified: false,
    activationAuthorized: false,
  };
}
