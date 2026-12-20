#!/usr/bin/env node
// Privileged signer source: install ONLY after independent owner review as
// root-owned, SHA-pinned code outside a checkout. This script itself runs as
// the preexisting NONROOT kmjsigner account on KMJ-elite.
// It signs EXACT individually owner-approved reviewed-main CI bytes only.
// No auto grant, deployment, publication, Windows mutation or key export.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
// Load owner-reviewed helper only after checking its protected root-owned
// source and parents; never import executable signer code from a checkout.

const ROOT = "/usr/local/libexec/kmj-codebridge-elite-signer";
const IN = "/etc/kmj-codebridge-native-pair";
const INSTALL = ROOT + "/production/elite-native-pair-sign.mjs";
const PIN = "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const HASH = (x) => createHash("sha256").update(x).digest("hex");
function fail() {
  throw new Error("ELITE_NATIVE_PAIR_SIGNING_BLOCKED");
}
function safeDirs(file, uid, privateMode = false) {
  for (let parent = path.dirname(file); ; parent = path.dirname(parent)) {
    const st = fs.lstatSync(parent);
    if (
      !st.isDirectory() ||
      st.isSymbolicLink() ||
      (st.uid !== 0 && (!privateMode || st.uid !== uid)) ||
      st.mode & 0o022
    )
      fail();
    if (parent === "/") break;
  }
}
function held(file, uid, max, privateMode = false) {
  safeDirs(file, uid, privateMode);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const a = fs.fstatSync(fd, { bigint: true });
    if (
      !a.isFile() ||
      a.uid !== BigInt(uid) ||
      a.nlink !== 1n ||
      a.size < 1n ||
      a.size > BigInt(max) ||
      a.mode & (privateMode ? 0o077n : 0o022n)
    )
      fail();
    const out = Buffer.alloc(Number(a.size));
    let at = 0;
    while (at < out.length) {
      const n = fs.readSync(fd, out, at, out.length - at, at);
      if (n < 1) fail();
      at += n;
    }
    const b = fs.fstatSync(fd, { bigint: true });
    const c = fs.lstatSync(file, { bigint: true });
    if (
      [a.dev, a.ino, a.size, a.mtimeNs, a.ctimeNs].some(
        (x, i) => x !== [b.dev, b.ino, b.size, b.mtimeNs, b.ctimeNs][i],
      ) ||
      b.dev !== c.dev ||
      b.ino !== c.ino ||
      b.nlink !== 1n
    )
      fail();
    return out;
  } finally {
    fs.closeSync(fd);
  }
}
function parentSync(dir) {
  const fd = fs.openSync(
    dir,
    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
  );
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function writeOnce(file, bytes) {
  const fd = fs.openSync(
    file,
    fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      fs.constants.O_WRONLY |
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
function githubApi(endpoint, home) {
  // Only fixed GitHub REST routes constructed from exact signed approval
  // integers; no arbitrary shell, user URL, source checkout or token output.
  const p = spawnSync("/usr/bin/gh", ["api", "--method", "GET", endpoint], {
    cwd: "/",
    encoding: "utf8",
    timeout: 20000,
    maxBuffer: 65536,
    env: {
      HOME: home,
      PATH: "/usr/bin:/bin",
      LANG: "C",
      LC_ALL: "C",
      GH_TOKEN: process.env.GH_TOKEN ?? "",
    },
  });
  if (p.status !== 0 || p.error || !p.stdout || p.stdout.length > 65536) fail();
  return JSON.parse(p.stdout);
}
function releaseManifest(raw, signature, pem, archive, rev) {
  let m;
  try {
    m = JSON.parse(raw.toString("utf8"));
  } catch {
    fail();
  }
  if (
    m.schema !== 1 ||
    m.keyId !== "kmj-release-2026" ||
    m.product !== "KMJ CodeBridge" ||
    m.channel !== "stable" ||
    m.revision !== rev ||
    !Number.isSafeInteger(m.sequence) ||
    m.sequence < 1 ||
    m.nodeMajor !== 24 ||
    m.sha256 !== HASH(archive) ||
    m.bytes !== archive.length ||
    archive.length > 64 * 1024 * 1024 ||
    m.archive !==
      "https://kmjtechno.com/codebridge/releases/stable/" +
        rev +
        "/kmj-codebridge-" +
        m.version +
        "-" +
        rev.slice(0, 12) +
        ".tar.gz" ||
    Buffer.from(JSON.stringify(m, null, 2) + "\n").compare(raw) !== 0 ||
    !/^[A-Za-z0-9_-]{86}\n?$/.test(signature.toString("ascii"))
  )
    fail();
  const sigText = signature.toString("ascii").trim();
  const signatureBytes = Buffer.from(sigText, "base64url");
  if (
    signatureBytes.length !== 64 ||
    signatureBytes.toString("base64url") !== sigText ||
    !verify(null, raw, createPublicKey(pem), signatureBytes)
  )
    fail();
  return m;
}
async function main() {
  if (
    process.argv.length !== 2 ||
    process.platform !== "linux" ||
    os.hostname().toLowerCase().split(".")[0] !== "kmj-elite" ||
    os.userInfo().username !== "kmjsigner" ||
    process.getuid?.() === 0 ||
    process.getuid?.() === undefined ||
    process.versions.node.split(".")[0] !== "24" ||
    fileURLToPath(import.meta.url) !== INSTALL
  )
    fail();
  const uid = process.getuid();
  process.umask(0o077);
  // Root controls source and exact approval; signer cannot edit either.
  held(INSTALL, 0, 32768);
  held(ROOT + "/production/elite-native-pair-signing-gate.mjs", 0, 32768);
  held(ROOT + "/production/elite-native-ci-artifact-verify.mjs", 0, 32768);
  const {
    assessNativePairApproval,
    assessNativeMainCi,
    canonicalNativePairForElite,
  } = await import(
    pathToFileURL(ROOT + "/production/elite-native-pair-signing-gate.mjs").href
  );
  const { verifyEliteNativeCiArtifact } = await import(
    pathToFileURL(ROOT + "/production/elite-native-ci-artifact-verify.mjs").href
  );
  const read = (name, max) => held(IN + "/" + name, 0, max);
  const approvalBytes = read("approval.json", 4096);
  const approval = JSON.parse(approvalBytes.toString("utf8"));
  const files = {
    runtimeManifest: read("release-manifest.json", 65536),
    runtimeArchive: read("runtime-archive.bin", 64 * 1024 * 1024),
    supervisorExe: read("kmj-supervisor-v2.exe", 1024 * 1024),
    ownerControlExe: read("kmj-supervisorctl.exe", 1024 * 1024),
  };
  const archivedCiCandidate = read("ci-main-artifact.zip", 5 * 1024 * 1024);
  const detached = read("release-manifest.sig", 1024);
  const pem = read("owner-release-public.pem", 8192);
  const now = Math.floor(Date.now() / 1000);
  assessNativePairApproval(approval, files, now);
  const run = githubApi(
    "repos/kmjtechno/kmj-codebridge/actions/runs/" + approval.ciRunId,
    os.homedir(),
  );
  const artifact = githubApi(
    "repos/kmjtechno/kmj-codebridge/actions/artifacts/" + approval.ciArtifactId,
    os.homedir(),
  );
  assessNativeMainCi(run, artifact, approval);
  // Protected local copies MUST be the exact reviewed-main GitHub CI binaries,
  // not merely arbitrary files whose digests appeared in approval.json.
  verifyEliteNativeCiArtifact(archivedCiCandidate, approval, files);
  const publicKey = createPublicKey(pem);
  if (
    publicKey.asymmetricKeyType !== "ed25519" ||
    HASH(publicKey.export({ type: "spki", format: "der" })) !== PIN
  )
    fail();
  const rel = releaseManifest(
    files.runtimeManifest,
    detached,
    pem,
    files.runtimeArchive,
    approval.revision,
  );
  const raw = canonicalNativePairForElite(rel, {
    runtimeArchive: files.runtimeArchive,
    supervisorExe: files.supervisorExe,
    ownerControlExe: files.ownerControlExe,
  });
  const home = os.homedir();
  if (home === "/" || home === "/root" || home !== os.userInfo().homedir)
    fail();
  const policyPath = home + "/.config/kmj-codebridge/auto-sign-policy.json";
  const policyBytes = held(policyPath, uid, 8192, true);
  const policy = JSON.parse(policyBytes.toString("utf8"));
  const approvedDate = (s) =>
    typeof s === "string" && Number.isFinite(Date.parse(s));
  if (
    policy.schema !== 1 ||
    policy.enabled !== true ||
    policy.repo !== "kmjtechno/kmj-codebridge" ||
    policy.keyId !== "kmj-release-2026" ||
    policy.profile !== "owner-host-auto-sign-stable-only" ||
    policy.ownerConsent !== "AUTO_SIGN_REVIEWED_MAIN_ONLY" ||
    !approvedDate(policy.approvedAt) ||
    !approvedDate(policy.expiresAt) ||
    Date.now() < Date.parse(policy.approvedAt) ||
    Date.now() >= Date.parse(policy.expiresAt) ||
    !Number.isSafeInteger(policy.maxSequence) ||
    rel.sequence > policy.maxSequence ||
    !path.isAbsolute(policy.keyFile) ||
    !path.isAbsolute(policy.repoPath) ||
    fs.realpathSync(policy.keyFile) !== policy.keyFile ||
    fs.realpathSync(policy.repoPath) === policy.keyFile ||
    policy.keyFile.startsWith(fs.realpathSync(policy.repoPath) + "/")
  )
    fail();
  const out = home + "/.local/state/kmj-codebridge/native-pair-signatures";
  safeDirs(out + "/entry", uid, true);
  const st = fs.lstatSync(out);
  if (
    !st.isDirectory() ||
    st.isSymbolicLink() ||
    st.uid !== uid ||
    st.mode & 0o077
  )
    fail();
  // Revalidate exact approval and signed bytes immediately before key access.
  if (
    !held(IN + "/approval.json", 0, 4096).equals(approvalBytes) ||
    !held(IN + "/ci-main-artifact.zip", 0, 5 * 1024 * 1024).equals(
      archivedCiCandidate,
    ) ||
    !held(IN + "/release-manifest.json", 0, 65536).equals(
      files.runtimeManifest,
    ) ||
    !held(IN + "/runtime-archive.bin", 0, 64 * 1024 * 1024).equals(
      files.runtimeArchive,
    ) ||
    !held(IN + "/kmj-supervisor-v2.exe", 0, 1024 * 1024).equals(
      files.supervisorExe,
    ) ||
    !held(IN + "/kmj-supervisorctl.exe", 0, 1024 * 1024).equals(
      files.ownerControlExe,
    ) ||
    !held(policyPath, uid, 8192, true).equals(policyBytes)
  )
    fail();
  const privateBytes = held(policy.keyFile, uid, 8192, true);
  let key;
  try {
    key = createPrivateKey(privateBytes);
  } finally {
    privateBytes.fill(0);
  }
  if (
    key.asymmetricKeyType !== "ed25519" ||
    HASH(createPublicKey(key).export({ type: "spki", format: "der" })) !== PIN
  )
    fail();
  const signature = sign(null, raw, key).toString("base64url");
  if (!verify(null, raw, publicKey, Buffer.from(signature, "base64url")))
    fail();
  // Fail-closed create-only signer-controlled spool, no GitHub publication
  // and no automatic P520 install; a separate reviewed publisher is required.
  const dir = out + "/" + approval.revision;
  fs.mkdirSync(dir, { mode: 0o700 });
  parentSync(out);
  writeOnce(dir + "/native-pair.json", raw);
  writeOnce(dir + "/native-pair.sig", Buffer.from(signature, "ascii"));
  const receipt = Buffer.from(
    JSON.stringify({
      schema: 1,
      revision: approval.revision,
      sequence: rel.sequence,
      ciRunId: approval.ciRunId,
      ciArtifactId: approval.ciArtifactId,
      nativePairSha256: HASH(raw),
      supervisorExeSha256: HASH(files.supervisorExe),
      ownerControlExeSha256: HASH(files.ownerControlExe),
      eliteSignatureVerified: true,
      publicationVerified: false,
      p520ActivationVerified: false,
    }) + "\n",
  );
  writeOnce(dir + "/receipt.json", receipt);
  parentSync(dir);
  console.log("ELITE_NATIVE_PAIR=SIGNED_LOCAL");
  console.log("NATIVE_PAIR_SHA256=" + HASH(raw));
  console.log("PUBLICATION=NOT_ATTEMPTED");
  console.log("P520_ACTIVATION=NOT_ATTEMPTED");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch(() => {
    console.log("ELITE_NATIVE_PAIR=BLOCKED");
    process.exitCode = 2;
  });
}
