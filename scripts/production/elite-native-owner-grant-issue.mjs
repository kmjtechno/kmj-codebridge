#!/usr/bin/env node
// Install independently reviewed source and dependencies as root-owned
// read-only files under the fixed Elite trust root. Never run from a checkout.
// No remote arguments, arbitrary message signing, key export or deployment.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
} from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = "/usr/local/libexec/kmj-codebridge-elite-signer";
const APPROVAL = "/etc/kmj-codebridge-native-owner";
const PIN = "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const NEED = "OWNER_APPROVES_EXACT_NATIVE_ENROLLMENT";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = () => {
  throw new Error("ELITE_NATIVE_OWNER_GRANT_BLOCKED");
};

export function validateNativeGrantApproval(
  approval,
  grant,
  runtime,
  pair,
  now,
) {
  if (
    !approval ||
    Object.keys(approval).sort().join(",") !==
      "consent,grantSha256,nativePairSha256,runtimeManifestSha256,schema" ||
    approval.schema !== 1 ||
    approval.consent !== NEED ||
    !Buffer.isBuffer(grant) ||
    !Buffer.isBuffer(runtime) ||
    !Buffer.isBuffer(pair) ||
    approval.grantSha256 !== sha256(grant) ||
    approval.runtimeManifestSha256 !== sha256(runtime) ||
    approval.nativePairSha256 !== sha256(pair) ||
    !Number.isSafeInteger(now) ||
    now < 1
  )
    fail();
  return true;
}

function trustedDirectories(file, uid, privateMode = false) {
  if (!path.isAbsolute(file) || path.resolve(file) !== file) fail();
  for (let p = path.dirname(file); ; p = path.dirname(p)) {
    const st = fs.lstatSync(p);
    if (
      !st.isDirectory() ||
      st.isSymbolicLink() ||
      (st.uid !== 0 && (!privateMode || st.uid !== uid)) ||
      st.mode & 0o022
    )
      fail();
    if (p === "/") break;
  }
}

