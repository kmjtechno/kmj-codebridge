import test from "node:test";
import assert from "node:assert/strict";

import {
  MONTHLY_CALL_ALLOWANCES,
  WARNING_THRESHOLD_PERCENT,
  evaluateHostedQuota,
  monthlyAllowance,
  monthlyWindowUtc,
  recordExecutionReceipts,
  shouldCountExecution,
} from "../src/hosted-usage-policy.js";

test("monthlyWindowUtc resets at 00:00 UTC on day 1 of next month", () => {
  // 2026-12-31T14:30:00Z
  const win = monthlyWindowUtc(1798727400);
  assert.equal(win.period, "2026-12");
  assert.equal(win.startAt, 1796083200);
  assert.equal(win.resetAt, 1798761600);
});

test("shouldCountExecution enforces exact-once accounting rules", () => {
  assert.equal(shouldCountExecution("completed", false), true);
  assert.equal(shouldCountExecution("completed_error", false), true);
  assert.equal(shouldCountExecution("completed", true), false);
  assert.equal(shouldCountExecution("completed_error", true), false);
  assert.equal(shouldCountExecution("denied", false), false);
  assert.equal(shouldCountExecution("transport_failed", false), false);
  assert.throws(
    () => shouldCountExecution("unexpected", false),
    /CODEBRIDGE_INVALID_EXECUTION_OUTCOME/,
  );
});

test("evaluateHostedQuota warns at 80% and pauses at 100% without overage", () => {
  assert.equal(WARNING_THRESHOLD_PERCENT, 80);
  assert.equal(MONTHLY_CALL_ALLOWANCES.community, 10000);
  assert.equal(MONTHLY_CALL_ALLOWANCES.pro, 250000);

  const ok = evaluateHostedQuota({ plan: "community", usedCalls: 7999 });
  assert.equal(ok.status, "ok");
  assert.equal(ok.warning, false);
  assert.equal(ok.pauseHostedExecution, false);

  const warn = evaluateHostedQuota({ plan: "community", usedCalls: 8000 });
  assert.equal(warn.status, "warning");
  assert.equal(warn.warning, true);
  assert.equal(warn.pauseHostedExecution, false);
  assert.equal(warn.remainingCalls, 2000);

  const exhausted = evaluateHostedQuota({ plan: "pro", usedCalls: 250000 });
  assert.equal(exhausted.status, "exhausted");
  assert.equal(exhausted.warning, false);
  assert.equal(exhausted.pauseHostedExecution, true);
  assert.equal(exhausted.overageAllowed, false);
  assert.equal(exhausted.forcedUpgrade, false);
  assert.equal(exhausted.remainingCalls, 0);
});

test("self-hosted core stays unmetered and team/business scale properly", () => {
  const selfHosted = evaluateHostedQuota({
    plan: "community",
    usedCalls: 500000,
    selfHosted: true,
  });
  assert.equal(selfHosted.selfHostedUnmetered, true);
  assert.equal(selfHosted.status, "unmetered");
  assert.equal(selfHosted.pauseHostedExecution, false);

  assert.equal(monthlyAllowance("team", 4), 4000000);
  assert.equal(monthlyAllowance("business"), null);

  assert.throws(
    () => monthlyAllowance("team", 2),
    /CODEBRIDGE_INVALID_SEAT_COUNT/,
  );
  assert.throws(
    () => evaluateHostedQuota({ plan: "unknown", usedCalls: 0 }),
    /CODEBRIDGE_INVALID_PLAN/,
  );
  assert.throws(
    () => evaluateHostedQuota({ plan: "pro", usedCalls: -1 }),
    /CODEBRIDGE_INVALID_USAGE_COUNT/,
  );
});

test("recordExecutionReceipts deduplicates exact-once execution IDs", () => {
  const result = recordExecutionReceipts([
    { executionId: "exec-1", outcome: "completed" },
    { executionId: "exec-1", outcome: "completed" },
    { executionId: "exec-2", outcome: "completed_error" },
    { executionId: "exec-3", outcome: "denied" },
    { executionId: "exec-4", outcome: "transport_failed" },
    { executionId: "exec-5", outcome: "completed", replayed: true },
  ]);

  assert.deepEqual(result, {
    counted: 2,
    duplicatesSkipped: 2,
    nonCountableSkipped: 2,
    uniqueExecutionIds: 4,
  });

  assert.throws(
    () => recordExecutionReceipts([{ executionId: " ", outcome: "completed" }]),
    /CODEBRIDGE_INVALID_EXECUTION_ID/,
  );
});
