import test from "node:test";
import assert from "node:assert/strict";
import {
  createWindowsCpuSampler,
  windowsCpuConstrained,
} from "../src/windows-cpu-capacity.js";

const cpu = (user, idle) => ({
  times: { user, idle, sys: 0, nice: 0, irq: 0 },
});

test("Windows CPU sampler measures real elapsed CPU utilization", () => {
  const sample = createWindowsCpuSampler();
  assert.equal(sample([cpu(1000, 1000)], 0).state, "WARMUP");
  const busy = sample([cpu(1950, 1050)], 1000);
  assert.equal(busy.state, "MEASURED");
  assert.equal(busy.busyRatio, 0.95);
  assert.equal(windowsCpuConstrained(busy), true);
  assert.deepEqual(sample([cpu(1960, 1090)], 1050), busy);
  const idle = sample([cpu(2050, 1950)], 2000);
  assert.equal(idle.busyRatio, 0.1);
  assert.equal(windowsCpuConstrained(idle), false);
});

test("missing, stale, reset or zero-time samples never report idle", () => {
  const sample = createWindowsCpuSampler();
  for (const [cpus, at] of [
    [[], 0],
    [[cpu(1000, 1000)], 1],
    [[cpu(1000, 1000)], 1001],
    [[cpu(999, 999)], 2001],
    [[cpu(2000, 2000)], 15000],
    [[cpu(2001, 2001), cpu(1, 1)], 16000],
    [[cpu(3000, 3000)], 15000],
    [[cpu(NaN, 1)], 16000],
  ]) {
    const value = sample(cpus, at);
    assert.equal(value.busyRatio, null);
    assert.equal(windowsCpuConstrained(value), true);
  }
});

test("license and pressure policy rejects malformed or saturated CPU evidence", () => {
  for (const value of [undefined, null, {}, NaN, -1, 0.9, 1, 2]) {
    assert.equal(
      windowsCpuConstrained({ state: "MEASURED", busyRatio: value }),
      true,
    );
  }
  assert.equal(windowsCpuConstrained({ state: "WARMUP", busyRatio: 0 }), true);
  assert.equal(
    windowsCpuConstrained({ state: "MEASURED", busyRatio: 0 }),
    false,
  );
});
