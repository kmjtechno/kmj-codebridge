// Pure summaries; the gateway enforces account/device/project permissions.
const states = [
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
];

const RELEASE_SHA = /^[a-f0-9]{40}$/;
const RUNTIME_SOURCES = new Set([
  "release-marker",
  "git-detached",
  "git-branch",
]);

function safeRuntime(value) {
  return typeof value?.commit === "string" &&
    RELEASE_SHA.test(value.commit) &&
    RUNTIME_SOURCES.has(value.source)
    ? { commit: value.commit, source: value.source }
    : null;
}

export function fleetLane(
  device,
  project,
  connectionStatus,
  autopilot,
  capacity,
  inspection,
) {
  const lane = {
    device,
    project,
    connectionStatus,
    operational: false,
    runtimeRevision: null,
    taskCounts: null,
    nextReadyTaskId: null,
    availableSlots: null,
    nextAction: "RESTORE_AGENT",
    wholeProjectCompletionPercent: null,
    productionReleaseReadiness: "NOT_EVALUATED",
  };
  if (connectionStatus !== "READY") return lane;
  if (
    inspection?.ok === true &&
    inspection.value?.device === device &&
    inspection.value?.project === project &&
    inspection.value?.connection === "connected"
  )
    lane.runtimeRevision = safeRuntime(inspection.value.runtimeRevision);
  if (!autopilot?.ok || !capacity?.ok) {
    lane.nextAction = "DIAGNOSE_AGENT_CAPABILITIES";
    return lane;
  }
  const counts = Object.fromEntries(
    states.map((state) => [
      state,
      Number.isSafeInteger(autopilot.value?.counts?.[state]) &&
      autopilot.value.counts[state] >= 0
        ? autopilot.value.counts[state]
        : 0,
    ]),
  );
  const cap = capacity.value;
  // Reject malformed or contradictory capacity evidence. Effective slots
  // may be reduced by load, but must never exceed an available signed cap.
  // Missing configuredMaxConcurrent is permitted for legacy read-only
  // summaries; actual job admission still independently enforces licensing.
  const configured = cap?.configuredMaxConcurrent;
  if (
    !Number.isSafeInteger(cap?.effectiveMaxConcurrent) ||
    cap.effectiveMaxConcurrent < 0 ||
    !Number.isSafeInteger(cap?.activeJobs) ||
    cap.activeJobs < 0 ||
    (configured !== undefined &&
      (!Number.isSafeInteger(configured) || configured < 0))
  ) {
    lane.nextAction = "DIAGNOSE_CAPACITY_REPORT";
    return lane;
  }
  const slots = Math.min(
    16,
    cap.effectiveMaxConcurrent,
    configured ?? cap.effectiveMaxConcurrent,
  );
  lane.taskCounts = counts;
  lane.nextReadyTaskId = autopilot.value?.next?.id ?? null;
  lane.availableSlots = cap.blocked ? 0 : Math.max(0, slots - cap.activeJobs);
  lane.operational = !cap.blocked && slots > 0;
  if (!lane.operational) lane.nextAction = "RESOLVE_LICENSE_OR_RESOURCE_BLOCK";
  else if (lane.nextReadyTaskId && lane.availableSlots > 0)
    lane.nextAction = "CLAIM_APPROVED_READY_TASK";
  else if (counts.waiting > 0) lane.nextAction = "UNBLOCK_WAITING_TASKS";
  else if (cap.activeJobs > 0) lane.nextAction = "REVIEW_ACTIVE_JOBS";
  else if (counts.queued > 0) lane.nextAction = "RESOLVE_TASK_DEPENDENCIES";
  else lane.nextAction = "COMPILE_FIRST_APPROVED_MISSION";
  return lane;
}

