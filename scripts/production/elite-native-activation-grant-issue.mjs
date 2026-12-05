#!/usr/bin/env node
// Privileged *release* authority stays on KMJ-elite, never on P520.
// This fixed root-installed source issues ONLY an exact owner-approved
// single-purpose SCM activation grant. It never creates or starts an MSI
// transaction, invokes the Windows agent, or copies the private signing key.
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
const APPROVED = "/etc/kmj-codebridge-native-activation";
const FINGERPRINT =
  "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const reject = () => {
  throw new Error("ELITE_NATIVE_ACTIVATION_GRANT_BLOCKED");
};

function admitAncestors(file, uid, priv = false) {
  if (!path.isAbsolute(file) || path.resolve(file) !== file) reject();
  for (let p = path.dirname(file); ; p = path.dirname(p)) {
    const st = fs.lstatSync(p);
    if (
      !st.isDirectory() ||
      st.isSymbolicLink() ||
      (st.uid !== 0 && (!priv || st.uid !== uid)) ||
      st.mode & 0o022
    )
      reject();
    if (p === "/") break;
  }
}
function readProtected(file, uid, max, priv = false) {
  admitAncestors(file, uid, priv);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const first = fs.fstatSync(fd, { bigint: true });
    if (
      !first.isFile() ||
      first.uid !== BigInt(uid) ||
      first.nlink !== 1n ||
      first.size < 1n ||
      first.size > BigInt(max) ||
      (first.mode & BigInt(priv ? 0o077 : 0o022)) !== 0n
    )
      reject();
    const result = Buffer.alloc(Number(first.size));
    for (let pos = 0; pos < result.length;) {
      const got = fs.readSync(fd, result, pos, result.length - pos, pos);
      if (got <= 0) reject();
      pos += got;
    }
    const last = fs.fstatSync(fd, { bigint: true });
    const named = fs.lstatSync(file, { bigint: true });
    if (
      first.dev !== last.dev ||
      first.ino !== last.ino ||
      first.size !== last.size ||
      first.mtimeNs !== last.mtimeNs ||
      first.ctimeNs !== last.ctimeNs ||
      last.dev !== named.dev ||
      last.ino !== named.ino ||
      last.size !== named.size ||
      named.nlink !== 1n
    )
      reject();
    return result;
  } finally {
    fs.closeSync(fd);
  }
}
function writeNew(filename, bytes) {
  const fd = fs.openSync(
    filename,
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
function flushDirectory(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
async function main() {
  if (
    process.argv.length !== 2 ||
    process.platform !== "linux" ||
    os.hostname().toLowerCase().split(".")[0] !== "kmj-elite" ||
    os.userInfo().username !== "kmjsigner" ||
    process.getuid() === 0 ||
    process.versions.node.split(".")[0] !== "24" ||
    fileURLToPath(import.meta.url) !==
      ROOT + "/production/elite-native-activation-grant-issue.mjs"
  )
    reject();
  process.umask(0o077);
  const uid = process.getuid();
  readProtected(fileURLToPath(import.meta.url), 0, 65536);
  const dependencies = [
    ROOT + "/src/windows-native-activation-grant.js",
    ROOT + "/src/windows-native-activation-approval.js",
    ROOT + "/src/windows-native-signed-pair.js",
  ];
  for (const file of dependencies) readProtected(file, 0, 65536);
  const { verifyExactNativeActivationApproval } = await import(
    pathToFileURL(dependencies[1]).href
  );
  const { verifyWindowsNativeActivationGrant } = await import(
    pathToFileURL(dependencies[0]).href
  );
  const approved = (name, max) => readProtected(APPROVED + "/" + name, 0, max);
  const approval = approved("approval.json", 4096);
  const raw = approved("activation-grant.json", 4096);
  const msi = approved("first-start.msi", 32 * 1024 * 1024);
  const pem = approved("owner-release-public.pem", 8192).toString("utf8");
  const now = Math.floor(Date.now() / 1000);
  verifyExactNativeActivationApproval(approval, raw, msi, now);
  const grant = JSON.parse(raw.toString("utf8"));
  const policyFile =
    os.homedir() + "/.config/kmj-codebridge/auto-sign-policy.json";
  const policyRaw = readProtected(policyFile, uid, 8192, true);
  const policy = JSON.parse(policyRaw.toString("utf8"));
  if (
    policy.repo !== "kmjtechno/kmj-codebridge" ||
    policy.keyId !== "kmj-release-2026" ||
    typeof policy.keyFile !== "string" ||
    !path.isAbsolute(policy.keyFile) ||
    fs.realpathSync(policy.keyFile) !== policy.keyFile ||
    typeof policy.repoPath !== "string" ||
    !path.isAbsolute(policy.repoPath) ||
    policy.keyFile.startsWith(fs.realpathSync(policy.repoPath) + "/")
  )
    reject();
  const out =
    os.homedir() + "/.local/state/kmj-codebridge/native-activation-grants";
  // Root must pre-create this directory with signer ownership and 0700.
  // Create only the fixed signer-owned output directory, never a parent
  // path or an owner-selected location. No key or enrollment is generated.
  admitAncestors(out, uid, true);
  try {
    fs.mkdirSync(out, { mode: 0o700 });
    flushDirectory(path.dirname(out));
  } catch (error) {
    if (error?.code !== "EEXIST") reject();
  }
  const st = fs.lstatSync(out);
  if (
    !st.isDirectory() ||
    st.isSymbolicLink() ||
    st.uid !== uid ||
    (st.mode & 0o077) !== 0
  )
    reject();
  const slot = out + "/" + sha256(raw);
  // Refuse replacement/reissue of a consumed activation grant.
  fs.mkdirSync(slot, { mode: 0o700 });
  flushDirectory(out);
  if (
    !approved("approval.json", 4096).equals(approval) ||
    !approved("activation-grant.json", 4096).equals(raw) ||
    !approved("first-start.msi", 32 * 1024 * 1024).equals(msi) ||
    !readProtected(policyFile, uid, 8192, true).equals(policyRaw) ||
    Math.floor(Date.now() / 1000) >= grant.expiresAt
  )
    reject();
  const secret = readProtected(policy.keyFile, uid, 8192, true);
  let privateKey;
  try {
    privateKey = createPrivateKey(secret);
  } finally {
    secret.fill(0);
  }
  if (
    privateKey.asymmetricKeyType !== "ed25519" ||
    sha256(
      createPublicKey(privateKey).export({
        type: "spki",
        format: "der",
      }),
    ) !== FINGERPRINT
  )
    reject();
  const signature = sign(null, raw, privateKey).toString("base64url");
  const expected = {
    device: grant.device,
    project: grant.project,
    ownerSid: grant.ownerSid,
    sequence: grant.sequence,
    revision: grant.revision,
    journalSha256: grant.journalSha256,
    nativePairManifestSha256: grant.nativePairManifestSha256,
    msiSha256: grant.msiSha256,
    msiBytes: grant.msiBytes,
  };
  verifyWindowsNativeActivationGrant(
    raw,
    signature,
    pem,
    expected,
    Math.floor(Date.now() / 1000),
  );
  writeNew(slot + "/activation-grant.json", raw);
  writeNew(slot + "/activation-grant.sig", Buffer.from(signature, "ascii"));
  flushDirectory(slot);
  if (
    !readProtected(slot + "/activation-grant.json", uid, 4096, true).equals(
      raw,
    ) ||
    readProtected(slot + "/activation-grant.sig", uid, 86, true).toString(
      "ascii",
    ) !== signature
  )
    reject();
  console.log("ELITE_NATIVE_ACTIVATION_GRANT=ISSUED_LOCAL");
  console.log("ELITE_ACTIVATION_GRANT_SHA256=" + sha256(raw));
  console.log("MSI_ACTIVATION=NOT_ATTEMPTED");
  console.log("P520_LIVE=NO");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch(() => {
    console.log("ELITE_NATIVE_ACTIVATION_GRANT=BLOCKED");
    process.exitCode = 2;
  });
}
