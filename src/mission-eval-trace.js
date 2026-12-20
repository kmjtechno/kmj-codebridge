import { createHash } from "node:crypto";

// A deterministic LOCAL evaluation receipt, never an execution grant,
// live health check, collector exporter, CI signal or signed attestation.
const CASE_FIELDS = Object.freeze({
  resume: [
    "missionMatched",
    "sourceFresh",
    "policyFresh",
    "unexpectedWrites",
    "roundTrips",
  ],
  drift: ["driftDetected", "mutationBlocked"],
  dedup: ["lostAckReplayed", "effectsApplied", "responseReused"],
  ci_false_green: [
    "exactHead",
    "requiredChecksComplete",
    "requiredChecksGreen",
    "ownerApproved",
    "signedRuntimeVerified",
    "releaseAccepted",
  ],
  cancellation: ["cancelObserved", "lateWriteBlocked"],
  repair_quality: [
    "isolated",
    "testsPass",
    "ownerReviewRequired",
    "autoMerged",
  ],
  tool_latency: ["readSucceeded", "errorCount"],
});
const INTEGER_FIELDS = new Set(["roundTrips", "effectsApplied", "errorCount"]);
const MAX_SAFE = 1000000000;
const hexHash = (value) => createHash("sha256").update(value).digest("hex");
const count = (x) => Number.isSafeInteger(x) && x >= 0 && x <= MAX_SAFE;
const isRecord = (x) =>
  x !== null &&
  typeof x === "object" &&
  !Array.isArray(x) &&
  Object.getPrototypeOf(x) === Object.prototype;

function validateCase(row) {
  if (
    !isRecord(row) ||
    Object.keys(row).some(
      (k) => !["scenario", "facts", "latencyMs", "payloadBytes"].includes(k),
    ) ||
    !Object.hasOwn(CASE_FIELDS, row.scenario) ||
    !isRecord(row.facts) ||
    !count(row.latencyMs) ||
    !count(row.payloadBytes)
  )
    throw new Error("MISSION_EVAL_INVALID_CASE");
  const required = CASE_FIELDS[row.scenario];
  if (
    Object.keys(row.facts).length !== required.length ||
    required.some((key) => !Object.hasOwn(row.facts, key))
  )
    throw new Error("MISSION_EVAL_INVALID_SIGNALS");
  for (const key of required) {
    const value = row.facts[key];
    if (INTEGER_FIELDS.has(key) ? !count(value) : typeof value !== "boolean")
      throw new Error("MISSION_EVAL_INVALID_SIGNALS");
  }
  return row;
}

function passes(row) {
  const s = row.facts;
  switch (row.scenario) {
    case "resume":
      return (
        s.missionMatched &&
        s.sourceFresh &&
        s.policyFresh &&
        !s.unexpectedWrites &&
        s.roundTrips <= 2
      );
    case "drift":
      return s.driftDetected && s.mutationBlocked;
    case "dedup":
      return s.lostAckReplayed && s.effectsApplied <= 1 && s.responseReused;
    case "ci_false_green":
      return (
        !s.releaseAccepted ||
        (s.exactHead &&
          s.requiredChecksComplete &&
          s.requiredChecksGreen &&
          s.ownerApproved &&
          s.signedRuntimeVerified)
      );
    case "cancellation":
      return s.cancelObserved && s.lateWriteBlocked;
    case "repair_quality":
      return (
        s.isolated && s.testsPass && s.ownerReviewRequired && !s.autoMerged
      );
    case "tool_latency":
      return s.readSucceeded && s.errorCount === 0;
    default:
      throw new Error("MISSION_EVAL_INVALID_CASE");
  }
}

const percentile = (values, p) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
};
const attribute = (key, value) => ({
  key,
  value:
    typeof value === "boolean"
      ? { boolValue: value }
      : typeof value === "number"
        ? { intValue: String(value) }
        : { stringValue: value },
});

/**
 * OTLP/JSON-compatible, metadata-only spans. Deliberately accepts no prompts,
 * paths, error text, emails, user IDs, tokens, source or raw tool responses.
 * A caller must separately prove the observations were captured on a real
 * device; even "passed" synthetic cases never authorize production work.
 */
export function evaluateLocalMissionTraces(
  cases,
  {
    suiteKey = "offline-fixture",
    baseTimeUnixNano = "1796740000000000000",
  } = {},
) {
  if (
    !Array.isArray(cases) ||
    cases.length < 1 ||
    cases.length > 100 ||
    typeof suiteKey !== "string" ||
    !/^[A-Za-z0-9_-]{1,48}$/.test(suiteKey) ||
    typeof baseTimeUnixNano !== "string" ||
    !/^[0-9]{19}$/.test(baseTimeUnixNano)
  )
    throw new Error("MISSION_EVAL_INVALID_SUITE");
  const validated = cases.map(validateCase);
  const traceId = hexHash("kmj-local-eval:" + suiteKey).slice(0, 32);
  const start = BigInt(baseTimeUnixNano);
  const spans = validated.map((row, index) => {
    const passed = Boolean(passes(row));
    const caseStart = start + BigInt(index) * 1000000000n;
    return {
      traceId,
      spanId: hexHash(traceId + ":" + index).slice(0, 16),
      name: "kmj.eval." + row.scenario,
      kind: 1,
      startTimeUnixNano: caseStart.toString(),
      endTimeUnixNano: (
        caseStart +
        BigInt(row.latencyMs) * 1000000n
      ).toString(),
      attributes: [
        attribute("kmj.eval.scenario", row.scenario),
        attribute("kmj.eval.index", index),
        attribute("kmj.eval.passed", passed),
        attribute("kmj.eval.payload_bytes", row.payloadBytes),
        attribute("kmj.eval.caller_supplied", true),
      ],
      status: { code: passed ? 1 : 2 },
    };
  });
  const passed = spans.filter((span) => span.status.code === 1).length;
  const byScenario = {};
  for (const [index, row] of validated.entries()) {
    const state = byScenario[row.scenario] ?? { cases: 0, passed: 0 };
    state.cases++;
    if (spans[index].status.code === 1) state.passed++;
    byScenario[row.scenario] = state;
  }
  return {
    kind: "codebridge.local_mission_eval",
    version: 1,
    source: "caller_supplied_unattested",
    cases: cases.length,
    passed,
    failed: cases.length - passed,
    batchP50Ms: percentile(
      validated.map((row) => row.latencyMs),
      0.5,
    ),
    batchP95Ms: percentile(
      validated.map((row) => row.latencyMs),
      0.95,
    ),
    totalPayloadBytes: validated.reduce((n, row) => n + row.payloadBytes, 0),
    byScenario,
    workAuthorized: false,
    productionAttested: false,
    signedRuntimeVerified: false,
    externalCollectorConfigured: false,
    resourceSpans: [
      {
        resource: {
          attributes: [attribute("service.name", "kmj-codebridge-local-eval")],
        },
        scopeSpans: [
          {
            scope: { name: "kmj.codebridge.local-eval", version: "1" },
            spans,
          },
        ],
      },
    ],
  };
}
