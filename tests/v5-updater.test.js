import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildCanonicalManifestPayload,
  createIdleUpdateScheduler,
  isAllowedUpdateUrl,
  runSelfUpdate,
  verifyEd25519Manifest,
} from "../src/v5-updater.js";

function createSignedFeed({
  version = "5.1.0",
  sequence = 2,
  binaryBytes = Buffer.from("#!/bin/sh\necho v5.1.0\n"),
  assetKey = "linux-x64",
  assetUrl = "https://kmjtechno.com/releases/codebridge-linux-x64",
} = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const sha256 = crypto.createHash("sha256").update(binaryBytes).digest("hex");
  const manifest = {
    version,
    sequence,
    assets: {
      [assetKey]: {
        url: assetUrl,
        sha256,
      },
    },
  };
  const payload = Buffer.from(buildCanonicalManifestPayload(manifest), "utf8");
  manifest.signature = crypto
    .sign(null, payload, privateKey)
    .toString("base64");
  return { manifest, publicKeyPem, sha256, binaryBytes };
}

test("isAllowedUpdateUrl permits https and localhost http only", () => {
  assert.equal(
    isAllowedUpdateUrl(
      "https://kmjtechno.com/codebridge/releases/latest/release-manifest.json",
    ),
    true,
  );
  assert.equal(
    isAllowedUpdateUrl("http://127.0.0.1:8080/release-manifest.json"),
    true,
  );
  assert.equal(
    isAllowedUpdateUrl("http://example.com/release-manifest.json"),
    false,
  );
  assert.equal(isAllowedUpdateUrl("file:///tmp/release-manifest.json"), false);
});

test("verifyEd25519Manifest accepts valid and rejects tampered", () => {
  const { manifest, publicKeyPem } = createSignedFeed();
  assert.equal(verifyEd25519Manifest(manifest, publicKeyPem).ok, true);

  const tampered = { ...manifest, version: "5.9.9" };
  const bad = verifyEd25519Manifest(tampered, publicKeyPem);
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "SIGNATURE_MISMATCH");
});

test("runSelfUpdate defers cleanly when activeJobs > 0", async () => {
  const res = await runSelfUpdate({
    currentVersion: "5.0.0",
    currentSequence: 1,
    activeJobs: 2,
  });
  assert.equal(res.ok, true);
  assert.equal(res.action, "deferred_busy");
  assert.equal(res.activeJobs, 2);
});

test("runSelfUpdate supports dryRun check without modifying disk", async () => {
  const { manifest, publicKeyPem, sha256 } = createSignedFeed({
    assetKey: "win32-x64",
  });
  const res = await runSelfUpdate({
    currentVersion: "5.0.0",
    currentSequence: 1,
    publicKeyPem,
    platform: "win32",
    arch: "x64",
    dryRun: true,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => manifest,
    }),
  });
  assert.equal(res.ok, true);
  assert.equal(res.action, "update_available");
  assert.equal(res.latestVersion, "5.1.0");
  assert.equal(res.sha256, sha256);
});

