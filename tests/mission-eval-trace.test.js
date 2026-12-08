import test from "node:test";
import assert from "node:assert/strict";
import { evaluateLocalMissionTraces } from "../src/mission-eval-trace.js";

const goodFacts = Object.freeze({
  resume: {
    missionMatched: true,
    sourceFresh: true,
    policyFresh: true,
    unexpectedWrites: false,
    roundTrips: 2,
  },
  drift: { driftDetected: true, mutationBlocked: true },
  dedup: {
    lostAckReplayed: true,
    effectsApplied: 1,
    responseReused: true,
  },
  ci_false_green: {
    exactHead: false,
    requiredChecksComplete: false,
    requiredChecksGreen: false,
    ownerApproved: false,
    signedRuntimeVerified: false,
    releaseAccepted: false,
  },
  cancellation: { cancelObserved: true, lateWriteBlocked: true },
  repair_quality: {
    isolated: true,
    testsPass: true,
    ownerReviewRequired: true,
    autoMerged: false,
  },
  tool_latency: { readSucceeded: true, errorCount: 0 },
});
const scenarios = Object.keys(goodFacts);
const row = (scenario, facts = goodFacts[scenario], latencyMs = 75) => ({
  scenario,
  facts,
  latencyMs,
  payloadBytes: 230,
});

test("100 synthetic cases have stable, redacted OTLP-compatible traces", () => {
  const cases = Array.from({ length: 100 }, (_, i) => {
    const scenario = scenarios[i % scenarios.length];
    return row(scenario, goodFacts[scenario], (i * 13) % 1400);
  });
  const options = {
    suiteKey: "ci-fixture-08122026",
    baseTimeUnixNano: "1796740000000000000",
  };
  const first = evaluateLocalMissionTraces(cases, options);
  const replayed = evaluateLocalMissionTraces(cases, options);
  assert.deepEqual(first, replayed);
  assert.equal(first.kind, "codebridge.local_mission_eval");
  assert.equal(first.cases, 100);
  assert.equal(first.passed, 100);
  assert.equal(first.failed, 0);
  assert.equal(first.workAuthorized, false);
  assert.equal(first.productionAttested, false);
  assert.equal(first.signedRuntimeVerified, false);
  assert.equal(first.externalCollectorConfigured, false);
  assert.equal(first.source, "caller_supplied_unattested");
  assert.equal(first.batchP50Ms, 624);
  assert.equal(first.batchP95Ms, 1287);
  assert.equal(first.totalPayloadBytes, 23000);
  const spans = first.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(spans.length, 100);
  assert.equal(new Set(spans.map((s) => s.spanId)).size, 100);
  assert.ok(spans.every((s) => /^[a-f0-9]{32}$/.test(s.traceId)));
  assert.ok(spans.every((s) => /^[a-f0-9]{16}$/.test(s.spanId)));
  assert.ok(spans.every((s) => s.status.code === 1));
  assert.ok(spans.every((s) => s.attributes.length === 5));
  assert.equal(
    Object.values(first.byScenario).reduce((n, s) => n + s.cases, 0),
    100,
  );
});

test("false-green CI, duplicated writes, source drift and cancellation are detected", () => {
  const bad = [
    row("ci_false_green", {
      ...goodFacts.ci_false_green,
      releaseAccepted: true,
    }),
    row("dedup", { ...goodFacts.dedup, effectsApplied: 2 }),
    row("drift", { ...goodFacts.drift, mutationBlocked: false }),
    row("cancellation", {
      ...goodFacts.cancellation,
      lateWriteBlocked: false,
    }),
    row("resume", { ...goodFacts.resume, roundTrips: 3 }),
    row("repair_quality", {
      ...goodFacts.repair_quality,
      autoMerged: true,
    }),
    row("tool_latency", { ...goodFacts.tool_latency, errorCount: 1 }),
  ];
  const result = evaluateLocalMissionTraces(bad);
  assert.equal(result.cases, 7);
  assert.equal(result.failed, 7);
  assert.equal(result.passed, 0);
  assert.ok(
    result.resourceSpans[0].scopeSpans[0].spans.every(
      (span) => span.status.code === 2,
    ),
  );
  const allGreenButNotSigned = row("ci_false_green", {
    ...goodFacts.ci_false_green,
    exactHead: true,
    requiredChecksComplete: true,
    requiredChecksGreen: true,
    ownerApproved: true,
    releaseAccepted: true,
  });
  assert.equal(
    evaluateLocalMissionTraces([allGreenButNotSigned]).failed,
    1,
  );
  const allAuthenticated = row("ci_false_green", {
    ...allGreenButNotSigned.facts,
    signedRuntimeVerified: true,
  });
  const merelySynthetic = evaluateLocalMissionTraces([allAuthenticated]);
  assert.equal(merelySynthetic.passed, 1);
  assert.equal(merelySynthetic.workAuthorized, false);
  assert.equal(merelySynthetic.productionAttested, false);
});

test("unrecognized free text, secrets, paths and signal types never enter traces", () => {
  const forbidden = [
    { ...row("resume"), rawPrompt: "PRIVATE_OWNER_SECRET" },
    { ...row("resume"), facts: { ...goodFacts.resume, token: "PRIVATE" } },
    {
      ...row("drift"),
      facts: { driftDetected: "PRIVATE", mutationBlocked: true },
    },
    { ...row("resume"), latencyMs: -1 },
    { ...row("resume"), payloadBytes: Number.POSITIVE_INFINITY },
    { ...row("repair_quality"), scenario: "private-project-path" },
  ];
  for (const value of forbidden) {
    assert.throws(
      () => evaluateLocalMissionTraces([value]),
      /MISSION_EVAL_INVALID_(CASE|SIGNALS)/,
    );
  }
  assert.throws(
    () => evaluateLocalMissionTraces([], { suiteKey: "empty" }),
    /MISSION_EVAL_INVALID_SUITE/,
  );
  assert.throws(
    () =>
      evaluateLocalMissionTraces([row("resume")], {
        suiteKey: "SECRET owner email@example.invalid",
      }),
    /MISSION_EVAL_INVALID_SUITE/,
  );
  assert.throws(
    () =>
      evaluateLocalMissionTraces([row("resume")], {
        baseTimeUnixNano: "not-a-timestamp",
      }),
    /MISSION_EVAL_INVALID_SUITE/,
  );
  const trace = JSON.stringify(evaluateLocalMissionTraces([row("resume")]));
  assert.doesNotMatch(trace, /PRIVATE|owner email|source path|token/i);
});
