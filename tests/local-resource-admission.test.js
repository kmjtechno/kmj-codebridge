import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { localResourceAdmission } from "../src/local-resource-admission.js";
import { JobRunner } from "../src/jobs.js";

const GiB = 1024 ** 3;
const healthy = {
  cpuCount: 16,
  loadPerCpu: 0.1,
  totalMemoryBytes: 32 * GiB,
  freeMemoryBytes: 24 * GiB,
  freeDiskBytes: 100 * GiB,
  activeJobs: 0,
  licensedCapacity: 10,
};

test("local device modes never exceed signed or resource capacity", () => {
  for (const [mode, expected] of [
    ["eco", 4],
    ["balanced", 8],
    ["dedicated", 10],
  ]) {
    assert.equal(
      localResourceAdmission(mode, healthy).effectiveSlots,
      expected,
    );
    assert.equal(
      localResourceAdmission(mode, { ...healthy, licensedCapacity: 1 })
        .effectiveSlots,
      1,
    );
  }
  assert.equal(
    localResourceAdmission("balanced", { ...healthy, licensedCapacity: 0 })
      .effectiveSlots,
    0,
  );
  assert.throws(
    () => localResourceAdmission("unrestricted", healthy),
    /LOCAL_RESOURCE_MODE_INVALID/,
  );
});

test("new work waits when local memory, disk, CPU or measurement is unavailable", () => {
  for (const [override, reason] of [
    [{ freeMemoryBytes: 3 * GiB }, "MEMORY_RESERVE"],
    [{ freeDiskBytes: 512 * 1024 ** 2 }, "DISK_RESERVE"],
    [{ loadPerCpu: 0.9 }, "CPU_PRESSURE"],
    [{ windowsCpu: { state: "WARMUP" } }, "CPU_SAMPLE_PENDING"],
    [{ windowsCpu: { state: "MEASURED", busyRatio: 0.9 } }, "CPU_PRESSURE"],
    [{ freeMemoryBytes: NaN }, "RESOURCE_SAMPLE_INVALID"],
  ]) {
    const result = localResourceAdmission("balanced", {
      ...healthy,
      ...override,
    });
    assert.equal(result.effectiveSlots, 0);
    assert.equal(result.reason, reason);
    assert.equal(result.admissionOnly, true);
  }
  assert.equal(
    localResourceAdmission("balanced", {
      ...healthy,
      totalMemoryBytes: 4 * GiB,
      freeMemoryBytes: 2 * GiB,
    }).effectiveSlots,
    1,
  );
});

test("JobRunner applies owner mode without adding any licensed slots", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-local-resource-"));
  let loadOne = 0.1;
  const runner = new JobRunner(dir, {
    maxConcurrent: 2,
    localResourceMode: "balanced",
    resourceProbe: () => ({ ...healthy, loadOne }),
  });
  t.after(async () => {
    await runner.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const capacity = runner.capacity();
  assert.equal(capacity.effectiveMaxConcurrent, 2);
  assert.equal(capacity.configuredMaxConcurrent, 2);
  assert.equal(capacity.localResourceAdmission.admissionOnly, true);
  loadOne = 14;
  const busy = runner.capacity();
  assert.equal(busy.blocked, false);
  assert.equal(busy.constrained, true);
  assert.equal(busy.effectiveMaxConcurrent, 0);
  assert.equal(busy.localResourceAdmission.reason, "CPU_PRESSURE");
  loadOne = 0.1;
  assert.equal(runner.capacity().effectiveMaxConcurrent, 2);
});
