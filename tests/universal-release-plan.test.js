import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  planUniversalRelease,
  RELEASE_REPORT_GATES,
  UNIVERSAL_RELEASE_PROJECTS,
} from "../src/universal-release-plan.js";

const NOW = 1_790_000_000_000;
const REV = "a".repeat(40);
const PREVIOUS = "b".repeat(40);

function observation() {
  return {
    projectId: "codebridge",
    repository: "kmjtechno/kmj-codebridge",
    branch: "main",
    revision: REV,
    liveRevision: REV,
    observedAt: NOW,
    reports: RELEASE_REPORT_GATES.map((gate) => ({
      gate,
      revision: REV,
      status: "pass",
      observedAt: NOW,
      receiptDigest: "c".repeat(64),
    })),
  };
}

function request(observations = [observation()]) {
  return {
    mode: "one-click",
    projectIds: ["codebridge"],
    notBefore: null,
    observations,
  };
}

test("Release OS covers the fixed product inventory without granting deploy authority", () => {
  assert.equal(UNIVERSAL_RELEASE_PROJECTS.length, 13);
  assert.equal(new Set(UNIVERSAL_RELEASE_PROJECTS.map((p) => p.id)).size, 13);
  assert.equal(
    UNIVERSAL_RELEASE_PROJECTS.find((p) => p.id === "cloud-ide").branch,
    "kmj/product-main",
  );
  const plan = planUniversalRelease(
    {
      ...request([]),
      projectIds: UNIVERSAL_RELEASE_PROJECTS.map((p) => p.id),
    },
    NOW,
  );
  assert.equal(plan.authorization, "NONE");
  assert.equal(plan.execution, "NOT_PERFORMED");
  assert.equal(
    plan.projects.filter((p) => p.state === "ADAPTER_NOT_ENROLLED").length,
    11,
  );
  assert.equal(
    plan.projects.find((p) => p.id === "modelfabric").componentOf,
    "main-platform",
  );
});

test("Complete reports never establish signing or deployment authority", () => {
  const plan = planUniversalRelease(request(), NOW);
  assert.equal(plan.state, "PLANNING_ONLY");
  assert.equal(plan.projects[0].state, "REPORTED_CURRENT_RECHECK_REQUIRED");
  assert.equal(plan.projects[0].authorization, "NONE");
});

test("Missing, stale, failed and mismatched runtime reports are not ready", () => {
  const incomplete = observation();
  incomplete.reports = incomplete.reports.filter((r) => r.gate !== "signature");
  assert.equal(
    planUniversalRelease(request([incomplete]), NOW).projects[0].nextGate,
    "signature",
  );
  const failed = observation();
  failed.reports.find((r) => r.gate === "zero_additional_cost").status = "fail";
  const blocked = planUniversalRelease(request([failed]), NOW).projects[0];
  assert.equal(blocked.state, "REPORTED_BLOCKED");
  assert.equal(blocked.nextGate, "zero_additional_cost");
  const old = observation();
  old.reports[0].observedAt = NOW - 300_001;
  assert.equal(
    planUniversalRelease(request([old]), NOW).projects[0].nextGate,
    "adapter",
  );
  assert.equal(
    planUniversalRelease(request(), NOW + 300_001).projects[0].state,
    "STALE_REPORT",
  );
  const mismatch = { ...observation(), liveRevision: PREVIOUS };
  assert.equal(
    planUniversalRelease(request([mismatch]), NOW).projects[0].state,
    "REPORTED_RUNTIME_MISMATCH",
  );
});

test("Release reports reject arbitrary project, repository, ref, command and evidence drift", () => {
  for (const mutation of [
    (r) => (r.projectId = "constructor"),
    (r) => (r.repository = "other/codebridge"),
    (r) => (r.branch = "unreviewed"),
    (r) => (r.revision = "main"),
    (r) => (r.command = "arbitrary"),
    (r) => (r.observedAt = NOW + 1),
    (r) => (r.reports[0].revision = PREVIOUS),
    (r) => (r.reports[0].observedAt = NOW + 1),
    (r) => (r.reports[0].receiptDigest = "unverified"),
    (r) => (r.reports[0].status = true),
    (r) => (r.reports[1] = r.reports[0]),
    (r) => (r.reports[0].gate = "__proto__"),
  ]) {
    const record = observation();
    mutation(record);
    assert.throws(
      () => planUniversalRelease(request([record]), NOW),
      /RELEASE_(REPORT|GATE)_/,
    );
  }
  assert.throws(
    () => planUniversalRelease(request([observation(), observation()]), NOW),
    /RELEASE_REPORT_DUPLICATE/,
  );
  assert.throws(
    () =>
      planUniversalRelease(
        { ...request(), projectIds: ["codebridge", "codebridge"] },
        NOW,
      ),
    /RELEASE_PLAN_REQUEST_INVALID/,
  );
});

test("Automatic and scheduled modes remain planning-only with bounded times", () => {
  const automatic = planUniversalRelease(
    { ...request(), mode: "automatic" },
    NOW,
  );
  assert.equal(automatic.execution, "NOT_PERFORMED");
  const scheduled = {
    ...request(),
    mode: "scheduled",
    notBefore: NOW + 60_000,
  };
  assert.equal(planUniversalRelease(scheduled, NOW).authorization, "NONE");
  for (const notBefore of [null, NOW - 1, NOW + 31 * 86_400_000])
    assert.throws(
      () => planUniversalRelease({ ...scheduled, notBefore }, NOW),
      /RELEASE_SCHEDULE_INVALID/,
    );
});

test("Read-only CLI refuses arbitrary arguments and does not leak malformed input", () => {
  const script = "scripts/universal-release-plan.mjs";
  const list = spawnSync(process.execPath, [script, "--list"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(list.status, 0);
  assert.equal(JSON.parse(list.stdout).projects.length, 13);
  for (const [args, input] of [
    [["--deploy"], ""],
    [["--plan"], "{invalid input"],
    [["--plan"], " ".repeat(128 * 1024 + 1)],
  ]) {
    const run = spawnSync(process.execPath, [script, ...args], {
      input,
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(run.status, 2);
    const result = JSON.parse(run.stdout);
    assert.equal(result.state, "BLOCKED");
    assert.equal(result.execution, "NOT_PERFORMED");
    assert.equal(result.authorization, "NONE");
    assert.equal(run.stdout.includes("invalid input"), false);
  }
});
