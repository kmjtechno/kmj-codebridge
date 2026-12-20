// Bounded read-only diagnostics for the native Windows updater admission.
// The signed feed / transaction logic exists as reviewed local-only source,
// but an HMAC status response and a file-system revision are not live runtime,
// Windows ACL, signer or rollback proofs. Never promote these observations
// into restart, update or licensing authorization.
const STUDIO_PIPE = "kmj-codebridge-supervisor-p520-studio";
const STUDIO_PROJECT = "kmj-calibration-studio";
const WINDOWS_PIPE = /^kmj-codebridge-supervisor-[a-z0-9-]{1,40}$/;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const HEX40 = /^[a-f0-9]{40}$/;

// One bounded, HMAC-authenticated Supervisor configuration can describe a
// CMake, Rust or read-only project on ANY approved Windows workstation.
// Config presence is not device enrollment, source signing or update consent.
function configuredWindowsScope(config) {
  if (
    !WINDOWS_PIPE.test(config?.pipeName ?? "") ||
    typeof config?.agent?.installDir !== "string" ||
    config.agent.installDir.length < 3 ||
    config.agent.installDir.length > 260 ||
    typeof config.agent.configPath !== "string" ||
    config.agent.configPath.length < 3 ||
    config.agent.configPath.length > 260
  )
    return false;
  const groups = ["projects", "rustProjects", "readOnlyProjects"];
  if (
    !groups.every(
      (group) => Array.isArray(config[group]) && config[group].length <= 4,
    )
  )
    return false;
  const ids = groups.flatMap((group) => config[group].map((row) => row?.id));
  return (
    ids.length > 0 &&
    ids.every((id) => typeof id === "string" && PROJECT_ID.test(id)) &&
    new Set(ids).size === ids.length
  );
}

// Never forward arbitrary observer data through an authenticated Supervisor
// status response. Paths, process arguments and private probe output must
// remain local even when the injected observer returns unexpected keys.
export function boundedWindowsIdentityObservation(observation) {
  const record =
    observation &&
    typeof observation === "object" &&
    !Array.isArray(observation)
      ? observation
      : {};
  const states = new Set([
    "OBSERVATION_PENDING",
    "UNVERIFIED",
    "OBSERVATION_FAILED",
    "CORRELATED_READ_ONLY",
  ]);
  const state = states.has(record.state) ? record.state : "UNVERIFIED";
  const ageIsFresh =
    Number.isSafeInteger(record.observationAgeMs) &&
    record.observationAgeMs >= 0 &&
    record.observationAgeMs <= 5000;
  const readOnlyCorrelated =
    state === "CORRELATED_READ_ONLY" &&
    record.processIdentityCorrelated === true &&
    ageIsFresh &&
    record.signedRuntimeVerified === false &&
    record.restartAuthorized === false &&
    record.updateActivated === false;
  return {
    state:
      state === "CORRELATED_READ_ONLY" && !readOnlyCorrelated
        ? "UNVERIFIED"
        : state,
    observationAgeMs: ageIsFresh ? record.observationAgeMs : null,
    processIdentityCorrelated: readOnlyCorrelated,
    signedRuntimeVerified: false,
    restartAuthorized: false,
    updateActivated: false,
  };
}

// Preserve the legacy P520 import; the observation itself is device-agnostic.
export const boundedP520IdentityObservation = boundedWindowsIdentityObservation;

export function windowsNativeUpdateReadiness(
  config,
  revision,
  identity,
  observation,
) {
  // Legacy compatibility is a label, not an exemption from the same strict
  // Windows configuration prerequisites used on every other workstation.
  const configured = configuredWindowsScope(config);
  const p520Studio =
    configured &&
    config?.pipeName === STUDIO_PIPE &&
    !config?.agent?.restartTask &&
    Array.isArray(config?.projects) &&
    config.projects.length === 0 &&
    Array.isArray(config?.rustProjects) &&
    config.rustProjects.length === 0 &&
    Array.isArray(config?.readOnlyProjects) &&
    config.readOnlyProjects.length === 1 &&
    config.readOnlyProjects[0]?.id === STUDIO_PROJECT;
  const scope = p520Studio
    ? "p520-studio"
    : configured
      ? "windows-configured-readonly"
      : "not-allowlisted";
  const markerPresent =
    typeof revision?.commit === "string" &&
    HEX40.test(revision.commit) &&
    revision.source === "release-marker";
  const readOnlyIdentity =
    scope !== "not-allowlisted" &&
    boundedWindowsIdentityObservation(observation).processIdentityCorrelated;
  const processAttested = identity?.verified === true;
  // These independent signals are intentionally never inferred from a
  // source manifest, local marker, reported profile or process enumeration.
  const blockers = [];
  if (!configured) blockers.push("WINDOWS_UPDATER_SCOPE_NOT_APPROVED");
  if (!markerPresent) blockers.push("WINDOWS_SIGNED_INSTALL_MARKER_MISSING");
  if (!readOnlyIdentity) blockers.push("WINDOWS_PROCESS_READBACK_UNVERIFIED");
  if (!processAttested) blockers.push("WINDOWS_PROCESS_RUNTIME_NOT_ATTESTED");
  blockers.push("WINDOWS_NATIVE_UPDATE_ADAPTER_NOT_INSTALLED");
  blockers.push("WINDOWS_SIGNED_CANDIDATE_NOT_ATTESTED");
  blockers.push("WINDOWS_DURABLE_ROLLBACK_NOT_ATTESTED");
  return {
    state: "BLOCKED",
    scope,
    installedMarkerPresent: markerPresent,
    processIdentityReadOnlyCorrelated: Boolean(readOnlyIdentity),
    processRuntimeAttested: Boolean(processAttested),
    signedCandidateAttested: false,
    independentAclAttested: false,
    durableRollbackAttested: false,
    nativeAdapterInstalled: false,
    restartAuthorized: false,
    activationAuthorized: false,
    blockers,
  };
}

