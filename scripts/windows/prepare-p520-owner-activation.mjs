import fs from "node:fs";
import path from "node:path";
import { createHash, createPublicKey } from "node:crypto";
import { enrolledAgentSchema } from "../../src/config.js";
import { requestRenewal } from "../../src/renewal.js";
import { OWNER_ADMIN_RENEWAL_URL } from "../../src/owner-admin-activation.js";
import {
  downloadPinnedHttpsBytes,
  downloadVerifiedReleaseArchive,
  verifyReleaseManifest,
} from "../../src/update.js";
import { inspectWindowsRuntimeArchive } from "../../src/windows-runtime-archive.js";

const DEVICE = "kmj-kmj-calibration-studio-desktop-5fvjmet";
const PROJECT = "kmj-calibration-studio";

// Only the original and owner-declared migrated checkout are admitted.
// Never derive a new scope from a caller-supplied arbitrary directory.
export function approvedP520ProjectRoot(value) {
  if (typeof value !== "string") return false;
  return ["D:\\KMJ Calibration Studio", "F:\\KMJ Calibration Studio"].some(
    (root) => root.toLowerCase() === value.toLowerCase(),
  );
}

const RELEASE_FEED = "https://kmjtechno.com/codebridge/releases/stable";
const RELEASE_KID = "kmj-release-2026";
const RELEASE_KEY_FINGERPRINT =
  "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";

export async function verifyInstalledSignedRuntime({
  runtime,
  revision,
  releaseKey,
  fetchBytes = downloadPinnedHttpsBytes,
  archiveDownload = downloadVerifiedReleaseArchive,
  workDir,
}) {
  requireFact(
    process.platform === "win32" &&
      /^[a-f0-9]{40}$/.test(revision) &&
      typeof runtime === "string" &&
      path.win32.isAbsolute(runtime) &&
      path.win32.normalize(runtime) === runtime,
  );
  requireFact(
    typeof workDir === "string" &&
      path.win32.isAbsolute(workDir) &&
      path.win32.normalize(workDir) === workDir &&
      fs.lstatSync(workDir).isDirectory() &&
      !fs.lstatSync(workDir).isSymbolicLink(),
  );
  let publicKey;
  try {
    publicKey = createPublicKey(releaseKey);
  } catch {
    throw new Error("OWNER_RELEASE_KEY_UNTRUSTED");
  }
  requireFact(
    publicKey.asymmetricKeyType === "ed25519" &&
      createHash("sha256")
        .update(publicKey.export({ type: "spki", format: "der" }))
        .digest("hex") === RELEASE_KEY_FINGERPRINT,
  );
  const prefix = RELEASE_FEED + "/" + revision;
  const [raw, rawSignature] = await Promise.all([
    fetchBytes(prefix + "/release-manifest.json", { maxBytes: 65536 }),
    fetchBytes(prefix + "/release-manifest.sig", { maxBytes: 1024 }),
  ]);
  const signature = rawSignature.toString("ascii").trim();
  const manifest = verifyReleaseManifest(raw, signature, {
    [RELEASE_KID]: publicKey.export({ type: "spki", format: "pem" }),
  });
  requireFact(
    manifest.channel === "stable" &&
      manifest.keyId === RELEASE_KID &&
      manifest.revision === revision &&
      manifest.nodeMajor === 24 &&
      manifest.archive.startsWith(prefix + "/") &&
      manifest.bytes <= 64 * 1024 * 1024,
  );
  // Release archives exceed the 1 MiB metadata API limit. Reuse the
  // already-audited bounded, DNS-pinned downloader with verified SHA-256.
  // The native wrapper independently validates workDir as owner-private.
  const downloaded = await archiveDownload(manifest, workDir);
  let inspected;
  try {
    const archive = fs.readFileSync(downloaded.path);
    inspected = inspectWindowsRuntimeArchive(archive, manifest);
  } finally {
    fs.unlinkSync(downloaded.path);
  }
  const expected = new Map();
  const rootPrefix = inspected.root + "/";
  for (const entry of inspected.entries) {
    if (entry.directory || !entry.name.startsWith(rootPrefix)) continue;
    const relative = entry.name.slice(rootPrefix.length);
    if (
      relative.startsWith("src/") ||
      relative.startsWith("scripts/") ||
      relative === "package.json" ||
      relative === "package-lock.json"
    ) {
      requireFact(!expected.has(relative));
      expected.set(relative, entry.data);
    }
  }
  requireFact(expected.size > 5);
  const actual = new Set();
  for (const rootName of ["src", "scripts"]) {
    const dirs = [rootName];
    while (dirs.length > 0) {
      const rel = dirs.pop();
      const directory = path.join(runtime, ...rel.split("/"));
      const stat = fs.lstatSync(directory);
      requireFact(stat.isDirectory() && !stat.isSymbolicLink());
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        requireFact(
          !entry.isSymbolicLink() &&
            (entry.isDirectory() || entry.isFile()) &&
            !entry.name.includes("\\"),
        );
        const child = rel + "/" + entry.name;
        if (entry.isDirectory()) dirs.push(child);
        else actual.add(child);
        requireFact(actual.size + dirs.length <= 20000);
      }
    }
  }
  for (const relative of ["package.json", "package-lock.json"]) {
    actual.add(relative);
  }
  requireFact(actual.size === expected.size);
  for (const relative of actual) {
    const file = path.join(runtime, ...relative.split("/"));
    const stat = fs.lstatSync(file);
    const bytes = expected.get(relative);
    requireFact(
      stat.isFile() &&
        !stat.isSymbolicLink() &&
        Buffer.isBuffer(bytes) &&
        bytes.length === stat.size &&
        fs.readFileSync(file).equals(bytes),
    );
  }
  return { revision, sequence: manifest.sequence, sourceMatched: true };
}

