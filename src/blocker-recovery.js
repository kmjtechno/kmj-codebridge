import { ELITE_MAIL_SUPERVISOR_SOCKET } from "./supervisor-client.js";
// Deterministic, read-only, secret-free recovery plans for known KMJ CodeBridge blockers.
// No process is restarted, no lease is claimed and no credential is requested here.
// Optional client/CI/checkout observations are unverified caller assertions.
export const REQUIRED_LOCAL_TOOLS = Object.freeze([
  "local_model_status",
  "local_model_generate",
  "autopilot_local_draft",
]);

// Only the trusted dispatcher may attach these additional fixed diagnostics
// for an exact, enrolled project. Client-supplied tool lists remain advisory.
export const MAIN_PLATFORM_CLIENT_TOOL =
  "supervisor_main_platform_offsite_diagnostic";

const SAFE_ACTIONS = Object.freeze({
  CLIENT_TOOL_NOT_ADVERTISED: {
    requiredCodeBridgeFeature: "HOSTED_MCP_TOOL_CAPTURE_DIAGNOSTIC",
    nextAction:
      "Compare installed client capture with hosted authenticated tools/list and the deployed agent schema; refresh app/catalog through supported approval workflow, never bypass OAuth.",
  },
  SUPERVISOR_NOT_CONFIGURED: {
    requiredCodeBridgeFeature: "SAFE_SUPERVISOR_BOOTSTRAP_AND_AGENT_BINDING",
    nextAction:
      "Inspect enrolled agent config and OS-specific supported supervisor installer. Stage only trusted pinned, immutable runtime; preserve existing credentials, dirty source files and running jobs. Root enrollment or privilege changes need an authorized operator and rollback.",
  },
  SUPERVISOR_HEALTH_NOT_VERIFIED: {
    requiredCodeBridgeFeature: "SUPERVISOR_SOCKET_LIVE_HEALTH_PROBE",
    nextAction:
      "Supervisor socket is configured but its scoped RPC is not verified. For the dedicated Mail-only socket verify device_status (status(agent) is intentionally denied); otherwise use the allowed read-only status. Never infer agent identity, root authority, or release approval.",
  },
  SUPERVISOR_UNSUPPORTED_PLATFORM: {
    requiredCodeBridgeFeature: "WINDOWS_USER_MODE_AGENT_RECOVERY",
    nextAction:
      "The Linux Unix-socket Supervisor does not run on Windows. Check the existing enrolled Windows user-mode updater and agent health, not systemd or Linux bootstrap scripts.",
  },
  WINDOWS_SUPERVISOR_NOT_CONFIGURED: {
    requiredCodeBridgeFeature: "WINDOWS_NATIVE_SUPERVISOR_BINDING",
    nextAction:
      "The Windows native supervisor is not configured on this agent. Inspect existing ACL-restricted named-pipe enrollment and operator-owned Windows task; never install or start a duplicate agent.",
  },
  WINDOWS_SUPERVISOR_HEALTH_NOT_VERIFIED: {
    requiredCodeBridgeFeature: "WINDOWS_NATIVE_SUPERVISOR_READONLY_HEALTH",
    nextAction:
      "A Windows named pipe is configured but its authenticated status RPC is not verified. Check the existing native supervisor, ACL token and installed runtime; no task restart or credential exposure.",
  },
  WINDOWS_UPDATE_NOT_IMPLEMENTED: {
    requiredCodeBridgeFeature: "WINDOWS_SIGNED_AGENT_UPDATE",
    nextAction:
      "The authenticated Windows Supervisor explicitly reports that update is not implemented. Develop and verify the signed Windows updater; preserve pairing and project data. Do not retry permissions, reinstall blindly or run Linux update scripts.",
  },
  WINDOWS_PROCESS_IDENTITY_NOT_CORRELATED: {
    requiredCodeBridgeFeature: "WINDOWS_LIVE_AGENT_IDENTITY_ATTESTATION",
    nextAction:
      "Correlate the actual running agent with its protected task, executable, account identity and pinned runtime before restart or update. Do not restart an unknown process.",
  },
  SUPERVISOR_SOCKET_MISSING: {
    requiredCodeBridgeFeature: "TRUSTED_LINUX_SUPERVISOR_SOCKET_BOOTSTRAP",
    nextAction:
      "The expected fixed Unix socket is absent. Check whether the requested operation actually requires it; approved independent project jobs may use a different path. Verify an existing user-service or signed-updater route separately. Only an authorized Linux operator may restore a required audited Supervisor with backup/rollback and no device re-enrollment.",
  },
  SUPERVISOR_SOCKET_UNSAFE: {
    requiredCodeBridgeFeature: "SUPERVISOR_SOCKET_TAMPER_REVIEW",
    nextAction:
      "The fixed socket path is a symlink or incorrect file type. Fail closed and independently inspect systemd and ownership; never delete an unexpected file automatically.",
  },
  WORKER_CONFIGURED_NOT_STARTED: {
    requiredCodeBridgeFeature: "SUPERVISED_WORKER_HEALTH_AND_RECOVERY",
    nextAction:
      "Inspect fixed worker runtime status and enrolled agent revision; use only approved supervisor controls after version/config verification.",
  },
  WORKER_STATUS_NOT_INSTRUMENTED: {
    requiredCodeBridgeFeature: "SUPERVISOR_RUNTIME_STATUS_EVIDENCE",
    nextAction:
      "Verify installed agent version and expose actual worker runtime handles before asserting any worker has started or stopped.",
  },
  NO_AUTONOMOUS_CODING_EXECUTOR: {
    requiredCodeBridgeFeature: "LEASE_BOUND_LOCAL_FIRST_CODING_EXECUTOR",
    nextAction:
      "Verify the installed coding-worker revision and explicitly approved inference route. For native ModelFabric, require scoped token, private-source consent, live strict-free-cloud account and route admission, and no paid or local fallback. For other routes, require their own explicit grants and verified model. Never switch routes to recover a blocker. Prove one lease-bound exact-SHA patch, independent verification gate and restart recovery; queue or loop startup alone is not coding.",
  },
  CI_NO_RUNNER_STEPS: {
    requiredCodeBridgeFeature:
      "FIRST_PARTY_CI_CAPACITY_AND_BOOTSTRAP_DIAGNOSTIC",
    nextAction:
      "Distinguish GitHub Actions runner/account failure from source tests, preserve exact SHA, run only approved independent project QA without a paid runner.",
  },
  CI_TEST_FAILURE: {
    requiredCodeBridgeFeature: "EXACT_HEAD_CI_FAILURE_TRIAGE",
    nextAction:
      "Fetch exact-head failed-step logs, reproduce in isolated clean checkout and propose bounded repair with approved tests; do not waive checks.",
  },
  CHECKOUT_DIRTY: {
    requiredCodeBridgeFeature: "ISOLATED_SHA_PINNED_WORKTREE",
    nextAction:
      "Preserve all uncommitted changes and other agents; run independent QA only in an approved clean detached worktree at a pinned SHA.",
  },
});

