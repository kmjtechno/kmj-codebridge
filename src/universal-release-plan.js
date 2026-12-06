// Read-only Release OS planning core. A report is not an authorization,
// attestation verifier, signer, deployment broker, or runtime receipt.
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const MAX_AGE_MS = 300_000;
const MAX_SCHEDULE_MS = 30 * 86_400_000;

function project(id, repository, adapter, branch = "main", componentOf = null) {
  return Object.freeze({ id, repository, branch, adapter, componentOf });
}

// Fixed repository inventory, not a caller-provided URL or command registry.
// Adapter names identify existing reviewed source contracts, not installation
// or current host readiness. All other targets require separate enrollment.
export const UNIVERSAL_RELEASE_PROJECTS = Object.freeze([
  project("codebridge", "kmjtechno/kmj-codebridge", "codebridge-artifact-v3"),
  project(
    "main-platform",
    "kmjtechno/kmj-main-platform",
    "main-platform-staged",
  ),
  project(
    "modelfabric",
    "kmjtechno/kmj-main-platform",
    null,
    "main",
    "main-platform",
  ),
  project("mail-engine", "kmjtechno/kmj-mail-engine", null),
  project("cloudos", "kmjtechno/kmj-cloudos", null),
  project("calibration-studio", "kmjtechno/KMJ-Calibration-Studio", null),
  project("calibration-pro", "kmjtechno/kmj-calibration-pro", null),
  project("omnidesk", "kmjtechno/kmj-omnidesk", null),
  project("cinecore", "kmjtechno/kmj-cinecore", null),
  project(
    "cloud-ide",
    "kmjtechno/kmj-autonomous-cloud-ide",
    null,
    "kmj/product-main",
  ),
  project("agent", "kmjtechno/kmj-agent", null),
  project("forge", "kmjtechno/kmj-forge", null),
  project("motiondirector", "kmjtechno/kmj-motiondirector", null),
]);

export const RELEASE_REPORT_GATES = Object.freeze([
  "adapter",
  "ci",
  "independent_review",
  "zero_additional_cost",
  "owner_policy",
  "staging",
  "backup_restore",
  "artifact_integrity",
  "signature",
  "publication",
  "live_health",
]);

const byId = new Map(UNIVERSAL_RELEASE_PROJECTS.map((p) => [p.id, p]));
const modes = new Set(["one-click", "automatic", "scheduled"]);
const statuses = new Set(["pass", "fail", "unknown"]);

function need(ok, code) {
  if (!ok) throw new Error(code);
}

