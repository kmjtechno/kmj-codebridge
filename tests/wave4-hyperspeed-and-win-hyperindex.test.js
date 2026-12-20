import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  buildEntitlementPayload,
  detectOrphanAndDeadlockTasks,
  evaluateHyperSpeedConcurrency,
  scheduleHyperSpeedDagWaves,
} from "../src/hyperspeed-parallel-executor.js";
import { evaluateWindowsHyperIndexAdmission } from "../src/windows-hyperindex-acl-gate.js";

const OWNER_SID = "S-1-5-21-1000000000-2000000000-3000000000-1001";
const NOW_MS = Date.parse("2026-12-19T12:00:00Z");

function makeSignedEntitlement(overrides = {}) {
  const base = {
    agentId: "kmj-codebridge-elite",
    project: "kmj-codebridge",
    planTier: "owner-hyperspeed",
    maxConcurrentSlots: 4,
    expiresAt: "2027-01-19T12:00:00Z",
    ...overrides,
  };
  const payload = buildEntitlementPayload(base);
  const payloadSha256 = crypto
    .createHash("sha256")
    .update(payload)
    .digest("hex");
  return {
    ...base,
    payloadSha256,
    signature: `valid-sig:${payloadSha256}`,
  };
}

function makeStrictAclDescriptor(overrides = {}) {
  return {
    isReparsePoint: false,
    isSymbolicLink: false,
    areAccessRulesProtected: true,
    hardLinkCount: 1,
    ownerSid: OWNER_SID,
    accessRules: [
      { sid: OWNER_SID, type: "allow", isInherited: false },
      { sid: "S-1-5-18", type: "allow", isInherited: false },
      { sid: "S-1-5-32-544", type: "allow", isInherited: false },
    ],
    ...overrides,
  };
}

const ELITE_HARDWARE = {
  cpuCount: 16,
  loadOne: 0.1,
  totalMemoryBytes: 33702178816,
  freeMemoryBytes: 28098424832,
  freeDiskBytes: 867931017216,
};

test("HyperSpeed unlocks 4 slots with signed entitlement on ELITE", () => {
  const entitlement = makeSignedEntitlement({ maxConcurrentSlots: 4 });
  const result = evaluateHyperSpeedConcurrency({
    entitlement,
    verifySignature: (payload, sig) =>
      sig ===
      `valid-sig:${crypto.createHash("sha256").update(payload).digest("hex")}`,
    hardware: ELITE_HARDWARE,
    nowMs: NOW_MS,
  });

  assert.equal(result.entitlementVerified, true);
  assert.equal(result.effectiveMaxConcurrent, 4);
  assert.equal(result.blocked, false);
  assert.equal(result.constrained, false);
  assert.deepEqual(result.reasons, []);
});

test("HyperSpeed fails closed to 1 slot when entitlement is invalid", () => {
  const missing = evaluateHyperSpeedConcurrency({
    hardware: ELITE_HARDWARE,
    nowMs: NOW_MS,
  });
  assert.equal(missing.entitlementVerified, false);
  assert.equal(missing.effectiveMaxConcurrent, 1);
  assert.ok(missing.reasons.includes("PARALLEL_ENTITLEMENT_LIMIT"));

  const expired = evaluateHyperSpeedConcurrency({
    entitlement: makeSignedEntitlement({ expiresAt: "2026-12-18T00:00:00Z" }),
    verifySignature: () => true,
    hardware: ELITE_HARDWARE,
    nowMs: NOW_MS,
  });
  assert.equal(expired.entitlementVerified, false);
  assert.equal(expired.effectiveMaxConcurrent, 1);
  assert.ok(expired.reasons.includes("PARALLEL_ENTITLEMENT_LIMIT"));
});