function issue(code, evidence, source = "CODEBRIDGE_RUNTIME") {
  return {
    code,
    evidence,
    evidenceSource: source,
    ...SAFE_ACTIONS[code],
    scope:
      code === "NO_AUTONOMOUS_CODING_EXECUTOR"
        ? "INTERNAL_AUTONOMOUS_ONLY"
        : "CAPABILITY_SPECIFIC",
    noAutomaticProductionChange: true,
  };
}

/**
 * Can describe blocked capabilities even when a fresh MCP tool is NOT visible to
 * the chat app, because connection_doctor already exists in older clients.
 *
 * @param {object} input
 * @returns {object} bounded advice, not an executing autopilot controller
 */
// Only report fixed categories from a trusted read-only Supervisor RPC.
// Never expose raw exception messages, token data, process args or paths.
const SUPERVISOR_RPC_FAILURES = Object.freeze([
  "SUPERVISOR_UNAVAILABLE",
  "SUPERVISOR_TIMEOUT",
  "SUPERVISOR_UNAUTHENTICATED",
  "SUPERVISOR_INVALID_RESPONSE",
  "SUPERVISOR_RESPONSE_TOO_LARGE",
  "SUPERVISOR_REQUEST_FAILED",
  "SUPERVISOR_RESPONSE_UNVERIFIED",
  "SUPERVISOR_PROBE_FAILED",
]);

