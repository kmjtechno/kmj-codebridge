import test from "node:test";
import assert from "node:assert/strict";
import { planHostAdmission } from "../src/host-resource-planner.js";

const GiB = 1024 ** 3;
const snapshot = {
  cpuCount: 16,
  loadOne: 0.3,
  totalMemoryBytes: 32 * GiB,
  availableMemoryBytes: 25 * GiB,
  availableDiskBytes: 100 * GiB,
  reservedCpu: 0,
  reservedMemoryBytes: 0,
  activeForAgent: 0,
  licensedCapacity: 16,
  pilotCpuBudget: 4,
  pressureHealthy: true,
  aggregateVerified: true,
};

test("weighted reservations are shared across agents, not per-agent slots", () => {
  const first = planHostAdmission(snapshot, "standard");
  assert.deepEqual(first, {
    admissible: true,
    reason: "WITHIN_HOST_BUDGET",
    weight: { cpu: 2, memoryBytes: 2 * GiB },
    advisoryOnly: true,
  });
  const next = {
    ...snapshot,
    reservedCpu: 2,
    reservedMemoryBytes: 2 * GiB,
  };
  assert.equal(planHostAdmission(next, "standard").admissible, true);
  assert.equal(planHostAdmission(next, "heavy").reason, "HOST_CPU_BUDGET");
  assert.equal(
    planHostAdmission({ ...next, reservedCpu: 4 }, "light").reason,
    "HOST_CPU_BUDGET",
  );
});

test("invalid, unverified, pressured and exhausted observations fail closed", () => {
  for (const [overrides, reason] of [
    [{ loadOne: NaN }, "RESOURCE_SAMPLE_INVALID"],
    [{ availableMemoryBytes: 33 * GiB }, "RESOURCE_SAMPLE_INVALID"],
    [{ aggregateVerified: false }, "HOST_AGGREGATE_UNVERIFIED"],
    [{ pressureHealthy: false }, "HOST_PRESSURE"],
    [{ loadOne: 12 }, "HOST_PRESSURE"],
    [{ activeForAgent: 16 }, "AGENT_LIMIT"],
    [{ availableDiskBytes: 19 * GiB }, "DISK_RESERVE"],
    [{ availableMemoryBytes: 8 * GiB }, "HOST_MEMORY_BUDGET"],
    [{ reservedMemoryBytes: 17 * GiB }, "HOST_MEMORY_BUDGET"],
    [{ pilotCpuBudget: 16, reservedCpu: 12 }, "HOST_CPU_BUDGET"],
  ]) {
    assert.deepEqual(
      planHostAdmission({ ...snapshot, ...overrides }, "light"),
      {
        admissible: false,
        reason,
        advisoryOnly: true,
      },
    );
  }
  assert.equal(
    planHostAdmission(snapshot, "unknown").reason,
    "UNKNOWN_JOB_CLASS",
  );
});