function readProtected(file, uid, max, privateMode = false) {
  trustedDirectories(file, uid, privateMode);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    if (
      !before.isFile() ||
      before.uid !== BigInt(uid) ||
      before.nlink !== 1n ||
      before.size < 1n ||
      before.size > BigInt(max) ||
      before.mode & (privateMode ? 0o077n : 0o022n)
    )
      fail();
    const bytes = Buffer.alloc(Number(before.size));
    let pos = 0;
    while (pos < bytes.length) {
      const n = fs.readSync(fd, bytes, pos, bytes.length - pos, pos);
      if (n < 1) fail();
      pos += n;
    }
    const after = fs.fstatSync(fd, { bigint: true });
    const named = fs.lstatSync(file, { bigint: true });
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      after.dev !== named.dev ||
      after.ino !== named.ino ||
      after.nlink !== 1n
    )
      fail();
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function writeNew(file, bytes) {
  const fd = fs.openSync(
    file,
    fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      fs.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function syncDirectory(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

async function issue() {
  if (
    process.argv.length !== 2 ||
    process.platform !== "linux" ||
    os.hostname().toLowerCase().split(".")[0] !== "kmj-elite" ||
    os.userInfo().username !== "kmjsigner" ||
    !process.getuid() ||
    process.versions.node.split(".")[0] !== "24" ||
    fileURLToPath(import.meta.url) !==
      ROOT + "/production/elite-native-owner-grant-issue.mjs"
  )
    fail();
  process.umask(0o077);
  const uid = process.getuid();
  const modules = [
    "src/windows-native-owner-grant.js",
    "src/windows-native-signed-pair.js",
    "verify-signed-owner-release.mjs",
  ];
  // Static imports above are builtins only. Admit every local dependency
  // before loading code; root-owned installed copies, never checkout files.
  readProtected(fileURLToPath(import.meta.url), 0, 65536);
  for (const module of modules) {
    readProtected(ROOT + "/" + module, 0, 65536);
  }
  const {
    parseNativeOwnerGrant,
    prepareNativeOwnerGrantForSigning,
    verifyNativeOwnerGrant,
  } = await import(pathToFileURL(ROOT + "/" + modules[0]).href);
  const { verifyWindowsNativeSignedPair } = await import(
    pathToFileURL(ROOT + "/" + modules[1]).href
  );
  const { verifyOwnerSignedPair } = await import(
    pathToFileURL(ROOT + "/" + modules[2]).href
  );

  const approved = (name, max) => readProtected(APPROVAL + "/" + name, 0, max);
  const approvalBytes = approved("approval.json", 4096);
  const approval = JSON.parse(approvalBytes.toString("utf8"));
  const grant = approved("owner-enrollment.json", 2048);
  const runtime = approved("release-manifest.json", 65536);
  const runtimeSig = approved("release-manifest.sig", 1024);
  const pair = approved("native-pair.json", 16384);
  const pairSig = approved("native-pair.sig", 86).toString("ascii");
  const pubPem = approved("owner-release-public.pem", 8192).toString("utf8");
  const now = Math.floor(Date.now() / 1000);
  validateNativeGrantApproval(approval, grant, runtime, pair, now);
  const parsed = parseNativeOwnerGrant(grant);
  const release = verifyOwnerSignedPair({
    manifestBytes: runtime,
    signatureBytes: runtimeSig,
    publicKeyPem: pubPem,
    revision: parsed.revision,
  });
  const runtimeRow = JSON.parse(runtime.toString("utf8"));
  if (
    release.sequence !== parsed.sequence ||
    runtimeRow.bytes > 64 * 1024 * 1024
  )
    fail();
  const plan = {
    state: "NEW_SIGNED_RELEASE_CANDIDATE",
    sequence: release.sequence,
    revision: release.revision,
    archiveSha256: runtimeRow.sha256,
    archiveBytes: runtimeRow.bytes,
  };
  verifyWindowsNativeSignedPair(pair, pairSig, pubPem, plan);
  const request = {
    device: parsed.device,
    project: parsed.project,
    ownerSid: parsed.ownerSid,
    enrollmentId: parsed.enrollmentId,
    sequence: parsed.sequence,
    revision: parsed.revision,
    issuedAt: parsed.issuedAt,
    expiresAt: parsed.expiresAt,
  };
  const prepared = prepareNativeOwnerGrantForSigning(
    request,
    request,
    plan,
    now,
  );
  if (!prepared.raw.equals(grant)) fail();

  // Separate root approval above is the only grant-specific authorization.
  // Reuse the existing protected signer key location; never copy a key,
  // accept a caller path, or interpret stable auto-sign as grant consent.
  const home = os.homedir();
  if (home === "/" || home === "/root" || home !== os.userInfo().homedir)
    fail();
  const policyPath = home + "/.config/kmj-codebridge/auto-sign-policy.json";
  const policyBytes = readProtected(policyPath, uid, 8192, true);
  const policy = JSON.parse(policyBytes.toString("utf8"));
  if (
    policy.repo !== "kmjtechno/kmj-codebridge" ||
    policy.keyId !== "kmj-release-2026" ||
    typeof policy.keyFile !== "string" ||
    typeof policy.repoPath !== "string" ||
    !path.isAbsolute(policy.repoPath) ||
    !path.isAbsolute(policy.keyFile) ||
    fs.realpathSync(policy.keyFile) !== policy.keyFile ||
    fs.realpathSync(policy.repoPath) === policy.keyFile ||
    policy.keyFile.startsWith(fs.realpathSync(policy.repoPath) + "/")
  )
    fail();

  // Root must provision this fixed private signer-owned directory first.
  const out = home + "/.local/state/kmj-codebridge/native-owner-grants";
  trustedDirectories(out + "/entry", uid, true);
  const st = fs.lstatSync(out);
  if (!st.isDirectory() || st.uid !== uid || st.mode & 0o077) fail();
  // Never overwrite an issued or partially issued enrollment ID. A failed
  // issue retains its unique directory for explicit owner investigation.
  const slot = out + "/" + parsed.enrollmentId;
  fs.mkdirSync(slot, { mode: 0o700 });
  syncDirectory(out);
  // Re-read exact root approval and policy immediately before key access.
  if (
    !approved("approval.json", 4096).equals(approvalBytes) ||
    !approved("owner-enrollment.json", 2048).equals(grant) ||
    !approved("release-manifest.json", 65536).equals(runtime) ||
    !approved("native-pair.json", 16384).equals(pair) ||
    !readProtected(policyPath, uid, 8192, true).equals(policyBytes)
  )
    fail();
  const time = Math.floor(Date.now() / 1000);
  prepareNativeOwnerGrantForSigning(request, request, plan, time);
  const keyBytes = readProtected(policy.keyFile, uid, 8192, true);
  let privateKey;
  try {
    privateKey = createPrivateKey(keyBytes);
  } finally {
    keyBytes.fill(0);
  }
  if (
    privateKey.asymmetricKeyType !== "ed25519" ||
    sha256(
      createPublicKey(privateKey).export({ type: "spki", format: "der" }),
    ) !== PIN
  )
    fail();
  const signature = sign(null, grant, privateKey).toString("base64url");
  verifyNativeOwnerGrant(grant, signature, pubPem, request, time);
  writeNew(slot + "/owner-enrollment.json", grant);
  writeNew(slot + "/owner-enrollment.sig", Buffer.from(signature, "ascii"));
  syncDirectory(slot);
  if (
    !readProtected(slot + "/owner-enrollment.json", uid, 2048, true).equals(
      grant,
    ) ||
    readProtected(slot + "/owner-enrollment.sig", uid, 86, true).toString(
      "ascii",
    ) !== signature
  )
    fail();
  console.log("ELITE_NATIVE_OWNER_GRANT=ISSUED_LOCAL");
  console.log("ELITE_NATIVE_OWNER_GRANT_SHA256=" + prepared.grantSha256);
  console.log("P520_ACTIVATION=NOT_ATTEMPTED");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  issue().catch(() => {
    console.log("ELITE_NATIVE_OWNER_GRANT=BLOCKED");
    process.exitCode = 2;
  });
}