// One read-only, bounded cross-repo handoff. Never assume a fleet-wide task
// priority: each project has its own owner-approved queue and lease policy.
// The gateway has already checked account grants before building these lanes.
function nextWorkHandoff(lanes, deviceSlots, truncated) {
  const candidates = [];
  const reservations = new Map();
  for (const lane of lanes) {
    if (candidates.length >= 12) break;
    if (
      lane.connectionStatus !== "READY" ||
      lane.operational !== true ||
      lane.nextAction !== "CLAIM_APPROVED_READY_TASK" ||
      typeof lane.device !== "string" ||
      typeof lane.project !== "string" ||
      typeof lane.nextReadyTaskId !== "string" ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(lane.nextReadyTaskId)
    )
      continue;
    const slots = deviceSlots.get(lane.device) ?? 0;
    const reserved = reservations.get(lane.device) ?? 0;
    if (reserved >= slots) continue;
    reservations.set(lane.device, reserved + 1);
    // No task objective, repo source, customer data, credential or agent log
    // is forwarded by this fleet-level planning hint.
    candidates.push({
      device: lane.device,
      project: lane.project,
      taskId: lane.nextReadyTaskId,
      nextTool: "autopilot_status",
      action: "VERIFY_SCOPE_AND_CLAIM",
      alreadyClaimed: false,
    });
  }
  return {
    status: candidates.length
      ? "READY_CANDIDATES_UNCLAIMED"
      : "NO_READY_CANDIDATES",
    candidates,
    partialFleet: truncated,
    crossProjectPriorityVerified: false,
    workExecutionStarted: false,
    ownerApprovalGranted: false,
    nextStep:
      "Select an authorized lane by owner priority, verify its current state, then use scoped autopilot_claim; never auto-claim or deploy from this read.",
  };
}

// A matching release marker is process-reported evidence only, not a
// signature, native process-identity, installation or restart attestation.
export function fleetRollout(lanes, totalGrants, gatewayRuntime) {
  const target = safeRuntime(gatewayRuntime);
  const revision = target?.source === "release-marker" ? target.commit : null;
  const observations = lanes.map((lane) => {
    const observed = safeRuntime(lane.runtimeRevision);
    let state = "RUNTIME_UNKNOWN";
    if (lane.connectionStatus !== "READY") state = "OFFLINE_OR_UNREGISTERED";
    else if (observed?.source && observed.source !== "release-marker")
      state = "CHECKOUT_RUNTIME";
    else if (observed && revision)
      state =
        observed.commit === revision
          ? "MATCHING_RELEASE_MARKER"
          : "DIFFERENT_RELEASE_MARKER";
    else if (observed) state = "TARGET_UNKNOWN";
    return {
      device: lane.device,
      project: lane.project,
      state,
      observedRevision: lane.connectionStatus === "READY" ? observed : null,
      signedActivationVerified: false,
    };
  });
  const partial = totalGrants > lanes.length;
  return {
    targetRevision: revision,
    targetSource: revision ? "gateway-release-marker" : null,
    observedMatching: observations.filter(
      (row) => row.state === "MATCHING_RELEASE_MARKER",
    ).length,
    partial,
    observations,
    fleetSignedActivationVerified: false,
    automaticUpdateExecutionStarted: false,
  };
}

export function fleetSummary(lanes, totalGrants, gatewayRuntime) {
  // All projects on one agent share its licensed runner; never multiply slots
  // by the number of separately authorized projects on that device.
  const deviceSlots = new Map();
  for (const lane of lanes) {
    if (lane.availableSlots === null) continue;
    const previous = deviceSlots.get(lane.device);
    deviceSlots.set(
      lane.device,
      previous === undefined
        ? lane.availableSlots
        : Math.min(previous, lane.availableSlots),
    );
  }
  return {
    totalAuthorizedProjects: totalGrants,
    shown: lanes.length,
    truncated: totalGrants > lanes.length,
    ready: lanes.filter((lane) => lane.connectionStatus === "READY").length,
    actionable: lanes.filter(
      (lane) => lane.nextAction === "CLAIM_APPROVED_READY_TASK",
    ).length,
    actualAvailableJobSlots: [...deviceSlots.values()].reduce(
      (sum, slots) => sum + slots,
      0,
    ),
    nextWork: nextWorkHandoff(lanes, deviceSlots, totalGrants > lanes.length),
    lanes,
    releaseRollout: fleetRollout(lanes, totalGrants, gatewayRuntime),
    modeledOnly: false,
    noJobsStarted: true,
    wholeProjectCompletionPercent: null,
    commercialReleaseReadiness: "NOT_EVALUATED",
    note: "Capacity is signed-authorized job slots, not paid/free AI model access. This read-only status never starts a worker.",
  };
}
