import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { createLicenseProvider } from "../src/license-provider.js";
import {
  authorizedJobConcurrency,
  refreshLicensedJobCapacity,
} from "../src/licensed-job-concurrency.js";
import { JobRunner } from "../src/jobs.js";

const GiB = 1024 ** 3;

test("unsupported, non-execute or invalid entitlements cannot authorize slots", () => {
  assert.equal(authorizedJobConcurrency(null), 0);
  assert.equal(
    authorizedJobConcurrency({
      features: ["read"],
      limits: { concurrent_jobs: 4 },
    }),
    0,
  );
  assert.equal(
    authorizedJobConcurrency({
      features: ["execute"],
      limits: { concurrent_jobs: 0 },
    }),
    0,
  );
  assert.equal(
    authorizedJobConcurrency({
      features: ["execute"],
      limits: { concurrent_jobs: 2.5 },
    }),
    0,
  );
  assert.equal(
    authorizedJobConcurrency({
      features: ["execute"],
      limits: { concurrent_jobs: "4" },
    }),
    0,
  );
  assert.equal(
    authorizedJobConcurrency({
      features: ["read", "write", "execute"],
      limits: { concurrent_jobs: Number.MAX_SAFE_INTEGER },
    }),
    Number.MAX_SAFE_INTEGER,
  );
});

test("signed owner concurrency starts at four, fails closed on revocation and never reuses another device lease", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-concurrency-lease-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const tokenFile = path.join(root, "lease.jws");
  const now = 1800000000;
  const payload = {
    v: 1,
    product: "KMJ_CODEBRIDGE",
    tenant: "tenant-a",
    device: "windows10-owner-a",
    license_id: "license-a",
    activation_id: "activation-a",
    jti: "lease-a",
    sequence: 1,
    iat: now - 10,
    nbf: now - 10,
    exp: now + 100,
    grace_until: now + 200,
    features: ["read", "write", "execute"],
    limits: { devices: 4, concurrent_jobs: 4 },
  };
  function writeLease(lease) {
    const encoded = [{ alg: "EdDSA", kid: "k1" }, lease]
      .map((x) => Buffer.from(JSON.stringify(x)).toString("base64url"))
      .join(".");
    const signature = sign(null, Buffer.from(encoded), privateKey);
    fs.writeFileSync(
      tokenFile,
      encoded + "." + signature.toString("base64url"),
    );
  }
  const provider = createLicenseProvider(
    {
      tenant: "tenant-a",
      id: "windows10-owner-a",
      license: {
        mode: "signed",
        tokenFile,
        keys: { k1: publicKey.export({ type: "spki", format: "pem" }) },
      },
    },
    root,
    { now: () => now },
  );
  const runner = new JobRunner(path.join(root, "jobs"), {
    resourceProbe: () => ({
      cpuCount: 16,
      loadOne: 0,
      totalMemoryBytes: 32 * GiB,
      freeMemoryBytes: 16 * GiB,
      freeDiskBytes: 100 * GiB,
    }),
  });
  t.after(() => runner.close());
  // The agent binds this same verifier to every capacity decision. A
  // queued job never gets to rely on the previous polling interval.
  runner.setAdmissionRefresh(() =>
    refreshLicensedJobCapacity(runner, provider),
  );

  // No unsigned default four-slot elevation: only the actual signed lease.
  writeLease(payload);
  assert.equal(refreshLicensedJobCapacity(runner, provider), 4);
  assert.equal(runner.capacity().configuredMaxConcurrent, 4);
  assert.equal(runner.capacity().effectiveMaxConcurrent, 4);

  // Another computer cannot reuse this enrolled machine's signed lease.
  // Do NOT call the explicit refresh API: admission must refresh itself.
  writeLease({ ...payload, device: "windows11-owner-b", sequence: 2 });
  assert.equal(runner.maxConcurrent, 4);
  assert.equal(runner.capacity().configuredMaxConcurrent, 0);
  assert.throws(
    () =>
      runner.run({
        project: "lease-negative",
        gate: "read-only",
        key: "foreign-device-blocked",
        cwd: root,
        command: process.execPath,
      }),
    { code: "RESOURCE_PRESSURE" },
  );
  assert.equal(refreshLicensedJobCapacity(runner, provider), 0);
  assert.equal(runner.capacity().configuredMaxConcurrent, 0);
  assert.equal(runner.capacity().effectiveMaxConcurrent, 0);
  assert.equal(runner.capacity().blockReason, "NO_LICENSED_SLOTS");

  // A valid newer signed lease can restore the exact approved capacity.
  writeLease({ ...payload, sequence: 3 });
  assert.equal(refreshLicensedJobCapacity(runner, provider), 4);

  // Once revoked, a previously admitted four-job grant must not linger,
  // including on a direct runner admission between gateway polls.
  writeLease({ ...payload, sequence: 4, status: "REVOKED" });
  assert.equal(runner.maxConcurrent, 4);
  assert.throws(
    () =>
      runner.run({
        project: "lease-negative",
        gate: "read-only",
        key: "revoked-grant-blocked",
        cwd: root,
        command: process.execPath,
      }),
    { code: "RESOURCE_PRESSURE" },
  );
  assert.equal(refreshLicensedJobCapacity(runner, provider), 0);
  assert.equal(runner.capacity().effectiveMaxConcurrent, 0);

  // The token can change inside a configured pre-start checkout guard.
  // Revalidate again immediately before spawn, not just in runner.drain().
  writeLease({ ...payload, sequence: 5 });
  const unexpected = path.join(root, "unauthorized-child.txt");
  const job = runner.run({
    project: "lease-negative",
    gate: "test-only",
    key: "revoked-before-spawn",
    cwd: root,
    command: process.execPath,
    args: ["-e", "require('node:fs').writeFileSync(" + JSON.stringify(unexpected) + ",'bad')"],
    beforeStart: () => {
      writeLease({ ...payload, sequence: 6, status: "REVOKED" });
    },
  });
  assert.equal(job.state, "failed");
  assert.equal(job.output, "JOB_FINAL_ADMISSION_DENIED");
  assert.equal(fs.existsSync(unexpected), false);
  assert.equal(runner.capacity().effectiveMaxConcurrent, 0);
});

test("free mode remains one job and an unavailable license blocks jobs", () => {
  const runner = { maxConcurrent: 16 };
  assert.equal(
    refreshLicensedJobCapacity(runner, () => ({
      features: ["read", "write", "execute"],
      limits: { concurrent_jobs: 1 },
    })),
    1,
  );
  assert.equal(runner.maxConcurrent, 1);
  assert.equal(
    refreshLicensedJobCapacity(runner, () => {
      throw new Error("LICENSE_EXPIRED");
    }),
    0,
  );
  assert.equal(runner.maxConcurrent, 0);
});
