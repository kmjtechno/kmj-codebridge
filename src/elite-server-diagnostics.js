import fs from "node:fs";
import path from "node:path";

const SYSTEMCTL = "/usr/bin/systemctl";
const RUNUSER = "/usr/sbin/runuser";
const TEST_BIN = "/usr/bin/test";
const MAX_FAILED_UNITS = 25;
const SAFE_UNIT_NAME = /^[A-Za-z0-9@._:-]{1,128}$/;
const SAFE_RELEASE_NAME = /^platform-[a-f0-9]{12}$/;
const MAIN_PLATFORM_CURRENT = "/home/kmjprod/current";
const MAIN_PLATFORM_SHARED_STORAGE = "/home/kmjprod/shared/storage";

export const ELITE_CORE_DIAGNOSTIC_UNITS = Object.freeze({
  nginx: "nginx.service",
  phpFpm: "php8.4-fpm.service",
  postgresql: "postgresql.service",
  unbound: "unbound.service",
  postfix: "postfix.service",
  clamav: "clamav-daemon.service",
  mailEngine: "kmj-mail-engine-production-candidate.service",
  kristi: "kmj-kristi-dev.service",
  freeLlmApi: "kmj-freellmapi.service",
  codebridgeGatewayStaging: "kmj-codebridge-gateway-staging.service",
  codebridgeSupervisor: "kmj-codebridge-supervisor.service",
  codebridgeDevSupervisor: "kmj-codebridge-dev-supervisor.service",
  codebridgeMainPlatform: "kmj-codebridge-kmj-main-platform.service",
  codebridgeDev: "kmj-codebridge-dev.service",
});

function parseSystemctlProps(raw) {
  const out = {};
  if (typeof raw !== "string") return out;
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}

function readFixedUnitState(run, unit) {
  try {
    const fields = parseSystemctlProps(
      run(SYSTEMCTL, [
        "show",
        unit,
        "--property=LoadState",
        "--property=ActiveState",
        "--property=SubState",
        "--property=Result",
        "--property=ExecMainStatus",
        "--no-pager",
      ]),
    );
    return {
      installed: fields.LoadState === "loaded",
      activeState: fields.ActiveState || "unknown",
      subState: fields.SubState || "unknown",
      result: fields.Result || "unknown",
      execMainStatus: fields.ExecMainStatus || "unknown",
    };
  } catch {
    return {
      installed: false,
      activeState: "unknown",
      subState: "unknown",
      result: "unknown",
      execMainStatus: "unknown",
    };
  }
}

function readFailedUnits(run) {
  try {
    const raw = run(SYSTEMCTL, [
      "list-units",
      "--failed",
      "--plain",
      "--no-legend",
      "--no-pager",
    ]);
    const names = [];
    let total = 0;
    for (const line of String(raw || "").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const unit = trimmed.split(/\s+/)[0];
      if (!unit || !SAFE_UNIT_NAME.test(unit)) continue;
      total += 1;
      if (names.length < MAX_FAILED_UNITS) names.push(unit);
    }
    return {
      inspected: true,
      failedUnitsCount: total,
      failedUnits: names,
      truncated: total > names.length,
    };
  } catch {
    return {
      inspected: false,
      failedUnitsCount: null,
      failedUnits: [],
      truncated: false,
    };
  }
}

function probeWwwDataReadable(run, targetPath) {
  try {
    run(RUNUSER, ["-u", "www-data", "--", TEST_BIN, "-r", targetPath]);
    return true;
  } catch {
    return false;
  }
}

function inspectProductionContinuity({ run, fsApi = fs }) {
  const blockers = [];
  let currentRelease = null;
  let resolvedCurrent = null;
  try {
    resolvedCurrent = fsApi.realpathSync(MAIN_PLATFORM_CURRENT);
    const base = path.posix.basename(resolvedCurrent);
    if (SAFE_RELEASE_NAME.test(base)) {
      currentRelease = base;
    } else {
      blockers.push("CURRENT_RELEASE_NAME_UNEXPECTED");
    }
  } catch {
    blockers.push("CURRENT_RELEASE_POINTER_UNREADABLE");
  }

  let storageIsSharedSymlink = false;
  let envPresent = false;
  let envModeSafe = false;
  let publicIndexReadableByWwwData = false;
  let envBlockedForWwwData = false;

  if (resolvedCurrent) {
    const appRoot = path.posix.join(resolvedCurrent, "apps", "platform");
    const storagePath = path.posix.join(appRoot, "storage");
    const envPath = path.posix.join(appRoot, ".env");
    const publicIndexPath = path.posix.join(appRoot, "public", "index.php");

    try {
      const st = fsApi.lstatSync(storagePath);
      if (st.isSymbolicLink()) {
        const target = fsApi.realpathSync(storagePath);
        storageIsSharedSymlink = target === MAIN_PLATFORM_SHARED_STORAGE;
      }
    } catch {
      storageIsSharedSymlink = false;
    }
    if (!storageIsSharedSymlink) blockers.push("CONTINUITY_STORAGE_NOT_SHARED");

    try {
      const envStat = fsApi.lstatSync(envPath);
      envPresent = envStat.isFile();
      envModeSafe = envPresent && (envStat.mode & 0o077) === 0;
    } catch {
      envPresent = false;
      envModeSafe = false;
    }
    if (!envPresent) blockers.push("CONTINUITY_ENV_MISSING");
    else if (!envModeSafe) blockers.push("CONTINUITY_ENV_UNSAFE_MODE");

    publicIndexReadableByWwwData = probeWwwDataReadable(run, publicIndexPath);
    if (!publicIndexReadableByWwwData) {
      blockers.push("CONTINUITY_PUBLIC_INDEX_UNREADABLE");
    }

    const envReadableByWwwData = probeWwwDataReadable(run, envPath);
    envBlockedForWwwData = !envReadableByWwwData;
    if (envReadableByWwwData) {
      blockers.push("CONTINUITY_ENV_EXPOSED_TO_WWW_DATA");
    }
  }

  let posixTestUsesGnu = false;
  try {
    const testTarget = fsApi.realpathSync(TEST_BIN);
    posixTestUsesGnu = path.posix.basename(testTarget) === "gnutest";
  } catch {
    posixTestUsesGnu = false;
  }

  return {
    currentRelease,
    storageIsSharedSymlink,
    envPresent,
    envModeSafe,
    publicIndexReadableByWwwData,
    envBlockedForWwwData,
    posixTestUsesGnu,
    ready: blockers.length === 0,
    blockers,
  };
}

/**
 * Collect a bounded, secret-free, read-only full-server diagnostic snapshot
 * for KMJ-elite without accepting caller-supplied units, paths, or shell args.
 */
export function collectEliteServerDiagnostics({ run, fsApi = fs } = {}) {
  if (typeof run !== "function") {
    throw new Error("DIAGNOSTIC_RUNNER_REQUIRED");
  }
  const failed = readFailedUnits(run);
  const coreServices = Object.fromEntries(
    Object.entries(ELITE_CORE_DIAGNOSTIC_UNITS).map(([key, unit]) => [
      key,
      readFixedUnitState(run, unit),
    ]),
  );
  const productionContinuity = inspectProductionContinuity({ run, fsApi });
  return {
    schema: "KMJ_ELITE_SERVER_DIAGNOSTICS_V1",
    mode: "READ_ONLY",
    secretFree: true,
    failedUnits: failed,
    coreServices,
    productionContinuity,
    productionReleaseApprovedByThisCheck: false,
  };
}
