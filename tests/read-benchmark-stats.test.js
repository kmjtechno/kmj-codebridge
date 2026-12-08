import assert from "node:assert/strict";
import test from "node:test";
import {
  countSuccessfulReadResults,
  nearestRank,
  summarizeReadProbe,
} from "../src/read-benchmark-stats.js";

test("nearest-rank p50/p95 are deterministic and do not mutate measurements", () => {
  const data = [9, 2, 1, 8, 4, 3, 7, 5, 6, 10];
  const original = [...data];
  assert.equal(nearestRank(data, 0.5), 5);
  assert.equal(nearestRank(data, 0.95), 10);
  assert.deepEqual(data, original);
  assert.equal(nearestRank([], 0.95), null);
});

test("100 batched reads report real passing and failing counts, not speed claims", () => {
  const rows = Array.from({ length: 13 }, (_, i) => ({
    mode: i % 2 ? "full" : "compact",
    reads: i === 12 ? 4 : 8,
    passed: i === 12 ? 3 : 8,
    elapsedMs: 100 + i,
    responseBytes: (i % 2 ? 1000 : 100) + i,
  }));
  const report = summarizeReadProbe(rows);
  assert.equal(report.reads, 100);
  assert.equal(report.passed, 99);
  assert.equal(report.failed, 1);
  assert.equal(report.byMode.compact.reads, 52);
  assert.equal(report.byMode.full.reads, 48);
  assert.equal(report.byMode.compact.failed, 1);
  assert.equal(report.byMode.full.failed, 0);
  assert.equal(report.byMode.compact.batchP50Ms, 106);
  assert.equal(report.byMode.full.batchP95Ms, 111);
  assert.ok(report.byMode.compact.totalResponseBytes > 0);
  assert.equal(report.limitations.length, 3);
  assert.ok(!JSON.stringify(report).includes("token"));
});

test("invalid measurements fail closed instead of forging positive result", () => {
  for (const invalid of [
    [{ mode: "full", reads: 9, passed: 9, elapsedMs: 1, responseBytes: 1 }],
    [{ mode: "full", reads: 8, passed: 9, elapsedMs: 1, responseBytes: 1 }],
    [{ mode: "compact", reads: 8, passed: 8, elapsedMs: -1, responseBytes: 1 }],
    [{ mode: "compact", reads: 8, passed: 8, elapsedMs: 1, responseBytes: -1 }],
    [{ mode: "other", reads: 8, passed: 8, elapsedMs: 1, responseBytes: 1 }],
  ])
    assert.throws(
      () => summarizeReadProbe(invalid),
      /INVALID_BENCHMARK_SAMPLE/,
    );
  assert.throws(() => nearestRank([1, Number.NaN], 0.95), /INVALID/);
});

test("one failed read does not mask later successes in same batch", () => {
  const calls = [
    { key: "read-0", tool: "project_progress" },
    { key: "read-1", tool: "execution_capacity" },
    { key: "read-2", tool: "policy_catalog" },
  ];
  const rows = [
    { ...calls[0], ok: false, error: "ACCESS_DENIED" },
    { ...calls[1], ok: true },
    { ...calls[2], ok: true },
  ];
  assert.equal(countSuccessfulReadResults(rows, calls), 2);
  assert.equal(countSuccessfulReadResults([rows[2], rows[1], rows[0]], calls), 0);
  assert.equal(countSuccessfulReadResults(rows.slice(0, 2), calls), 0);
  assert.equal(
    countSuccessfulReadResults(
      rows.map((row, i) =>
        i === 2 ? { ...row, tool: "read_file" } : row,
      ),
      calls,
    ),
    0,
  );
  assert.equal(
    countSuccessfulReadResults(
      rows.map((row, i) => (i === 1 ? { ...row, ok: "true" } : row)),
      calls,
    ),
    0,
  );
});
