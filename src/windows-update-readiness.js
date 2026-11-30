// Bounded read-only diagnostics for the native Windows updater admission.
// The signed feed / transaction logic exists as reviewed local-only source,
// but an HMAC status response and a file-system revision are not live runtime,
// Windows ACL, signer or rollback proofs. Never promote these observations
// into restart, update or licensing authorization.
const STUDIO_PIPE = "kmj-codebridge-supervisor-p520-studio";
const STUDIO_PROJECT = "kmj-calibration-studio";
const HEX40 = /^[a-f0-9]{40}$/;

export function windowsNativeUpdateReadiness(
  config,
  revision,
  identity,
  observation,
) {
  const p520Studio =
    config?.pipeName === STUDIO_PIPE &&
    !config?.agent?.restartTask &&
    Array.isArray(config?.projects) &&
    config.projects.length === 0 &&
    Array.isArray(config?.rustProjects) &&
    config.rustProjects.length === 0 &&
    Array.isArray(config?.readOnlyProjects) &&
    config.readOnlyProjects.length === 1 &&
    config.readOnlyProjects[0]?.id === STUDIO_PROJECT;
  const markerPresent =
    typeof revision?.commit === "string" &&
    HEX40.test(revision.commit) &&
    revision.source === "release-marker";
  const readOnlyIdentity =
    p520Studio &&
    observation?.state === "CORRELATED_READ_ONLY" &&
    observation.processIdentityCorrelated === true &&
    Number.isInteger(observation.observationAgeMs) &&
    observation.observationAgeMs >= 0 &&
    observation.observationAgeMs <= 5000;
  const processAttested = identity?.verified === true;
  // These independent signals are intentionally never inferred from a
  // source manifest, local marker, reported profile or process enumeration.
  const blockers = [];
  if (!p520Studio) blockers.push("WINDOWS_UPDATER_SCOPE_NOT_APPROVED");
  if (!markerPresent) blockers.push("WINDOWS_SIGNED_INSTALL_MARKER_MISSING");
  if (!readOnlyIdentity) blockers.push("WINDOWS_PROCESS_READBACK_UNVERIFIED");
  if (!processAttested) blockers.push("WINDOWS_PROCESS_RUNTIME_NOT_ATTESTED");
  blockers.push("WINDOWS_NATIVE_UPDATE_ADAPTER_NOT_INSTALLED");
  blockers.push("WINDOWS_SIGNED_CANDIDATE_NOT_ATTESTED");
  blockers.push("WINDOWS_DURABLE_ROLLBACK_NOT_ATTESTED");
  return {
    state: "BLOCKED",
    scope: p520Studio ? "p520-studio" : "not-allowlisted",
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