const SAFE_CODES = /^WINDOWS_[A-Z0-9_]{3,100}$/;

// Public bounded projection of the authenticated native Supervisor status.
// The installed marker is NOT the running process identity. An older Windows
// Supervisor without this diagnostic can still be inspected, but must be
// reported as blocked, never interpreted as supporting a native update.
export function boundedWindowsUpdaterStatus(status) {
  if (
    status?.platform !== "win32" ||
    status.supervisor !== "windows-native" ||
    status.service !== "agent" ||
    status.installed !== true ||
    status.update?.supported !== false ||
    status.restart?.supported !== false ||
    status.activeProcessRuntime?.verified === true
  )
    throw new Error("WINDOWS_UPDATE_STATUS_UNVERIFIED");

  // A git revision identifies a checkout, not an installed release marker.
  const marker =
    status.runtime?.source === "release-marker" &&
    typeof status.runtime.commit === "string" &&
    HEX40.test(status.runtime.commit)
      ? status.runtime.commit
      : null;
  // A legacy Supervisor may omit these diagnostic fields, but must never
  // claim that an unavailable updater has a signer, ACL, process or rollback
  // proof. Reject contradictions rather than silently discarding them.
  if (
    (status.update.scope !== undefined &&
      status.update.scope !== "supervisor-command") ||
    (status.update.reason !== undefined &&
      status.update.reason !== "WINDOWS_UPDATE_NOT_IMPLEMENTED")
  )
    throw new Error("WINDOWS_UPDATE_STATUS_UNVERIFIED");
  const info = status.update.readiness;
  const falselyAttested = [
    "processRuntimeAttested",
    "signedCandidateAttested",
    "independentAclAttested",
    "durableRollbackAttested",
  ].some(
    (key) =>
      info !== null &&
      typeof info === "object" &&
      Object.hasOwn(info, key) &&
      info[key] !== false,
  );
  // A claimed read-only correlation is useful operational context, but it
  // must be supported by the same bounded, fresh observer record. Reject
  // inconsistent or missing evidence instead of inflating process health.
  const observedCorrelation = boundedWindowsIdentityObservation(
    status.processIdentityObservation,
  ).processIdentityCorrelated;
  if (
    info !== undefined &&
    (info?.state !== "BLOCKED" ||
      falselyAttested ||
      info.activationAuthorized !== false ||
      info.restartAuthorized !== false ||
      info.nativeAdapterInstalled !== false ||
      info.installedMarkerPresent !== (marker !== null) ||
      ![
        "p520-studio",
        "windows-configured-readonly",
        "not-allowlisted",
      ].includes(info.scope) ||
      info.processIdentityReadOnlyCorrelated !==
        (info.scope !== "not-allowlisted" && observedCorrelation) ||
      !Array.isArray(info.blockers) ||
      info.blockers.length < 1 ||
      info.blockers.length > 10 ||
      !info.blockers.every(
        (value) => typeof value === "string" && SAFE_CODES.test(value),
      ))
  )
    throw new Error("WINDOWS_UPDATE_STATUS_UNVERIFIED");

  return {
    platform: "win32",
    source: "HMAC_WINDOWS_NATIVE_SUPERVISOR",
    status: "BLOCKED",
    installedReleaseMarker: marker,
    activeProcessRuntimeVerified: false,
    updateSupported: false,
    restartAuthorized: false,
    activationAttempted: false,
    readiness: info
      ? {
          state: "BLOCKED",
          scope: info.scope,
          installedMarkerPresent: info.installedMarkerPresent === true,
          processIdentityReadOnlyCorrelated:
            info.processIdentityReadOnlyCorrelated === true,
          blockers: info.blockers,
        }
      : {
          state: "BLOCKED",
          scope: "unknown",
          installedMarkerPresent: false,
          processIdentityReadOnlyCorrelated: false,
          blockers: ["WINDOWS_UPDATER_READINESS_NOT_INSTALLED"],
        },
  };
}