function exact(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function sha(value) {
  return typeof value === "string" && SHA.test(value);
}

function time(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function fresh(value, now) {
  return time(value) && value <= now && now - value <= MAX_AGE_MS;
}

function validateObservation(record, now) {
  need(
    exact(record, [
      "projectId",
      "repository",
      "branch",
      "revision",
      "liveRevision",
      "observedAt",
      "reports",
    ]),
    "RELEASE_REPORT_SHAPE_INVALID",
  );
  const spec = byId.get(record.projectId);
  need(
    spec &&
      record.repository === spec.repository &&
      record.branch === spec.branch &&
      sha(record.revision) &&
      (record.liveRevision === null || sha(record.liveRevision)) &&
      time(record.observedAt) &&
      record.observedAt <= now &&
      Array.isArray(record.reports) &&
      record.reports.length <= RELEASE_REPORT_GATES.length,
    "RELEASE_REPORT_BINDING_INVALID",
  );
  const reports = new Map();
  for (const report of record.reports) {
    need(
      exact(report, [
        "gate",
        "revision",
        "status",
        "observedAt",
        "receiptDigest",
      ]) &&
        RELEASE_REPORT_GATES.includes(report.gate) &&
        !reports.has(report.gate) &&
        report.revision === record.revision &&
        statuses.has(report.status) &&
        time(report.observedAt) &&
        report.observedAt <= record.observedAt &&
        (report.status === "unknown"
          ? report.receiptDigest === null
          : typeof report.receiptDigest === "string" &&
            DIGEST.test(report.receiptDigest)),
      "RELEASE_GATE_REPORT_INVALID",
    );
    reports.set(report.gate, report);
  }
  return reports;
}

function describe(spec, record, reports, now) {
  const base = {
    ...spec,
    revision: record?.revision ?? null,
    reportedLiveRevision: record?.liveRevision ?? null,
    authorization: "NONE",
  };
  if (!spec.adapter)
    return {
      ...base,
      state: "ADAPTER_NOT_ENROLLED",
      nextGate: "adapter",
      gates: [],
    };
  if (!record || !fresh(record.observedAt, now))
    return {
      ...base,
      state: record ? "STALE_REPORT" : "NO_REPORT",
      nextGate: "adapter",
      gates: [],
    };
  const gates = RELEASE_REPORT_GATES.map((gate) => {
    const entry = reports.get(gate);
    return {
      gate,
      status: entry && fresh(entry.observedAt, now) ? entry.status : "unknown",
    };
  });
  const failed = gates.find((gate) => gate.status === "fail");
  if (failed)
    return {
      ...base,
      state: "REPORTED_BLOCKED",
      nextGate: failed.gate,
      gates,
    };
  const pending = gates.find((gate) => gate.status !== "pass");
  if (pending)
    return {
      ...base,
      state: "REPORTED_PENDING",
      nextGate: pending.gate,
      gates,
    };
  if (record.liveRevision !== record.revision)
    return {
      ...base,
      state: "REPORTED_RUNTIME_MISMATCH",
      nextGate: "live_health",
      gates,
    };
  // Even a complete report is untrusted until the owning adapter independently
  // checks its real protected evidence. Never label a report LIVE or deployable.
  return {
    ...base,
    state: "REPORTED_CURRENT_RECHECK_REQUIRED",
    nextGate: null,
    gates,
  };
}

/** Deterministic read-only batch plan; no I/O or privileged side effects. */
export function planUniversalRelease(request, now = Date.now()) {
  need(time(now), "RELEASE_CLOCK_INVALID");
  need(
    exact(request, ["mode", "projectIds", "notBefore", "observations"]) &&
      modes.has(request.mode) &&
      Array.isArray(request.projectIds) &&
      request.projectIds.length > 0 &&
      request.projectIds.length <= UNIVERSAL_RELEASE_PROJECTS.length &&
      new Set(request.projectIds).size === request.projectIds.length &&
      request.projectIds.every((id) => byId.has(id)) &&
      Array.isArray(request.observations) &&
      request.observations.length <= UNIVERSAL_RELEASE_PROJECTS.length,
    "RELEASE_PLAN_REQUEST_INVALID",
  );
  need(
    request.mode === "scheduled"
      ? time(request.notBefore) &&
          request.notBefore >= now &&
          request.notBefore - now <= MAX_SCHEDULE_MS
      : request.notBefore === null,
    "RELEASE_SCHEDULE_INVALID",
  );
  const records = new Map();
  for (const record of request.observations) {
    const reports = validateObservation(record, now);
    need(!records.has(record.projectId), "RELEASE_REPORT_DUPLICATE");
    records.set(record.projectId, { record, reports });
  }
  const selected = new Set(request.projectIds);
  const projects = UNIVERSAL_RELEASE_PROJECTS.filter((p) =>
    selected.has(p.id),
  ).map((spec) => {
    const found = records.get(spec.id);
    return describe(spec, found?.record, found?.reports, now);
  });
  return {
    schemaVersion: 1,
    mode: request.mode,
    notBefore: request.notBefore,
    observedAt: now,
    state: "PLANNING_ONLY",
    authorization: "NONE",
    execution: "NOT_PERFORMED",
    projects,
  };
}