export function safeSupervisorRpcFailure(error) {
  try {
    // Read the optional property exactly once: a hostile accessor can
    // change its result between validation and output.
    const code = error?.code;
    return SUPERVISOR_RPC_FAILURES.includes(code)
      ? code
      : "SUPERVISOR_PROBE_FAILED";
  } catch {
    return "SUPERVISOR_PROBE_FAILED";
  }
}

// A named-pipe reply proves authenticated supervisor transport reachability,
// not the identity/version of the connected agent process or restart safety.
// Mail has a dedicated root socket that intentionally allows ONLY device_status.
// A generic status(agent) probe will be denied by policy, so never misdiagnose
// a working Mail-only socket as an unavailable root Supervisor. This choice is
// strictly bound to the enrolled device, sole project, Linux and exact socket.
export function scopedSupervisorDoctorRequest({
  platform,
  device,
  project,
  supervisorSocket,
  enrolledProjects,
}) {
  if (
    platform === "linux" &&
    device === "kmj-mail-engine-kmj-elite" &&
    project === "kmj-mail-engine" &&
    supervisorSocket === ELITE_MAIL_SUPERVISOR_SOCKET &&
    Array.isArray(enrolledProjects) &&
    enrolledProjects.length === 1 &&
    enrolledProjects[0]?.id === "kmj-mail-engine"
  )
    return { op: "device_status" };
  return { op: "status", service: "agent" };
}

// Verify only a bounded Linux resource shape from the authenticated Mail RPC.
// This confirms read-only socket reachability, NOT the running Mail agent's
// exact revision, owner signing, root command grants, or public mail LIVE.
export function isTrustedMailSupervisorDeviceStatus(status) {
  return (
    status !== null &&
    typeof status === "object" &&
    status.platform === "linux" &&
    status.hostname === "KMJ-elite" &&
    status.arch === "x64" &&
    Number.isSafeInteger(status.cpuCount) &&
    status.cpuCount > 0 &&
    Number.isSafeInteger(status.totalMemoryBytes) &&
    status.totalMemoryBytes > 0 &&
    Number.isSafeInteger(status.freeMemoryBytes) &&
    status.freeMemoryBytes >= 0 &&
    status.freeMemoryBytes <= status.totalMemoryBytes &&
    Number.isSafeInteger(status.uptimeSeconds) &&
    status.uptimeSeconds >= 0 &&
    Number.isSafeInteger(status.processUptimeSeconds) &&
    status.processUptimeSeconds >= 0 &&
    typeof status.nodeVersion === "string" &&
    /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(status.nodeVersion) &&
    status.loadAverage !== null &&
    typeof status.loadAverage === "object" &&
    ["one", "five", "fifteen"].every(
      (key) =>
        typeof status.loadAverage[key] === "number" &&
        Number.isFinite(status.loadAverage[key]) &&
        status.loadAverage[key] >= 0,
    )
  );
}

export function isTrustedWindowsSupervisorStatus(status) {
  return (
    status !== null &&
    typeof status === "object" &&
    status.platform === "win32" &&
    status.supervisor === "windows-native" &&
    status.service === "agent" &&
    status.installed === true &&
    typeof status.state === "string" &&
    typeof status.restart?.supported === "boolean" &&
    status.update?.supported === false
  );
}