test("runSelfUpdate verifies signature + SHA-256 and swaps binary", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v5-upd-"));
  const binPath = path.join(tmp, "codebridge.exe");
  fs.writeFileSync(binPath, "OLD-BINARY-V5.0.0", "utf8");

  const nextBytes = Buffer.from("NEW-BINARY-V5.1.0", "utf8");
  const { manifest, publicKeyPem, sha256 } = createSignedFeed({
    version: "5.1.0",
    sequence: 2,
    binaryBytes: nextBytes,
    assetKey: "win32-x64",
    assetUrl: "https://kmjtechno.com/releases/codebridge-win32-x64.exe",
  });

  const fetchImpl = async (url) => {
    if (url.endsWith("release-manifest.json")) {
      return { ok: true, status: 200, json: async () => manifest };
    }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => nextBytes,
    };
  };

  const res = await runSelfUpdate({
    currentVersion: "5.0.0",
    currentSequence: 1,
    publicKeyPem,
    binaryPath: binPath,
    activeJobs: 0,
    platform: "win32",
    arch: "x64",
    healthCheck: async (p) =>
      fs.readFileSync(p, "utf8") === "NEW-BINARY-V5.1.0",
    fetchImpl,
  });

  assert.equal(res.ok, true);
  assert.equal(res.action, "updated");
  assert.equal(res.toVersion, "5.1.0");
  assert.equal(res.sha256, sha256);
  assert.equal(fs.readFileSync(binPath, "utf8"), "NEW-BINARY-V5.1.0");
  assert.equal(fs.readFileSync(`${binPath}.old`, "utf8"), "OLD-BINARY-V5.0.0");

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("runSelfUpdate rolls back automatically when healthCheck fails", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v5-rb-"));
  const binPath = path.join(tmp, "codebridge");
  fs.writeFileSync(binPath, "STABLE-V5.0.0", "utf8");

  const badBytes = Buffer.from("BROKEN-V5.1.0", "utf8");
  const { manifest, publicKeyPem } = createSignedFeed({
    version: "5.1.0",
    sequence: 2,
    binaryBytes: badBytes,
    assetKey: "linux-x64",
  });

  const fetchImpl = async (url) => {
    if (url.endsWith("release-manifest.json")) {
      return { ok: true, status: 200, json: async () => manifest };
    }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => badBytes,
    };
  };

  const res = await runSelfUpdate({
    currentVersion: "5.0.0",
    currentSequence: 1,
    publicKeyPem,
    binaryPath: binPath,
    activeJobs: 0,
    platform: "linux",
    arch: "x64",
    healthCheck: async () => false,
    fetchImpl,
  });

  assert.equal(res.ok, false);
  assert.equal(res.action, "rolled_back");
  assert.equal(res.rollbackOk, true);
  assert.equal(fs.readFileSync(binPath, "utf8"), "STABLE-V5.0.0");

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("runSelfUpdate rejects corrupted download and removes temp", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v5-sha-"));
  const binPath = path.join(tmp, "codebridge");
  fs.writeFileSync(binPath, "STABLE-V5.0.0", "utf8");

  const { manifest, publicKeyPem } = createSignedFeed({
    version: "5.1.0",
    sequence: 2,
    binaryBytes: Buffer.from("EXPECTED-BYTES", "utf8"),
    assetKey: "linux-x64",
  });

  const fetchImpl = async (url) => {
    if (url.endsWith("release-manifest.json")) {
      return { ok: true, status: 200, json: async () => manifest };
    }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => Buffer.from("CORRUPTED-BYTES", "utf8"),
    };
  };

  const res = await runSelfUpdate({
    currentVersion: "5.0.0",
    currentSequence: 1,
    publicKeyPem,
    binaryPath: binPath,
    activeJobs: 0,
    platform: "linux",
    arch: "x64",
    healthCheck: async () => true,
    fetchImpl,
  });

  assert.equal(res.ok, false);
  assert.equal(res.action, "sha256_mismatch");
  assert.equal(fs.readFileSync(binPath, "utf8"), "STABLE-V5.0.0");
  assert.deepEqual(fs.readdirSync(tmp), ["codebridge"]);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("createIdleUpdateScheduler defers when busy", async () => {
  let busy = true;
  let calls = 0;
  const scheduler = createIdleUpdateScheduler({
    intervalMs: 60000,
    isBusy: () => busy,
    onUpdate: async () => {
      calls += 1;
      return { ok: true, action: "up_to_date" };
    },
  });

  const first = await scheduler.tick();
  assert.equal(first.action, "deferred_busy");
  assert.equal(calls, 0);

  busy = false;
  const second = await scheduler.tick();
  assert.equal(second.action, "up_to_date");
  assert.equal(calls, 1);
  scheduler.stop();
});
