import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  buildCanonicalManifestPayload,
  requestSignedUpdate,
  runSelfUpdate,
} from "../src/v5-updater.js";

function signedStatus(activeState = "inactive") {
  return {
    signed: {
      available: true,
      service: { installed: true, activeState },
      checksEnabled: true,
      checksRunning: true,
    },
  };
}

test("managed update never falls back or claims a live install", async () => {
  const ops = [];
  const request = async ({ op }) => {
    ops.push(op);
    if (op === "update_status") return signedStatus();
    return { accepted: true };
  };
  const check = await requestSignedUpdate(request, true);
  assert.equal(check.action, "signed_updater_status");
  assert.equal(check.automatic, true);
  assert.deepEqual(ops, ["update_status"]);
  const result = await requestSignedUpdate(request);
  assert.deepEqual(ops, ["update_status", "update_status", "update_check"]);
  assert.deepEqual(result, {
    ok: true,
    action: "signed_update_requested",
    verified: false,
  });
});

test("unavailable, busy and read-only profiles never trigger", async () => {
  for (const status of [
    undefined,
    { available: true },
    signedStatus("active"),
    signedStatus("failed"),
    { ...signedStatus(), updateExecutionAllowed: false },
  ]) {
    const calls = [];
    const result = await requestSignedUpdate(async ({ op }) => {
      calls.push(op);
      return status;
    });
    assert.equal(result.ok, false);
    assert.deepEqual(calls, ["update_status"]);
  }
});

test("lost ACK cannot initiate a second update", async () => {
  const calls = [];
  const result = await requestSignedUpdate(async ({ op }) => {
    calls.push(op);
    if (op === "update_status") return signedStatus();
    throw Error("timeout");
  });
  assert.equal(result.action, "signed_update_unconfirmed");
  assert.deepEqual(calls, ["update_status", "update_check"]);
});

test("no implicit identity, shared interpreter or unguarded install", async () => {
  let fetched = false;
  const options = {
    currentSequence: 1,
    publicKeyPem: "not-a-key",
    activeJobs: 0,
    healthCheck: async () => true,
    binaryPath: process.execPath,
    fetchImpl: async () => {
      fetched = true;
    },
  };
  for (const change of [
    {},
    { binaryPath: undefined },
    { dryRun: true, publicKeyPem: null },
    { dryRun: true, currentSequence: undefined },
    { activeJobs: undefined },
    { healthCheck: null },
    { configPath: "invalid", feedUrl: "https://example.org/feed" },
  ]) {
    const res = await runSelfUpdate({ ...options, ...change });
    assert.equal(res.ok, false);
    assert.equal(fetched, false);
  }
});

test("same version uses signed sequence and rejects replay", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const manifest = {
    version: "5.0.0",
    sequence: 198,
    assets: {
      "linux-x64": {
        url: "https://example.org/release",
        sha256: "a".repeat(64),
      },
    },
  };
  const data = Buffer.from(buildCanonicalManifestPayload(manifest));
  manifest.signature = crypto.sign(null, data, privateKey).toString("base64");
  const check = (currentSequence) =>
    runSelfUpdate({
      currentVersion: "5.0.0",
      currentSequence,
      dryRun: true,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
      platform: "linux",
      arch: "x64",
      fetchImpl: async () => ({ ok: true, json: async () => manifest }),
    });
  assert.equal((await check(197)).action, "update_available");
  assert.equal((await check(198)).action, "sequence_identity_mismatch");
  assert.equal((await check(199)).action, "rollback_rejected");
  delete manifest.signature;
  assert.equal((await check(197)).action, "signature_rejected");
});
