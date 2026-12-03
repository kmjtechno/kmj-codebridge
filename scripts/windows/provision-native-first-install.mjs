import fs from "node:fs";
import path from "node:path";
import { createPublicKey } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseNativeOwnerGrant } from "../../src/windows-native-owner-grant.js";
import { inspectWindowsNativeWorkspace } from "../../src/windows-native-journal-flush.js";
import { provisionOfflineNativeFirstInstall } from "../../src/windows-native-first-install-provision.js";

const OWNER_PUBLIC_KEY = createPublicKey({
  key: Buffer.from(
    "302a300506032b6570032100" +
      "e4a6e5cca2d8bc7135170247382213b67e014c78f2f10003486294ffd1c7fbb1",
    "hex",
  ),
  format: "der",
  type: "spki",
}).export({ format: "pem", type: "spki" });

function reject() {
  throw new Error("WINDOWS_NATIVE_FIRST_INSTALL_INPUT_UNVERIFIED");
}

function readBounded(directory, name, max) {
  const file = path.join(directory, name);
  const before = fs.lstatSync(file, { bigint: true });
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1n ||
    before.size < 1n ||
    before.size > BigInt(max)
  )
    reject();
  const fd = fs.openSync(file, "r");
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (opened.ino !== before.ino || opened.dev !== before.dev) reject();
    const bytes = Buffer.alloc(Number(before.size));
    for (let offset = 0; offset < bytes.length; ) {
      const count = fs.readSync(
        fd,
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (count < 1) reject();
      offset += count;
    }
    const after = fs.fstatSync(fd, { bigint: true });
    const named = fs.lstatSync(file, { bigint: true });
    if (
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs ||
      after.nlink !== 1n ||
      named.ino !== after.ino ||
      named.dev !== after.dev ||
      named.nlink !== 1n ||
      named.size !== after.size ||
      named.mtimeNs !== after.mtimeNs
    )
      reject();
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function signature(bytes) {
  const value = bytes.toString("ascii").replace(/\r?\n$/, "");
  if (
    !/^[A-Za-z0-9_-]{86}$/.test(value) ||
    Buffer.from(value, "base64url").toString("base64url") !== value ||
    bytes.some((byte) => byte > 127)
  )
    reject();
  return value;
}

// Fixed bundle layout. All bytes are untrusted until the signed staging
// adapter verifies the pinned Elite key, owner grant and component digests.
export function readOfflineFirstInstallBundle(directory) {
  const read = (name, max) => readBounded(directory, name, max);
  const rawGrant = read("owner-enrollment.json", 2048);
  const grant = parseNativeOwnerGrant(rawGrant);
  const expected = {
    device: grant.device,
    project: grant.project,
    ownerSid: grant.ownerSid,
    enrollmentId: grant.enrollmentId,
    sequence: grant.sequence,
    revision: grant.revision,
    issuedAt: grant.issuedAt,
    expiresAt: grant.expiresAt,
  };
  return {
    scope: { device: grant.device, project: grant.project },
    trustedPublicKeyPem: OWNER_PUBLIC_KEY,
    ownerEvidence: {
      rawGrant,
      detachedSignature: signature(read("owner-enrollment.sig", 88)),
      expected,
    },
    releaseEvidence: {
      rawManifest: read("release-manifest.json", 65536),
      detachedSignature: signature(read("release-manifest.sig", 88)),
    },
    pairEvidence: {
      rawManifest: read("native-pair.json", 16384),
      detachedSignature: signature(read("native-pair.sig", 88)),
      artifacts: {
        runtimeArchive: read("runtime-archive.bin", 64 * 1024 * 1024),
        supervisorExe: read("kmj-supervisor-v2.exe", 1024 * 1024),
        ownerControlExe: read("kmj-supervisorctl.exe", 1024 * 1024),
      },
    },
  };
}

// Run only from an independently verified reviewed release with trusted
// Node 24/npm, as the elevated enrolled owner. No gateway/RPC exposure.
// This is a dormant provisioning entrypoint, not a live activation tool.
async function main() {
  if (
    process.platform !== "win32" ||
    process.arch !== "x64" ||
    process.versions.node.split(".")[0] !== "24" ||
    process.argv.length !== 3 ||
    process.argv[2] !== "--owner-approves-dormant-provision"
  )
    reject();
  const programFiles = process.env.ProgramFiles;
  if (typeof programFiles !== "string" || !path.isAbsolute(programFiles))
    reject();
  const root = path.join(programFiles, "KMJ-CodeBridge-SignedUpdate");
  inspectWindowsNativeWorkspace(root);
  const directory = path.join(root, "downloads", "native-first-install");
  const stat = fs.lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    fs.realpathSync.native(directory).toLowerCase() !== directory.toLowerCase()
  )
    reject();
  const receipt = await provisionOfflineNativeFirstInstall(
    root,
    readOfflineFirstInstallBundle(directory),
  );
  console.log(JSON.stringify(receipt));
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main().catch(() => {
    console.log("WINDOWS_NATIVE_FIRST_INSTALL=BLOCKED");
    process.exitCode = 2;
  });
}
