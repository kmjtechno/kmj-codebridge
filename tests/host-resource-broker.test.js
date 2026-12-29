import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { HostLeaseBroker } from "../src/host-resource-broker.js";

const GiB = 1024 ** 3;
const credential = () => randomBytes(32).toString("hex");
const digest = (value) => createHash("sha256").update(value).digest("hex");

function fixture(t) {
  const directory = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "kmj-host-broker-")),
  );
  const tokens = { alpha: credential(), beta: credential() };
  const sample = {
    cpuCount: 16,
    loadOne: 0.3,
    totalMemoryBytes: 32 * GiB,
    availableMemoryBytes: 25 * GiB,
    availableDiskBytes: 100 * GiB,
    pressureHealthy: true,
    aggregateVerified: true,
  };
  const quiescent = new Set();
  let entitlement = 2;
  const options = {
    directory,
    policies: Object.entries(tokens).map(([agent, token]) => ({
      agent,
      credentialDigest: digest(token),
      maxSlots: 2,
      profiles: [
        { project: agent, operation: "check", jobClass: "standard" },
        { project: agent, operation: "build", jobClass: "heavy" },
      ],
    })),
    probe: () => sample,
    verifyEntitlement: () => entitlement,
    verifyQuiescence: ({ job }) => quiescent.has(job),
  };
  const brokers = [];
  const open = () => {
    const broker = new HostLeaseBroker(options);
    brokers.push(broker);
    return broker;
  };
  t.after(() => {
    for (const broker of brokers) broker.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const request = (agent, operation = "check") => ({
    agent,
    credential: tokens[agent],
    job: randomUUID(),
    project: agent,
    operation,
  });
  return {
    open,
    request,
    quiescent,
    sample,
    revoke: () => (entitlement = 0),
  };
}

test("independent connections share one durable weighted budget", (t) => {
  const f = fixture(t);
  const a = f.open();
  const b = f.open();
  const alpha = f.request("alpha");
  const beta = f.request("beta");
  assert.equal(a.acquire(alpha).admitted, true);
  assert.equal(b.acquire(beta).admitted, true);
  assert.equal(b.acquire(f.request("beta")).reason, "HOST_CPU_BUDGET");
  a.close();
  b.close();
  const restarted = f.open();
  assert.equal(
    restarted.acquire(alpha).reason,
    "HOST_BROKER_RESERVATION_EXISTS",
  );
  assert.equal(restarted.acquire(f.request("alpha")).reason, "HOST_CPU_BUDGET");
  assert.equal(
    restarted.release(alpha).reason,
    "HOST_BROKER_QUIESCENCE_UNVERIFIED",
  );
  f.quiescent.add(alpha.job);
  assert.equal(restarted.release(alpha).released, true);
  assert.equal(
    restarted.acquire(alpha).reason,
    "HOST_BROKER_JOB_ALREADY_RELEASED",
  );
  assert.equal(restarted.acquire(f.request("alpha")).admitted, true);
});

test("authentication, fixed job profiles, and signed ceilings fail closed", (t) => {
  const f = fixture(t);
  const broker = f.open();
  const alpha = f.request("alpha");
  assert.equal(
    broker.acquire({ ...alpha, credential: credential() }).reason,
    "HOST_BROKER_UNAUTHENTICATED",
  );
  assert.equal(
    broker.acquire({ ...alpha, project: "beta" }).reason,
    "HOST_BROKER_PROFILE_DENIED",
  );
  assert.equal(
    broker.acquire({ ...alpha, operation: "unknown" }).reason,
    "HOST_BROKER_PROFILE_DENIED",
  );
  assert.equal(broker.acquire(alpha).admitted, true);
  assert.equal(
    broker.acquire({ ...alpha, operation: "build" }).reason,
    "HOST_BROKER_IDEMPOTENCY_CONFLICT",
  );
  const beta = f.request("beta");
  assert.equal(
    broker.release({ ...beta, job: alpha.job }).reason,
    "HOST_BROKER_LEASE_NOT_FOUND",
  );
  f.revoke();
  assert.equal(
    broker.acquire(beta).reason,
    "HOST_BROKER_ENTITLEMENT_UNVERIFIED",
  );
});

test("pressure and incomplete host enrollment deny new leases", (t) => {
  const f = fixture(t);
  const broker = f.open();
  const request = f.request("alpha");
  f.sample.aggregateVerified = false;
  assert.equal(broker.acquire(request).reason, "HOST_AGGREGATE_UNVERIFIED");
  f.sample.aggregateVerified = true;
  f.sample.pressureHealthy = false;
  assert.equal(broker.acquire(request).reason, "HOST_PRESSURE");
  f.sample.pressureHealthy = true;
  assert.equal(broker.acquire(request).admitted, true);
});

test("two processes cannot over-admit the same physical host budget", async (t) => {
  const directory = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "kmj-host-race-")),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tokens = { alpha: credential(), beta: credential() };
  const policies = Object.entries(tokens).map(([agent, token]) => ({
    agent,
    credentialDigest: digest(token),
    maxSlots: 1,
    profiles: [{ project: agent, operation: "build", jobClass: "heavy" }],
  }));
  const sample = {
    cpuCount: 16,
    loadOne: 0.3,
    totalMemoryBytes: 32 * GiB,
    availableMemoryBytes: 25 * GiB,
    availableDiskBytes: 100 * GiB,
    pressureHealthy: true,
    aggregateVerified: true,
  };
  const init = new HostLeaseBroker({
    directory,
    policies,
    probe: () => sample,
    verifyEntitlement: () => 1,
    verifyQuiescence: () => false,
  });
  init.close();
  const moduleUrl = new URL("../src/host-resource-broker.js", import.meta.url)
    .href;
  const program = `
    import fs from "node:fs";
    import { HostLeaseBroker } from ${JSON.stringify(moduleUrl)};
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    const broker = new HostLeaseBroker({
      directory: input.directory,
      policies: input.policies,
      probe: () => input.sample,
      verifyEntitlement: () => 1,
      verifyQuiescence: () => false,
    });
    process.stdout.write(JSON.stringify(broker.acquire(input.request)));
    broker.close();
  `;
  const run = (agent) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--input-type=module", "-e", program],
        {
          stdio: ["pipe", "pipe", "pipe"],
          timeout: 10000,
        },
      );
      const output = [];
      child.stdout.on("data", (chunk) => output.push(chunk));
      child.stderr.resume();
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) return reject(Error("HOST_BROKER_CHILD_FAILED"));
        try {
          resolve(JSON.parse(Buffer.concat(output).toString("utf8")));
        } catch (error) {
          reject(error);
        }
      });
      child.stdin.on("error", reject);
      child.stdin.end(
        JSON.stringify({
          directory,
          policies,
          sample,
          request: {
            agent,
            credential: tokens[agent],
            job: randomUUID(),
            project: agent,
            operation: "build",
          },
        }),
      );
    });
  const results = await Promise.all([run("alpha"), run("beta")]);
  assert.equal(results.filter((item) => item.admitted).length, 1);
  assert.equal(
    results.find((item) => !item.admitted).reason,
    "HOST_CPU_BUDGET",
  );
});
