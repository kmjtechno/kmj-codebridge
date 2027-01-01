/**
 * Pure, fail-closed hosted remote MCP tool-call quota and exact-once execution
 * accounting policy (Phase 6 Step 4).
 *
 * Aligns strictly with docs/PRICING.md, docs/PREMIUM-ROADMAP.md, and
 * kmj-main-platform CodeBridgeTrialAndUsagePolicy.php:
 * - Self-hosted Apache-2.0 core has no remote monthly call ceiling.
 * - Hosted quotas reset at 00:00 UTC on day 1 of each calendar month.
 * - Exact-once accounting counts device-delivered completed executions
 *   (including completed application errors), never denied, transport-failed,
 *   or replayed requests.
 * - Warnings begin at 80%; exhaustion pauses new hosted execution with zero
 *   overage, no forced upgrade, and no automatic AI charges.
 * - Policy-only: never activates live metering or billing without owner gates.
 */

export const WARNING_THRESHOLD_PERCENT = 80;

export const MONTHLY_CALL_ALLOWANCES = Object.freeze({
  community: 10000,
  pro: 250000,
  team: 1000000, // per paid seat (min 3)
  business: null, // custom / contract-governed
});

export const COUNTABLE_OUTCOMES = Object.freeze([
  "completed",
  "completed_error",
]);

export const NON_COUNTABLE_OUTCOMES = Object.freeze([
  "denied",
  "transport_failed",
]);

const MAX_SAFE_UNIX = 9007199254740991;
const MIN_TEAM_SEATS = 3;
const MAX_TEAM_SEATS = 10000;

function requireSafeNonNegativeInt(value, code) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_SAFE_UNIX) {
    throw new Error(code);
  }
  return value;
}

function requirePlanId(planId) {
  if (typeof planId !== "string") {
    throw new Error("CODEBRIDGE_INVALID_PLAN");
  }
  const normalized = planId.trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MONTHLY_CALL_ALLOWANCES, normalized)) {
    throw new Error("CODEBRIDGE_INVALID_PLAN");
  }
  return normalized;
}

export function monthlyWindowUtc(nowUnix = Math.floor(Date.now() / 1000)) {
  requireSafeNonNegativeInt(nowUnix, "CODEBRIDGE_INVALID_TIME");
  const date = new Date(nowUnix * 1000);
  const year = date.getUTCFullYear();
  const monthIndex = date.getUTCMonth();
  const startMs = Date.UTC(year, monthIndex, 1, 0, 0, 0);
  const resetMs = Date.UTC(year, monthIndex + 1, 1, 0, 0, 0);
  const period = `${year}-${String(monthIndex + 1).padStart(2, "0")}`;

  return {
    period,
    startAt: Math.floor(startMs / 1000),
    resetAt: Math.floor(resetMs / 1000),
  };
}

export function shouldCountExecution(outcome, replayed = false) {
  if (typeof outcome !== "string" || typeof replayed !== "boolean") {
    throw new Error("CODEBRIDGE_INVALID_EXECUTION_OUTCOME");
  }
  const normalized = outcome.trim().toLowerCase();
  if (COUNTABLE_OUTCOMES.includes(normalized)) {
    return !replayed;
  }
  if (NON_COUNTABLE_OUTCOMES.includes(normalized)) {
    return false;
  }
  throw new Error("CODEBRIDGE_INVALID_EXECUTION_OUTCOME");
}

export function monthlyAllowance(planId, seatCount = null) {
  const normalized = requirePlanId(planId);
  const base = MONTHLY_CALL_ALLOWANCES[normalized];
  if (base === null) {
    return null;
  }
  if (normalized === "team") {
    const seats = seatCount === null ? MIN_TEAM_SEATS : seatCount;
    if (
      !Number.isSafeInteger(seats) ||
      seats < MIN_TEAM_SEATS ||
      seats > MAX_TEAM_SEATS
    ) {
      throw new Error("CODEBRIDGE_INVALID_SEAT_COUNT");
    }
    return base * seats;
  }
  return base;
}

export function evaluateHostedQuota({
  plan,
  usedCalls,
  seatCount = null,
  selfHosted = false,
} = {}) {
  requireSafeNonNegativeInt(usedCalls, "CODEBRIDGE_INVALID_USAGE_COUNT");

  if (selfHosted === true) {
    return {
      plan: typeof plan === "string" ? plan.trim().toLowerCase() : "self_hosted",
      selfHostedUnmetered: true,
      usedCalls,
      allowanceCalls: null,
      remainingCalls: null,
      utilizationPercent: null,
      status: "unmetered",
      warning: false,
      pauseHostedExecution: false,
      overageAllowed: false,
      forcedUpgrade: false,
    };
  }

  const normalized = requirePlanId(plan);
  const allowance = monthlyAllowance(normalized, seatCount);

  if (allowance === null) {
    return {
      plan: normalized,
      selfHostedUnmetered: false,
      usedCalls,
      allowanceCalls: null,
      remainingCalls: null,
      utilizationPercent: null,
      status: "custom",
      warning: false,
      pauseHostedExecution: false,
      overageAllowed: false,
      forcedUpgrade: false,
    };
  }

  const remaining = Math.max(0, allowance - usedCalls);
  const utilization = Math.round((usedCalls / allowance) * 10000) / 100;
  const exhausted = usedCalls >= allowance;
  const warning = !exhausted && utilization >= WARNING_THRESHOLD_PERCENT;

  return {
    plan: normalized,
    selfHostedUnmetered: false,
    usedCalls,
    allowanceCalls: allowance,
    remainingCalls: remaining,
    utilizationPercent: utilization,
    status: exhausted ? "exhausted" : warning ? "warning" : "ok",
    warning,
    pauseHostedExecution: exhausted,
    overageAllowed: false,
    forcedUpgrade: false,
  };
}

/**
 * Pure exact-once receipt accumulator for testing or future gateway ledger wiring.
 * Deduplicates by executionId and applies shouldCountExecution fail-closed rules.
 */
export function recordExecutionReceipts(receipts = []) {
  if (!Array.isArray(receipts)) {
    throw new Error("CODEBRIDGE_INVALID_RECEIPTS");
  }
  const seenIds = new Set();
  let counted = 0;
  let duplicatesSkipped = 0;
  let nonCountableSkipped = 0;

  for (const receipt of receipts) {
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
      throw new Error("CODEBRIDGE_INVALID_RECEIPT");
    }
    const id =
      typeof receipt.executionId === "string" ? receipt.executionId.trim() : "";
    if (!id || id.length > 200) {
      throw new Error("CODEBRIDGE_INVALID_EXECUTION_ID");
    }
    const isDuplicate = seenIds.has(id);
    const replayed = receipt.replayed === true || isDuplicate;
    const shouldCount = shouldCountExecution(receipt.outcome, replayed);

    if (isDuplicate || receipt.replayed === true) {
      duplicatesSkipped += 1;
      continue;
    }
    seenIds.add(id);
    if (shouldCount) {
      counted += 1;
    } else {
      nonCountableSkipped += 1;
    }
  }

  return {
    counted,
    duplicatesSkipped,
    nonCountableSkipped,
    uniqueExecutionIds: seenIds.size,
  };
}
