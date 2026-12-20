// Strictly fail-closed Node.js bridge for the Windows Native Supervisor V2
// control executable (C:\Program Files\KMJ\kmj-supervisorctl.exe).
// Never weakens legacy HMAC Supervisor readiness, never accepts caller paths
// or arguments, and never promotes dormant/partial output into live readiness.
import { execFile } from "node:child_process";

export const FIXED_WINDOWS_V2_CTL_PATH =
  "C:\\Program Files\\KMJ\\kmj-supervisorctl.exe";
export const MAX_V2_HEALTH_OBSERVATION_AGE_MS = 5000;

const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const VALID_SCM_STATES = new Set([
  "STOPPED",
  "START_PENDING",
  "STOP_PENDING",
  "RUNNING",
  "CONTINUE_PENDING",
  "PAUSE_PENDING",
  "PAUSED",
  "UNKNOWN",
]);
const ALLOWED_KEYS = new Set([
  "SUPERVISOR_V2_SCM_STATE",
  "SUPERVISOR_V2_PATH_CORRELATED_READ_ONLY",
  "SUPERVISOR_V2_PID_CORRELATED",
  "ACTIVATION_VERIFIED",
  "SUPERVISOR_V2_CONTROL",
  "REASON",
]);

export function parseWindowsV2CtlStatus(rawOutput) {
  if (
    typeof rawOutput !== "string" ||
    rawOutput.length === 0 ||
    rawOutput.length > 4096
  ) {
    return { valid: false, reason: "V2_CTL_OUTPUT_INVALID" };
  }
  const fields = Object.create(null);
  const lines = rawOutput.replace(/\r\n/g, "\n").split("\n");
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) return { valid: false, reason: "V2_CTL_OUTPUT_MALFORMED" };
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    if (!ALLOWED_KEYS.has(key) || Object.hasOwn(fields, key)) {
      return { valid: false, reason: "V2_CTL_OUTPUT_UNEXPECTED_KEY" };
    }
    if (!/^[A-Z0-9_]{1,64}$/.test(value)) {
      return { valid: false, reason: "V2_CTL_OUTPUT_UNSAFE_VALUE" };
    }
    fields[key] = value;
  }

  if (fields.SUPERVISOR_V2_CONTROL === "BLOCKED") {
    return {
      valid: true,
      blocked: true,
      reason: fields.REASON ?? "V2_CTL_BLOCKED",
      scmState: "UNKNOWN",
      pathCorrelatedReadOnly: false,
      pidCorrelated: 0,
      activationVerified: false,
    };
  }

  const scmState = fields.SUPERVISOR_V2_SCM_STATE;
  const pathCorr = fields.SUPERVISOR_V2_PATH_CORRELATED_READ_ONLY;
  const pidRaw = fields.SUPERVISOR_V2_PID_CORRELATED;
  const actVerified = fields.ACTIVATION_VERIFIED;
  if (
    !VALID_SCM_STATES.has(scmState) ||
    (pathCorr !== "YES" && pathCorr !== "NO") ||
    (actVerified !== "YES" && actVerified !== "NO") ||
    !/^[0-9]{1,10}$/.test(pidRaw ?? "")
  ) {
    return { valid: false, reason: "V2_CTL_REQUIRED_FIELDS_INVALID" };
  }
  const pidCorrelated = Number(pidRaw);
  if (!Number.isSafeInteger(pidCorrelated) || pidCorrelated < 0) {
    return { valid: false, reason: "V2_CTL_PID_INVALID" };
  }
  return {
    valid: true,
    blocked: false,
    scmState,
    pathCorrelatedReadOnly: pathCorr === "YES",
    pidCorrelated,
    activationVerified: actVerified === "YES",
  };
}

export function evaluateWindowsV2Readiness({
  ctlStatus,
  signedCandidate,
  rollbackState,
  agentHealth,
} = {}) {
  const blockers = [];

  const ctlOk =
    ctlStatus?.valid === true &&
    ctlStatus.blocked === false &&
    ctlStatus.scmState === "RUNNING" &&
    ctlStatus.pathCorrelatedReadOnly === true &&
    Number.isSafeInteger(ctlStatus.pidCorrelated) &&
    ctlStatus.pidCorrelated > 0 &&
    ctlStatus.activationVerified === true;
  if (!ctlOk) {
    blockers.push("WINDOWS_V2_SERVICE_NOT_ACTIVE_AND_ATTESTED");
  }

  const candidateOk =
    signedCandidate != null &&
    Number.isSafeInteger(signedCandidate.sequence) &&
    signedCandidate.sequence > 0 &&
    typeof signedCandidate.revision === "string" &&
    HEX40.test(signedCandidate.revision) &&
    typeof signedCandidate.manifestSha256 === "string" &&
    HEX64.test(signedCandidate.manifestSha256) &&
    signedCandidate.ed25519Verified === true;
  if (!candidateOk) {
    blockers.push("WINDOWS_SIGNED_CANDIDATE_NOT_ATTESTED");
  }

  const rollbackOk =
    rollbackState != null &&
    Number.isSafeInteger(rollbackState.previousHealthySequence) &&
    rollbackState.previousHealthySequence > 0 &&
    (!candidateOk ||
      rollbackState.previousHealthySequence < signedCandidate.sequence) &&
    typeof rollbackState.previousRevision === "string" &&
    HEX40.test(rollbackState.previousRevision) &&
    rollbackState.journalDurable === true;
  if (!rollbackOk) {
    blockers.push("WINDOWS_DURABLE_ROLLBACK_NOT_ATTESTED");
  }

  const healthOk =
    agentHealth != null &&
    agentHealth.authenticatedAgentRuntime === true &&
    agentHealth.fixedGatewayHealth === true &&
    agentHealth.processIdentityVerified === true &&
    Number.isSafeInteger(agentHealth.observationAgeMs) &&
    agentHealth.observationAgeMs >= 0 &&
    agentHealth.observationAgeMs <= MAX_V2_HEALTH_OBSERVATION_AGE_MS;
  if (!healthOk) {
    blockers.push("WINDOWS_PROCESS_RUNTIME_NOT_ATTESTED");
  }

  const ready = blockers.length === 0;
  return {
    platform: "win32",
    source: "WINDOWS_NATIVE_SUPERVISOR_V2_BRIDGE",
    state: ready ? "READY_ATTESTED" : "BLOCKED",
    updateSupported: ready,
    restartAuthorized: ready,
    rollbackSupported: ready,
    scmState: ctlStatus?.valid === true ? ctlStatus.scmState : "UNKNOWN",
    pidCorrelated: ctlStatus?.valid === true ? ctlStatus.pidCorrelated : 0,
    activationVerified: ctlStatus?.activationVerified === true,
    blockers,
  };
}

export function inspectWindowsV2ControlStatus(execImpl = execFile) {
  return new Promise((resolve) => {
    if (process.platform !== "win32" && execImpl === execFile) {
      resolve({ valid: false, reason: "WINDOWS_PLATFORM_REQUIRED" });
      return;
    }
    execImpl(
      FIXED_WINDOWS_V2_CTL_PATH,
      ["status"],
      { windowsHide: true, timeout: 5000, maxBuffer: 4096 },
      (err, stdout) => {
        if (err && (!stdout || typeof stdout !== "string")) {
          resolve({ valid: false, reason: "V2_CTL_EXEC_FAILED" });
          return;
        }
        resolve(parseWindowsV2CtlStatus(String(stdout ?? "")));
      },
    );
  });
}
