// Read-only development readiness from the agent's scoped observations.
// A catalog entry, a running worker, or a signed release marker alone does not
// prove a successful development task, update, deployment, or authorization.
const STUDIO_TASKS = Object.freeze([
  ["studio_pwsh7", "version", "POWERSHELL_VERSION_PROBE"],
  ["calibration_studio_qt_qa", "full", "EXACT_HEAD_QA"],
  ["calibration_studio_package", "candidate", "ISOLATED_PACKAGING"],
  ["studio_desktop_ui", "release", "DESKTOP_INSPECTION"],
  ["studio_desktop_capture", "release", "LOCAL_WINDOW_CAPTURE"],
  ["studio_hardware", "scan", "OPERATOR_CONSENTED_RIG_QA"],
]);

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function observed(result) {
  return result?.ok === true ? result.value : null;
}

export function inspectDevelopmentReadiness({
  project,
  platform,
  writable,
  executeGranted,
  writeGranted,
  revision,
  supervisorVerified,
  eliteDevReadOnlySupervisor = false,
  windowsSupervisor,
  commands,
  capacity,
  workers,
  browser,
  pinnedPowerShellVariants,
}) {
  const catalog = observed(commands)?.commands;
  const slots = observed(capacity);
  const worker = observed(workers);
  const browserState = observed(browser);
  const blockers = [];
  const add = (code, nextAction) => blockers.push({ code, nextAction });
  const windows = platform === "win32";
  const studio = windows && project === "kmj-calibration-studio";
  const runtime = /^[a-f0-9]{40}$/.test(revision?.commit ?? "")
    ? {
        commit: revision.commit,
        source: ["release-marker", "git-branch", "git-detached"].includes(
          revision.source,
        )
          ? revision.source
          : "unknown",
      }
    : null;

  if (!writable || !writeGranted)
    add("PROJECT_WRITE_NOT_GRANTED", "Review the exact project write grant.");
  if (!executeGranted)
    add(
      "PROJECT_EXECUTE_NOT_GRANTED",
      "Review the exact project execute grant.",
    );
  if (!runtime)
    add("RUNTIME_REVISION_UNKNOWN", "Verify the running runtime identity.");
  if (!supervisorVerified)
    add(
      "SUPERVISOR_NOT_VERIFIED",
      eliteDevReadOnlySupervisor === true
        ? "Verify the existing scoped Supervisor only for operations that require it. For routine development use approved project jobs; verify the V5 service manager and signed updater separately. Do not reinstall the legacy socket."
        : "Verify the existing supervisor enrollment.",
    );
  if (eliteDevReadOnlySupervisor === true)
    add(
      "ELITE_DEV_SIGNED_RELEASE_OWNER_ROUTE_REQUIRED",
      "The dedicated development Supervisor is read-only. Use the existing Elite owner-approved signer and signed deployment controller; never share a privileged socket or retry forbidden operations.",
    );
  if (windows && windowsSupervisor?.activeProcessRuntime?.verified !== true)
    add(
      "WINDOWS_PROCESS_IDENTITY_UNVERIFIED",
      "Correlate the live process with its approved service or task.",
    );
  if (windows && windowsSupervisor?.update?.supported !== true)
    add(
      "WINDOWS_SIGNED_UPDATE_UNAVAILABLE",
      "Verify the signed updater and rollback integration before activation.",
    );
  if (windows && windowsSupervisor?.restart?.supported !== true)
    add(
      "WINDOWS_RESTART_UNAVAILABLE",
      "Verify restart authority and idle admission; never restart an unknown process.",
    );

  const requiredProfiles = studio
    ? STUDIO_TASKS.map(([command, variant, capability]) => {
        const configured = Array.isArray(catalog)
          ? catalog.some(
              (item) =>
                item.id === command &&
                Array.isArray(item.variants) &&
                item.variants.includes(variant),
            )
          : null;
        if (configured !== true)
          add(
            configured === false
              ? "STUDIO_PROFILE_MISSING"
              : "STUDIO_PROFILE_UNVERIFIED",
            "Review the exact owner-approved Studio profile: " + command,
          );
        return {
          command,
          variant,
          capability,
          configured,
          executionProven: false,
        };
      })
    : [];
  const pinned = windows ? safeCount(pinnedPowerShellVariants) : null;
  if (windows && pinned === 0)
    add(
      "PINNED_POWERSHELL_TASKS_NOT_CONFIGURED",
      "Admit reviewed project-local script hashes in the private agent profile.",
    );
  const configuredSlots = safeCount(slots?.configuredMaxConcurrent);
  const effectiveSlots = safeCount(slots?.effectiveMaxConcurrent);
  if (effectiveSlots === null || configuredSlots === null)
    add("CAPACITY_UNVERIFIED", "Read the scoped execution capacity.");
  else if (effectiveSlots === 0)
    add(
      "EXECUTION_CAPACITY_BLOCKED",
      "Resolve the reported resource constraint.",
    );
  else if (configuredSlots === 1)
    add(
      "PARALLEL_ENTITLEMENT_LIMIT",
      "Review the signed concurrent-job entitlement; never override its limit.",
    );
  else if (effectiveSlots === 1)
    add(
      "PARALLEL_RESOURCE_CONSTRAINT",
      "Wait for measured resources or active work to recover.",
    );

  const coding =
    worker?.processAvailable === true &&
    worker?.workers?.coding?.loopStarted === true;
  if (!coding)
    add(
      "CODING_WORKER_NOT_RUNNING",
      "Enable only the approved strict-free cloud route and verify a real leased task.",
    );
  const gate =
    worker?.processAvailable === true &&
    worker?.workers?.gate?.loopStarted === true;
  const repair =
    worker?.processAvailable === true &&
    worker?.workers?.repair?.loopStarted === true;
  const ciWatch =
    worker?.processAvailable === true &&
    worker?.workers?.githubCiWatch?.loopStarted === true;
  if (!gate)
    add("GATE_WORKER_NOT_RUNNING", "Review the approved quality gate worker.");
  if (!repair)
    add(
      "REPAIR_WORKER_NOT_RUNNING",
      "Enroll the exact isolated repair recipe and prove a verified patch.",
    );
  if (!ciWatch)
    add(
      "CI_WATCH_WORKER_NOT_RUNNING",
      "Enroll the exact repository and branch with a scoped read credential.",
    );
  const browserAvailable = browserState?.fidelity?.available === true;
  if (!browserAvailable)
    add("BROWSER_QA_UNVERIFIED", "Check the installed scoped QA browser.");
  // Separate an external client's permitted development attempts from
  // production release and autonomous-worker readiness. This is advice,
  // not a job admission: every tool still checks its own grants and limits.
  const canAttemptIndependentDevelopment =
    writable === true &&
    writeGranted === true &&
    executeGranted === true &&
    runtime !== null &&
    Array.isArray(catalog) &&
    catalog.length > 0 &&
    configuredSlots !== null &&
    effectiveSlots !== null &&
    configuredSlots >= effectiveSlots &&
    effectiveSlots > 0 &&
    slots?.blocked === false;
  return {
    status: blockers.length ? "ACTION_REQUIRED" : "LIVE_PROOFS_REQUIRED",
    independentDevelopment: {
      canAttempt: canAttemptIndependentDevelopment,
      executionProven: false,
      releaseBlockersPreventDevelopment: false,
      toolAdmissionRequired: true,
    },
    runtime,
    latestSignedReleaseVerified: false,
    supervisorVerified: supervisorVerified === true,
    ...(eliteDevReadOnlySupervisor === true
      ? {
          routineControl: {
            strategy: "V5_USER_SERVICE_MANAGER_AND_SIGNED_UPDATER",
            legacySupervisorRequiredForIndependentDevelopment: false,
            serviceManagerRuntimeVerified: false,
            signedUpdaterRuntimeVerified: false,
            toolAdmissionRequired: true,
          },
          releaseControl: {
            profile: "ELITE_DEV_READ_ONLY",
            deploymentViaDevelopmentSupervisor: false,
            ownerRoute: "ELITE_SIGNED_RELEASE_CONTROLLER",
            ownerRouteVerified: false,
          },
        }
      : {}),
    writable: writable === true && writeGranted === true,
    executeGranted: executeGranted === true,
    requiredProfiles,
    pinnedPowerShellVariants: pinned,
    capacity: { configuredSlots, effectiveSlots },
    workers: { gate, repair, ciWatch, coding },
    browser: {
      available: browserAvailable,
      authenticatedAutomationProven: false,
    },
    unrestrictedTerminalGranted: false,
    fullDesktopControlProven: false,
    autonomousCodingProven: false,
    productionReleaseProven: false,
    fullDevelopmentReady: false,
    blockers,
    noPermissionOrServiceMutation: true,
  };
}