test("HyperSpeed applies backpressure under high load or low disk", () => {
  const entitlement = makeSignedEntitlement({ maxConcurrentSlots: 4 });
  const constrained = evaluateHyperSpeedConcurrency({
    entitlement,
    verifySignature: () => true,
    hardware: { ...ELITE_HARDWARE, loadOne: 32 },
    nowMs: NOW_MS,
  });
  assert.equal(constrained.constrained, true);
  assert.equal(constrained.effectiveMaxConcurrent, 2);

  const exhausted = evaluateHyperSpeedConcurrency({
    entitlement,
    verifySignature: () => true,
    hardware: { ...ELITE_HARDWARE, freeDiskBytes: 1024 },
    nowMs: NOW_MS,
  });
  assert.equal(exhausted.blocked, true);
  assert.equal(exhausted.effectiveMaxConcurrent, 0);
});

test("HyperSpeed DAG scheduler respects deps, priorities, and locks", () => {
  const plan = scheduleHyperSpeedDagWaves(
    [
      { id: "t1", priority: 90, paths: ["src/a.js"] },
      { id: "t2", priority: 80, paths: ["src/b.js"] },
      { id: "t3", priority: 70, paths: ["src/a.js"] },
      { id: "t4", priority: 60, paths: ["src/c.js"], dependsOn: ["t1"] },
    ],
    4,
  );
  assert.deepEqual(plan.waves, [
    ["t1", "t2"],
    ["t3", "t4"],
  ]);
});

test("HyperSpeed DAG scheduler detects cycles and orphan leases", () => {
  assert.throws(
    () =>
      scheduleHyperSpeedDagWaves(
        [
          { id: "a", dependsOn: ["b"], paths: ["a.js"] },
          { id: "b", dependsOn: ["a"], paths: ["b.js"] },
        ],
        4,
      ),
    (err) => err.code === "HYPERSPEED_DAG_CYCLE_DETECTED",
  );

  const health = detectOrphanAndDeadlockTasks(
    [
      {
        taskId: "orphan-1",
        leaseExpiresAt: "2026-12-19T11:50:00Z",
        lastHeartbeatAt: "2026-12-19T11:59:00Z",
      },
      {
        taskId: "dead-1",
        leaseExpiresAt: "2026-12-19T12:30:00Z",
        lastHeartbeatAt: "2026-12-19T11:59:00Z",
        waitingOnTaskIds: ["dead-1"],
      },
    ],
    { nowMs: NOW_MS },
  );
  assert.equal(health.healthy, false);
  assert.equal(health.orphans.length, 1);
  assert.equal(health.deadlocks.length, 1);
});

test("Windows HyperIndex ACL gate admits strict NTFS descriptors", () => {
  const ready = evaluateWindowsHyperIndexAdmission({
    platform: "win32",
    expectedOwnerSid: OWNER_SID,
    directoryDescriptor: makeStrictAclDescriptor(),
    indexFileDescriptor: makeStrictAclDescriptor(),
  });
  assert.equal(ready.supported, true);
  assert.equal(ready.state, "ready");
  assert.equal(ready.aclVerified, true);
  assert.equal(ready.reason, null);
});

test("Windows HyperIndex ACL gate denies Everyone SID or inheritance", () => {
  const everyoneDir = makeStrictAclDescriptor({
    accessRules: [
      { sid: OWNER_SID, type: "allow", isInherited: false },
      { sid: "S-1-1-0", type: "allow", isInherited: false },
    ],
  });
  const denied = evaluateWindowsHyperIndexAdmission({
    platform: "win32",
    expectedOwnerSid: OWNER_SID,
    directoryDescriptor: everyoneDir,
  });
  assert.equal(denied.supported, false);
  assert.equal(denied.state, "unavailable");
  assert.equal(denied.reason, "WINDOWS_ACL_UNVERIFIED");

  const nonWin = evaluateWindowsHyperIndexAdmission({ platform: "linux" });
  assert.equal(nonWin.supported, true);
  assert.equal(nonWin.state, "posix_delegated");
});
