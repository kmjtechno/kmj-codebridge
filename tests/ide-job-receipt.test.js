import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { compactIdeJobReceipt } from "../src/ide-job-receipt.js";

const job = (overrides = {}) => ({
  id: "job_safe_1",
  state: "succeeded",
  exitCode: 0,
  output: [
    "Build complete",
    "CTEST_Debug=PASS",
    "CTEST_Release=PASS",
    "HARDWARE_ACTIVITY=NONE",
    "CALIBRATION_RELEASE_APPROVED=NO",
    "token=plaintext-exfiltration-example",
    "API_KEY=SHOULD_NEVER_APPEAR",
  ].join("\n"),
  ...overrides,
});

test("returns compact verified runner state, not full logs or fake release approval", () => {
  const result = compactIdeJobReceipt(job());
  assert.equal(result.state, "succeeded");
  assert.equal(result.executionSucceeded, true);
  assert.equal(result.approvalOrDeploymentProven, false);
  assert.deepEqual(
    result.markers.map((m) => m.key),
    [
      "CTEST_Debug",
      "CTEST_Release",
      "HARDWARE_ACTIVITY",
      "CALIBRATION_RELEASE_APPROVED",
    ],
  );
  assert.ok(!JSON.stringify(result).includes("plaintext-exfiltration-example"));
  assert.ok(!JSON.stringify(result).includes("SHOULD_NEVER_APPEAR"));
  assert.match(result.logSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.logTailAvailableVia, "get_job_status");
});

test("a project printing PASS cannot turn failed or queued job into verified completion", () => {
  for (const [state, exit] of [
    ["failed", 1],
    ["queued", null],
    ["running", null],
    ["cancelled", null],
    ["timed_out", null],
  ]) {
    const result = compactIdeJobReceipt(job({ state, exitCode: exit }));
    assert.equal(result.executionSucceeded, false);
    assert.equal(result.approvalOrDeploymentProven, false);
  }
});

test("rejects untrusted job identity and sanitizes unknown state", () => {
  assert.throws(
    () => compactIdeJobReceipt({ id: "../private", state: "succeeded" }),
    /IDE_JOB_INVALID/,
  );
  assert.equal(
    compactIdeJobReceipt(job({ state: "FAKE_SUCCEEDED" })).state,
    "unknown",
  );
});

test("limits marker output even when untrusted project prints many log lines", () => {
  const output = Array.from(
    { length: 80 },
    (_, i) => "TEST_CASE" + i + "=PASS",
  ).join("\n");
  const result = compactIdeJobReceipt(job({ output }));
  assert.equal(result.markers.length, 16);
  assert.equal(result.markersTruncated, true);
});

test("redacts sensitive-looking markers and malformed lines", () => {
  const result = compactIdeJobReceipt(
    job({
      output: [
        "BUILD_TOKEN=1234",
        "TEST_PRIVATE_KEY=0",
        "HARDWARE_SECRET=1",
        "TEST_RUN=PASS",
        "TEST_RUN=WITH SPACES",
        "TEST_RUN=fail;rm -rf /",
        "EXACT_SOURCE_SHA=" + "a".repeat(40),
      ].join("\n"),
    }),
  );
  assert.deepEqual(
    result.markers.map((m) => m.key),
    ["TEST_RUN", "EXACT_SOURCE_SHA"],
  );
});

