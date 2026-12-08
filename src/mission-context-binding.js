// A mission reference is not a lease, permission, approval or proof of
// source freshness. All identifiers are immutable and strictly bounded.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;

export function parseMissionBinding(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 4
  )
    return null;
  for (const [key, pattern] of [
    ["missionId", UUID],
    ["taskId", UUID],
    ["sourceSha", SHA],
    ["policyDigest", DIGEST],
  ]) {
    if (
      !Object.hasOwn(value, key) ||
      typeof value[key] !== "string" ||
      !pattern.test(value[key])
    )
      return null;
  }
  return {
    missionId: value.missionId,
    taskId: value.taskId,
    sourceSha: value.sourceSha,
    policyDigest: value.policyDigest,
  };
}

export function missionContainsTask(mission, project, binding) {
  return (
    mission?.id === binding.missionId &&
    mission.project === project &&
    Array.isArray(mission.tasks) &&
    mission.tasks.some(
      (task) =>
        task?.taskId === binding.taskId &&
        [
          "queued",
          "running",
          "waiting",
          "succeeded",
          "failed",
          "cancelled",
        ].includes(task.state),
    )
  );
}

/**
 * A comparison of independently observed project facts. Even matching
 * references are evidence for a human/agent review, never a permission,
 * lease, signed policy approval or an instruction to run a tool.
 */
export function reviewMissionBinding({
  project,
  binding,
  mission,
  sourceBefore = null,
  sourceAfter = null,
  sourceDirty = null,
  policyCatalogDigest = null,
} = {}) {
  const parsed = parseMissionBinding(binding);
  const sourceStable =
    typeof sourceBefore === "string" &&
    SHA.test(sourceBefore) &&
    sourceBefore === sourceAfter;
  const policyObserved =
    typeof policyCatalogDigest === "string" &&
    DIGEST.test(policyCatalogDigest);
  const task = parsed
    ? mission?.tasks?.find((row) => row?.taskId === parsed.taskId)
    : null;
  const member =
    parsed !== null && missionContainsTask(mission, project, parsed);
  let status;
  if (!parsed) status = "INVALID_BINDING";
  else if (!member) status = "MISSION_TASK_MISMATCH";
  else if (!sourceStable) status = "SOURCE_UNVERIFIED";
  else if (sourceBefore !== parsed.sourceSha) status = "SOURCE_DRIFT";
  else if (sourceDirty !== false) status = "WORKTREE_NOT_CLEAN";
  else if (!policyObserved) status = "POLICY_CATALOG_UNVERIFIED";
  else if (policyCatalogDigest !== parsed.policyDigest)
    status = "POLICY_CATALOG_CHANGED";
  else if (["failed", "cancelled"].includes(task.state))
    status = "TASK_TERMINAL_REVIEW";
  else status = "REFERENCES_MATCH_REVIEW_ONLY";
  return {
    kind: "codebridge.mission_context_review",
    version: 1,
    project,
    status,
    taskState: member ? task.state : null,
    observedSourceSha: sourceStable ? sourceBefore : null,
    observedPolicyCatalogDigest: policyObserved ? policyCatalogDigest : null,
    sourceClean: sourceDirty === false,
    missionTaskVerified: member,
    contextMatched: status === "REFERENCES_MATCH_REVIEW_ONLY",
    // A policy catalogue is not the owner-signed policy or an actual lease.
    policyCatalogNotOwnerGrant: true,
    workAuthorized: false,
    ownerApprovalVerified: false,
    signedRuntimeVerified: false,
    noAutomaticHostChatWake: true,
  };
}
