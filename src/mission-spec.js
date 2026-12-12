import { createHash } from "node:crypto";

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9_-]{1,64}$/;
const TASK = /^[a-zA-Z0-9._-]{1,64}$/;
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const validText = (value, max) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
const validId = (value) => typeof value === "string" && ID.test(value);
const validTask = (value) => typeof value === "string" && TASK.test(value);

function requireSpec(condition) {
  if (!condition) throw new Error("INVALID_MISSION_SPEC");
}

// Spec-driven planning, inspired by github/spec-kit (MIT). No upstream code
// is copied or executed. References never confer authorization.
export function compileMissionSpec(input) {
  requireSpec(input && typeof input === "object");
  const {
    project,
    sourceSha,
    policyDigest,
    mode,
    goal,
    constitution,
    criteria,
    tasks,
  } = input;
  requireSpec(
    validId(project) &&
      typeof sourceSha === "string" &&
      SHA.test(sourceSha) &&
      typeof policyDigest === "string" &&
      DIGEST.test(policyDigest) &&
      ["feature", "bug"].includes(mode) &&
      validText(goal, 8192) &&
      Array.isArray(constitution) &&
      constitution.length > 0 &&
      constitution.length <= 20 &&
      constitution.every((item) => validText(item, 512)) &&
      Array.isArray(criteria) &&
      criteria.length > 0 &&
      criteria.length <= 30 &&
      criteria.every((item) => validText(item, 1024)) &&
      Array.isArray(tasks) &&
      tasks.length > 0 &&
      tasks.length <= 50,
  );
  const seen = new Set();
  const covered = new Set();
  const normalized = [];
  for (const task of tasks) {
    requireSpec(
      task &&
        validTask(task.key) &&
        !seen.has(task.key) &&
        validText(task.objective, 8192) &&
        Array.isArray(task.dependsOn) &&
        task.dependsOn.length <= 20 &&
        task.dependsOn.every((key) => validTask(key) && seen.has(key)) &&
        new Set(task.dependsOn).size === task.dependsOn.length &&
        Array.isArray(task.criteria) &&
        task.criteria.length > 0 &&
        task.criteria.length <= 30 &&
        task.criteria.every(
          (index) =>
            Number.isInteger(index) && index >= 0 && index < criteria.length,
        ) &&
        new Set(task.criteria).size === task.criteria.length,
    );
    seen.add(task.key);
    task.criteria.forEach((index) => covered.add(index));
    normalized.push({
      key: task.key,
      objective: task.objective,
      dependsOn: [...task.dependsOn].sort(),
      criteria: [...task.criteria].sort((a, b) => a - b),
    });
  }
  requireSpec(covered.size === criteria.length);
  const spec = {
    version: 1,
    project,
    sourceSha,
    policyDigest,
    mode,
    goal,
    constitution: [...constitution],
    criteria: [...criteria],
    tasks: normalized,
  };
  return { ...spec, revision: hash(spec) };
}

export function missionSpecHandoff(spec, taskKey, expectedRevision) {
  const current = compileMissionSpec(spec);
  if (
    current.revision !== expectedRevision ||
    spec.revision !== current.revision
  )
    throw new Error("MISSION_SPEC_DRIFT");
  const task = current.tasks.find((item) => item.key === taskKey);
  if (!task) throw new Error("MISSION_SPEC_TASK_UNKNOWN");
  return {
    project: current.project,
    sourceSha: current.sourceSha,
    policyDigest: current.policyDigest,
    specRevision: current.revision,
    goal: current.goal,
    constitution: current.constitution,
    task,
    acceptance: task.criteria.map((index) => current.criteria[index]),
    workAuthorized: false,
  };
}

/**
 * Summarize recorded evidence without treating it as independent verification.
 * A stored CI observation is historical, even when its base and policy match.
 */
export function missionSpecConvergence(spec, tasks, evidence, observation) {
  const current = compileMissionSpec(spec);
  if (current.revision !== spec.revision)
    throw new Error("MISSION_SPEC_DRIFT");
  const criteria = current.criteria.map((_, index) => {
    const required = current.tasks.filter((task) =>
      task.criteria.includes(index),
    );
    const tasksSucceeded = required.every(
      (task) =>
        tasks.filter((entry) => entry.key === task.key).length === 1 &&
        tasks.find((entry) => entry.key === task.key)?.state === "succeeded",
    );
    return {
      index,
      tasksSucceeded,
      evidenceRecorded:
        typeof evidence[index] === "string" && evidence[index].length > 0,
    };
  });
  const recordedComplete = criteria.every(
    (entry) => entry.tasksSucceeded && entry.evidenceRecorded,
  );
  const matchingHistoricalCi =
    observation?.base === current.sourceSha &&
    observation?.policyDigest === current.policyDigest &&
    typeof observation?.head === "string" &&
    SHA.test(observation.head) &&
    observation.status === "completed" &&
    observation.conclusion === "success";
  return {
    specRevision: current.revision,
    criteria,
    recordedComplete,
    matchingHistoricalCi,
    status: !recordedComplete
      ? "RECORDED_EVIDENCE_INCOMPLETE"
      : matchingHistoricalCi
        ? "INDEPENDENT_VERIFICATION_REQUIRED"
        : "EXACT_CI_EVIDENCE_REQUIRED",
    independentlyVerified: false,
    mergeAuthorized: false,
    deploymentAuthorized: false,
  };
}
