import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  MACOS_LAUNCH_AGENT_LABEL,
  MACOS_NATIVE_UPDATER_SCHEMA,
  evaluateMacosNativeUpdateReadiness,
  runMacosSignedUpdate,
  verifyMacosPrivateRoot,
} from "../src/macos-native-updater.js";
import { buildCanonicalManifestPayload } from "../src/v5-updater.js";

function signManifest(manifest, privateKey) {
  const payload = Buffer.from(buildCanonicalManifestPayload(manifest), "utf8");
  const signature = crypto.sign(null, payload, privateKey).toString("base64");
  return { ...manifest, signature };
}

function sha256Of(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

test("verifyMacosPrivateRoot rejects unsafe paths and permissions", () => {
  assert.deepEqual(verifyMacosPrivateRoot("relative/path"), {
    ok: false,
    reason: "MACOS_PRIVATE_ROOT_INVALID_PATH",
  });
  const unsafeMode = verifyMacosPrivateRoot("/Users/dev/.kmj", {
    expectedUid: 501,
    lstatSync: () => ({
      isDirectory: () => true,
      isSymbolicLink: () => false,
      mode: 0o40755,
      uid: 501,
    }),
    realpathSync: (p) => p,
  });
  assert.equal(unsafeMode.ok, false);
  assert.equal(unsafeMode.reason, "MACOS_PRIVATE_ROOT_PERMISSIONS_UNSAFE");

  const valid = verifyMacosPrivateRoot("/Users/dev/.kmj", {
    expectedUid: 501,
    lstatSync: () => ({
      isDirectory: () => true,
      isSymbolicLink: () => false,
      mode: 0o40700,
      uid: 501,
    }),
    realpathSync: (p) => p,
  });
  assert.deepEqual(valid, { ok: true, rootDir: "/Users/dev/.kmj" });
});

test("evaluateMacosNativeUpdateReadiness fails closed and never claims pilot", () => {
  const blocked = evaluateMacosNativeUpdateReadiness({
    platform: "linux",
    arch: "arm",
  });
  assert.equal(blocked.schema, MACOS_NATIVE_UPDATER_SCHEMA);
  assert.equal(blocked.launchAgentLabel, MACOS_LAUNCH_AGENT_LABEL);
  assert.equal(blocked.state, "BLOCKED");
  assert.equal(blocked.livePilotVerified, false);
  assert.equal(blocked.activationAuthorized, false);
  assert.ok(blocked.blockers.includes("MACOS_PLATFORM_REQUIRED"));
  assert.ok(blocked.blockers.includes("MACOS_ARCH_UNSUPPORTED"));

  const ready = evaluateMacosNativeUpdateReadiness({
    platform: "darwin",
    arch: "arm64",
    privateRootVerified: true,
    launchAgentInstalled: true,
    launchAgentActive: true,
    signedManifestVerified: true,
    activeJobs: 0,
    queuedJobs: 0,
    rollbackBackupVerified: true,
    currentSequence: 10,
    targetSequence: 11,
  });
  assert.equal(ready.state, "READY_FOR_SIGNED_SWAP");
  assert.equal(ready.livePilotVerified, false);
  assert.equal(ready.activationAuthorized, false);
  assert.deepEqual(ready.blockers, []);
});

test("runMacosSignedUpdate verifies Ed25519, swaps cleanly, and rolls back on failure", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-macos-upd-"));
  try {
    const binPath = path.join(tmpDir, "kmj-codebridge");
    const stagedPath = path.join(tmpDir, "kmj-codebridge.staged");
    const oldBytes = Buffer.from("#!/bin/sh\necho old\n");
    const newBytes = Buffer.from("#!/bin/sh\necho new\n");
    fs.writeFileSync(binPath, oldBytes);
    fs.writeFileSync(stagedPath, newBytes);

    const manifest = signManifest(
      {
        version: "5.0.0",
        sequence: 2,
        assets: {
          "darwin-arm64": {
            url: "https://github.com/kmjtechno/kmj-codebridge/releases/download/v5.0.0/kmj-codebridge-darwin-arm64",
            sha256: sha256Of(newBytes),
          },
        },
      },
      privateKey,
    );

    const busy = await runMacosSignedUpdate({
      manifest,
      publicKeyPem,
      currentVersion: "5.0.0",
      currentSequence: 1,
      binaryPath: binPath,
      stagedBinaryPath: stagedPath,
      arch: "arm64",
      activeJobs: 1,
      queuedJobs: 0,
      healthCheck: async () => true,
    });
    assert.equal(busy.ok, true);
    assert.equal(busy.action, "deferred_busy");

    const badSig = await runMacosSignedUpdate({
      manifest: { ...manifest, signature: "AAAA" },
      publicKeyPem,
      currentVersion: "5.0.0",
      currentSequence: 1,
      binaryPath: binPath,
      stagedBinaryPath: stagedPath,
      arch: "arm64",
      activeJobs: 0,
      healthCheck: async () => true,
    });
    assert.equal(badSig.ok, false);
    assert.equal(badSig.action, "signature_rejected");

    const rolledBack = await runMacosSignedUpdate({
      manifest,
      publicKeyPem,
      currentVersion: "5.0.0",
      currentSequence: 1,
      binaryPath: binPath,
      stagedBinaryPath: stagedPath,
      arch: "arm64",
      activeJobs: 0,
      healthCheck: async () => false,
    });
    assert.equal(rolledBack.ok, false);
    assert.equal(rolledBack.action, "rolled_back");
    assert.equal(rolledBack.rollbackOk, true);
    assert.deepEqual(fs.readFileSync(binPath), oldBytes);

    fs.writeFileSync(stagedPath, newBytes);
    const updated = await runMacosSignedUpdate({
      manifest,
      publicKeyPem,
      currentVersion: "5.0.0",
      currentSequence: 1,
      binaryPath: binPath,
      stagedBinaryPath: stagedPath,
      arch: "arm64",
      activeJobs: 0,
      healthCheck: async () => true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.action, "updated");
    assert.equal(updated.sequence, 2);
    assert.equal(updated.livePilotVerified, false);
    assert.deepEqual(fs.readFileSync(binPath), newBytes);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
