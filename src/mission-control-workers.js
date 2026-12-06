import { normalizeAgentProcessMetrics } from "./agent-process-metrics.js";

// Worker-loop handles are not evidence of running jobs, inference or uptime.
const KINDS = ["gate", "repair", "githubCiWatch", "localDraft", "coding"];
const NATIVE_READINESS = new Set([
  "NOT_INSTRUMENTED",
  "NOT_AUTHORIZED",
  "BUSY",
  "FREE_ADMISSION_CACHED",
  "NOT_VERIFIED",
]);

function nativeModelObservation(worker) {
  if (worker.nativeModelFabric === undefined) return {};
  const observed = worker.nativeModelFabric;
  const valid =
    observed?.evidence === "CACHED_OBSERVATION_ONLY" &&
    observed.liveInferenceVerified === false &&
    NATIVE_READINESS.has(observed.readiness) &&
    ((worker.configured && worker.loopStarted) ||
      !["BUSY", "FREE_ADMISSION_CACHED"].includes(observed.readiness));
  return {
    nativeModelFabric: {
      readiness: valid ? observed.readiness : "NOT_VERIFIED",
      evidence: "CACHED_OBSERVATION_ONLY",
      liveInferenceVerified: false,
    },
  };
}

export function buildMissionWorkers({ device, project, report }) {
  const unavailable = {
    source: "AUTHORIZED_AGENT_WORKER_HANDLES",
    status: "UNAVAILABLE",
    items: [],
  };
  const value = report?.value;
  if (
    report?.ok !== true ||
    value?.device !== device ||
    value?.project !== project ||
    value?.evidence !== "ACTIVE_AGENT_WORKER_HANDLES" ||
    value?.processAvailable !== true
  )
    return unavailable;

  const items = [];
  for (const kind of KINDS) {
    const worker = value.workers?.[kind];
    if (
      typeof worker?.configured !== "boolean" ||
      typeof worker?.loopStarted !== "boolean"
    )
      return unavailable;
    items.push({
      kind,
      configured: worker.configured,
      loopStarted: worker.loopStarted,
      ...(kind === "coding" ? nativeModelObservation(worker) : {}),
    });
  }
  const processMetrics = normalizeAgentProcessMetrics(value.processMetrics);
  return {
    source: "AUTHORIZED_AGENT_WORKER_HANDLES",
    status: "AVAILABLE",
    items,
    ...(processMetrics ? { processMetrics } : {}),
  };
}