function requireFact(ok) {
  if (!ok) throw new Error("OWNER_ACTIVATION_PREPARE_DENIED");
}

// The native owner-only wrapper verifies the protected NTFS ACLs and creates
// the two empty staging files with exclusive ownership before calling this
// module. This module never replaces agent.json or restarts the agent.
export async function prepareOwnerActivation({
  configText,
  keysText,
  keysSha256,
  expectedStateDir,
  expectedProjectRoot,
  fetchImpl,
  now,
}) {
  requireFact(
    /^[a-f0-9]{64}$/.test(keysSha256) &&
      createHash("sha256").update(keysText).digest("hex") === keysSha256,
  );
  const cfg = JSON.parse(configText);
  enrolledAgentSchema.parse(cfg);
  requireFact(
    cfg.id === DEVICE &&
      cfg.license.mode === "free" &&
      new URL(cfg.gateway).href === "https://kmjtechno.com/" &&
      cfg.projects.length === 1 &&
      cfg.projects[0].id === PROJECT &&
      path.resolve(cfg.projects[0].root).toLowerCase() ===
        expectedProjectRoot.toLowerCase() &&
      path.resolve(cfg.stateDir).toLowerCase() ===
        expectedStateDir.toLowerCase() &&
      typeof cfg.token === "string" &&
      cfg.token.length >= 32 &&
      cfg.token.length <= 4096 &&
      !cfg.gatewayTokenFile,
  );
  const keys = JSON.parse(keysText);
  requireFact(
    keys &&
      typeof keys === "object" &&
      !Array.isArray(keys) &&
      Object.keys(keys).length >= 1 &&
      Object.keys(keys).length <= 8,
  );
  for (const [kid, pem] of Object.entries(keys)) {
    requireFact(
      /^[A-Za-z0-9_-]{1,128}$/.test(kid) &&
        typeof pem === "string" &&
        pem.startsWith("-----BEGIN PUBLIC KEY-----") &&
        !pem.includes("PRIVATE KEY") &&
        createPublicKey(pem).asymmetricKeyType === "ed25519",
    );
  }
  const renewal = {
    endpoint: OWNER_ADMIN_RENEWAL_URL,
    credential: cfg.token,
    intervalSeconds: 3600,
  };
  const { token, claims } = await requestRenewal(
    renewal,
    keys,
    { tenant: cfg.tenant, device: cfg.id },
    -1,
    { fetch: fetchImpl, now },
  );
  requireFact(
    claims.state === "ACTIVE" &&
      claims.owner_unlimited === true &&
      claims.limits.concurrent_jobs === 16 &&
      claims.limits.devices === 2147483647 &&
      ["read", "write", "execute"].every((f) => claims.features.includes(f)),
  );
  const updated = {
    ...cfg,
    license: {
      mode: "signed",
      tokenFile: path.join(cfg.stateDir, "owner-admin-entitlement.jws"),
      keys,
      renewal,
      fallbackToFree: false,
    },
  };
  enrolledAgentSchema.parse(updated);
  return {
    config: JSON.stringify(updated, null, 2) + "\n",
    token: token + "\n",
  };
}

function writeStage(file, value) {
  const info = fs.lstatSync(file);
  requireFact(info.isFile() && info.nlink === 1 && info.size === 0);
  const fd = fs.openSync(file, "r+");
  try {
    const opened = fs.fstatSync(fd);
    requireFact(
      opened.isFile() &&
        opened.nlink === 1 &&
        opened.size === 0 &&
        opened.ino === info.ino &&
        opened.dev === info.dev,
    );
    fs.writeFileSync(fd, value, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
) {
  try {
    requireFact(process.platform === "win32" && process.argv.length === 11);
    const [
      cfgFile,
      keysFile,
      pin,
      configStage,
      leaseStage,
      runtime,
      revision,
      releaseKeyFile,
      expectedProjectRoot,
    ] = process.argv.slice(2);
    const base = path.join(
      process.env.LOCALAPPDATA,
      "KMJ-CodeBridge",
      "private",
      "devices",
      DEVICE,
    );
    const state = path.join(base, "state");
    requireFact(
      path.resolve(cfgFile).toLowerCase() ===
        path.join(base, "agent.json").toLowerCase() &&
        path.dirname(path.resolve(configStage)).toLowerCase() ===
          base.toLowerCase() &&
        path.dirname(path.resolve(leaseStage)).toLowerCase() ===
          state.toLowerCase(),
    );
    requireFact(path.win32.isAbsolute(runtime));
    requireFact(approvedP520ProjectRoot(expectedProjectRoot));
    await verifyInstalledSignedRuntime({
      runtime,
      revision,
      releaseKey: fs.readFileSync(releaseKeyFile, "utf8"),
      workDir: state,
    });
    const prepared = await prepareOwnerActivation({
      configText: fs.readFileSync(cfgFile, "utf8").replace(/^\uFEFF/, ""),
      keysText: fs.readFileSync(keysFile, "utf8"),
      keysSha256: pin,
      expectedStateDir: state,
      expectedProjectRoot,
    });
    writeStage(leaseStage, prepared.token);
    writeStage(configStage, prepared.config);
    console.log("OWNER_SIGNED_STAGE=PASS");
  } catch {
    console.error("OWNER_SIGNED_STAGE=BLOCKED");
    process.exitCode = 2;
  }
}
