import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { createLicenseProvider } from "../src/license-provider.js";
import { JobRunner } from "../src/jobs.js";

test("only signed owner entitlement enables resource-only concurrency", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-owner-capacity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const tokenFile = path.join(root, "license.jws");
  const now = 1800000000;
  const base = {
    v: 1,
    product: "KMJ_CODEBRIDGE",
    tenant: "tenant-a",
    device: "device-a",
    license_id: "license-a",
    activation_id: "activation-a",
    jti: "lease-a",
    sequence: 1,
    iat: now - 10,
    nbf: now - 10,
    exp: now + 100,
    grace_until: now + 200,
    features: ["read", "write", "execute"],
    limits: { devices: 2147483647, concurrent_jobs: 16 },
  };
  function write(payload) {
    const message = [{ alg: "EdDSA", kid: "k1" }, payload]
      .map((value) => Buffer.from(JSON.stringify(value)).toString("base64url"))
      .join(".");
    const signature = sign(null, Buffer.from(message), privateKey);
    fs.writeFileSync(
      tokenFile,
      message + "." + signature.toString("base64url"),
    );
  }
  const license = {
    mode: "signed",
    tokenFile,
    keys: { k1: publicKey.export({ type: "spki", format: "pem" }) },
  };
  const provider = createLicenseProvider(
    { tenant: base.tenant, id: base.device, license },
    root,
    { now: () => now },
  );
  write(base);
  assert.equal(provider().limits.concurrent_jobs, 16);
  write({ ...base, owner_unlimited: true, sequence: 2 });
  assert.equal(provider().limits.concurrent_jobs, Number.MAX_SAFE_INTEGER);
  let resources = {
    cpuCount: 32,
    loadOne: 0,
    totalMemoryBytes: 64 * 1024 ** 3,
    freeMemoryBytes: 32 * 1024 ** 3,
    freeDiskBytes: 100 * 1024 ** 3,
  };
  const runner = new JobRunner(path.join(root, "jobs"), {
    maxConcurrent: provider().limits.concurrent_jobs,
    resourceProbe: () => resources,
  });
  assert.equal(runner.capacity().effectiveMaxConcurrent, 32);
  assert.equal(runner.capacity().commercialConcurrencyUnlimited, true);
  resources = { ...resources, freeMemoryBytes: 64 * 1024 ** 2 };
  assert.equal(runner.capacity().effectiveMaxConcurrent, 0);
  write({
    ...base,
    owner_unlimited: true,
    sequence: 3,
    limits: { devices: 3, concurrent_jobs: 2 },
  });
  assert.throws(() => provider(), /LICENSE_INVALID/);
  write({ ...base, owner_unlimited: true, status: "REVOKED", sequence: 4 });
  assert.throws(() => provider(), /LICENSE_REVOKED/);
});
