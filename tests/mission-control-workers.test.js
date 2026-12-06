import test from "node:test";
import assert from "node:assert/strict";
import { buildMissionWorkers } from "../src/mission-control-workers.js";

const scope = { device: "d1", project: "p1" };
const fixture = () => ({
  ok: true,
  value: {
    ...scope,
    evidence: "ACTIVE_AGENT_WORKER_HANDLES",
    processAvailable: true,
    workers: Object.fromEntries(
      ["gate", "repair", "githubCiWatch", "localDraft", "coding"].map(
        (kind) => [
          kind,
          { configured: true, loopStarted: kind === "gate", token: "PRIVATE" },
        ],
      ),
    ),
  },
});

test("worker handle snapshot is scoped and excludes arbitrary metadata", () => {
  const value = buildMissionWorkers({ ...scope, report: fixture() });
  assert.equal(value.status, "AVAILABLE");
  assert.equal(value.items.length, 5);
  assert.equal(value.items.filter((item) => item.loopStarted).length, 1);
  assert.doesNotMatch(JSON.stringify(value), /PRIVATE|token/);
});

test("foreign, stopped and incomplete worker observations fail closed", () => {
  const foreign = fixture();
  foreign.value.device = "other";
  const stopped = fixture();
  stopped.value.processAvailable = false;
  const incomplete = fixture();
  incomplete.value.workers.coding.loopStarted = null;
  for (const report of [foreign, stopped, incomplete]) {
    assert.equal(
      buildMissionWorkers({ ...scope, report }).status,
      "UNAVAILABLE",
    );
  }
});

test("native coding readiness preserves only the bounded cached observation", () => {
  const report = fixture();
  const coding = report.value.workers.coding;
  coding.loopStarted = true;
  coding.nativeModelFabric = {
    readiness: "FREE_ADMISSION_CACHED",
    evidence: "CACHED_OBSERVATION_ONLY",
    liveInferenceVerified: false,
    token: "PRIVATE",
  };
  const value = buildMissionWorkers({ ...scope, report });
  assert.deepEqual(value.items[4].nativeModelFabric, {
    readiness: "FREE_ADMISSION_CACHED",
    evidence: "CACHED_OBSERVATION_ONLY",
    liveInferenceVerified: false,
  });
  assert.doesNotMatch(JSON.stringify(value), /PRIVATE|token/);
});

test("missing, malformed and contradictory native status cannot claim readiness", () => {
  const report = fixture();
  assert.equal(
    buildMissionWorkers({ ...scope, report }).items[4].nativeModelFabric,
    undefined,
  );
  const coding = report.value.workers.coding;
  for (const invalid of [
    null,
    { readiness: "FREE_ADMISSION_CACHED" },
    {
      readiness: "FREE_ADMISSION_CACHED",
      evidence: "CACHED_OBSERVATION_ONLY",
      liveInferenceVerified: false,
    },
    {
      readiness: "UNKNOWN_TOKEN",
      evidence: "CACHED_OBSERVATION_ONLY",
      liveInferenceVerified: true,
    },
  ]) {
    coding.nativeModelFabric = invalid;
    assert.deepEqual(
      buildMissionWorkers({ ...scope, report }).items[4].nativeModelFabric,
      {
        readiness: "NOT_VERIFIED",
        evidence: "CACHED_OBSERVATION_ONLY",
        liveInferenceVerified: false,
      },
    );
  }
});

test("Mission Control forwards only authenticated bounded dedicated metrics", () => {
  const report = fixture();
  const metrics = {
    scope: "DEDICATED_AGENT_PROCESS",
    uptimeSeconds: 10,
    cpuUserMs: 120,
    cpuSystemMs: 20,
    rssBytes: 80,
    heapUsedBytes: 40,
    heapTotalBytes: 60,
  };
  report.value.processMetrics = { ...metrics, privatePath: "PRIVATE" };
  assert.deepEqual(
    buildMissionWorkers({ ...scope, report }).processMetrics,
    metrics,
  );
  report.value.processMetrics.cpuUserMs = -1;
  assert.equal(
    buildMissionWorkers({ ...scope, report }).processMetrics,
    undefined,
  );
  report.value.processMetrics = metrics;
  report.value.device = "other";
  assert.equal(
    buildMissionWorkers({ ...scope, report }).processMetrics,
    undefined,
  );
});
