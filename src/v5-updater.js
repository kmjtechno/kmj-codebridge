import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_UPDATE_FEED_URL =
  "https://kmjtechno.com/codebridge/releases/stable/latest/release-manifest.json";

export function isAllowedUpdateUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.hash) return false;
  if (parsed.protocol === "https:") return true;
  return (
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  );
}

export function buildCanonicalManifestPayload(manifest) {
  const version = String(manifest?.version ?? "");
  const sequence = Number(manifest?.sequence ?? 0);
  const assets = manifest?.assets ?? {};
  const sortedAssets = {};
  for (const key of Object.keys(assets).sort()) {
    const entry = assets[key] ?? {};
    sortedAssets[key] = {
      sha256: String(entry.sha256 ?? "").toLowerCase(),
      url: String(entry.url ?? ""),
    };
  }
  return JSON.stringify({
    version,
    sequence,
    assets: sortedAssets,
  });
}

export function verifyEd25519Manifest(manifest, publicKeyPem) {
  if (!manifest || typeof manifest !== "object") {
    return { ok: false, reason: "INVALID_MANIFEST" };
  }
  if (!publicKeyPem || typeof publicKeyPem !== "string") {
    return { ok: false, reason: "MISSING_PUBLIC_KEY" };
  }
  const signatureB64 = manifest.signature;
  if (!signatureB64 || typeof signatureB64 !== "string") {
    return { ok: false, reason: "MISSING_SIGNATURE" };
  }
  try {
    const canonical = buildCanonicalManifestPayload(manifest);
    const payload = Buffer.from(canonical, "utf8");
    const sig = Buffer.from(signatureB64, "base64");
    const key = crypto.createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519" || sig.length !== 64) {
      return { ok: false, reason: "SIGNATURE_MISMATCH" };
    }
    const valid = crypto.verify(null, payload, key, sig);
    if (valid) return { ok: true };
    return { ok: false, reason: "SIGNATURE_MISMATCH" };
  } catch (err) {
    return {
      ok: false,
      reason: `SIGNATURE_ERROR:${err?.message ?? "UNKNOWN"}`,
    };
  }
}

export function computeFileSha256(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

export function verifyArtifactSha256(filePath, expectedSha256) {
  const expected = String(expectedSha256 ?? "")
    .trim()
    .toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    return { ok: false, reason: "INVALID_EXPECTED_SHA256" };
  }
  const actual = computeFileSha256(filePath);
  const aBuf = Buffer.from(actual, "hex");
  const eBuf = Buffer.from(expected, "hex");
  const match =
    aBuf.length === eBuf.length && crypto.timingSafeEqual(aBuf, eBuf);
  if (match) return { ok: true, sha256: actual };
  return { ok: false, reason: "SHA256_MISMATCH", expected, actual };
}

export function resolveAssetKey(
  platform = process.platform,
  arch = process.arch,
) {
  return `${platform}-${arch}`;
}

export function cleanupStaleBackup(backupPath) {
  if (!backupPath || !fs.existsSync(backupPath)) return false;
  try {
    fs.unlinkSync(backupPath);
    return true;
  } catch {
    return false;
  }
}

export function rollbackBinary({ currentBinaryPath, backupPath }) {
  if (!backupPath || !fs.existsSync(backupPath)) {
    return { ok: false, reason: "BACKUP_NOT_FOUND" };
  }
  try {
    // Atomic replacement keeps the current binary if restore fails.
    fs.renameSync(backupPath, currentBinaryPath);
    return { ok: true, restoredPath: currentBinaryPath };
  } catch (err) {
    return {
      ok: false,
      reason: `ROLLBACK_FAILED:${err?.message ?? "UNKNOWN"}`,
    };
  }
}