export function inspectBlockers({
  clientVisibleTools = null,
  fixedProjectRequiredTools = [],
  workerConfiguration = {},
  workerStarted = null,
  supervisorConfigured = null,
  supervisorObservation = null,
  supervisorHealthVerified = false,
  supervisorRpcFailure = null,
  windowsSupervisorStatus = null,
  ciObservation = "unknown",
  checkoutState = "unknown",
} = {}) {
  if (
    clientVisibleTools !== null &&
    (!Array.isArray(clientVisibleTools) ||
      clientVisibleTools.length > 256 ||
      !clientVisibleTools.every(
        (name) =>
          typeof name === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(name),
      ))
  )
    throw new TypeError("INVALID_CLIENT_TOOL_OBSERVATION");
  if (
    !Array.isArray(fixedProjectRequiredTools) ||
    fixedProjectRequiredTools.length > 1 ||
    !fixedProjectRequiredTools.every(
      (name) => name === MAIN_PLATFORM_CLIENT_TOOL,
    )
  )
    throw new TypeError("INVALID_FIXED_CLIENT_TOOL_POLICY");
  if (
    ![
      "unknown",
      "job-no-steps",
      "executed-test-fail",
      "checks-pending",
      "passed",
    ].includes(ciObservation) ||
    !["unknown", "dirty", "clean"].includes(checkoutState)
  )
    throw new TypeError("INVALID_BLOCKER_OBSERVATION");

  if (
    supervisorConfigured !== null &&
    typeof supervisorConfigured !== "boolean"
  )
    throw new TypeError("INVALID_SUPERVISOR_OBSERVATION");
  // A caller cannot provide this value via the MCP input schema. Only a
  // successful bounded, read-only Supervisor RPC may set it in dispatcher code.
  if (
    typeof supervisorHealthVerified !== "boolean" ||
    (supervisorHealthVerified &&
      (supervisorConfigured !== true ||
        ![
          "SOCKET_PRESENT_UNVERIFIED",
          "WINDOWS_PIPE_CONFIGURED_UNVERIFIED",
        ].includes(supervisorObservation?.state)))
  )
    throw new TypeError("INVALID_SUPERVISOR_LIVE_EVIDENCE");
  if (
    supervisorRpcFailure !== null &&
    (!SUPERVISOR_RPC_FAILURES.includes(supervisorRpcFailure) ||
      supervisorHealthVerified ||
      supervisorConfigured !== true)
  )
    throw new TypeError("INVALID_SUPERVISOR_RPC_FAILURE");
  const socketStates = [
    "UNSUPPORTED_OS",
    "WINDOWS_PIPE_NOT_CONFIGURED",
    "WINDOWS_PIPE_CONFIGURED_UNVERIFIED",
    "NOT_CONFIGURED",
    "SOCKET_MISSING",
    "SOCKET_PRESENT_UNVERIFIED",
    "UNSAFE_SYMLINK",
    "INVALID_SOCKET_TYPE",
    "SOCKET_PROBE_UNAVAILABLE",
  ];
  if (
    supervisorObservation !== null &&
    (typeof supervisorObservation !== "object" ||
      !socketStates.includes(supervisorObservation.state) ||
      supervisorObservation.authenticated !== false ||
      supervisorObservation.noServiceMutation !== true)
  )
    throw new TypeError("INVALID_SUPERVISOR_SOCKET_OBSERVATION");

  // Only the dispatcher may attach a live authenticated Windows RPC result.
  // Do not accept a caller-reported status as runtime evidence.
  if (
    windowsSupervisorStatus !== null &&
    (!supervisorHealthVerified ||
      supervisorObservation?.state !== "WINDOWS_PIPE_CONFIGURED_UNVERIFIED" ||
      !isTrustedWindowsSupervisorStatus(windowsSupervisorStatus))
  )
    throw new TypeError("INVALID_WINDOWS_SUPERVISOR_LIVE_EVIDENCE");

  const blockers = [];
  if (
    windowsSupervisorStatus?.update?.reason === "WINDOWS_UPDATE_NOT_IMPLEMENTED"
  )
    blockers.push(
      issue("WINDOWS_UPDATE_NOT_IMPLEMENTED", {
        updateSupported: false,
      }),
    );
  if (
    windowsSupervisorStatus?.activeProcessRuntime?.verified === false &&
    windowsSupervisorStatus.activeProcessRuntime.reason ===
      "PROCESS_IDENTITY_NOT_CORRELATED"
  )
    blockers.push(
      issue("WINDOWS_PROCESS_IDENTITY_NOT_CORRELATED", {
        processIdentityVerified: false,
      }),
    );
  const socketState = supervisorObservation?.state ?? null;
  const socketStatus =
    socketState ??
    (supervisorConfigured === false
      ? "NOT_CONFIGURED"
      : supervisorConfigured === true
        ? "NOT_PROBED"
        : "UNKNOWN");
  if (socketState === "WINDOWS_PIPE_NOT_CONFIGURED")
    blockers.push(issue("WINDOWS_SUPERVISOR_NOT_CONFIGURED", { socketState }));
  else if (
    socketState === "WINDOWS_PIPE_CONFIGURED_UNVERIFIED" &&
    !supervisorHealthVerified
  )
    blockers.push(
      issue("WINDOWS_SUPERVISOR_HEALTH_NOT_VERIFIED", {
        socketState,
        ...(supervisorRpcFailure ? { rpcFailure: supervisorRpcFailure } : {}),
      }),
    );
  else if (socketState === "UNSUPPORTED_OS")
    blockers.push(issue("SUPERVISOR_UNSUPPORTED_PLATFORM", { socketState }));
  else if (socketState === "SOCKET_MISSING")
    blockers.push(issue("SUPERVISOR_SOCKET_MISSING", { socketState }));
  else if (
    socketState === "UNSAFE_SYMLINK" ||
    socketState === "INVALID_SOCKET_TYPE"
  )
    blockers.push(issue("SUPERVISOR_SOCKET_UNSAFE", { socketState }));
  else if (supervisorConfigured === false)
    blockers.push(
      issue("SUPERVISOR_NOT_CONFIGURED", {
        configured: false,
        connectionVerified: false,
      }),
    );
  else if (supervisorConfigured === true && !supervisorHealthVerified)
    blockers.push(
      issue("SUPERVISOR_HEALTH_NOT_VERIFIED", {
        configured: true,
        connectionVerified: false,
      }),
    );
  const expectedClientTools = [...fixedProjectRequiredTools];
  const missingClientTools =
    clientVisibleTools === null
      ? null
      : expectedClientTools.filter(
          (name) => !clientVisibleTools.includes(name),
        );
  if (missingClientTools !== null && missingClientTools.length)
    blockers.push(
      issue(
        "CLIENT_TOOL_NOT_ADVERTISED",
        { missingTools: missingClientTools },
        "CALLER_CLIENT_TOOL_SNAPSHOT",
      ),
    );

  const workers = ["gate", "repair", "githubCiWatch", "localDraft", "coding"];
  const health = {};
  for (const kind of workers) {
    const configured = workerConfiguration[kind] === true;
    const observed =
      workerStarted === null || typeof workerStarted[kind] !== "boolean"
        ? null
        : workerStarted[kind];
    health[kind] = { configured, loopStarted: observed };
    if (configured && observed === false)
      blockers.push(
        issue("WORKER_CONFIGURED_NOT_STARTED", { worker: kind, observed }),
      );
    if (configured && observed === null)
      blockers.push(
        issue("WORKER_STATUS_NOT_INSTRUMENTED", { worker: kind, observed }),
      );
  }
  // A local-draft loop writes proposals, not reviewed code. Gate/repair workers
  // do fixed jobs but do not imply an unbounded AI developer is available.
  blockers.push(
    issue("NO_AUTONOMOUS_CODING_EXECUTOR", {
      explicitVerifiedExecutor: false,
      note: "A configured worker or a queued task cannot prove AI coding.",
    }),
  );

  if (ciObservation === "job-no-steps")
    blockers.push(
      issue(
        "CI_NO_RUNNER_STEPS",
        { observedStatus: ciObservation },
        "CALLER_CI_OBSERVATION",
      ),
    );
  if (ciObservation === "executed-test-fail")
    blockers.push(
      issue(
        "CI_TEST_FAILURE",
        { observedStatus: ciObservation },
        "CALLER_CI_OBSERVATION",
      ),
    );
  if (checkoutState === "dirty")
    blockers.push(
      issue(
        "CHECKOUT_DIRTY",
        { observedStatus: checkoutState },
        "CALLER_CHECKOUT_OBSERVATION",
      ),
    );

  return {
    mode: "READ_ONLY_ADVICE",
    status: blockers.length ? "ACTION_REQUIRED" : "INSPECTED",
    clientToolSnapshotProvided: clientVisibleTools !== null,
    clientModelToolsMissing: missingClientTools,
    supervisor: {
      configured: supervisorConfigured,
      connectionVerified: supervisorHealthVerified,
      status: supervisorHealthVerified ? "LIVE_STATUS_VERIFIED" : socketStatus,
      filesystemObservation: socketState,
      rpcFailure: supervisorHealthVerified ? null : supervisorRpcFailure,
      note: supervisorHealthVerified
        ? "A trusted scoped read-only Supervisor RPC succeeded. This does not prove connected agent identity, signed runtime, restart or root rights, autonomous coding, or production activation."
        : "A configured socket or Windows pipe alone does not prove authenticated Supervisor connectivity or service health.",
    },
    workerHealth: health,
    blockers,
    externalClientExecution: {
      requiresInternalModel: false,
      requiresInternalCodingWorker: false,
      requiresAuthorizedToolAccess: true,
      executionVerified: false,
      note: "Continue authorized read, edit and fixed QA jobs using the external client model. Each tool retains its own permission, lease and gate checks.",
    },
    safeIndependentWorkCanContinue: true,
    autonomousCodingProven: false,
    taskActuallyClaimed: false,
    freeProviderAutomaticallyConnected: false,
    productionOrBillingModified: false,
    note: "External client tools require their own project grants. Internal inference additionally requires provider consent and an authorized worker. Advice alone neither enqueues nor runs tasks.",
  };
}

/**
 * Opt-in, persisted handoff after an authorized caller pauses a task.
 * Classification is fixed; no user-supplied instructions become shell
 * commands, and an ordinary remediation task never executes by itself.
 */
export const BLOCKER_CODES = Object.freeze(Object.keys(SAFE_ACTIONS));

export function remediationTaskForBlocker(blockerCode, taskId) {
  if (!BLOCKER_CODES.includes(blockerCode))
    throw new TypeError("UNKNOWN_RECOVERY_CODE");
  if (
    typeof taskId !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9-]{27,40}$/.test(taskId)
  )
    throw new TypeError("INVALID_PARENT_TASK_ID");
  const normalizedId = taskId.replaceAll("-", "");
  const action = SAFE_ACTIONS[blockerCode];
  return {
    key: `blocker:${blockerCode.toLowerCase()}:${normalizedId}`,
    priority: 90,
    dependsOn: [],
    objective:
      `CodeBridge recovery feature ${action.requiredCodeBridgeFeature} for ${blockerCode}. ` +
      action.nextAction +
      " Record exact-SHA evidence, preserve other agents' work, do not deploy, purchase, delete data, bypass grants, or claim the blocker is fixed without tests.",
  };
}
