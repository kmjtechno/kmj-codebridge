import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  approvedP520ProjectRoot,
  prepareOwnerActivation,
  verifyInstalledSignedRuntime,
} from "../scripts/windows/prepare-p520-owner-activation.mjs";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const now = 1800000000;
const state = path.join(os.tmpdir(), "owner-state");
const root = path.join(os.tmpdir(), "owner-project");
const config = {
  gateway: "https://kmjtechno.com/",
  token: "x".repeat(40),
  id: "kmj-kmj-calibration-studio-desktop-5fvjmet",
  tenant: "tenant1",
  stateDir: state,
  pollMs: 100,
  projects: [{ id: "kmj-calibration-studio", root, writable: true, gates: {} }],
  license: { mode: "free" },
};
const keysText = JSON.stringify({
  owner: publicKey.export({ type: "spki", format: "pem" }),
});
const keysSha256 = createHash("sha256").update(keysText).digest("hex");

function lease(overrides = {}) {
  const claims = {
    v: 1,
    product: "KMJ_CODEBRIDGE",
    tenant: config.tenant,
    device: config.id,
    license_id: "license1",
    activation_id: "activation1",
    jti: "lease1",
    sequence: 1,
    iat: now - 1,
    nbf: now - 1,
    exp: now + 3600,
    grace_until: now + 7200,
    features: ["read", "write", "execute"],
    limits: { devices: 2147483647, concurrent_jobs: 16 },
    owner_unlimited: true,
    ...overrides,
  };
  const message = [{ alg: "EdDSA", kid: "owner" }, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return (
    message +
    "." +
    sign(null, Buffer.from(message), privateKey).toString("base64url")
  );
}

function input(token = lease(), overrides = {}) {
  return {
    configText: JSON.stringify(config),
    keysText,
    keysSha256,
    expectedStateDir: state,
    expectedProjectRoot: root,
    now,
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://kmjtechno.com/api/v1/codebridge/renew");
      assert.equal(JSON.parse(options.body).device, config.id);
      return new Response(JSON.stringify({ token }), { status: 200 });
    },
    ...overrides,
  };
}

test("signed owner stage preserves enrolled device and project grants", async () => {
  const token = lease();
  const staged = await prepareOwnerActivation(input(token));
  const updated = JSON.parse(staged.config);
  assert.deepEqual(updated.projects, config.projects);
  assert.equal(updated.token, config.token);
  assert.equal(updated.license.mode, "signed");
  assert.equal(updated.license.fallbackToFree, false);
  assert.equal(
    updated.license.tokenFile,
    path.join(state, "owner-admin-entitlement.jws"),
  );
  assert.equal(staged.token.trim(), token);
});

test("owner stage rejects wrong key pin, wrong device, missing owner claim and bad signature", async () => {
  for (const value of [
    input(lease(), { keysSha256: "0".repeat(64) }),
    input(lease({ device: "wrong" })),
    input(lease({ owner_unlimited: undefined })),
    input(lease({ status: "REVOKED" })),
    input(lease().split(".").slice(0, 2).join(".") + ".invalid"),
  ]) {
    await assert.rejects(() => prepareOwnerActivation(value));
  }
});

test("activation requires independently pinned release signature and matching installed source", async () => {
  let networkUsed = false;
  const untrusted = publicKey.export({ type: "spki", format: "pem" });
  await assert.rejects(() =>
    verifyInstalledSignedRuntime({
      runtime: "C:\\\\KMJ-CodeBridge",
      revision: "a".repeat(40),
      releaseKey: untrusted,
      fetchBytes: async () => {
        networkUsed = true;
        throw Error("network must not be reached");
      },
    }),
  );
  assert.equal(networkUsed, false);
});

test("P520 activation admits only explicit legacy or migrated Studio roots", () => {
  assert.equal(approvedP520ProjectRoot("D:\\KMJ Calibration Studio"), true);
  assert.equal(approvedP520ProjectRoot("F:\\KMJ Calibration Studio"), true);
  assert.equal(approvedP520ProjectRoot("f:\\kmj calibration studio"), true);
  for (const value of [
    "C:\\KMJ Calibration Studio",
    "F:\\KMJ Calibration Studio\\",
    "F:\\other\\..\\KMJ Calibration Studio",
    "F:/KMJ Calibration Studio",
    "F:\\KMJ Calibration Studio\\other",
    null,
  ]) {
    assert.equal(approvedP520ProjectRoot(value), false);
  }
});

test("owner activation rejects a different enrolled root before renewal", async () => {
  let renewalCalled = false;
  await assert.rejects(() =>
    prepareOwnerActivation(
      input(lease(), {
        expectedProjectRoot: path.join(os.tmpdir(), "wrong-project"),
        fetchImpl: async () => {
          renewalCalled = true;
          throw Error("renewal must not be reached");
        },
      }),
    ),
  );
  assert.equal(renewalCalled, false);
});
