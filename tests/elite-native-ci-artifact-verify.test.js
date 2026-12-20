import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { verifyEliteNativeCiArtifact } from "../scripts/production/elite-native-ci-artifact-verify.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const names = [
  "kmj-supervisor-v2.exe",
  "kmj-supervisorctl.exe",
  "NATIVE-MAIN-CANDIDATE.json",
];
const revision = "b5cfb5040788aff16a2ee6d971c296c8959a58b9";
const binaries = {
  supervisorExe: Buffer.alloc(1032, 0x41),
  ownerControlExe: Buffer.alloc(2077, 0x42),
};
function crc32(bytes) {
  let v = 0xffffffff;
  for (const b of bytes) {
    v ^= b;
    for (let i = 0; i < 8; i++)
      v = ((v >>> 1) ^ (v & 1 ? 0xedb88320 : 0)) >>> 0;
  }
  return (v ^ 0xffffffff) >>> 0;
}
function metadata(extra = {}) {
  return {
    schema: "kmj-native-v2-main-candidate-v1",
    repository: "kmjtechno/kmj-codebridge",
    sourceRef: "refs/heads/main",
    checkoutSha: revision,
    runId: "49775307743",
    runAttempt: "1",
    platform: "win32-x64",
    signed: false,
    ownerApproved: false,
    eligibleForSigning: false,
    installationAuthorized: false,
    activationVerified: false,
    components: [
      {
        name: names[0],
        bytes: binaries.supervisorExe.length,
        sha256: sha(binaries.supervisorExe),
      },
      {
        name: names[1],
        bytes: binaries.ownerControlExe.length,
        sha256: sha(binaries.ownerControlExe),
      },
    ],
    ...extra,
  };
}
function makeZip(meta = metadata(), options = {}) {
  const data = [
    binaries.supervisorExe,
    binaries.ownerControlExe,
    Buffer.from(JSON.stringify(meta)),
  ];
  const entries =
    options.entries ?? names.map((name, i) => ({ name, bytes: data[i] }));
  const local = [];
  const central = [];
  let offset = 0;
  for (const { name, bytes } of entries) {
    const filename = Buffer.from(name);
    const compressed = deflateRawSync(bytes);
    const crc = crc32(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(filename.length, 26);
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(compressed.length, 8);
    descriptor.writeUInt32LE(bytes.length, 12);
    local.push(header, filename, compressed, descriptor);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(0x0314, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(8, 8);
    record.writeUInt16LE(8, 10);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(compressed.length, 20);
    record.writeUInt32LE(bytes.length, 24);
    record.writeUInt16LE(filename.length, 28);
    record.writeUInt32LE(0x81b60000, 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, filename);
    offset += 30 + filename.length + compressed.length + 16;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
const approval = (zip) => ({
  revision,
  ciRunId: 49775307743,
  ciArtifactDigest: sha(zip),
});

test("exact main CI ZIP binds both staged executable preimages without signing", () => {
  const archive = makeZip();
  const verified = verifyEliteNativeCiArtifact(
    archive,
    approval(archive),
    binaries,
  );
  assert.equal(verified.artifactDigestVerified, true);
  assert.equal(verified.mainCommitAndRunVerified, true);
  assert.equal(verified.nativeBinaryContentVerified, true);
  assert.equal(verified.eliteSignatureVerified, false);
  assert.equal(verified.activationAuthorized, false);
});

test("wrong archive digest, CI run, revision, changed bytes and ZIP tampering reject", () => {
  const archive = makeZip();
  for (const scope of [
    { ...approval(archive), ciArtifactDigest: "0".repeat(64) },
    { ...approval(archive), ciRunId: 10 },
    { ...approval(archive), revision: "c".repeat(40) },
  ]) {
    assert.throws(
      () => verifyEliteNativeCiArtifact(archive, scope, binaries),
      /UNVERIFIED/,
    );
  }
  assert.throws(
    () =>
      verifyEliteNativeCiArtifact(archive, approval(archive), {
        ...binaries,
        supervisorExe: Buffer.alloc(1032, 0x44),
      }),
    /UNVERIFIED/,
  );
  const tampered = Buffer.from(archive);
  tampered[50] ^= 1;
  assert.throws(
    () => verifyEliteNativeCiArtifact(tampered, approval(archive), binaries),
    /UNVERIFIED/,
  );
});

test("candidate self-description cannot forge owner consent or activation", () => {
  for (const data of [
    { signed: true },
    { ownerApproved: true },
    { eligibleForSigning: true },
    { installationAuthorized: true },
    { activationVerified: true },
    { checkoutSha: "c".repeat(40) },
    { runId: "49775307744" },
    { sourceRef: "refs/heads/feature" },
    { repository: "outsider/repo" },
    {
      components: [
        { ...metadata().components[0], sha256: "a".repeat(64) },
        metadata().components[1],
      ],
    },
  ]) {
    const archive = makeZip(metadata(data));
    assert.throws(
      () => verifyEliteNativeCiArtifact(archive, approval(archive), binaries),
      /UNVERIFIED/,
    );
  }
});

test("duplicate ZIP members, injected archive paths and extra files reject", () => {
  for (const entries of [
    [
      { name: names[0], bytes: binaries.supervisorExe },
      { name: names[0], bytes: binaries.supervisorExe },
      { name: names[2], bytes: Buffer.from(JSON.stringify(metadata())) },
    ],
    [
      { name: names[0], bytes: binaries.supervisorExe },
      { name: names[1], bytes: binaries.ownerControlExe },
      { name: "../private", bytes: Buffer.from(JSON.stringify(metadata())) },
    ],
    [
      { name: names[0], bytes: binaries.supervisorExe },
      { name: names[1], bytes: binaries.ownerControlExe },
      { name: names[2], bytes: Buffer.from(JSON.stringify(metadata())) },
      { name: "extra", bytes: Buffer.from("unexpected") },
    ],
  ]) {
    const archive = makeZip(metadata(), { entries });
    assert.throws(
      () => verifyEliteNativeCiArtifact(archive, approval(archive), binaries),
      /UNVERIFIED/,
    );
  }
});