test("MCP dispatcher reuses policy-gated, idempotent project command; no raw shell", () => {
  const source = fs.readFileSync(path.resolve("src/tools.js"), "utf8");
  assert.match(source, /ide_run_project_task: \{/);
  assert.match(source, /ide_job_receipt: \{/);
  assert.match(source, /if \(name === "ide_run_project_task"\) \{/);
  assert.match(source, /dispatchCore\s*\(\s*"run_project_command"/);
  assert.match(source, /dispatchCore\s*\(\s*"get_job_status"/);
  assert.match(source, /IDE_COMMAND_NOT_CONFIGURED/);
  assert.match(source, /permissions\.includes\("read"\)/);
  assert.doesNotMatch(
    source.slice(
      source.indexOf('if (name === "ide_run_project_task")'),
      source.indexOf('if (name === "run_project_command")'),
    ),
    /\b(?:spawn|exec|eval)\s*\(/,
  );
});

test("receipt digest binds gate, state, exit code and log hash and is stable", () => {
  const base = job({
    gate: "command:cmake_test:debug:build@lane#" + "a".repeat(40),
    startedAt: "2026-11-08T10:00:00.000Z",
    endedAt: "2026-11-08T10:01:00.000Z",
    truncated: false,
  });
  const a = compactIdeJobReceipt(base);
  assert.match(a.receiptSha256, /^[a-f0-9]{64}$/);
  assert.equal(a.gate, base.gate);
  assert.equal(compactIdeJobReceipt(base).receiptSha256, a.receiptSha256);
  for (const change of [
    { exitCode: 1 },
    { state: "failed" },
    { output: "different" },
    { gate: "command:cmake_test:release:build@lane#" + "b".repeat(40) },
    { truncated: true },
  ])
    assert.notEqual(
      compactIdeJobReceipt({ ...base, ...change }).receiptSha256,
      a.receiptSha256,
    );
});

test("hostile gate or timestamp strings are dropped, not echoed", () => {
  const r = compactIdeJobReceipt(
    job({ gate: "x\nTOKEN=abc;rm -rf /", startedAt: "<script>" }),
  );
  assert.equal(r.gate, null);
  assert.equal(r.startedAt, null);
});

test("deduplicates repeated markers without hiding conflicting statuses", () => {
  const output = [
    ...Array(30).fill("TEST_RETRY=PASS"),
    "TEST_RETRY=FAIL",
    "TEST_RETRY=PASS",
  ].join("\n");
  const result = compactIdeJobReceipt(
    job({ output, state: "failed", exitCode: 1 }),
  );
  assert.deepEqual(result.markers, [
    { key: "TEST_RETRY", value: "FAIL" },
    { key: "TEST_RETRY", value: "PASS" },
  ]);
  assert.equal(result.repeatedMarkers, 30);
  assert.equal(result.executionSucceeded, false);
  assert.equal(result.markersTruncated, false);
});

test("numeric test summaries are bounded, unverified and do not copy logs", () => {
  const output = [
    "100% tests passed, 0 tests failed out of 3",
    "19 passed, 34 subtests passed in 0.52s",
    "test result: ok. 5 passed; 0 failed; 1 ignored; 0 measured; 3 filtered out; finished in 0.02s",
    "SECRET=not-for-chat",
  ].join("\n");
  const result = compactIdeJobReceipt(
    job({ output, state: "failed", exitCode: 1 }),
  );
  assert.deepEqual(result.testSummaries, [
    { framework: "ctest", total: 3, failed: 0, passed: 3 },
    { framework: "pytest", passed: 19, subtestsPassed: 34 },
    {
      framework: "cargo",
      passed: 5,
      failed: 0,
      ignored: 1,
      measured: 0,
      filteredOut: 3,
    },
  ]);
  assert.equal(result.testSummariesVerified, false);
  assert.equal(result.executionSucceeded, false);
  assert.ok(!JSON.stringify(result).includes("not-for-chat"));
});

const evidenceOutput = [
  "DESKTOP_EVIDENCE_ID=" + "a".repeat(32),
  "DESKTOP_EVIDENCE_SHA256=" + "b".repeat(64),
  "DESKTOP_EVIDENCE_BYTES=400",
  "DESKTOP_CAPTURE=LOCAL_PNG_ONLY",
  "DESKTOP_SCREENSHOT_TRANSFER=NOT_ATTEMPTED",
].join("\n");

test("native capture receipt exposes only a scoped reported image handle", () => {
  const result = compactIdeJobReceipt(
    job({
      gate: "command:studio_desktop_capture:release:inspect",
      output: evidenceOutput + "\nSECRET=private",
    }),
  );
  assert.deepEqual(result.desktopEvidence, {
    evidenceId: "a".repeat(32),
    expectedSha256: "b".repeat(64),
    bytes: 400,
    reportedOnly: true,
    imageVerified: false,
    imageTransferred: false,
    verificationTool: "studio_desktop_evidence_image",
  });
  assert.equal(result.approvalOrDeploymentProven, false);
  assert.ok(!JSON.stringify(result).includes("SECRET=private"));
});

test("native capture metadata cannot be forged by unrelated or failed jobs", () => {
  const base = {
    gate: "command:studio_desktop_capture:release:inspect",
    output: evidenceOutput,
  };
  for (const change of [
    { gate: "command:other:release:inspect" },
    { gate: "command:studio_desktop_capture:release:inspect@lane" },
    { state: "failed", exitCode: 1 },
    { truncated: true },
    { output: evidenceOutput + "\nDESKTOP_EVIDENCE_BYTES=500" },
    { output: evidenceOutput.replace("BYTES=400", "BYTES=1200001") },
    { output: evidenceOutput.replace("LOCAL_PNG_ONLY", "REMOTE_PNG") },
    { output: evidenceOutput.replace("NOT_ATTEMPTED", "PASS") },
  ]) {
    assert.equal(
      compactIdeJobReceipt(job({ ...base, ...change })).desktopEvidence,
      undefined,
    );
  }
});

test("approved desktop inspection blocker is bounded and never implies control", () => {
  const base = {
    gate: "command:studio_desktop_ui:release:inspect",
    state: "failed",
    exitCode: 1,
    output: "DESKTOP_BLOCKED=DESKTOP_FOREGROUND_NOT_APPROVED_TARGET",
  };
  assert.deepEqual(compactIdeJobReceipt(job(base)).desktopBlocker, {
    code: "DESKTOP_FOREGROUND_NOT_APPROVED_TARGET",
    reportedOnly: true,
  });
  for (const change of [
    { state: "succeeded", exitCode: 0 },
    { gate: "command:unrelated:release:inspect" },
    { truncated: true },
    { output: "DESKTOP_BLOCKED=DESKTOP_SECRET_TOKEN" },
    { output: base.output + "\n" + base.output },
  ]) {
    assert.equal(
      compactIdeJobReceipt(job({ ...base, ...change })).desktopBlocker,
      undefined,
    );
  }
});

function nodeFooter(prefix = "ℹ", changes = {}) {
  const fields = {
    tests: 7,
    suites: 1,
    pass: 4,
    fail: 1,
    cancelled: 0,
    skipped: 1,
    todo: 1,
    ...changes,
  };
  return Object.entries(fields)
    .map(([key, value]) => prefix + " " + key + " " + value)
    .join("\n");
}

test("Node spec and TAP receipts expose complete consistent numeric counts", () => {
  for (const prefix of ["ℹ", "#"]) {
    const result = compactIdeJobReceipt(
      job({
        state: "failed",
        exitCode: 1,
        output: nodeFooter(prefix) + "\nPRIVATE_TOKEN=not-for-chat",
      }),
    );
    assert.deepEqual(result.testSummaries, [
      {
        framework: "node",
        total: 7,
        suites: 1,
        passed: 4,
        failed: 1,
        cancelled: 0,
        skipped: 1,
        todo: 1,
      },
    ]);
    assert.equal(result.testSummariesVerified, false);
    assert.equal(result.executionSucceeded, false);
    assert.ok(!JSON.stringify(result).includes("not-for-chat"));
  }
});

test("Node receipts reject incomplete, mixed, inconsistent or oversized footers", () => {
  const valid = nodeFooter();
  for (const output of [
    valid.split("\n").slice(0, -1).join("\n"),
    valid.replace("ℹ pass", "# pass"),
    nodeFooter("ℹ", { tests: 99 }),
    nodeFooter("ℹ", { fail: 10000000 }),
    valid.replace("ℹ pass 4", "ℹ skipped 4"),
    valid + "\nℹ tests 8\nℹ suites 1",
  ]) {
    assert.equal(
      compactIdeJobReceipt(job({ output })).testSummaries,
      undefined,
    );
  }
});

test("the latest complete Node footer replaces earlier counts", () => {
  const output =
    nodeFooter() + "\n" + nodeFooter("#", { tests: 8, pass: 5 });
  const result = compactIdeJobReceipt(job({ output }));
  assert.equal(result.testSummaries.length, 1);
  assert.equal(result.testSummaries[0].total, 8);
  assert.equal(result.testSummaries[0].passed, 5);
});

test("PHPUnit receipts preserve reported counts without inferring failures as passed", () => {
  const result = compactIdeJobReceipt(
    job({
      output:
        "OK (5 tests, 10 assertions)\n" +
        "Tests: 8, Assertions: 17, Errors: 1, Failures: 2, Skipped: 1",
      state: "failed",
      exitCode: 1,
    }),
  );
  assert.deepEqual(result.testSummaries, [
    {
      framework: "phpunit",
      total: 8,
      assertions: 17,
      errors: 1,
      failed: 2,
      skipped: 1,
    },
  ]);
  assert.equal(result.testSummariesVerified, false);
  assert.equal(result.executionSucceeded, false);
  assert.deepEqual(
    compactIdeJobReceipt(job({ output: "OK (1 test, 2 assertions)" }))
      .testSummaries,
    [
      {
        framework: "phpunit",
        total: 1,
        assertions: 2,
        passed: 1,
        failed: 0,
        errors: 0,
      },
    ],
  );
});

test("PHPUnit summaries reject duplicate, oversized, unknown and malformed fields", () => {
  for (const output of [
    "Tests: 1, Assertions: 2, Failures: 1, Failures: 0",
    "Tests: 1, Assertions: 2, Errors: 2",
    "Tests: 1, Assertions: 10000000",
    "Tests: 1, Assertions: 2, Token: private",
    "OK (1 test, 2 assertions)\nTests: 2",
  ]) {
    assert.equal(
      compactIdeJobReceipt(job({ output })).testSummaries,
      undefined,
    );
  }
});
