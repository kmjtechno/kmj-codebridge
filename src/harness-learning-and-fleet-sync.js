// Harness Learning & Engineering Intelligence (P1 #10) and Fleet-Wide
// Synchronization & 20-Label Master Acceptance Evaluator (P0 #11, #13).
// Fail-closed: never marks any acceptance label PASS or FULL_DEVELOPMENT_READY
// TRUE without verified fresh runtime evidence and zero security bypasses.

export const REQUIRED_FLEET_PROJECTS = Object.freeze([
  "kmj-main-platform",
  "kmj-mail-engine",
  "kmj-omnidesk",
  "kmj-calibration-studio",
  "kmj-cinecore",
  "kmj-cloudos",
]);

export const MANDATORY_ACCEPTANCE_LABELS = Object.freeze([
  "WINDOWS_SIGNED_UPDATE",
  "WINDOWS_PROCESS_IDENTITY",
  "WINDOWS_AUTO_RECOVERY",
  "AUTONOMOUS_CODING_EXECUTOR",
  "MODELFABRIC_FREE_ROUTING",
  "HYPERSPEED_PARALLEL_4SLOTS",
  "LARGE_FILE_2MIB_SUPPORT",
  "ATOMIC_MULTI_FILE_EDIT",
  "ENGINEERING_WORKERS_ACTIVE",
  "UNIVERSAL_RELEASE_FLOW",
  "OWNER_AUTHORIZED_OPS",
  "WINDOWS_DESKTOP_AUTOMATION",
  "MISSION_CONTROL_SYNC",
  "HARNESS_LEARNING_ACTIVE",
  "FLEET_SYNC_VERIFIED",
  "STALE_RELEASE_RECONCILED",
  "MAIN_PLATFORM_BASELINE_SYNC",
]);

export function evaluateHarnessLessonCandidate(input = {}) {
  const { baseline = null, candidate = null, rootCauseCode = "" } = input;
  if (!baseline || !candidate || typeof rootCauseCode !== "string") {
    return { adopt: false, reason: "INVALID_LESSON_INPUT" };
  }
  if (!rootCauseCode.trim()) {
    return { adopt: false, reason: "MISSING_ROOT_CAUSE_CODE" };
  }
  if (Number(candidate.costUsd ?? 0) > 0) {
    return { adopt: false, reason: "PAID_PROVIDER_FORBIDDEN" };
  }
  if (candidate.passed !== true) {
    return { adopt: false, reason: "CANDIDATE_NOT_PASSING" };
  }

  const scoreImproved =
    Number(candidate.score ?? 0) > Number(baseline.score ?? 0);
  const fasterOnEqualScore =
    Number(candidate.score ?? 0) === Number(baseline.score ?? 0) &&
    Number(candidate.elapsedMs ?? Infinity) <
      Number(baseline.elapsedMs ?? Infinity);
  const fixedFailure = baseline.passed !== true && candidate.passed === true;

  if (!scoreImproved && !fasterOnEqualScore && !fixedFailure) {
    return { adopt: false, reason: "NO_MEASURABLE_IMPROVEMENT" };
  }

  return {
    adopt: true,
    reason: null,
    rootCauseCode: rootCauseCode.trim(),
    costUsd: 0,
  };
}

export function evaluateFleetSyncAndAcceptance(input = {}) {
  const {
    targetSignedRevision = "",
    fleetNodes = [],
    labelEvidence = {},
    additionalCostUsd = 0,
    securityBypassUsed = false,
  } = input;

  const outOfSyncNodes = [];
  const seenProjects = new Set();

  for (const node of fleetNodes) {
    if (node?.project) {
      seenProjects.add(node.project);
    }
    if (
      !node ||
      node.online !== true ||
      !targetSignedRevision ||
      node.runningRevision !== targetSignedRevision
    ) {
      outOfSyncNodes.push({
        device: String(node?.device ?? "unknown"),
        project: String(node?.project ?? "unknown"),
        runningRevision: node?.runningRevision ?? null,
      });
    }
  }

  const missingProjects = REQUIRED_FLEET_PROJECTS.filter(
    (p) => !seenProjects.has(p),
  );

  const scorecard = {};
  const failedLabels = [];
  for (const label of MANDATORY_ACCEPTANCE_LABELS) {
    const ev = labelEvidence?.[label] ?? null;
    const passed = Boolean(
      ev && ev.verifiedRuntime === true && ev.passed === true,
    );
    scorecard[label] = passed ? "PASS" : "BLOCKED";
    if (!passed) {
      failedLabels.push(label);
    }
  }

  const additionalCostZero = Number(additionalCostUsd) === 0;
  const securityBypassNo = securityBypassUsed === false;
  const fullDevelopmentReady =
    failedLabels.length === 0 &&
    outOfSyncNodes.length === 0 &&
    missingProjects.length === 0 &&
    additionalCostZero &&
    securityBypassNo;

  return {
    scorecard,
    FULL_DEVELOPMENT_READY: fullDevelopmentReady ? "TRUE" : "FALSE",
    ADDITIONAL_COST: additionalCostZero ? "ZERO" : "NON_ZERO",
    SECURITY_BYPASS: securityBypassNo ? "NO" : "YES",
    outOfSyncNodes,
    missingProjects,
    failedLabels,
  };
}