export function stageAndSwapBinary({
  currentBinaryPath,
  stagedBinaryPath,
  backupPath = `${currentBinaryPath}.old`,
  platform = process.platform,
}) {
  if (!fs.existsSync(stagedBinaryPath)) {
    return { ok: false, reason: "STAGED_BINARY_MISSING" };
  }
  if (platform !== "win32") {
    try {
      fs.chmodSync(stagedBinaryPath, 0o755);
    } catch {
      // Best-effort executable bit on POSIX.
    }
  }
  const hadCurrent = fs.existsSync(currentBinaryPath);
  cleanupStaleBackup(backupPath);

  try {
    if (hadCurrent) {
      // On Windows, renaming a running executable to .old is permitted even
      // while the file handle is open, avoiding EBUSY lock errors.
      fs.renameSync(currentBinaryPath, backupPath);
    }
    fs.renameSync(stagedBinaryPath, currentBinaryPath);
    return {
      ok: true,
      currentBinaryPath,
      backupPath: hadCurrent ? backupPath : null,
    };
  } catch (err) {
    if (hadCurrent && fs.existsSync(backupPath)) {
      try {
        fs.renameSync(backupPath, currentBinaryPath);
      } catch {
        // Leave backup intact if restore also fails.
      }
    }
    return {
      ok: false,
      reason: `SWAP_FAILED:${err?.message ?? "UNKNOWN"}`,
    };
  }
}

// A v5 CLI request cannot choose an updater, binary, key, or remote feed.
// Only an enrolled agent's own socket can request the fixed signed check.
// update_now is intentionally excluded because it can select development.
export async function requestSignedUpdate(request, dryRun = false) {
  try {
    const status = await request({ op: "update_status" });
    const signed = status?.signed;
    if (signed?.available !== true || signed.service?.installed !== true) {
      return { ok: false, action: "signed_updater_unavailable" };
    }
    const ready = signed.service.activeState === "inactive";
    const automatic =
      signed.checksEnabled === true && signed.checksRunning === true;
    if (dryRun === true) {
      return { ok: true, action: "signed_updater_status", ready, automatic };
    }
    if (dryRun !== false || status.updateExecutionAllowed === false) {
      return { ok: false, action: "signed_updater_read_only" };
    }
    if (!ready) return { ok: false, action: "signed_updater_not_idle" };
    const receipt = await request({ op: "update_check" });
    if (receipt?.accepted !== true) {
      return { ok: false, action: "signed_update_unconfirmed" };
    }
    return { ok: true, action: "signed_update_requested", verified: false };
  } catch {
    // A timeout can follow acceptance. Never retry through a second route.
    return { ok: false, action: "signed_update_unconfirmed" };
  }
}

