// A mission reference is not a lease, permission, approval or proof of
// source freshness. All identifiers are immutable and strictly bounded.
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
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
