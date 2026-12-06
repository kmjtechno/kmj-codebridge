import assert from "node:assert/strict";
import { test } from "node:test";
import {
  normalizeAgentProcessMetrics,
  sampleAgentProcessMetrics,
} from "../src/agent-process-metrics.js";

const context = {
  projects: [{ id: "p1" }],
  project: "p1",
  running: true,
};

test("actual current-process CPU and memory counters are numeric", () => {
  const observed = sampleAgentProcessMetrics(context);
  assert.equal(observed.scope, "DEDICATED_AGENT_PROCESS");
  assert.ok(observed.rssBytes > 0);
  assert.ok(observed.heapTotalBytes >= observed.heapUsedBytes);
  assert.deepEqual(normalizeAgentProcessMetrics(observed), observed);
});

test("shared, mismatched and stopped agent contexts are ineligible", () => {
  for (const change of [
    { projects: [{ id: "p1" }, { id: "p2" }] },
    { projects: [] },
    { project: "p2" },
    { running: false },
  ]) {
    assert.equal(sampleAgentProcessMetrics({ ...context, ...change }), null);
  }
});

test("untrusted counter objects cannot leak raw metadata", () => {
  const observed = sampleAgentProcessMetrics(context);
  assert.deepEqual(
    normalizeAgentProcessMetrics({ ...observed, token: "private" }),
    observed,
  );
  for (const change of [
    { scope: "SHARED_AGENT" },
    { cpuUserMs: -1 },
    { rssBytes: Infinity },
    { heapUsedBytes: observed.heapTotalBytes + 1 },
    { uptimeSeconds: "100" },
  ]) {
    assert.equal(
      normalizeAgentProcessMetrics({ ...observed, ...change }),
      null,
    );
  }
});
