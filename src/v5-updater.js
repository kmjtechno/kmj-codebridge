import crypto from "node:crypto";
import fs from "node:fs";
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
    const valid = crypto.verify(null, payload, publicKeyPem, sig);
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
    if (fs.existsSync(currentBinaryPath)) {
      fs.unlinkSync(currentBinaryPath);
    }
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

export async function runSelfUpdate({
  currentVersion = "5.0.0",
  currentSequence = 0,
  feedUrl = DEFAULT_UPDATE_FEED_URL,
  publicKeyPem = null,
  binaryPath = process.execPath,
  platform = process.platform,
  arch = process.arch,
  activeJobs = 0,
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

  let res;
  try {
    res = await fetchImpl(feedUrl);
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

  const manifest = await res.json();
  if (publicKeyPem) {
    const sigCheck = verifyEd25519Manifest(manifest, publicKeyPem);
    if (!sigCheck.ok) {
      return {
        ok: false,
        action: "signature_rejected",
        reason: sigCheck.reason,
      };
    }
  }

  const latestVersion = String(manifest?.version ?? currentVersion);
  const latestSequence = Number(manifest?.sequence ?? 0);
  const updateAvailable =
    latestSequence > Number(currentSequence ?? 0) &&
    latestVersion !== currentVersion;

  if (!updateAvailable) {
    return {
      ok: true,
      action: "up_to_date",
      currentVersion,
      latestVersion,
      latestSequence,
    };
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

  try {
    const dlRes = await fetchImpl(asset.url);
    if (!dlRes?.ok) {
      return {
        ok: false,
        action: "download_failed",
        status: dlRes?.status ?? 0,
      };
    }
    const arrayBuf = await dlRes.arrayBuffer();
    fs.writeFileSync(stagedPath, Buffer.from(arrayBuf));

    const hashCheck = verifyArtifactSha256(stagedPath, asset.sha256);
    if (!hashCheck.ok) {
      cleanupStaleBackup(stagedPath);
      return {
        ok: false,
        action: "sha256_mismatch",
        reason: hashCheck.reason,
      };
    }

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

    if (typeof healthCheck === "function") {
      let healthy = false;
      try {
        healthy = Boolean(await healthCheck(binaryPath));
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
    cleanupStaleBackup(stagedPath);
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
