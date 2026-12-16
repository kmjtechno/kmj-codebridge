import { redact } from "./jobs.js";
import { parseMissionBinding } from "./mission-context-binding.js";

// This module summarizes *already authorized* device-local checkpoint + task
// observations. A checkpoint is a user/client-authored roadmap hint, never
// a trusted release attestation, an AI agent command, or a permission grant.
const REVISION = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;

function safeText(value, max) {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > max ||
    // eslint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f]/.test(value)
  )
    return null;
  const redacted = redact(value);
  // Redaction can expand a field: never exceed the caller's size limit.
  return redacted.length <= max ? redacted : "[REDACTED]";
}

function safeList(value, limit, maxLength, preserveInvalid = false) {
  // Malformed reported blockers still require review, not task execution.
  if (!Array.isArray(value))
    return preserveInvalid && value != null ? ["[REDACTED]"] : [];
  // An oversized blocker list may hide an important owner gate.
  if (preserveInvalid && value.length > limit) return ["[REDACTED]"];
  return value
    .slice(0, limit)
    .map((x) => {
      const safe = safeText(x, maxLength);
      return safe ?? (preserveInvalid ? "[REDACTED]" : null);
    })
    .filter(Boolean);
}

// Compact-session guidance is caller-authored, not an instruction or a grant.
// Preserve its bounds and reject unsafe text instead of silently losing it.
function savedGuidance(checkpoint) {
  const fields = [
    ["decisions", 10, 200],
    ["constraints", 12, 200],
    ["evidence", 10, 180],
  ];
  const guidance = {
    status: "NOT_RECORDED",
    decisions: [],
    constraints: [],
    evidence: [],
  };
  if (!checkpoint || fields.every(([key]) => checkpoint[key] === undefined))
    return guidance;
  guidance.status = "REPORTED_UNVERIFIED";
  for (const [key, count, length] of fields) {
    const list = checkpoint[key];
    if (!Array.isArray(list) || list.length > count) {
      guidance.status = "INCOMPLETE_REVIEW_REQUIRED";
      continue;
    }
    for (const item of list) {
      const safe = safeText(item, length);
      if (
        safe === null ||
        safe !== item ||
        safe.trim() !== safe ||
        /https?:\/\/|-----BEGIN |(?:sk|ghp|gho|ghu|ghs|ghr)-?[A-Za-z0-9_-]{18,}|(?:password|secret|token|api[_-]?key)\s*[=:]|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/i.test(
          safe,
        )
      ) {
        guidance.status = "INCOMPLETE_REVIEW_REQUIRED";
        guidance[key].push("[REDACTED]");
      } else {
        guidance[key].push(safe);
      }
    }
  }
  return guidance;
}

// Explicit foreign scope is never accepted. Older device-local packets may
// omit scope fields; the authenticated caller still owns that scope.
export function matchesDevelopmentScope(value, scope) {
  return (
    value != null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    ["device", "project", "lane"].every(
      (key) => value[key] === undefined || value[key] === scope[key],
    )
  );
}

function safeId(value) {
  return typeof value === "string" && ID.test(value) ? value : null;
}

export function buildDevelopmentFlow({
  device,
  project,
  lane,
  checkpoint = null,
  progress = null,
} = {}) {
  // Do not propagate untrusted cross-project data or malformed revisions.
  const stored =
    checkpoint?.exists === true &&
    typeof checkpoint.revision === "string" &&
    REVISION.test(checkpoint.revision) &&
    matchesDevelopmentScope(checkpoint, { device, project, lane });
  const blockers = stored ? safeList(checkpoint.blockers, 8, 160, true) : [];
  const nextSteps = stored ? safeList(checkpoint.nextSteps, 6, 180) : [];
  const objective = stored ? safeText(checkpoint.objective, 240) : null;
  const summary = stored ? safeText(checkpoint.summary, 1800) : null;
  const taskJournalAvailable =
    matchesDevelopmentScope(progress, { device, project, lane }) &&
    progress.taskTrackingAvailable === true;
  const ready = taskJournalAvailable ? safeId(progress.nextReadyTaskId) : null;
  const guidance = savedGuidance(stored ? checkpoint : null);
  const bindingReported = stored && checkpoint.missionBinding !== undefined;
  const binding = bindingReported
    ? parseMissionBinding(checkpoint.missionBinding)
    : null;
  const incompleteGuidance =
    guidance.status === "INCOMPLETE_REVIEW_REQUIRED" ||
    (bindingReported && !binding);
  const recommendedAction = incompleteGuidance
    ? { code: "REVIEW_INCOMPLETE_GUIDANCE", source: "CHECKPOINT_CLAIM" }
    : blockers.length
      ? { code: "REVIEW_REPORTED_BLOCKERS", source: "CHECKPOINT_CLAIM" }
      : binding
        ? {
            code: "REVERIFY_BOUND_MISSION_CONTEXT",
            source: "CHECKPOINT_CLAIM",
            missionId: binding.missionId,
            taskId: binding.taskId,
          }
        : ready
          ? {
              code: "VERIFY_NEXT_READY_TASK",
              source: "AUTHORIZED_PROJECT_TASK_JOURNAL",
              taskId: ready,
            }
          : nextSteps.length
            ? {
                code: "REVERIFY_REPORTED_NEXT_STEP",
                source: "CHECKPOINT_CLAIM",
              }
            : { code: "CAPTURE_NEXT_MILESTONE", source: "WORKFLOW_DEFAULT" };

  return {
    version: 1,
    kind: "codebridge.development_flow",
    device,
    project,
    lane,
    roadmap: {
      status: stored ? "CHECKPOINT_SAVED_UNVERIFIED" : "NO_SAVED_CHECKPOINT",
      revision: stored ? checkpoint.revision : null,
      objective,
      summary,
      blockers,
      nextSteps,
      guidance,
      ...(bindingReported
        ? {
            missionBinding: binding,
            missionBindingStatus: binding
              ? "REPORTED_REVERIFY_REQUIRED"
              : "INVALID_REVIEW_REQUIRED",
          }
        : {}),
      reportedNotVerified: true,
      source: stored ? "DEVICE_LOCAL_CHECKPOINT" : "NONE",
    },
    work: {
      taskJournalAvailable,
      nextReadyTaskId: ready,
      // A blocked milestone need not hide other work. This is only a
      // verification candidate; never authorize execution from a hint.
      independentTaskCandidate:
        !incompleteGuidance && !binding && blockers.length && ready
          ? {
              code: "VERIFY_INDEPENDENT_READY_TASK",
              source: "AUTHORIZED_PROJECT_TASK_JOURNAL",
              taskId: ready,
              scopeAndDependenciesMustBeVerified: true,
              executionAuthorized: false,
            }
          : null,
      automatedExecutionVerified: false,
      // A claimed saved milestone must never mean it passed CI or shipped.
      releaseVerified: false,
    },
    recommendedAction,
    resume: {
      tool: "chat_workspace_open",
      lane,
      strategy: "ONE_SCOPED_READ_THEN_VERIFY_CHANGED_EVIDENCE",
      checkpointUpdate: "COMPACT_SESSION_SAVE_OR_LEGACY_CONTINUITY_SAVE",
      // The caller should use the digest returned by the host tool, not
      // invent a digest from these untrusted checkpoint statements.
    },
    safety: {
      ownerApprovalsRequired: true,
      noAutomaticProductionCutover: true,
      noChatAutoWake: true,
      noHostTranscriptAccess: true,
      sourceCIAndLiveDeploymentAreSeparate: true,
    },
  };
}
