import { createHash } from "node:crypto";
import { redact } from "./jobs.js";
import {
  buildDevelopmentFlow,
  matchesDevelopmentScope,
} from "./development-flow.js";

// A bounded, portable snapshot of already-authorized local CodeBridge facts.
// It is NOT an AI chat transcript, live file watcher, release gate or a clone
// of host-specific ChatGPT Work capabilities.
const safePath = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 512 &&
  !/[\\:\x00-\x1f]/.test(value) &&
  !value.startsWith("/") &&
  value
    .split("/")
    .every(
      (part) =>
        part.length > 0 &&
        part !== "." &&
        part !== ".." &&
        !/^(?:\.git|\.env(?:\..*)?|\.ssh|node_modules|\.codebridge-.*)$/i.test(
          part,
        ),
    );
const safeLabel = (value, limit = 100) =>
  typeof value === "string" && value.length <= limit ? redact(value) : null;
const safeNames = (names, limit = 24) =>
  Array.isArray(names)
    ? names
        .filter(
          (name) =>
            typeof name === "string" &&
            /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(name),
        )
        .slice(0, limit)
    : [];

export function buildChatWorkspaceOpen({
  device,
  project,
  lane,
  writable,
  environment,
  explorer,
  progress,
  checkpoint,
  browser,
  browserCapability = "UNAVAILABLE",
  checkpointSaveTool = "compact_session_save",
  qualityGates,
  capabilityMemory = null,
  ifNoneMatch = null,
}) {
  const entries = Array.isArray(explorer?.entries)
    ? explorer.entries
        .filter(
          (entry) =>
            safePath(entry?.path) &&
            ["file", "directory"].includes(entry.type) &&
            Number.isInteger(entry.depth) &&
            entry.depth >= 0 &&
            entry.depth <= 2,
        )
        .slice(0, 40)
        .map(({ path, type, depth }) => ({ path, type, depth }))
    : [];
  const scopedProgress = matchesDevelopmentScope(progress, {
    device,
    project,
    lane,
  })
    ? progress
    : null;
  const recent = Array.isArray(scopedProgress?.jobs?.recent)
    ? scopedProgress.jobs.recent.slice(0, 8).map((j) => ({
        id: safeLabel(j.id, 128),
        gate: safeLabel(j.gate),
        state: safeLabel(j.state, 32),
        exitCode: Number.isInteger(j.exitCode) ? j.exitCode : null,
      }))
    : [];
  const payload = {
    kind: "codebridge.chat_workspace_open",
    version: 1,
    device,
    project,
    lane,
    source: "AUTHORIZED_DEVICE_LOCAL_PROJECT",
    workspace: {
      writable: typeof writable === "boolean" ? writable : null,
      explorer: {
        status: Array.isArray(explorer?.entries) ? "AVAILABLE" : "UNAVAILABLE",
        entries,
        truncated:
          Array.isArray(explorer?.entries) &&
          typeof explorer.truncated === "boolean"
            ? explorer.truncated || explorer.entries.length > 40
            : null,
      },
      environment: environment
        ? {
            stacks: safeNames(environment.stacks),
            frameworks: safeNames(environment.frameworks),
            packageManagers: safeNames(environment.packageManagers),
          }
        : null,
      qualityGates: safeNames(qualityGates),
    },
    progress: scopedProgress
      ? {
          measurement: "SCOPED_JOURNALS_ONLY",
          taskTrackingAvailable: scopedProgress.taskTrackingAvailable === true,
          trackedTasksTotal: scopedProgress.trackedTasksTotal ?? null,
          trackedTasksSucceededPercent:
            scopedProgress.trackedTasksSucceededPercent ?? null,
          nextReadyTaskId: safeLabel(scopedProgress.nextReadyTaskId, 128),
          attention: safeNames(scopedProgress.attention, 12),
          recentJobs: recent,
        }
      : null,
    developmentFlow: buildDevelopmentFlow({
      device,
      project,
      lane,
      checkpoint,
      progress: scopedProgress,
    }),
    checkpoint: null,
    browser: browser
      ? {
          localFirst: true,
          chromiumInstalled: browser.fidelity?.installed === true,
          moliInstalled: browser.fast?.installed === true,
          launchVerified: false,
          visualQa:
            browser.plan?.visualQa === "chromium"
              ? "chromium"
              : "blocked_no_local_browser",
        }
      : null,
    capabilities: {
      liveCatalog: capabilityMemory,
      browserRuntime: browser ? "AVAILABLE" : browserCapability,
      checkpointSaveTool: [
        "compact_session_save",
        "chat_continuity_save",
      ].includes(checkpointSaveTool)
        ? checkpointSaveTool
        : null,
    },
    nextTools: [],
    hostLimitations: {
      chatTranscriptCaptured: false,
      hostContextWindowExtended: false,
      inactiveChatWakeSupported: false,
      automaticUserApproval: false,
      wholeProjectCompletionVerified: false,
    },
  };
  // Recommendations are not permissions. Avoid asking for facts already in
  // this snapshot; specialized tools remain discoverable when needed.
  const nextTools = payload.nextTools;
  const developmentFlow = payload.developmentFlow;
  // Use the same bounded, scope-checked data for both response surfaces.
  // Do not leak rejected checkpoint fields through the legacy projection.
  const roadmap = developmentFlow.roadmap;
  const empty =
    checkpoint?.exists === false &&
    matchesDevelopmentScope(checkpoint, { device, project, lane });
  payload.checkpoint = {
    status:
      roadmap.status === "CHECKPOINT_SAVED_UNVERIFIED"
        ? "SAVED"
        : empty
          ? "NONE"
          : "UNAVAILABLE",
    revision: roadmap.revision,
    objective: roadmap.objective,
    summary: roadmap.summary,
    blockers: roadmap.blockers,
    nextSteps: roadmap.nextSteps,
    reportedNotVerified: true,
  };
  const canSave = ["compact_session_save", "chat_continuity_save"].includes(
    checkpointSaveTool,
  );
  const action = developmentFlow.recommendedAction.code;
  if (developmentFlow.roadmap.missionBinding) {
    nextTools.push("mission_status", "git_log", "policy_catalog");
  }
  if (action === "REVIEW_INCOMPLETE_GUIDANCE") {
    if (checkpointSaveTool === "compact_session_save")
      nextTools.push("compact_session_resume");
  } else {
    if (
      action === "VERIFY_NEXT_READY_TASK" ||
      developmentFlow.work.independentTaskCandidate
    )
      nextTools.push("autopilot_status");
    if (
      action !== "REVIEW_REPORTED_BLOCKERS" &&
      action !== "REVERIFY_BOUND_MISSION_CONTEXT"
    ) {
      if (
        !Array.isArray(explorer?.entries) ||
        explorer.truncated !== false ||
        explorer.entries.length > 40
      )
        nextTools.push("project_tree");
      nextTools.push("project_file_info");
      if (writable === true) nextTools.push("chat_lane_reserve");
      nextTools.push("verification_plan");
    }
    if (!Array.isArray(scopedProgress?.jobs?.recent))
      nextTools.push("list_project_jobs");
    if (canSave) nextTools.push(checkpointSaveTool);
  }
  // Integrity and ifNoneMatch are scoped to this bounded snapshot, not proof
  // the repository, network or the chat host is unchanged.
  const revision = createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
  if (ifNoneMatch === revision)
    return {
      kind: payload.kind,
      device,
      project,
      lane,
      revision,
      unchanged: true,
      source: payload.source,
      chatTranscriptCaptured: false,
    };
  return { ...payload, revision, unchanged: false };
}
