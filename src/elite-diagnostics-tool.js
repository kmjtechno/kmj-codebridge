import { ELITE_CORE_DIAGNOSTIC_UNITS } from "./elite-server-diagnostics.js";
import { buildProductDebugPlan } from "./product-dev-debug.js";

const SAFE_UNIT_NAME = /^[A-Za-z0-9@._:-]{1,128}$/;
const SAFE_RELEASE_NAME = /^platform-[a-f0-9]{12}$/;
const SAFE_STATE = /^[a-z0-9_-]{1,32}$/;
const SAFE_BLOCKER = /^[A-Z0-9_]{3,64}$/;
const MAX_FAILED_UNITS = 25;
const MAX_BLOCKERS = 16;

function safeState(value) {
  return typeof value === "string" && SAFE_STATE.test(value)
    ? value
    : "unknown";
}

function safeUnitEntry(entry) {
  const src =
    entry && typeof entry === "object" && !Array.isArray(entry) ? entry : {};
  const exitRaw = src.execMainStatus;
  const execMainStatus =
    typeof exitRaw === "string" && /^[A-Za-z0-9_-]{1,16}$/.test(exitRaw)
      ? exitRaw
      : "unknown";
  return {
    installed: src.installed === true,
    activeState: safeState(src.activeState),
    subState: safeState(src.subState),
    result: safeState(src.result),
    execMainStatus,
  };
}

/**
 * Strictly validate and re-project a KMJ_ELITE_SERVER_DIAGNOSTICS_V1 receipt
 * at the gateway boundary so unexpected or secret fields are never forwarded.
 */
export function validateEliteServerDiagnosticsReceipt(raw) {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    raw.schema !== "KMJ_ELITE_SERVER_DIAGNOSTICS_V1" ||
    raw.mode !== "READ_ONLY" ||
    raw.secretFree !== true
  ) {
    throw new Error("SUPERVISOR_DIAGNOSTICS_RECEIPT_INVALID");
  }

  const failedSrc =
    raw.failedUnits && typeof raw.failedUnits === "object"
      ? raw.failedUnits
      : {};
  const failedUnits = Array.isArray(failedSrc.failedUnits)
    ? failedSrc.failedUnits
        .filter((u) => typeof u === "string" && SAFE_UNIT_NAME.test(u))
        .slice(0, MAX_FAILED_UNITS)
    : [];
  const failedUnitsCount =
    Number.isSafeInteger(failedSrc.failedUnitsCount) &&
    failedSrc.failedUnitsCount >= 0 &&
    failedSrc.failedUnitsCount <= 10000
      ? failedSrc.failedUnitsCount
      : null;

  const coreSrc =
    raw.coreServices && typeof raw.coreServices === "object"
      ? raw.coreServices
      : {};
  const coreServices = {};
  for (const key of Object.keys(ELITE_CORE_DIAGNOSTIC_UNITS)) {
    coreServices[key] = safeUnitEntry(coreSrc[key]);
  }

  const contSrc =
    raw.productionContinuity && typeof raw.productionContinuity === "object"
      ? raw.productionContinuity
      : {};
  const currentRelease =
    typeof contSrc.currentRelease === "string" &&
    SAFE_RELEASE_NAME.test(contSrc.currentRelease)
      ? contSrc.currentRelease
      : null;
  const blockers = Array.isArray(contSrc.blockers)
    ? contSrc.blockers
        .filter((b) => typeof b === "string" && SAFE_BLOCKER.test(b))
        .slice(0, MAX_BLOCKERS)
    : [];

  return {
    schema: "KMJ_ELITE_SERVER_DIAGNOSTICS_V1",
    mode: "READ_ONLY",
    secretFree: true,
    failedUnits: {
      inspected: failedSrc.inspected === true,
      failedUnitsCount,
      failedUnits,
      truncated: failedSrc.truncated === true,
    },
    coreServices,
    productionContinuity: {
      currentRelease,
      storageIsSharedSymlink: contSrc.storageIsSharedSymlink === true,
      envPresent: contSrc.envPresent === true,
      envModeSafe: contSrc.envModeSafe === true,
      publicIndexReadableByWwwData:
        contSrc.publicIndexReadableByWwwData === true,
      envBlockedForWwwData: contSrc.envBlockedForWwwData === true,
      posixTestUsesGnu: contSrc.posixTestUsesGnu === true,
      ready: contSrc.ready === true && blockers.length === 0,
      blockers,
    },
    productionReleaseApprovedByThisCheck: false,
  };
}

/**
 * Build a gateway-safe cross-product development debugging plan without
 * exposing arbitrary command execution or secret access.
 */
export function buildSafeProductDebugResponse(productId, options = {}) {
  const plan = buildProductDebugPlan(productId, options);
  return {
    schema: plan.schema,
    productId: plan.productId,
    stack: plan.stack,
    mode: "DEV_DIAGNOSTIC_ONLY",
    isolatedWorktreeRequired: plan.isolatedWorktreeRequired,
    selectedGate: plan.selectedGate,
    runtimeChecks: [...plan.runtimeChecks],
    logSources: [...plan.logSources],
    productionMutationAllowed: false,
    secretAccessAllowed: false,
  };
}