async function managedUpdate(configPath, dryRun) {
  if (process.platform !== "linux") {
    return { ok: false, action: "native_updater_required" };
  }
  let fd;
  try {
    if (!path.isAbsolute(configPath)) throw Error();
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    fd = fs.openSync(configPath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      st.size > 1048576 ||
      (st.mode & 0o077) !== 0 ||
      st.uid !== process.getuid()
    ) {
      throw Error();
    }
    const { enrolledAgentSchema } = await import("./config.js");
    const config = enrolledAgentSchema.parse(
      JSON.parse(fs.readFileSync(fd, "utf8")),
    );
    if (
      !config.supervisorSocket ||
      config.supervisorPipe ||
      config.supervisorTokenFile
    ) {
      throw Error();
    }
    const ipc = await import("./supervisor-client.js");
    // Never let a dedicated ELITE enrollment select the shared root socket.
    if (
      config.supervisorSocket === ipc.SUPERVISOR_SOCKET &&
      (os.hostname().split(".")[0].toLowerCase() === "kmj-elite" ||
        config.id === "kmj-codebridge-elite")
    ) {
      throw Error();
    }
    return requestSignedUpdate(
      (op) => ipc.supervisorRequest(config.supervisorSocket, op),
      dryRun,
    );
  } catch {
    return { ok: false, action: "signed_updater_enrollment_required" };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function dedicatedBinary(file) {
  try {
    if (
      !path.isAbsolute(file) ||
      !/^codebridge(\.exe)?$/i.test(path.basename(file))
    ) {
      return false;
    }
    const target = fs.lstatSync(file);
    const runtime = fs.statSync(process.execPath);
    return (
      target.isFile() &&
      target.nlink === 1 &&
      (target.dev !== runtime.dev || target.ino !== runtime.ino)
    );
  } catch {
    return false;
  }
}

export async function runSelfUpdate({
  configPath,
  currentVersion = "5.0.0",
  currentSequence,
  feedUrl = DEFAULT_UPDATE_FEED_URL,
  publicKeyPem = null,
  binaryPath,
  platform = process.platform,
  arch = process.arch,
  activeJobs,
  dryRun = false,
  healthCheck = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (activeJobs > 0) {
    return { ok: true, action: "deferred_busy", activeJobs };
  }
  if (!isAllowedUpdateUrl(feedUrl)) {
    return { ok: false, action: "unsafe_feed_url", feedUrl };
  }

  if (configPath !== undefined) {
    if (feedUrl !== DEFAULT_UPDATE_FEED_URL) {
      return { ok: false, action: "managed_feed_required" };
    }
    return managedUpdate(configPath, dryRun);
  }

  // Standalone adapter for explicitly provisioned binaries only. Never
  // replace the interpreter hosting the CLI or an alias of that file.
  if (!publicKeyPem || !Number.isSafeInteger(currentSequence)) {
    return { ok: false, action: "trusted_update_identity_required" };
  }
  if (currentSequence < 0 || typeof dryRun !== "boolean") {
    return { ok: false, action: "invalid_update_identity" };
  }
  if (!dryRun) {
    if (activeJobs !== 0 || typeof healthCheck !== "function") {
      return { ok: false, action: "update_guard_required" };
    }
    if (!dedicatedBinary(binaryPath)) {
      return { ok: false, action: "dedicated_binary_required" };
    }
  }

  let res;
  try {
    res = await fetchImpl(feedUrl, { redirect: "error" });
  } catch (err) {
    return {
      ok: false,
      action: "feed_unreachable",
      error: err?.message ?? "NETWORK_ERROR",
    };
  }
  if (!res?.ok) {
    return { ok: false, action: "feed_unavailable", status: res?.status ?? 0 };
  }

  let manifest;
  try {
    manifest = await res.json();
  } catch {
    return { ok: false, action: "invalid_manifest" };
  }
  const check = verifyEd25519Manifest(manifest, publicKeyPem);
  if (!check.ok) {
    return { ok: false, action: "signature_rejected", reason: check.reason };
  }

  const { version: latestVersion, sequence: latestSequence } = manifest;
  if (
    !Number.isSafeInteger(latestSequence) ||
    latestSequence < 1 ||
    typeof latestVersion !== "string" ||
    !latestVersion.trim()
  ) {
    return { ok: false, action: "invalid_manifest" };
  }
  if (latestSequence < currentSequence) {
    return { ok: false, action: "rollback_rejected" };
  }
  const assetKey = resolveAssetKey(platform, arch);
  const asset = manifest?.assets?.[assetKey];
  if (!asset || !asset.url || !asset.sha256) {
    return {
      ok: false,
      action: "asset_not_found",
      assetKey,
      latestVersion,
    };
  }
  if (!isAllowedUpdateUrl(asset.url)) {
    return { ok: false, action: "unsafe_asset_url", url: asset.url };
  }

  if (!/^[a-f0-9]{64}$/i.test(asset.sha256)) {
    return { ok: false, action: "invalid_manifest" };
  }
  if (latestSequence === currentSequence) {
    if (
      latestVersion !== currentVersion ||
      !dedicatedBinary(binaryPath) ||
      !verifyArtifactSha256(binaryPath, asset.sha256).ok
    ) {
      return { ok: false, action: "sequence_identity_mismatch" };
    }
    return { ok: true, action: "up_to_date", latestVersion, latestSequence };
  }

  if (dryRun) {
    return {
      ok: true,
      action: "update_available",
      currentVersion,
      latestVersion,
      latestSequence,
      assetKey,
      assetUrl: asset.url,
      sha256: String(asset.sha256).toLowerCase(),
    };
  }

  const targetDir = path.dirname(path.resolve(binaryPath));
  fs.mkdirSync(targetDir, { recursive: true });
  const stagedPath = path.join(
    targetDir,
    `.codebridge-update-${process.pid}-${Date.now()}.tmp`,
  );

  let ownsStage = false;
  try {
    const dlRes = await fetchImpl(asset.url, { redirect: "error" });
    if (!dlRes?.ok) {
      return {
        ok: false,
        action: "download_failed",
        status: dlRes?.status ?? 0,
      };
    }
    const arrayBuf = await dlRes.arrayBuffer();
    const staged = fs.openSync(stagedPath, "wx", 0o600);
    ownsStage = true;
    try {
      fs.writeFileSync(staged, Buffer.from(arrayBuf));
      fs.fsyncSync(staged);
    } finally {
      fs.closeSync(staged);
    }

    const hashCheck = verifyArtifactSha256(stagedPath, asset.sha256);
    if (!hashCheck.ok) {
      cleanupStaleBackup(stagedPath);
      return {
        ok: false,
        action: "sha256_mismatch",
        reason: hashCheck.reason,
      };
    }

    if (!dedicatedBinary(binaryPath)) throw Error("TARGET_CHANGED");
    const backupPath = `${binaryPath}.old`;
    const swap = stageAndSwapBinary({
      currentBinaryPath: binaryPath,
      stagedBinaryPath: stagedPath,
      backupPath,
      platform,
    });
    if (!swap.ok) {
      cleanupStaleBackup(stagedPath);
      return { ok: false, action: "swap_failed", reason: swap.reason };
    }

    ownsStage = false;
    if (typeof healthCheck === "function") {
      let healthy = false;
      try {
        healthy = (await healthCheck(binaryPath)) === true;
      } catch {
        healthy = false;
      }
      if (!healthy) {
        const rb = swap.backupPath
          ? rollbackBinary({
              currentBinaryPath: binaryPath,
              backupPath: swap.backupPath,
            })
          : { ok: false, reason: "NO_BACKUP" };
        return {
          ok: false,
          action: "rolled_back",
          rollbackOk: rb.ok,
          fromVersion: currentVersion,
          attemptedVersion: latestVersion,
        };
      }
    }

    return {
      ok: true,
      action: "updated",
      fromVersion: currentVersion,
      toVersion: latestVersion,
      sequence: latestSequence,
      assetKey,
      sha256: hashCheck.sha256,
      backupPath: swap.backupPath,
    };
  } catch (err) {
    if (ownsStage) cleanupStaleBackup(stagedPath);
    return {
      ok: false,
      action: "update_error",
      error: err?.message ?? "UNKNOWN",
    };
  }
}

export function createIdleUpdateScheduler({
  intervalMs = 15 * 60 * 1000,
  isBusy = () => false,
  onUpdate,
  onResult = null,
} = {}) {
  let timer = null;
  let running = false;

  async function tick() {
    if (running) return { ok: true, action: "already_running" };
    if (isBusy()) return { ok: true, action: "deferred_busy" };
    running = true;
    try {
      const result = await onUpdate();
      if (typeof onResult === "function") onResult(result);
      return result;
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(
      () => {
        tick().catch(() => {
          // Never crash the host agent on transient update check errors.
        });
      },
      Math.max(1000, Number(intervalMs)),
    );
    timer.unref?.();
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return {
    start,
    stop,
    tick,
    isRunning: () => running,
  };
}
