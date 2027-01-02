import fs from "node:fs";
import { createHash } from "node:crypto";
import net from "node:net";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { agentSchema, gatewaySchema } from "./config.js";
import { readTrustedStageGatewayConfig } from "./stage-gateway-config.js";
import { fail, publicError } from "./errors.js";
import { redact } from "./jobs.js";
import {
  attestDevelopmentCi,
  DEVELOPMENT_UNIT,
} from "./development-unit-policy.js";
import {
  OFFSITE_DIAGNOSTIC_CONFIRMATION,
  runOffsiteDiagnostic,
} from "./offsite-diagnostic-policy.js";
import {
  WRITER_IDENTITY_INSPECT_CONFIRMATION,
  runWriterIdentityInspect,
} from "./main-platform-writer-identity-policy.js";
import {
  attestMainPlatformStaging,
  STAGING_DEPLOY_UNIT,
} from "./main-platform-staging-unit-policy.js";
import { mainPlatformLocalBackupEvidence } from "./main-platform-local-backup-evidence.js";
import { mainPlatformBackupInventory } from "./main-platform-backup-inventory.js";
import { aggregateEliteMailHealth } from "./main-platform-mail-health.js";
import { collectEliteServerDiagnostics } from "./elite-server-diagnostics.js";
import { runReceiptReadback } from "./main-platform-receipt-readback-policy.js";
import {
  attestPublicReceiptRefresh,
  PUBLIC_REFRESH_CONFIRMATION,
  PUBLIC_REFRESH_UNIT,
} from "./main-platform-public-receipt-refresh-policy.js";
import {
  attestRecoveryReceiptRefresh,
  RECOVERY_REFRESH_CONFIRMATION,
  RECOVERY_REFRESH_UNIT,
} from "./main-platform-recovery-refresh-policy.js";
import {
  attestStageDiagnostic,
  STAGE_DIAGNOSTIC_CONFIRMATION,
  STAGE_DIAGNOSTIC_UNIT,
} from "./main-platform-stage-diagnostic-policy.js";

const SERVICES = {
  agent: "kmj-codebridge-agent.service",
  gateway: "kmj-codebridge-gateway.service",
};
const CONFIGS = {
  agent: "/etc/kmj-codebridge/agent.json",
  gateway: "/etc/kmj-codebridge/gateway.json",
};
// Only an explicitly pinned Google CloudOS supervisor unit may use this
// profile. Default/Main Platform routing stays unchanged on every other host.
const CLOUDOS_SUPERVISOR_PROFILE = "cloudos";
const ELITE_CLOUDOS_SUPERVISOR_PROFILE = "cloudos-elite";
// The Elite dev Supervisor remains strictly nonroot/read-only. Root V3
// requests must travel through the already enrolled privileged Main Platform
// root Supervisor with an independent project-scoped execute grant.
const KRISTI_PROFILE = "kristi-elite";
const ELITE_DEV_SUPERVISOR_PROFILE = "codebridge-dev-elite";
// This opt-in exact-source operation is confined to the existing ELITE
// Main Platform ROOT Supervisor. The reviewed installed V3 Python controller remains the only
// signer/publisher/cutover authority; no shell, caller paths or new publisher.
const V3_REQUEST_CONTROLLER =
  "/usr/local/lib/kmj-codebridge-release-v3/scripts/production/owner_elite_artifact_release_v3.py";
const V3_REQUEST_CONTROLLER_SHA256 =
  "7444025fb6b98b459d6d9aa3d6ef4963fb764a2b59a60d129b2f036c74597ec3";
const V3_COOLDOWN_CONTROLLER_SHA256 =
  "8b5872f8d518be7f6711bd99b9a435a4de1fb787940b100c2953438acce70246";
const V3_REQUEST_PARENTS = [
  "/usr",
  "/usr/local",
  "/usr/local/lib",
  "/usr/local/lib/kmj-codebridge-release-v3",
  "/usr/local/lib/kmj-codebridge-release-v3/scripts",
  "/usr/local/lib/kmj-codebridge-release-v3/scripts/production",
];
const V3_REQUEST_SHA = /^[a-f0-9]{40}$/;
const V3_REQUEST_CONFIRM = "RELEASE_CURRENT_HEAD_V3_EXACT";

export function attestInstalledV3ExactController({
  lstat,
  readBytes,
  expectedSha256 = V3_REQUEST_CONTROLLER_SHA256,
}) {
  try {
    for (const directory of V3_REQUEST_PARENTS) {
      const info = lstat(directory);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        info.uid !== 0 ||
        (info.mode & 0o022) !== 0
      )
        return false;
    }
    const file = lstat(V3_REQUEST_CONTROLLER);
    if (
      !file.isFile() ||
      file.isSymbolicLink() ||
      file.uid !== 0 ||
      file.nlink !== 1 ||
      (file.mode & 0o022) !== 0 ||
      file.size < 1000 ||
      file.size > 1_048_576
    )
      return false;
    const raw = readBytes(V3_REQUEST_CONTROLLER);
    if (!Buffer.isBuffer(raw) || raw.length !== file.size) return false;
    const actual = createHash("sha256").update(raw).digest("hex");
    return (
      actual === expectedSha256 ||
      (expectedSha256 === V3_REQUEST_CONTROLLER_SHA256 &&
        actual === V3_COOLDOWN_CONTROLLER_SHA256)
    );
  } catch {
    return false;
  }
}

// The child receives only two fixed arguments plus a prevalidated full SHA.
// Its own standing owner policy, exact GitHub CI, signer fence, V3 flock,
// rollback and gateway LIVE checks independently admit every transaction.
function startReviewedV3ExactRequest(revision) {
  const child = spawn(
    "/usr/bin/python3",
    ["-I", "-B", V3_REQUEST_CONTROLLER, "--request-sha", revision],
    {
      cwd: "/",
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
      stdio: ["ignore", "inherit", "inherit"],
      detached: true,
    },
  );
  child.on("error", () => {
    // The ACK is only a request, never execution or LIVE attestation.
  });
  child.unref();
}

// Mail's separate socket must NEVER inherit the Main Platform root RPCs.
// The user-signed host installer must provision and authorize it independently.
const ELITE_MAIL_SUPERVISOR_PROFILE = "mail-elite";
const ELITE_MAIL_READONLY_OPERATIONS = new Set(["device_status"]);
const ELITE_DEV_AGENT_UNIT = "kmj-codebridge-dev.service";
// Dedicated Elite CloudOS agent only; never target the Main Platform agent.
const ELITE_CLOUDOS_AGENT_UNIT = "kmj-codebridge-kmj-cloudos.service";
const ELITE_CLOUDOS_READONLY_OPERATIONS = new Set([
  "status",
  "device_status",
  "disk_space",
]);
const CLOUDOS_AGENT_UNIT = "kmj-codebridge-cloudos.service";
// The Google restricted root service deliberately has no DAC-bypass caps.
// PID 1 reads the private info-owned 0600 config via systemd LoadCredential=;
// the Supervisor may read only this fixed, unit-scoped credential copy.
// Never fall back to the home path or accept a caller/environment chosen path.
const CLOUDOS_AGENT_CONFIG =
  "/run/credentials/kmj-codebridge-supervisor.service/agent.json";
const CLOUDOS_PROJECT_ID = "kmj-cloudos";
const CLOUDOS_OPERATIONS = new Set([
  "status",
  "logs",
  "config_validate",
  "restart",
  "device_status",
  "project_status",
  "disk_space",
]);
// The legacy Main Platform agent is enrolled with its own fixed config path. It is
// selected only by the exact managed project id, never from caller-supplied paths.
const MAIN_PLATFORM_PROJECT_ID = "kmj-main-platform";
const MAIN_PLATFORM_AGENT_CONFIG =
  "/etc/kmj-codebridge-main-platform/agent.json";
// The separately enrolled loopback-only gateway uses a distinct fixed root config.
// Do not discover this path from untrusted unit environment or process argv.
const STAGE_GATEWAY_UNIT = "kmj-codebridge-gateway-stage.service";
const UPDATE_SERVICE = "kmj-codebridge-auto-update.service";
const MAIN_PLATFORM_REFRESH_SERVICE =
  "kmj-codebridge-main-platform-refresh.service";
const MAIN_PLATFORM_PRODUCTION_RELEASE_SERVICE =
  "kmj-main-platform-production-release.service";
const MAIN_PLATFORM_PRODUCTION_CURRENT = "/home/kmjprod/current";
const MAIN_PLATFORM_PRODUCTION_APPROVAL =
  "/etc/kmj-codebridge/main-platform-production-release.json";
const MAIN_PLATFORM_RELEASE_NAME = /^[a-z0-9][a-z0-9_-]{3,100}$/;
const FULL_GIT_SHA = /^[a-f0-9]{40}$/;
const MAIN_PLATFORM_AGENT_SERVICE = "kmj-codebridge-kmj-main-platform.service";
const UPDATE_TIMER = "kmj-codebridge-auto-update.timer";
const UPDATE_CHECK_SERVICE = "kmj-codebridge-stable-update.service";
const SIGNED_UPDATE_TIMER = "kmj-codebridge-stable-update.timer";
const AUTO_RELEASE_TIMER = "kmj-codebridge-auto-release.timer";
const AUTO_RELEASE_SERVICE = "kmj-codebridge-auto-release.service";
const PRIVATE_PR322_CI_SERVICE = "kmj-codebridge-private-pr322-ci.service";
const PRIVATE_PR337_CI_SERVICE = "kmj-codebridge-private-pr337-ci.service";
const PRIVATE_PR337_CI_EVIDENCE =
  "/var/lib/kmj-codebridge-ci/evidence/latest-pr337.json";
const PRIVATE_PR419_CI_SERVICE = "kmj-codebridge-private-pr419-ci.service";
const PRIVATE_PR419_CI_EVIDENCE =
  "/var/lib/kmj-codebridge-ci/evidence/latest-pr419.json";
const PRIVATE_PR322_CI_EVIDENCE =
  "/var/lib/kmj-codebridge-ci/evidence/latest-pr322.json";
const UPDATE_ROLLBACK_SERVICE = "kmj-codebridge-stable-rollback.service";
const UPDATE_INSTALL_ROOT = "/opt/kmj-codebridge-stable";
const UPDATE_HISTORY = "/var/lib/kmj-codebridge-update/release-history.json";
const RELEASE_NAME =
  /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?-[a-f0-9]{12}$/;
const SYSTEMCTL = "/usr/bin/systemctl";
const JOURNALCTL = "/usr/bin/journalctl";
const MAX_REQUEST_BYTES = 16384;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function defaultDeviceStatus() {
  const cpus = os.cpus();
  const [one, five, fifteen] = os.loadavg();
  return {
    platform: process.platform,
    arch: process.arch,
    hostname: os.hostname(),
    cpuCount: cpus.length,
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    loadAverage: { one, five, fifteen },
    uptimeSeconds: Math.floor(os.uptime()),
    processUptimeSeconds: Math.floor(process.uptime()),
    nodeVersion: process.version,
  };
}

export function boundedDeviceStatus(raw) {
  const boundedString = (value, max) =>
    typeof value === "string" ? value.slice(0, max) : "unknown";
  const boundedNumber = (value, max = Number.MAX_SAFE_INTEGER) =>
    Number.isFinite(value) && value >= 0 ? Math.min(value, max) : 0;
  return {
    platform: boundedString(raw?.platform, 32),
    arch: boundedString(raw?.arch, 32),
    hostname: boundedString(raw?.hostname, 253),
    cpuCount: Math.floor(boundedNumber(raw?.cpuCount, 4096)),
    totalMemoryBytes: Math.floor(boundedNumber(raw?.totalMemoryBytes)),
    freeMemoryBytes: Math.floor(boundedNumber(raw?.freeMemoryBytes)),
    loadAverage: {
      one: boundedNumber(raw?.loadAverage?.one, 1000000),
      five: boundedNumber(raw?.loadAverage?.five, 1000000),
      fifteen: boundedNumber(raw?.loadAverage?.fifteen, 1000000),
    },
    uptimeSeconds: Math.floor(boundedNumber(raw?.uptimeSeconds)),
    processUptimeSeconds: Math.floor(boundedNumber(raw?.processUptimeSeconds)),
    nodeVersion: boundedString(raw?.nodeVersion, 64),
  };
}

function exactKeys(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("INVALID_SUPERVISOR_REQUEST");
  const keys = Object.keys(value);
  if (keys.some((key) => !allowed.includes(key)))
    fail("INVALID_SUPERVISOR_REQUEST");
}

function serviceUnit(service, run, profile = "default") {
  if (
    profile === CLOUDOS_SUPERVISOR_PROFILE ||
    profile === ELITE_CLOUDOS_SUPERVISOR_PROFILE ||
    profile === ELITE_DEV_SUPERVISOR_PROFILE ||
    profile === KRISTI_PROFILE
  ) {
    if (service !== "agent") fail("SUPERVISOR_SERVICE_NOT_ALLOWED");
    const fixedAgentUnit =
      profile === KRISTI_PROFILE
        ? "kmj-codebridge-kmj-kristi.service"
        : profile === ELITE_DEV_SUPERVISOR_PROFILE
          ? ELITE_DEV_AGENT_UNIT
          : profile === ELITE_CLOUDOS_SUPERVISOR_PROFILE
            ? ELITE_CLOUDOS_AGENT_UNIT
            : CLOUDOS_AGENT_UNIT;
    const fields = parseProperties(
      run(SYSTEMCTL, [
        "show",
        fixedAgentUnit,
        "--property=LoadState",
        "--property=ActiveState",
        "--no-pager",
      ]),
    );
    if (
      fields.LoadState !== "loaded" ||
      !["active", "inactive", "failed"].includes(fields.ActiveState)
    )
      fail("SUPERVISOR_SERVICE_UNAVAILABLE");
    return fixedAgentUnit;
  }
  const unit = SERVICES[service];
  if (!Object.hasOwn(SERVICES, service)) fail("SUPERVISOR_SERVICE_NOT_ALLOWED");
  const snapshot = (name) =>
    parseProperties(
      run(SYSTEMCTL, [
        "show",
        name,
        "--property=LoadState",
        "--property=ActiveState",
        "--no-pager",
      ]),
    );
  const primary = snapshot(unit);
  if (!["loaded", "not-found"].includes(primary.LoadState))
    fail("SUPERVISOR_SERVICE_UNAVAILABLE");
  const alternate =
    service === "agent"
      ? MAIN_PLATFORM_AGENT_SERVICE
      : "kmj-codebridge-gateway-stage.service";
  const secondary = snapshot(alternate);
  if (!["loaded", "not-found"].includes(secondary.LoadState))
    fail("SUPERVISOR_SERVICE_UNAVAILABLE");
  const installed = [
    [unit, primary],
    [alternate, secondary],
  ].filter(([, state]) => state.LoadState === "loaded");
  // Never infer a target from missing state or a unit changing lifecycle.
  if (
    !installed.length ||
    installed.some(
      ([, state]) =>
        !["active", "inactive", "failed"].includes(state.ActiveState),
    )
  )
    fail("SUPERVISOR_SERVICE_UNAVAILABLE");
  const active = installed.filter(
    ([, state]) => state.ActiveState === "active",
  );
  if (active.length > 1 || (active.length === 0 && installed.length > 1))
    fail("SUPERVISOR_SERVICE_AMBIGUOUS");
  // The old default may remain installed after a stage cutover. Status,
  // logs and restart must all address the same sole running instance.
  return (active[0] ?? installed[0])[0];
}

function parseProperties(text) {
  const fields = {};
  for (const line of String(text).trim().split("\n")) {
    const index = line.indexOf("=");
    if (index > 0) fields[line.slice(0, index)] = line.slice(index + 1);
  }
  return fields;
}

function parseStatus(text) {
  const fields = parseProperties(text);
  return {
    activeState: fields.ActiveState ?? "unknown",
    subState: fields.SubState ?? "unknown",
    mainPid: Number(fields.MainPID ?? 0),
    restarts: Number(fields.NRestarts ?? 0),
  };
}

function fixedUnitStatus(run, unit, properties, { triState = false } = {}) {
  try {
    const fields = parseProperties(
      run(SYSTEMCTL, [
        "show",
        unit,
        "--property=LoadState",
        ...properties.map((name) => `--property=${name}`),
        "--no-pager",
      ]),
    );
    return {
      // Only a loaded systemd unit is installed; masked/error/unknown fail closed.
      installed:
        fields.LoadState === "loaded"
          ? true
          : triState && !["not-found", "masked"].includes(fields.LoadState)
            ? null
            : false,
      ...Object.fromEntries(
        properties.map((name) => [
          name[0].toLowerCase() + name.slice(1),
          fields[name] ?? "unknown",
        ]),
      ),
    };
  } catch {
    return {
      installed: triState ? null : false,
      ...Object.fromEntries(
        properties.map((name) => [
          name[0].toLowerCase() + name.slice(1),
          "unknown",
        ]),
      ),
    };
  }
}

// Only expose explicitly allowlisted non-sensitive updater outcome markers.
function fixedUpdateMarkers(run, unit) {
  const commits = new Set([
    "AUTO_UPDATE_CURRENT",
    "AUTO_UPDATE_FROM",
    "AUTO_UPDATE_TO",
    "AUTO_UPDATE_APPLIED",
  ]);
  const flags = new Set([
    "AUTO_UPDATE_MAIN_PLATFORM_REFRESH_SCHEDULED",
    "AUTO_UPDATE_MAIN_PLATFORM_REFRESH_SCHEDULE_FAILED",
    "AUTO_UPDATE_MAIN_PLATFORM_REFRESH_RECOVERY_SCHEDULED",
    "AUTO_UPDATE_MAIN_PLATFORM_REFRESH_RECOVERY_FAILED",
    "MAIN_PLATFORM_REFRESH_LEGACY_CONFIG_MIGRATED",
    "PRIVATE_CI_NATIVE_UNIT_INSTALLED",
    "AUTO_UPDATE_PRIVATE_CI_PROJECT_HARDENED",
    "AUTO_UPDATE_PRIVATE_CI_GIT_METADATA_HARDENED",
    "AUTO_UPDATE_PRIVATE_PR337_REF_METADATA_REPAIRED",
    "AUTO_UPDATE_PRIVATE_PR337_REFLOG_METADATA_REPAIRED",
    "AUTO_UPDATE_PRIVATE_PR322_CI_SCHEDULED",
    "AUTO_UPDATE_PRIVATE_PR337_CI_SCHEDULED",
    "AUTO_UPDATE_PRIVATE_PR322_REF_REFRESHED",
    "AUTO_UPDATE_PRIVATE_PR337_REF_REFRESHED",
  ]);
  const gitMetadataFields = new Map();
  for (const entry of [
    "GIT_DIRECTORY",
    "GIT_CONFIG",
    "TRUST_PROJECT_PARENT",
    "TRUST_SRV",
    "TRUST_ROOT",
    "TRUST_BASE",
    "TRUST_LOCK",
    "REF_ROOT",
    "REF_REMOTES",
    "REF_ORIGIN",
    "REF_FIX_PARENT",
    "REF_WEBSITE",
    "REF_PACKED",
    "OBJECT_ROOT",
    "OBJECT_PACK",
    "OBJECT_INFO",
    "REF_TEMP_ROOT",
    "REF_TEMP_PR337",
    "REF_TEMP_PR322",
    "REF_LOG_ROOT",
    "REF_LOG_REFS",
    "REF_LOG_REMOTES",
    "REF_LOG_ORIGIN",
    "REF_LOG_FIX",
    "REF_LOG_WEBSITE",
    "REF_LOG_TEMP_ROOT",
    "REF_LOG_TEMP_PR337",
    "REF_LOG_TEMP_PR322",
  ]) {
    for (const [field, values] of [
      [
        "READ",
        [
          "OK",
          "MISSING",
          "PERMISSION_DENIED",
          "OTHER_ERROR",
          "BLOCKED_DIRECTORY",
          "BLOCKED_BASE",
          "CHANGED",
        ],
      ],
      ["OWNER", ["MATCHES_PROJECT", "ROOT", "TRUSTED_SERVICE", "OTHER"]],
      ["GID", ["MATCHES_PRIMARY", "DIFFERS", "UNAVAILABLE"]],
      ["TYPE", ["DIRECTORY", "REGULAR", "SYMLINK", "OTHER"]],
      [
        "MODE",
        ["NONWRITE", "GROUP_WRITE", "WORLD_WRITE", "GROUP_AND_WORLD_WRITE"],
      ],
    ])
      gitMetadataFields.set(
        `AUTO_UPDATE_PRIVATE_CI_${entry}_${field}`,
        new Set(values),
      );
  }
  for (const field of ["NLINK", "SIZE"])
    gitMetadataFields.set(
      `AUTO_UPDATE_PRIVATE_CI_GIT_CONFIG_${field}`,
      new Set(["VALID", "INVALID"]),
    );
  for (const [key, values] of [
    ["TRUST_LOCK_NLINK", ["VALID", "INVALID"]],
    ["TRUST_LOCK_PRIVATE_MODE", ["VALID", "INVALID"]],
    ["TRUST_LOCK_IDENTITY", ["MATCHES_PATH", "CHANGED"]],
    ["TRUST_SOURCE_OWNER", ["ROOT", "TRUSTED_SERVICE"]],
    ["TRUST_GROUP", ["EXCLUSIVE", "OTHER_MEMBERS", "UNAVAILABLE"]],
    ["TRUST_WRITER_LOAD", ["LOADED", "NOT_LOADED", "UNAVAILABLE"]],
    ["TRUST_WRITER_UID", ["MATCHES_OWNER", "DIFFERS", "UNAVAILABLE"]],
  ])
    gitMetadataFields.set(`AUTO_UPDATE_PRIVATE_CI_${key}`, new Set(values));
  for (const label of ["PR322", "PR337"])
    for (const [field, values] of [
      [
        "STAGE",
        [
          "TRACKING_REF_READ",
          "TEMPORARY_REF_READ",
          "TEMPORARY_REF_EXISTS",
          "FETCH",
          "FETCHED_REF_READ",
          "EXPECTED_SHA",
          "ANCESTRY",
          "TRACKING_REF_CAS",
          "CLEANUP_REF_READ",
          "CLEANUP_REF_CAS",
        ],
      ],
      [
        "EXIT",
        [
          "EXIT_0",
          "EXIT_1",
          "EXIT_128",
          "SIGNAL",
          "OTHER_NONZERO",
          "NO_EXIT",
          "TIMEOUT",
          "EXCEPTION",
        ],
      ],
      [
        "TARGET",
        [
          "WEBSITE_REFLOG",
          "TEMPORARY_REFLOG",
          "TEMPORARY_REF",
          "OBJECT_STORAGE",
          "UNCLASSIFIED",
        ],
      ],
      [
        "KIND",
        [
          "OBJECT_READ_FAILED",
          "REVISION_UNAVAILABLE",
          "KEY_PERMISSIONS",
          "PUBLICKEY_DENIED",
          "HOSTKEY_VERIFICATION_FAILED",
          "DNS_FAILED",
          "NETWORK_UNREACHABLE",
          "GIT_PERMISSION_DENIED",
          "REMOTE_REF_MISSING",
          "GIT_LOCK_FAILED",
          "UNCLASSIFIED",
        ],
      ],
    ])
      gitMetadataFields.set(
        `AUTO_UPDATE_PRIVATE_${label}_REF_FAILURE_${field}`,
        new Set(values),
      );
  for (const label of [
    "REF_ROOT",
    "REF_REMOTES",
    "REF_ORIGIN",
    "REF_FIX_PARENT",
    "REF_WEBSITE",
    "REF_PACKED",
    "OBJECT_ROOT",
    "OBJECT_PACK",
    "OBJECT_INFO",
    "REF_TEMP_ROOT",
    "REF_TEMP_PR337",
    "REF_TEMP_PR322",
    "REF_LOG_ROOT",
    "REF_LOG_REFS",
    "REF_LOG_REMOTES",
    "REF_LOG_ORIGIN",
    "REF_LOG_FIX",
    "REF_LOG_WEBSITE",
    "REF_LOG_TEMP_ROOT",
    "REF_LOG_TEMP_PR337",
    "REF_LOG_TEMP_PR322",
  ])
    for (const field of ["ACCESS", "WRITE_ACCESS"])
      gitMetadataFields.set(
        `AUTO_UPDATE_PRIVATE_CI_${label}_${field}`,
        new Set([
          "ALLOWED",
          "DENIED",
          "SYMLINK",
          "OTHER_TYPE",
          "MISSING",
          "PERMISSION_DENIED",
          "OTHER_ERROR",
          "BLOCKED_DIRECTORY",
        ]),
      );
  for (const label of [
    "REF_WEBSITE",
    "REF_PACKED",
    "REF_TEMP_PR337",
    "REF_TEMP_PR322",
    "REF_LOG_WEBSITE",
    "REF_LOG_TEMP_PR337",
    "REF_LOG_TEMP_PR322",
  ])
    for (const field of ["NLINK", "SIZE"])
      gitMetadataFields.set(
        `AUTO_UPDATE_PRIVATE_CI_${label}_${field}`,
        new Set(["VALID", "INVALID"]),
      );
  gitMetadataFields.set(
    "AUTO_UPDATE_PRIVATE_CI_REF_ACCESS_PROBE",
    new Set(["UNAVAILABLE"]),
  );
  const refSteps = new Set([
    "REF_METADATA_IDENTITY",
    "REF_METADATA_OWNER",
    "REF_METADATA_CONTENT",
    "REF_METADATA_GROUP",
    "REF_METADATA_WRITER",
    "PROJECT_METADATA",
    "PROJECT_LSTAT_READ",
    "PROJECT_LSTAT_MISSING",
    "PROJECT_LSTAT_PERMISSION_DENIED",
    "PROJECT_LSTAT_OTHER_ERROR",
    "PROJECT_DIRECTORY_TYPE",
    "PROJECT_DIRECTORY_SYMLINK",
    "PROJECT_DIRECTORY_OTHER_TYPE",
    "PROJECT_MODE",
    "PROJECT_MODE_GROUP_WRITE",
    "PROJECT_MODE_WORLD_WRITE",
    "PROJECT_MODE_GROUP_AND_WORLD_WRITE",
    "PROJECT_GROUP_EXCLUSIVITY",
    "PROJECT_WRITE_AUTHORITY_READ",
    "PROJECT_WRITE_AUTHORITY_DIFFERENT",
    "PROJECT_HARDEN_IDENTITY",
    "PROJECT_HARDEN_MODE",
    "PROJECT_ACCOUNT",
    "GIT_DIRECTORY",
    "GIT_CONFIG",
    "PROJECT_PARENTS",
    "CI_DIRECTORY",
    "CI_LOCK",
    "ORIGIN_READ",
    "ORIGIN_ALLOWLIST",
    "REF_CLEANUP",
  ]);
  const ownerSteps = new Set([
    "BASE_DIRECTORY",
    "EVIDENCE_DIRECTORY",
    "RUNTIME_DIRECTORY",
    "SCRIPTS_DIRECTORY",
    "UNIT_FILE",
    "UNIT_DEFINITION",
    "WORKER_FILE",
    "WRAPPER_FILE",
    "PREPARER_FILE",
    "CONTROL_REVISION",
    "SOURCE_REF_READ",
    "SOURCE_REF_FORMAT",
    "SOURCE_REF_MISMATCH",
    "MARKER_FILE",
    "MARKER_FORMAT",
    "UNIT_STATE",
    "SHARED_LOCK",
    "MARKER_CREATE",
    "UNIT_START",
    "MARKER_COMMIT",
  ]);
  const bare = new Set([
    "AUTO_UPDATE_PRIVATE_CI_REF_REFRESH_DEFERRED_BUSY",
    "AUTO_UPDATE_PRIVATE_CI_REF_REFRESH_DEFERRED_UNTRUSTED",
    "AUTO_UPDATE_PRIVATE_PR322_REF_CURRENT",
    "AUTO_UPDATE_PRIVATE_PR337_REF_CURRENT",
    "AUTO_UPDATE_PRIVATE_PR322_REF_REFRESH_FAILED",
    "AUTO_UPDATE_PRIVATE_PR337_REF_REFRESH_FAILED",
    "AUTO_UPDATE_PRIVATE_PR337_CI_ALREADY_SCHEDULED",
    "AUTO_UPDATE_PRIVATE_PR337_CI_DEFERRED_BUSY",
    "AUTO_UPDATE_PRIVATE_PR337_CI_START_FAILED",
    "AUTO_UPDATE_PRIVATE_PR337_CI_DEFERRED_UNTRUSTED",
    "AUTO_UPDATE_PRIVATE_PR322_CI_ALREADY_SCHEDULED",
    "AUTO_UPDATE_PRIVATE_PR322_CI_DEFERRED_BUSY",
    "AUTO_UPDATE_PRIVATE_PR337_REF_METADATA_REPAIR_INCOMPLETE",
    "AUTO_UPDATE_PRIVATE_PR337_REFLOG_METADATA_REPAIR_INCOMPLETE",
    "AUTO_UPDATE_PRIVATE_PR322_CI_START_FAILED",
    "AUTO_UPDATE_PRIVATE_PR322_CI_DEFERRED_UNTRUSTED",
    "AUTO_UPDATE_MAIN_PLATFORM_REFRESH_DEFERRED",
    "AUTO_UPDATE_MAIN_PLATFORM_REFRESH_NODE_UNAVAILABLE",
    "AUTO_UPDATE_MAIN_PLATFORM_REFRESH_DEFERRED_PROTECTED_OVERRIDE",
    "AUTO_UPDATE_MAIN_PLATFORM_UNIT_PREFLIGHT_UNAVAILABLE",
    "PRIVATE_CI_INSTALL_DEFERRED",
    "MAIN_PLATFORM_REFRESH_REQUIRES_EXISTING_ENROLLMENT",
    "MAIN_PLATFORM_REFRESH_PROJECT_MISSING",
    "MAIN_PLATFORM_REFRESH_RUNTIME_INVALID",
    "MAIN_PLATFORM_REFRESH_SERVICE_USER_MISSING",
    "MAIN_PLATFORM_REFRESH_SERVICE_USER_INVALID",
    "MAIN_PLATFORM_REFRESH_UNSAFE_CONFIG",
    "MAIN_PLATFORM_REFRESH_NODE_MISSING",
  ]);
  let lines;
  try {
    lines = String(
      run(JOURNALCTL, ["-u", unit, "-n", "200", "--no-pager", "--output=cat"]),
    ).split(/\r?\n/);
  } catch {
    return [];
  }
  return lines
    .map((line) => line.trim())
    .filter((line) => {
      if (bare.has(line)) return true;
      const split = line.indexOf("=");
      if (split < 1 || line.indexOf("=", split + 1) !== -1) return false;
      const key = line.slice(0, split);
      const value = line.slice(split + 1);
      return (
        (commits.has(key) && /^[a-f0-9]{40}$/.test(value)) ||
        (flags.has(key) && value === "1") ||
        gitMetadataFields.get(key)?.has(value) ||
        (key === "AUTO_UPDATE_PRIVATE_CI_REF_REFRESH_UNTRUSTED_STEP" &&
          refSteps.has(value)) ||
        ([
          "AUTO_UPDATE_PRIVATE_PR322_CI_UNTRUSTED_STEP",
          "AUTO_UPDATE_PRIVATE_PR337_CI_UNTRUSTED_STEP",
        ].includes(key) &&
          ownerSteps.has(value))
      );
    })
    .slice(-128);
}

// Classify only hardcoded PR337 CI journal events. Do not return stderr,
// repository URLs, remote authentication details or attacker-controlled output.
function fixedWebsiteCiJournal(run) {
  const args = [
    "-u",
    PRIVATE_PR337_CI_SERVICE,
    "-n",
    "70",
    "--no-pager",
    "--output=cat",
  ];
  // Tie diagnostics to the last unit invocation where systemd provides an ID.
  // Accept only its fixed hex format before adding the journal match.
  try {
    const invocation = String(
      run(SYSTEMCTL, [
        "show",
        PRIVATE_PR337_CI_SERVICE,
        "--property=InvocationID",
        "--value",
        "--no-pager",
      ]),
    ).trim();
    if (/^[a-f0-9]{32}$/.test(invocation))
      args.push(`_SYSTEMD_INVOCATION_ID=${invocation}`);
  } catch {
    /* Older systemd status may not expose the invocation. */
  }
  return String(run(JOURNALCTL, args));
}

function fixedWebsiteCiDiagnostic(run) {
  let output;
  try {
    output = fixedWebsiteCiJournal(run);
  } catch {
    return "LOG_UNAVAILABLE";
  }
  const lines = output.split(/\r?\n/).slice(-70);
  for (const line of lines.reverse()) {
    if (line.includes("KMJ_CI_FIXED_REF_LOOKUP_FAILED"))
      return "FIXED_REF_LOOKUP_FAILED";
    if (line.includes("KMJ_CI_FIXED_REVISION_INVALID"))
      return "FIXED_REF_INVALID";
    if (line.includes("KMJ_CI_FIXED_PROJECT_UNAVAILABLE"))
      return "PROJECT_UNAVAILABLE";
    if (line.includes("CI_REF_SHA_MISMATCH")) return "HEAD_MISMATCH";
    if (line.includes("CI_DIRTY_SOURCE")) return "DIRTY_SOURCE";
    if (line.includes("CI_DEPENDENCY_LOCK_CONFLICT"))
      return "DEPENDENCY_LOCK_CONFLICT";
    if (line.includes("PRIVATE_WEBSITE_CI_ORIGIN_MISMATCH"))
      return "ORIGIN_MISMATCH";
    if (line.includes("PRIVATE_WEBSITE_CI_REF_REFRESH_FAILED"))
      return "REF_FETCH_FAILED";
    // Preparation tools may fail before the confined worker creates evidence.
    // Emit only fixed categories, never tool stderr or caller-derived paths.
    if (/^cp: /i.test(line)) {
      if (
        /preserving (?:times|permissions).*operation not permitted/i.test(line)
      )
        return "CP_METADATA_OPERATION_NOT_PERMITTED";
      if (/cannot stat /i.test(line)) {
        const source = /cannot stat ['‘]([^'’]+)['’]/i.exec(line)?.[1];
        if (
          source ===
          "/srv/kmj-codebridge-projects/kmj-main-platform/apps/platform/vendor"
        )
          return "CP_SOURCE_UNAVAILABLE_VENDOR";
        if (
          source ===
          "/srv/kmj-codebridge-projects/kmj-main-platform/apps/platform/node_modules"
        )
          return "CP_SOURCE_UNAVAILABLE_NPM";
        return "CP_SOURCE_UNAVAILABLE_OTHER";
      }
      if (/are the same file/i.test(line)) return "CP_SAME_FILE";
      if (/read-only file system/i.test(line)) return "CP_READ_ONLY_FILESYSTEM";
      if (/permission denied/i.test(line)) return "CP_PERMISSION_DENIED";
      if (/operation not permitted/i.test(line))
        return "CP_OPERATION_NOT_PERMITTED";
      return "CP_FAILED";
    }
    if (/^chown: /i.test(line)) {
      if (/read-only file system/i.test(line))
        return "CHOWN_READ_ONLY_FILESYSTEM";
      if (/permission denied/i.test(line)) return "CHOWN_PERMISSION_DENIED";
      if (/operation not permitted/i.test(line))
        return "CHOWN_OPERATION_NOT_PERMITTED";
      return "CHOWN_FAILED";
    }
    if (/^tar: /i.test(line)) {
      if (/read-only file system/i.test(line))
        return "TAR_READ_ONLY_FILESYSTEM";
      if (/permission denied/i.test(line)) return "TAR_PERMISSION_DENIED";
      if (/operation not permitted/i.test(line))
        return "TAR_OPERATION_NOT_PERMITTED";
      return "TAR_FAILED";
    }
    if (
      /^(?:systemd-run: |Failed to (?:start transient service unit|connect to bus):)/i.test(
        line,
      )
    )
      return "SYSTEMD_RUN_FAILED";
    if (/fatal: .*dubious ownership/i.test(line)) return "GIT_UNSAFE_OWNERSHIP";
    if (/fatal: .*not a git repository/i.test(line))
      return "GIT_REPO_UNAVAILABLE";
    if (/fatal: .*permission denied/i.test(line))
      return "GIT_PERMISSION_DENIED";
    if (/fatal: .*read-only file system/i.test(line))
      return "GIT_READ_ONLY_FILESYSTEM";
    if (/fatal: .*operation not permitted/i.test(line))
      return "GIT_OPERATION_NOT_PERMITTED";
    if (
      /fatal: .*path .*does not exist in/i.test(line) ||
      /fatal: .*path .*exists on disk, but not in/i.test(line)
    ) {
      const match =
        /fatal: path '([^']*)' (?:does not exist in|exists on disk, but not in) '([^']*)'/i.exec(
          line,
        );
      if (!match) return "GIT_PATH_UNAVAILABLE";
      const file =
        match[1] === "apps/platform/composer.lock"
          ? "COMPOSER"
          : match[1] === "apps/platform/package-lock.json"
            ? "NPM"
            : "OTHER";
      const revision =
        match[2] === "HEAD"
          ? "HEAD"
          : /^[a-f0-9]{40}$/.test(match[2])
            ? "COMMIT"
            : "UNKNOWN";
      return `GIT_PATH_UNAVAILABLE_${file}_${revision}`;
    }
    if (/fatal: .*ambiguous argument.*unknown revision/i.test(line))
      return "GIT_REF_UNAVAILABLE";
    if (/fatal: .*bad config/i.test(line)) return "GIT_CONFIG_INVALID";
    if (
      /fatal: .*(?:not a valid object name|bad object|invalid object name)/i.test(
        line,
      )
    )
      return "GIT_OBJECT_UNAVAILABLE";
    if (/fatal: .*unable to access/i.test(line)) return "GIT_ACCESS_FAILED";
    if (/fatal: /.test(line)) return "GIT_FATAL_OTHER";
  }
  return "NO_CLASSIFIED_ERROR";
}

// Read only the fixed CI source. Never fetch, print stderr, inspect credentials,
// or accept a caller-controlled Git revision, repository or filesystem path.
function fixedCiSource(run, owner = false) {
  const repo = "/srv/kmj-codebridge-projects/kmj-main-platform";
  const git = (...args) =>
    run("/usr/bin/git", ["-c", `safe.directory=${repo}`, "-C", repo, ...args], {
      env: {
        PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
        LANG: "C.UTF-8",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_NO_REPLACE_OBJECTS: "1",
      },
    });
  const revision = (ref) => {
    try {
      const value = String(git("rev-parse", "--verify", ref)).trim();
      return /^[a-f0-9]{40}$/.test(value) ? value : null;
    } catch {
      return null;
    }
  };
  const locks = (sha) => {
    if (!sha) return null;
    return Object.fromEntries(
      [
        ["composer", "apps/platform/composer.lock"],
        ["npm", "apps/platform/package-lock.json"],
      ].map(([name, file]) => {
        try {
          git("cat-file", "-e", `${sha}:${file}`);
          return [name, true];
        } catch {
          return [name, false];
        }
      }),
    );
  };
  const headSha = revision("HEAD");
  const refSha = revision(
    owner
      ? "refs/remotes/origin/feat/codebridge-owner-tier"
      : "refs/remotes/origin/fix/public-marketing-standalone-nav-20261008",
  );
  return {
    headSha,
    refSha,
    headLocks: locks(headSha),
    refLocks: locks(refSha),
  };
}

// Preserve preceding non-fatal Git errors as fixed signals: a later fatal
// missing-path message can otherwise hide the actual object read failure.
function fixedWebsiteCiGitSignals(run) {
  let output;
  try {
    output = fixedWebsiteCiJournal(run);
  } catch {
    return null;
  }
  const stages = new Set([
    "REF_VERIFIED",
    "TARGET_LOCK_READ",
    "HEAD_LOCK_READ",
    "LOCKS_VERIFIED",
  ]);
  const lines = output.split(/\r?\n/).slice(-70);
  const stage =
    lines
      .map((line) => line.match(/^KMJ_CI_PREP_STAGE=(\w+)$/)?.[1])
      .filter((value) => stages.has(value))
      .at(-1) ?? null;
  return {
    permissionDenied: lines.some((line) =>
      /(?:error|fatal): .*permission denied/i.test(line),
    ),
    objectReadFailure: lines.some((line) =>
      /(?:error|fatal): .*(?:cannot open|unable to read|failed to read|unable to mmap|object file|packfile)/i.test(
        line,
      ),
    ),
    preparationStage: stage,
  };
}

function fixedMainPlatformMarkers(run) {
  const allowed = new Map([
    [
      "Existing Main Platform agent config verified.",
      "EXISTING_CONFIG_VERIFIED",
    ],
    [
      "KMJ Main Platform CodeBridge project agent is active.",
      "SERVICE_ACTIVE_CONFIRMED",
    ],
    ["MAIN_PLATFORM_AGENT_GATEWAY_VERIFIED", "GATEWAY_VERIFIED"],
    ["config_identity=PASS", "CONFIG_IDENTITY_PASS"],
    ["gateway_health=PASS", "GATEWAY_HEALTH_PASS"],
    ["credential_introspection=PASS", "CREDENTIAL_INTROSPECTION_PASS"],
    [
      "MAIN_PLATFORM_RUNTIME_NOT_ACCESSIBLE_TO_SERVICE_USER",
      "RUNTIME_PERMISSION_DENIED",
    ],
    [
      "MAIN_PLATFORM_RESTART_EFFECTIVE_UNIT_CONFLICT",
      "EFFECTIVE_UNIT_CONFLICT",
    ],
    ["MAIN_PLATFORM_RESTART_ACTIVE_JOB", "RESTART_DEFERRED_ACTIVE_JOB"],
    [
      "MAIN_PLATFORM_RESTART_FAILED_ROLLBACK_ATTEMPTED",
      "RESTART_ROLLBACK_ATTEMPTED",
    ],
  ]);
  let text;
  try {
    text = String(
      run(JOURNALCTL, [
        "-u",
        MAIN_PLATFORM_REFRESH_SERVICE,
        "-n",
        "120",
        "--no-pager",
        "--output=cat",
      ]),
    );
  } catch {
    return [];
  }
  return text
    .split(/\r?\n/)
    .map((line) => allowed.get(line.trim()))
    .filter(Boolean)
    .slice(-24);
}

// Secret-free, read-only effective-unit classification. Never return raw
// ExecStart/Environment/DropInPaths or accept a caller-selected unit/path.
// A release-named drop-in is NOT proof of signed release provenance.
function fixedMainPlatformEffectiveUnit(run) {
  const unit = fixedUnitStatus(run, MAIN_PLATFORM_AGENT_SERVICE, [
    "WorkingDirectory",
    "ExecStart",
    "DropInPaths",
  ]);
  const directory = unit.workingDirectory;
  const dropins = unit.dropInPaths;
  const staged =
    /^\/opt\/kmj-codebridge-main-platform-stage\/[a-f0-9]{40}$/.test(directory);
  const canary =
    /^\/opt\/kmj-codebridge-main-platform-agent-[a-zA-Z0-9_-]+$/.test(
      directory,
    );
  const release = /^\/opt\/kmj-codebridge-releases\/[a-f0-9]{12,40}$/.test(
    directory,
  );
  const expectedExec = `argv[]=/opt/kmj-codebridge-node/bin/node ${directory}/src/cli.js agent /etc/kmj-codebridge-main-platform/agent.json ;`;
  return {
    installed: unit.installed,
    runtimeKind: staged
      ? "staged-development"
      : canary
        ? "development-canary"
        : release
          ? "release-override-unverified"
          : "unknown",
    stagedRuntimeEffective: staged && unit.execStart.includes(expectedExec),
    releaseOverridePresent: /\/99-kmj-release\.conf(?:\s|$)/.test(dropins),
    developmentCanaryOverridePresent:
      /\/zz-kmj-codebridge-development-canary\.conf(?:\s|$)/.test(dropins),
    readinessOverridePresent: /\/30-readiness-runtime\.conf(?:\s|$)/.test(
      dropins,
    ),
    // Paths and release labels alone cannot authenticate a signed manifest.
    signedProductionProven: false,
  };
}

function defaultRun(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 65536,
    windowsHide: true,
    env: {
      PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
    },
    ...options,
  });
}

function defaultStart(unit) {
  const child = spawn(SYSTEMCTL, ["start", unit], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
    },
  });
  child.unref();
}

function defaultRestart(unit) {
  const child = spawn(SYSTEMCTL, ["restart", unit], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
    },
  });
  child.unref();
}

// Read only root-owned, bounded native CI evidence. The PR code never writes
// this summary; the trusted systemd preparer creates it after the sandbox exits.
function classifyPrivateCiWorkerLog(text) {
  text = text.replace(/\u001b\[[0-9;]*m/g, "");
  const missingName = /Cannot find (?:package|module) '([^'\r\n]+)'/.exec(
    text,
  )?.[1];
  let missingPackage;
  if (
    missingName === "vite-plus" ||
    /^@voidzero-dev\/vite-plus-(?:linux-(?:x64|arm64)-(?:gnu|musl)|win32-x64-msvc|darwin-(?:x64|arm64))$/.test(
      missingName ?? "",
    )
  )
    missingPackage = "VITE_PLUS";
  else if (
    /^@voidzero-dev\/vite-plus-core(?:-(?:linux|darwin|win32)-(?:x64|arm64)(?:-(?:gnu|musl|msvc))?)?$/.test(
      missingName ?? "",
    )
  )
    missingPackage = "VITE_PLUS_CORE";
  else if (
    /^(?:oxlint|@oxlint\/(?:linux|darwin|win32)-(?:x64|arm64)(?:-(?:gnu|musl|msvc))?)$/.test(
      missingName ?? "",
    )
  )
    missingPackage = "OXLINT";
  else if (
    /^(?:oxfmt|@oxfmt\/(?:linux|darwin|win32)-(?:x64|arm64)(?:-(?:gnu|musl|msvc))?)$/.test(
      missingName ?? "",
    )
  )
    missingPackage = "OXFMT";
  else if (
    /^(?:rolldown|@rolldown\/binding-(?:linux|darwin|win32)-(?:x64|arm64)(?:-(?:gnu|musl|msvc))?)$/.test(
      missingName ?? "",
    )
  )
    missingPackage = "ROLLDOWN";
  const result = (kind) => ({
    kind,
    ...(missingPackage ? { missingPackage } : {}),
  });
  const codes = new Set([
    "ERR_MODULE_NOT_FOUND",
    "MODULE_NOT_FOUND",
    "ERR_REQUIRE_ESM",
    "ERR_UNKNOWN_BUILTIN_MODULE",
    "ERR_DLOPEN_FAILED",
  ]);
  for (const match of text.matchAll(
    /Error \[([A-Z_]+)\]:|^[ \t]*code: ['"]([A-Z_]+)['"],?[ \t]*$/gm,
  )) {
    const code = match[1] ?? match[2];
    if (codes.has(code)) return result(`NODE_${code}`);
  }
  if (/^Error: Cannot find module '/m.test(text))
    return result("NODE_MODULE_NOT_FOUND");
  if (/^Error: Cannot find package '/m.test(text))
    return result("NODE_ERR_MODULE_NOT_FOUND");
  const posix =
    /(?:^Error: (ENOENT|EACCES|EPERM):|^[ \t]*code: ['"](ENOENT|EACCES|EPERM)['"],?[ \t]*$)/m.exec(
      text,
    );
  if (posix) return result(`WORKER_${posix[1] ?? posix[2]}`);
  if (/^[ \t]*SyntaxError(?: \[[A-Z_]+\])?: /m.test(text))
    return result("NODE_SYNTAX_ERROR");
  if (/^[ \t]*TypeError(?: \[[A-Z_]+\])?: /m.test(text))
    return result("NODE_TYPE_ERROR");
  if (
    /^(?:\/bin\/)?bash: \/opt\/kmj-codebridge-agent\/scripts\/ci-main-platform-pr-worker\.sh: Permission denied$/m.test(
      text,
    )
  )
    return result("WORKER_SCRIPT_PERMISSION_DENIED");
  if (/^fatal: not a git repository\b/m.test(text))
    return result("GIT_REPO_UNAVAILABLE");
  if (/npm (?:error|ERR!) code EBADENGINE/.test(text))
    return result("NODE_ENGINE_ERROR");
  if (
    /(?:Cannot find native binding|Failed to load native binding)/i.test(text)
  )
    return result("NATIVE_BINDING_LOAD_ERROR");
  // Only categorical diagnostics from an SHA-verified, root-owned CI log.
  // Never return private filenames, source snippets, or compiler messages.
  const typescriptBlock = text
    .split("KMJ_CI_GATE_BEGIN=typescript")[1]
    ?.split("KMJ_CI_GATE_BEGIN=")[0];
  if (typescriptBlock) {
    const targets = new Map([
      [
        "resources/js/components/operator-payment-settings.tsx",
        "PAYMENT_SETTINGS",
      ],
      [
        "resources/js/components/payment-gateway-onboarding.tsx",
        "PAYMENT_ONBOARDING",
      ],
      ["resources/js/pages/operator-payments.tsx", "PAYMENT_PAGE"],
      ["scripts/check-payment-onboarding.test.mjs", "PAYMENT_TEST"],
      ["resources/js/app.tsx", "APP_ENTRY"],
    ]);
    const matches = [
      ...typescriptBlock.matchAll(
        /^([A-Za-z0-9_/.-]+)\(([0-9]{1,6}),([0-9]{1,6})\): error TS([0-9]{4}):/gm,
      ),
    ].slice(0, 20);
    if (matches.length) {
      const targetCodes = new Set();
      const errorCodes = new Set();
      for (const match of matches) {
        if (targets.has(match[1])) {
          targetCodes.add(targets.get(match[1]));
          errorCodes.add("TS" + match[4]);
        }
      }
      return {
        ...result("TYPESCRIPT_ERRORS_REPORTED"),
        ...(targetCodes.size ? { targets: [...targetCodes] } : {}),
        errorCodes: [...errorCodes].slice(0, 10),
      };
    }
  }
  if (
    /(?:Formatting issues found in|Found formatting issues in) [1-9][0-9]* files?\b/i.test(
      text,
    )
  ) {
    const targets = new Map([
      ["scripts/check-public-layout.mjs", "PUBLIC_LAYOUT_CHECKER"],
      ["scripts/check-public-navigation.test.mjs", "PUBLIC_NAVIGATION_TEST"],
      ["package.json", "PLATFORM_PACKAGE"],
      ["vite.config.ts", "VITE_CONFIG"],
      ["resources/js/app.tsx", "APP_ENTRY"],
      ["resources/js/components/public-site-header.tsx", "PUBLIC_HEADER"],
      ["resources/js/components/public-site-footer.tsx", "PUBLIC_FOOTER"],
      [
        "resources/js/components/public-language-switch.tsx",
        "PUBLIC_LANGUAGE_SWITCH",
      ],
      ["resources/js/components/public-seo.tsx", "PUBLIC_SEO"],
      ["resources/js/lib/public-page-layout.ts", "PUBLIC_PAGE_LAYOUT"],
      ["resources/js/pages/welcome.tsx", "WELCOME"],
      ["resources/js/pages/company.tsx", "COMPANY"],
      ["resources/js/pages/capabilities.tsx", "CAPABILITIES"],
      ["resources/js/pages/trust.tsx", "TRUST"],
      ["resources/js/pages/products/index.tsx", "PRODUCTS_INDEX"],
      ["resources/js/pages/products/show.tsx", "PRODUCTS_SHOW"],
      ["resources/js/pages/public-page.tsx", "PUBLIC_PAGE"],
      ["resources/js/pages/legal/index.tsx", "LEGAL_INDEX"],
      ["resources/js/pages/legal/acceptable-use.tsx", "LEGAL_ACCEPTABLE_USE"],
      ["resources/js/pages/legal/cookie-policy.tsx", "LEGAL_COOKIE_POLICY"],
      ["resources/js/pages/legal/privacy.tsx", "LEGAL_PRIVACY"],
      ["resources/js/pages/legal/refund-policy.tsx", "LEGAL_REFUND_POLICY"],
      ["resources/js/pages/legal/terms.tsx", "LEGAL_TERMS"],
      [
        "resources/js/pages/products/codebridge/privacy.tsx",
        "CODEBRIDGE_PRIVACY",
      ],
      ["resources/js/pages/products/codebridge/terms.tsx", "CODEBRIDGE_TERMS"],
      [
        "resources/js/pages/products/codebridge/support.tsx",
        "CODEBRIDGE_SUPPORT",
      ],
    ]);
    const blockPattern =
      /(?:^|\n)(?:error: )?Formatting issues found[ \t]*\n([\s\S]*?)\nFound formatting issues in [1-9][0-9]* files?\b/i;
    const block = blockPattern.exec(text)?.[1];
    const files = block?.split("\n").map((line) => line.replace(/^\.\//, ""));
    const known = files
      ? [...new Set(files.map((file) => targets.get(file)).filter(Boolean))]
      : [];
    return {
      ...result("FORMAT_ISSUES_REPORTED"),
      ...(known.length ? { targets: known } : {}),
    };
  }
  if (/^error: Formatting could not start[ \t]*$/m.test(text))
    return result("FORMAT_START_FAILED");
  if (/^error: Linting could not start[ \t]*$/m.test(text))
    return result("LINT_START_FAILED");
  for (const match of text.matchAll(
    /Found ([0-9]+) errors? and ([0-9]+) warnings? in\b/g,
  )) {
    if (Number(match[1]) > 0 || Number(match[2]) > 0)
      return result("LINT_ISSUES_REPORTED");
  }
  for (const match of text.matchAll(
    /Found ([0-9]+) warnings? and ([0-9]+) errors?\./g,
  )) {
    if (Number(match[1]) > 0 || Number(match[2]) > 0)
      return result("LINT_ISSUES_REPORTED");
  }
  return result("COMMAND_FAILED_UNCLASSIFIED");
}

function readBoundedPrivateCiLog(filename) {
  const limit = 16 * 1024 * 1024;
  const fd = fs.openSync(
    filename,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
  );
  try {
    const meta = fs.fstatSync(fd);
    if (
      !meta.isFile() ||
      meta.uid !== 0 ||
      meta.nlink !== 1 ||
      (meta.mode & 0o077) !== 0 ||
      meta.size <= 0 ||
      meta.size > limit
    )
      return null;
    const bytes = Buffer.alloc(Math.min(meta.size + 1, limit + 1));
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(
        fd,
        bytes,
        length,
        bytes.length - length,
        length,
      );
      if (count === 0) break;
      length += count;
    }
    const after = fs.fstatSync(fd);
    if (
      length !== meta.size ||
      after.size !== meta.size ||
      after.mtimeMs !== meta.mtimeMs ||
      after.ctimeMs !== meta.ctimeMs
    )
      return null;
    return bytes.subarray(0, length);
  } finally {
    fs.closeSync(fd);
  }
}

// Read only a bounded root-owned log whose bytes match trusted CI evidence.
// Filenames and returned categories are fixed; raw worker output never escapes.
function privateCiWorkerLogDiagnostic(lstat, readdir, readLog, record) {
  if (record.exit_code === 0) return undefined;
  const directory = "/var/lib/kmj-codebridge-ci/evidence";
  const limit = 16 * 1024 * 1024;
  try {
    const directoryMeta = lstat(directory);
    if (
      !directoryMeta.isDirectory() ||
      directoryMeta.isSymbolicLink() ||
      directoryMeta.uid !== 0 ||
      (directoryMeta.mode & 0o022) !== 0
    )
      return undefined;
    const entries = readdir(directory);
    if (!Array.isArray(entries) || entries.length > 1000) return undefined;
    const candidates = entries
      .filter((name) => {
        if (typeof name !== "string") return false;
        const match = /^([a-f0-9]{40})-([0-9]{8}T[0-9]{6}Z)\.log$/.exec(name);
        if (!match || match[1] !== record.sha) return false;
        const stamp = match[2];
        const date = new Date(
          `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`,
        );
        return (
          Number.isFinite(date.getTime()) &&
          date.toISOString().replace(/[-:]/g, "").replace(".000", "") === stamp
        );
      })
      .sort()
      .reverse()
      .slice(0, 20);
    for (const name of candidates) {
      const filename = `${directory}/${name}`;
      const meta = lstat(filename);
      if (
        !meta.isFile() ||
        meta.isSymbolicLink() ||
        meta.uid !== 0 ||
        meta.nlink !== 1 ||
        (meta.mode & 0o077) !== 0 ||
        meta.size <= 0 ||
        meta.size > limit
      )
        continue;
      const bytes = readLog(filename);
      if (
        !Buffer.isBuffer(bytes) ||
        bytes.length === 0 ||
        bytes.length > limit ||
        createHash("sha256").update(bytes).digest("hex") !== record.log_sha256
      )
        continue;
      return classifyPrivateCiWorkerLog(bytes.toString("utf8"));
    }
  } catch {
    // Unreadable, oversized, untrusted or unmatched logs produce no diagnosis.
  }
  return undefined;
}

function nativeCiPrerequisiteStatus(lstat, readFile) {
  try {
    const filename = "/var/lib/kmj-codebridge-ci/prerequisites/status.json";
    const meta = lstat(filename);
    if (
      !meta.isFile() ||
      meta.isSymbolicLink() ||
      meta.uid !== 0 ||
      meta.nlink !== 1 ||
      (meta.mode & 0o077) !== 0 ||
      meta.size <= 0 ||
      meta.size > 512
    )
      return null;
    const record = JSON.parse(readFile(filename));
    if (
      record.schema !== 1 ||
      !["INSTALLING", "READY", "FAILED"].includes(record.state) ||
      typeof record.missingTool !== "string" ||
      !["", "CC", "MAKE", "BISON", "FLEX", "PG_VIRTUALENV"].includes(
        record.missingTool,
      ) ||
      (record.state !== "FAILED" && record.missingTool !== "")
    )
      return null;
    return { state: record.state, missingTool: record.missingTool || null };
  } catch {
    return null;
  }
}

function privateCiEvidence(lstat, readFile, pr, filename, logAccess) {
  try {
    const meta = lstat(filename);
    if (
      !meta.isFile() ||
      meta.isSymbolicLink() ||
      meta.uid !== 0 ||
      meta.nlink !== 1 ||
      (meta.mode & 0o077) !== 0 ||
      meta.size <= 0 ||
      meta.size > 4096
    )
      return null;
    const record = JSON.parse(readFile(filename));
    if (
      record.schema !== 1 ||
      record.repo !== "kmjtechno/kmj-main-platform" ||
      record.pr !== pr ||
      !/^[a-f0-9]{40}$/.test(record.sha) ||
      !["PASS", "FAIL"].includes(record.linux_result) ||
      !Number.isInteger(record.exit_code) ||
      record.exit_code < 0 ||
      record.exit_code > 255 ||
      record.github_actions !== "NOT_RUN" ||
      record.windows !== "NOT_RUN" ||
      record.signed_production !== false ||
      !/^[a-f0-9]{64}$/.test(record.log_sha256)
    )
      return null;
    const gates = new Set([
      "php_key_generate",
      "php_migrations",
      "php_syntax",
      "platform_runtime",
      "license_runtime",
      "public_layout",
      "fmt_lint",
      "frontend_build",
      "typescript",
      "php_format",
      "php_tests",
      "activation_proof",
      "renewal",
      "node_lease_interop",
      "postgres_concurrency",
      "php_config_clear",
      "php_static_analysis",
      "foundation_python_runtime",
      "foundation_compile",
      "foundation_workers",
      "foundation_browser_qa",
      "foundation_policy",
      "foundation_backup",
      "foundation_architecture",
      "foundation_delivery",
      "foundation_public_surface",
      "foundation_free_router",
      "foundation_contracts",
      "rust_format",
      "rust_tests",
      "kslp_contract",
      "foundation_module_architecture",
      "foundation_runtime",
      "lease_encoder_syntax",
    ]);
    if (
      record.gate_markers !== undefined &&
      (!Array.isArray(record.gate_markers) ||
        record.gate_markers.length > gates.size ||
        new Set(record.gate_markers).size !== record.gate_markers.length ||
        record.gate_markers.some((label) => !gates.has(label)))
    )
      return null;
    const failures = new Set([
      "VP_NOT_FOUND",
      "WORKER_SANDBOX_START_FAILED",
      "PG_UNAVAILABLE",
      "COMMAND_FAILED_UNCLASSIFIED",
    ]);
    if (
      (record.failed_gate !== undefined &&
        record.failed_gate !== null &&
        !gates.has(record.failed_gate)) ||
      (record.failure_kind !== undefined &&
        record.failure_kind !== null &&
        !failures.has(record.failure_kind))
    )
      return null;
    for (const field of ["base_sha", "consumer_sha"]) {
      if (
        record[field] !== undefined &&
        (typeof record[field] !== "string" ||
          !/^[a-f0-9]{40}$/.test(record[field]))
      )
        return null;
    }
    if (
      record.consumer_license_sha256 !== undefined &&
      (typeof record.consumer_license_sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(record.consumer_license_sha256))
    )
      return null;
    const runtimeNames = new Set([
      "PHP",
      "NODE_PLATFORM",
      "NODE_CONSUMER",
      "PYTHON",
      "CARGO",
      "POSTGRES",
    ]);
    if (
      record.runtime_versions !== undefined &&
      (record.runtime_versions === null ||
        typeof record.runtime_versions !== "object" ||
        Array.isArray(record.runtime_versions) ||
        Object.entries(record.runtime_versions).some(
          ([name, value]) =>
            !runtimeNames.has(name) ||
            typeof value !== "string" ||
            value.length > 64 ||
            !(
              value === "UNAVAILABLE" ||
              /^[0-9]{1,3}\.[0-9]{1,3}(?:\.[0-9]{1,3})?$/.test(value)
            ),
        ))
    )
      return null;
    const workerLogDiagnostic = logAccess
      ? privateCiWorkerLogDiagnostic(
          lstat,
          logAccess.readdir,
          logAccess.readLog,
          record,
        )
      : undefined;
    return {
      ...(workerLogDiagnostic !== undefined
        ? {
            workerLogDiagnostic: workerLogDiagnostic.kind,
            ...(workerLogDiagnostic.targets
              ? { workerLogTargets: workerLogDiagnostic.targets }
              : {}),
            ...(workerLogDiagnostic.missingPackage
              ? { workerLogMissingPackage: workerLogDiagnostic.missingPackage }
              : {}),
            ...(workerLogDiagnostic.errorCodes
              ? { workerLogErrorCodes: workerLogDiagnostic.errorCodes }
              : {}),
          }
        : {}),
      testedSha: record.sha,
      ...(record.runtime_versions !== undefined
        ? { runtimeVersions: record.runtime_versions }
        : {}),
      ...(record.gate_markers !== undefined
        ? { gateMarkers: record.gate_markers }
        : {}),
      ...(record.base_sha !== undefined ? { baseSha: record.base_sha } : {}),
      ...(record.consumer_sha !== undefined
        ? { consumerSha: record.consumer_sha }
        : {}),
      ...(record.consumer_license_sha256 !== undefined
        ? { consumerLicenseSha256: record.consumer_license_sha256 }
        : {}),
      ...(record.failed_gate !== undefined
        ? { failedGate: record.failed_gate }
        : {}),
      ...(record.failure_kind !== undefined
        ? { failureKind: record.failure_kind }
        : {}),
      linuxResult: record.linux_result,
      exitCode: record.exit_code,
      logSha256: record.log_sha256,
      githubActions: "NOT_RUN",
      windows: "NOT_RUN",
      signedProduction: false,
    };
  } catch {
    return null;
  }
}

export function classifySupervisorConfigError(error) {
  // Emit only fixed codes. Never return file paths, parser messages,
  // validation paths, expected values or any secret from config data.
  if (error?.code === "CONFIG_TRUST_INVALID") return "CONFIG_TRUST_INVALID";
  if (error?.code === "ENOENT") return "CONFIG_FILE_MISSING";
  if (error?.code === "EACCES" || error?.code === "EPERM")
    return "CONFIG_FILE_UNREADABLE";
  if (error instanceof SyntaxError) return "CONFIG_JSON_INVALID";
  if (error?.name === "ZodError") return "CONFIG_SCHEMA_INVALID";
  return "CONFIG_VALIDATION_FAILED";
}

export function createSupervisorHandler({
  run = defaultRun,
  start = defaultStart,
  restart = defaultRestart,
  startV3ExactRequest = startReviewedV3ExactRequest,
  readV3Bytes = (file) => fs.readFileSync(file),
  checkV3RootHost = () =>
    process.platform === "linux" &&
    typeof process.geteuid === "function" &&
    process.geteuid() === 0 &&
    os.hostname().split(".")[0].toLowerCase() === "kmj-elite",
  attestV3Source = null,
  readFile = (file) => fs.readFileSync(file, "utf8"),
  readStageGatewayConfig = readTrustedStageGatewayConfig,
  readLog = readBoundedPrivateCiLog,
  readdir = (directory) => fs.readdirSync(directory),
  readlink = (file) => fs.readlinkSync(file),
  lstat = (file) => fs.lstatSync(file),
  statfs = (target) => fs.statfsSync(target),
  exists = (target) => fs.existsSync(target),
  stat = (target) => fs.statSync(target),
  deviceStatus = defaultDeviceStatus,
  backupEvidence = mainPlatformLocalBackupEvidence,
  backupInventory = mainPlatformBackupInventory,
  profile = process.env.KMJ_CODEBRIDGE_SUPERVISOR_PROFILE ?? "default",
} = {}) {
  if (
    ![
      "default",
      CLOUDOS_SUPERVISOR_PROFILE,
      ELITE_CLOUDOS_SUPERVISOR_PROFILE,
      ELITE_DEV_SUPERVISOR_PROFILE,
      KRISTI_PROFILE,
      ELITE_MAIL_SUPERVISOR_PROFILE,
    ].includes(profile)
  )
    fail("SUPERVISOR_PROFILE_INVALID");
  const readUpdateState = () => {
    const readReleaseLink = (name) => {
      try {
        const link = `${UPDATE_INSTALL_ROOT}/${name}`;
        if (!lstat(link).isSymbolicLink()) return null;
        const target = readlink(link);
        const match = /^releases\/([^/]+)$/.exec(target);
        return match && RELEASE_NAME.test(match[1]) ? match[1] : null;
      } catch {
        return null;
      }
    };
    let releases = [];
    try {
      const raw = JSON.parse(readFile(UPDATE_HISTORY));
      if (Array.isArray(raw))
        releases = raw.slice(-20).map((entry) => ({
          action: ["activate", "rollback"].includes(entry?.action)
            ? entry.action
            : "unknown",
          release:
            typeof entry?.release === "string" &&
            RELEASE_NAME.test(entry.release)
              ? entry.release
              : "unknown",
          previous:
            entry?.previous === null
              ? null
              : typeof entry?.previous === "string" &&
                  RELEASE_NAME.test(entry.previous)
                ? entry.previous
                : null,
          at: typeof entry?.at === "string" ? entry.at.slice(0, 64) : null,
        }));
    } catch {
      releases = [];
    }
    return {
      current: readReleaseLink("current"),
      previous: readReleaseLink("previous"),
      releases,
    };
  };

  const productionCurrentRelease = () => {
    try {
      if (!lstat(MAIN_PLATFORM_PRODUCTION_CURRENT).isSymbolicLink())
        return null;
      const target = readlink(MAIN_PLATFORM_PRODUCTION_CURRENT);
      const match =
        /^(?:\/home\/kmjprod\/)?releases\/([a-z0-9][a-z0-9_-]{3,100})$/.exec(
          target,
        );
      return match && MAIN_PLATFORM_RELEASE_NAME.test(match[1])
        ? match[1]
        : null;
    } catch {
      return null;
    }
  };

  const protectedProductionApproval = () => {
    try {
      const info = lstat(MAIN_PLATFORM_PRODUCTION_APPROVAL);
      // Root-owned, regular, single-linked, and not group/world writable.
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.uid !== 0 ||
        info.nlink !== 1 ||
        (info.mode & 0o022) !== 0
      )
        return null;
      const raw = readFile(MAIN_PLATFORM_PRODUCTION_APPROVAL);
      if (typeof raw !== "string" || Buffer.byteLength(raw) > 4096) return null;
      const data = JSON.parse(raw);
      if (
        !data ||
        typeof data !== "object" ||
        Array.isArray(data) ||
        Object.keys(data).some(
          (key) =>
            ![
              "approvedSha",
              "expectedCurrentRelease",
              "backupVerified",
              "rollbackVerified",
            ].includes(key),
        ) ||
        !FULL_GIT_SHA.test(data.approvedSha) ||
        !MAIN_PLATFORM_RELEASE_NAME.test(data.expectedCurrentRelease) ||
        data.backupVerified !== true ||
        data.rollbackVerified !== true
      )
        return null;
      return {
        approvedSha: data.approvedSha,
        expectedCurrentRelease: data.expectedCurrentRelease,
      };
    } catch {
      return null;
    }
  };

  const productionReleaseState = () => {
    const approval = protectedProductionApproval();
    const currentRelease = productionCurrentRelease();
    const deployService = fixedUnitStatus(
      run,
      MAIN_PLATFORM_PRODUCTION_RELEASE_SERVICE,
      ["ActiveState", "SubState", "Result", "ExecMainStatus"],
    );
    const nginx = fixedUnitStatus(run, "nginx.service", ["ActiveState"]);
    const phpFpm = fixedUnitStatus(run, "php8.4-fpm.service", ["ActiveState"]);
    // Read-only, fixed-code blockers. Never mutate/renew an approval to
    // conceal a mismatch, and never treat status as backup/restore evidence.
    const activationBlockers = [
      ...(!approval ? ["PROTECTED_APPROVAL_MISSING_OR_INVALID"] : []),
      ...(currentRelease === null ? ["CURRENT_RELEASE_INVALID"] : []),
      ...(approval &&
      currentRelease !== null &&
      currentRelease !== approval.expectedCurrentRelease
        ? ["PROTECTED_EXPECTED_CURRENT_RELEASE_MISMATCH"]
        : []),
      ...(!deployService.installed ? ["RELEASE_UNIT_NOT_INSTALLED"] : []),
      ...(deployService.installed && deployService.activeState !== "inactive"
        ? ["RELEASE_UNIT_NOT_IDLE"]
        : []),
      ...(nginx.activeState !== "active" ? ["NGINX_NOT_ACTIVE"] : []),
      ...(phpFpm.activeState !== "active" ? ["PHP_FPM_NOT_ACTIVE"] : []),
    ];
    return {
      currentRelease,
      approvedSha: approval?.approvedSha ?? null,
      expectedCurrentRelease: approval?.expectedCurrentRelease ?? null,
      approvalReady: approval !== null,
      activationBlockers,
      releaseUnit: deployService,
      nginxActive: nginx.activeState === "active",
      phpFpmActive: phpFpm.activeState === "active",
      readyToActivate:
        approval !== null &&
        currentRelease !== null &&
        currentRelease === approval.expectedCurrentRelease &&
        deployService.installed &&
        deployService.activeState === "inactive" &&
        nginx.activeState === "active" &&
        phpFpm.activeState === "active",
    };
  };

  return async function handle(request) {
    exactKeys(request, [
      "op",
      "service",
      "lines",
      "projectId",
      "approvedSha",
      "expectedCurrentRelease",
      "expectedCurrentSha",
      "revision",
      "confirmation",
    ]);
    if (typeof request.op !== "string") fail("INVALID_SUPERVISOR_REQUEST");
    if (
      profile === KRISTI_PROFILE &&
      !["status", "device_status"].includes(request.op)
    )
      fail("SUPERVISOR_OPERATION_NOT_ALLOWED");
    // The Google VPS root supervisor cannot start Main Platform CI, update,
    // production, gateway, or arbitrary privileged operations.
    if (
      profile === CLOUDOS_SUPERVISOR_PROFILE &&
      !CLOUDOS_OPERATIONS.has(request.op)
    )
      fail("SUPERVISOR_OPERATION_NOT_ALLOWED");
    // ELITE has a separate existing privileged Main Platform socket.
    // For the CloudOS socket, allow just fixed read-only agent status and
    // resource inventory. No restart, config read, arbitrary project scope,
    // gateway update, developer broker, or production action.
    if (
      (profile === ELITE_CLOUDOS_SUPERVISOR_PROFILE ||
        profile === ELITE_DEV_SUPERVISOR_PROFILE) &&
      !ELITE_CLOUDOS_READONLY_OPERATIONS.has(request.op) &&
      !(
        profile === ELITE_DEV_SUPERVISOR_PROFILE &&
        request.op === "update_status"
      )
    )
      fail("SUPERVISOR_OPERATION_NOT_ALLOWED");

    // Mail's independently enrolled socket offers a bounded proof of the
    // root Supervisor's presence only. No Main Platform, CloudOS, dev,
    // update, email, config, logs, or other privileged operations are exposed.
    if (
      profile === ELITE_MAIL_SUPERVISOR_PROFILE &&
      !ELITE_MAIL_READONLY_OPERATIONS.has(request.op)
    )
      fail("SUPERVISOR_OPERATION_NOT_ALLOWED");

    if (request.op === "artifact_v3_exact_request") {
      exactKeys(request, ["op", "revision", "confirmation"]);
      if (
        profile !== "default" ||
        request.confirmation !== V3_REQUEST_CONFIRM ||
        typeof request.revision !== "string" ||
        !V3_REQUEST_SHA.test(request.revision)
      )
        fail("SUPERVISOR_V3_REQUEST_NOT_APPROVED");
      // The signed dev Supervisor is kmjdev and NoNewPrivileges=yes.
      // Never issue an ACK from that unprivileged process for a root request.
      if (!checkV3RootHost()) fail("SUPERVISOR_V3_ROOT_AUTHORITY_NOT_VERIFIED");
      const trusted = () =>
        typeof attestV3Source === "function"
          ? attestV3Source()
          : attestInstalledV3ExactController({
              lstat,
              readBytes: readV3Bytes,
            });
      if (!trusted()) fail("SUPERVISOR_V3_EXACT_CONTROLLER_NOT_INSTALLED");
      const revision = request.revision;
      return {
        response: {
          accepted: true,
          revision,
          execution: "REQUEST_ACK_ONLY",
          liveStatus: "UNVERIFIED",
        },
        afterSend: () => {
          // No TOCTOU downgrade to any unpinned interpreter/source.
          if (checkV3RootHost() && trusted()) startV3ExactRequest(revision);
        },
      };
    }

    // The dedicated Elite development socket may observe only the common
    // signed updater's fixed unit states. It cannot start it or read any
    // Main Platform config, private CI evidence, paths or journal.
    if (
      profile === ELITE_DEV_SUPERVISOR_PROFILE &&
      request.op === "update_status"
    ) {
      exactKeys(request, ["op"]);
      const timer = fixedUnitStatus(
        run,
        SIGNED_UPDATE_TIMER,
        ["ActiveState", "SubState", "UnitFileState"],
        { triState: true },
      );
      const service = fixedUnitStatus(
        run,
        UPDATE_CHECK_SERVICE,
        ["ActiveState", "SubState", "Result", "ExecMainStatus"],
        { triState: true },
      );
      return {
        response: {
          scope: "ELITE_DEV_SHARED_SIGNED_UPDATER_READ_ONLY",
          signed: {
            available: timer.installed === true && service.installed === true,
            timer,
            service,
            checksRunning:
              timer.installed === true && timer.activeState === "active",
            checksEnabled:
              timer.installed === true &&
              ["enabled", "enabled-runtime"].includes(timer.unitFileState),
          },
          developmentAgentTargetVerified: false,
          updateExecutionAllowed: false,
        },
      };
    }

    if (request.op === "status") {
      exactKeys(request, ["op", "service"]);
      const unit = serviceUnit(request.service, run, profile);
      const output = run(SYSTEMCTL, [
        "show",
        unit,
        "--property=ActiveState",
        "--property=SubState",
        "--property=MainPID",
        "--property=NRestarts",
        "--no-pager",
      ]);
      return { response: { service: request.service, ...parseStatus(output) } };
    }

    if (request.op === "logs") {
      exactKeys(request, ["op", "service", "lines"]);
      const lines = request.lines ?? 80;
      if (!Number.isInteger(lines) || lines < 1 || lines > 200)
        fail("INVALID_SUPERVISOR_REQUEST");
      const unit = serviceUnit(request.service, run, profile);
      const output = run(JOURNALCTL, [
        "-u",
        unit,
        "-n",
        String(lines),
        "--no-pager",
        "--output=short-iso",
      ]);
      return {
        response: {
          service: request.service,
          lines,
          output: redact(String(output)).slice(0, 65536),
        },
      };
    }

    if (request.op === "config_validate") {
      exactKeys(request, ["op", "service"]);
      if (!CONFIGS[request.service]) fail("SUPERVISOR_SERVICE_NOT_ALLOWED");
      let chosenUnit = null;
      try {
        // Select the sole active gateway/agent first; missing or ambiguous
        // service state cannot authorize reading a different configuration.
        chosenUnit = serviceUnit(request.service, run, profile);
        const configPath =
          profile === CLOUDOS_SUPERVISOR_PROFILE
            ? CLOUDOS_AGENT_CONFIG
            : request.service === "agent" &&
                chosenUnit === MAIN_PLATFORM_AGENT_SERVICE
              ? MAIN_PLATFORM_AGENT_CONFIG
              : CONFIGS[request.service];
        const raw = JSON.parse(
          chosenUnit === STAGE_GATEWAY_UNIT
            ? readStageGatewayConfig()
            : readFile(configPath),
        );
        if (request.service === "agent") agentSchema.parse(raw);
        else gatewaySchema.parse(raw);
        // Schema validation of a fixed file is not cryptographic proof that
        // the running stage process loaded those exact bytes.
        return {
          response:
            chosenUnit === STAGE_GATEWAY_UNIT
              ? {
                  service: request.service,
                  valid: true,
                  runtimeBindingVerified: false,
                  scope: "FIXED_STAGE_FILE_SCHEMA_ONLY",
                  runtimeConfigAttested: false,
                  signedRuntimeAttested: false,
                }
              : { service: request.service, valid: true },
        };
      } catch (error) {
        let reason = classifySupervisorConfigError(error);
        if (
          chosenUnit === STAGE_GATEWAY_UNIT &&
          reason === "CONFIG_FILE_MISSING"
        )
          reason = "STAGE_GATEWAY_CONFIG_NOT_VERIFIED";
        return {
          response: { service: request.service, valid: false, reason },
        };
      }
    }

    if (request.op === "restart") {
      exactKeys(request, ["op", "service"]);
      const unit = serviceUnit(request.service, run, profile);
      return {
        response: { service: request.service, accepted: true },
        afterSend: () => restart(unit),
      };
    }

    if (request.op === "device_status") {
      exactKeys(request, ["op"]);
      return { response: boundedDeviceStatus(deviceStatus()) };
    }

    if (request.op === "project_status") {
      exactKeys(request, ["op", "projectId"]);
      if (
        typeof request.projectId !== "string" ||
        !PROJECT_ID.test(request.projectId)
      )
        fail("INVALID_SUPERVISOR_REQUEST");
      if (
        profile === CLOUDOS_SUPERVISOR_PROFILE &&
        request.projectId !== CLOUDOS_PROJECT_ID
      )
        fail("SUPERVISOR_PROJECT_NOT_AUTHORIZED");
      let agentConfig;
      try {
        agentConfig = agentSchema.parse(
          JSON.parse(
            readFile(
              profile === CLOUDOS_SUPERVISOR_PROFILE
                ? CLOUDOS_AGENT_CONFIG
                : request.projectId === MAIN_PLATFORM_PROJECT_ID
                  ? MAIN_PLATFORM_AGENT_CONFIG
                  : CONFIGS.agent,
            ),
          ),
        );
      } catch {
        fail("SUPERVISOR_CONFIG_INVALID");
      }
      const managedProject = agentConfig.projects.find(
        (project) => project.id === request.projectId,
      );
      if (!managedProject) fail("SUPERVISOR_PROJECT_NOT_AUTHORIZED");
      const root = managedProject.root;
      const present = exists(root);
      let directory = false;
      let gitCheckout = false;
      if (present) {
        try {
          directory = stat(root).isDirectory();
          gitCheckout = directory && exists(`${root}/.git`);
        } catch {
          directory = false;
          gitCheckout = false;
        }
      }
      return {
        response: {
          projectId: request.projectId,
          present,
          directory,
          gitCheckout,
        },
      };
    }

    if (request.op === "disk_space") {
      exactKeys(request, ["op"]);
      const target =
        profile === ELITE_DEV_SUPERVISOR_PROFILE
          ? "/var/lib/kmj-codebridge-dev"
          : fs.existsSync("/var/lib/kmj-codebridge")
            ? "/var/lib/kmj-codebridge"
            : "/";
      const stats = statfs(target);
      const blockSize = Number(stats.bsize);
      return {
        response: {
          target,
          totalBytes: Number(stats.blocks) * blockSize,
          freeBytes: Number(stats.bavail) * blockSize,
        },
      };
    }

    if (request.op === "update_status") {
      exactKeys(request, ["op"]);
      const releaseTimer = fixedUnitStatus(
        run,
        AUTO_RELEASE_TIMER,
        ["ActiveState", "SubState", "UnitFileState"],
        { triState: true },
      );
      const releaseService = fixedUnitStatus(
        run,
        AUTO_RELEASE_SERVICE,
        [
          "ActiveState",
          "SubState",
          "Result",
          "ExecMainStatus",
          "ExecMainExitTimestamp",
        ],
        { triState: true },
      );
      const signedTimer = fixedUnitStatus(
        run,
        SIGNED_UPDATE_TIMER,
        ["ActiveState", "SubState", "UnitFileState"],
        { triState: true },
      );
      const signedService = fixedUnitStatus(
        run,
        UPDATE_CHECK_SERVICE,
        ["ActiveState", "SubState", "Result", "ExecMainStatus"],
        { triState: true },
      );
      const timer = fixedUnitStatus(run, UPDATE_TIMER, [
        "ActiveState",
        "SubState",
        "UnitFileState",
      ]);
      const service = fixedUnitStatus(run, UPDATE_SERVICE, [
        "ActiveState",
        "SubState",
        "Result",
        "ExecMainStatus",
      ]);
      const safeFixedPath = (fixedPath, directory = false) => {
        try {
          const info = lstat(fixedPath);
          return (
            !info.isSymbolicLink() &&
            (directory ? info.isDirectory() : info.isFile() && info.nlink === 1)
          );
        } catch {
          return false;
        }
      };
      const mainPlatformPrerequisites = {
        currentConfig: safeFixedPath(
          "/etc/kmj-codebridge-main-platform/agent.json",
        ),
        legacyConfig: safeFixedPath(
          "/etc/kmj-codebridge/agents/kmj-main-platform.json",
        ),
        projectGit: safeFixedPath(
          "/srv/kmj-codebridge-projects/kmj-main-platform/.git",
          true,
        ),
      };
      const mainPlatformAgent = fixedUnitStatus(
        run,
        MAIN_PLATFORM_AGENT_SERVICE,
        [
          "ActiveState",
          "SubState",
          "MainPID",
          "NRestarts",
          "ExecMainStartTimestamp",
        ],
      );
      const mainPlatformRefresh = fixedUnitStatus(
        run,
        MAIN_PLATFORM_REFRESH_SERVICE,
        [
          "ActiveState",
          "SubState",
          "ConditionResult",
          "Result",
          "ExecMainStatus",
          "ExecMainStartTimestamp",
          "ExecMainExitTimestamp",
        ],
      );
      return {
        response: {
          available: timer.installed && service.installed,
          timer,
          service,
          signed: {
            available:
              signedTimer.installed === true &&
              signedService.installed === true,
            timer: signedTimer,
            service: signedService,
            checksRunning:
              signedTimer.installed === true &&
              signedTimer.activeState === "active",
            checksEnabled:
              signedTimer.installed === true &&
              ["enabled", "enabled-runtime"].includes(
                signedTimer.unitFileState,
              ),
          },
          automaticRelease: {
            timer: releaseTimer,
            service: releaseService,
            checksEnabled:
              releaseTimer.installed === true &&
              releaseTimer.activeState === "active" &&
              releaseTimer.unitFileState === "enabled",
            liveCutoverVerified: false,
            updateExecutionStarted: false,
          },
          mainPlatformRefresh,
          mainPlatformAgent,
          nativeCiPrerequisites: nativeCiPrerequisiteStatus(lstat, readFile),
          privatePr322Ci: fixedUnitStatus(run, PRIVATE_PR322_CI_SERVICE, [
            "ActiveState",
            "SubState",
            "Result",
            "ExecMainStatus",
            "ExecMainStartTimestamp",
            "ExecMainExitTimestamp",
          ]),
          privatePr337Ci: fixedUnitStatus(run, PRIVATE_PR337_CI_SERVICE, [
            "ActiveState",
            "SubState",
            "Result",
            "ExecMainStatus",
            "ExecMainStartTimestamp",
            "ExecMainExitTimestamp",
            "InvocationID",
          ]),
          privatePr419Ci: fixedUnitStatus(run, PRIVATE_PR419_CI_SERVICE, [
            "ActiveState",
            "SubState",
            "Result",
            "ExecMainStatus",
            "ExecMainStartTimestamp",
            "ExecMainExitTimestamp",
            "InvocationID",
          ]),
          privatePr322Evidence: privateCiEvidence(
            lstat,
            readFile,
            322,
            PRIVATE_PR322_CI_EVIDENCE,
            { readLog, readdir },
          ),
          privatePr337Evidence: privateCiEvidence(
            lstat,
            readFile,
            337,
            PRIVATE_PR337_CI_EVIDENCE,
            { readLog, readdir },
          ),
          privatePr419Evidence: privateCiEvidence(
            lstat,
            readFile,
            419,
            PRIVATE_PR419_CI_EVIDENCE,
            { readLog, readdir },
          ),
          privatePr337Diagnostic: fixedWebsiteCiDiagnostic(run),
          privatePr337GitSignals: fixedWebsiteCiGitSignals(run),
          privatePr322Source: fixedCiSource(run, true),
          privatePr337Source: fixedCiSource(run),
          mainPlatformEffectiveUnit: fixedMainPlatformEffectiveUnit(run),
          mainPlatformPrerequisites,
          mainPlatformEvidence: fixedMainPlatformMarkers(run),
          updateMarkers: fixedUpdateMarkers(run, UPDATE_SERVICE),
          mainPlatformRefreshMarkers: fixedUpdateMarkers(
            run,
            MAIN_PLATFORM_REFRESH_SERVICE,
          ),
        },
      };
    }

    if (request.op === "main_platform_staging_status") {
      exactKeys(request, ["op"]);
      return {
        response: attestMainPlatformStaging({
          lstat,
          readFile,
          readlink,
          stat,
          run,
        }),
      };
    }
    if (request.op === "main_platform_staging_deploy") {
      exactKeys(request, [
        "op",
        "approvedSha",
        "expectedCurrentSha",
        "confirmation",
      ]);
      if (
        request.confirmation !== "DEPLOY_APPROVED_STAGING_RELEASE" ||
        typeof request.approvedSha !== "string" ||
        typeof request.expectedCurrentSha !== "string" ||
        !FULL_GIT_SHA.test(request.approvedSha) ||
        !FULL_GIT_SHA.test(request.expectedCurrentSha) ||
        request.approvedSha === request.expectedCurrentSha
      )
        fail("INVALID_SUPERVISOR_REQUEST");
      const state = attestMainPlatformStaging({
        lstat,
        readFile,
        readlink,
        stat,
        run,
      });
      if (!state.ready) fail("SUPERVISOR_STAGING_NOT_READY");
      if (
        state.approvedSha !== request.approvedSha ||
        state.expectedCurrentSha !== request.expectedCurrentSha ||
        state.currentSha !== request.expectedCurrentSha
      )
        fail("SUPERVISOR_STAGING_SHA_MISMATCH");
      return {
        response: {
          accepted: true,
          approvedSha: request.approvedSha,
          deploymentVerified: false,
          productionActivation: false,
        },
        // Re-attest at the moment of start. The installed owner-approved unit
        // must independently repeat checks and emit its own deployment receipt.
        afterSend: () => {
          const fresh = attestMainPlatformStaging({
            lstat,
            readFile,
            readlink,
            stat,
            run,
          });
          if (
            fresh.ready &&
            fresh.approvedSha === state.approvedSha &&
            fresh.expectedCurrentSha === state.expectedCurrentSha &&
            fresh.currentSha === state.currentSha &&
            fresh.approvalDigest === state.approvalDigest &&
            fresh.expectedProductionRelease ===
              state.expectedProductionRelease &&
            fresh.currentProductionRelease === state.currentProductionRelease
          )
            start(STAGING_DEPLOY_UNIT);
        },
      };
    }
    // Owner policy: KMJ-elite only. Read-only, fixed executable/argv and
    // bounded output. Do not pass source queue lines, addresses or SMTP text
    // back to the gateway. CloudOS/Google profiles are already denied above.
    if (request.op === "main_platform_mail_health") {
      exactKeys(request, ["op"]);
      try {
        const execute = (command, args, maxBuffer = 65536) =>
          run(command, args, { timeout: 5000, maxBuffer });
        const result = aggregateEliteMailHealth({
          queueJsonl: execute("/usr/sbin/postqueue", ["-j"], 262144),
          lifetime: execute("/usr/sbin/postconf", [
            "-h",
            "maximal_queue_lifetime",
          ]),
          relayhost: execute("/usr/sbin/postconf", ["-h", "relayhost"]),
          fallback: execute("/usr/sbin/postconf", [
            "-h",
            "smtp_fallback_relay",
          ]),
          postfixState: execute("/usr/bin/systemctl", [
            "show",
            "postfix.service",
            "--property=ActiveState",
            "--no-pager",
          ]),
          opendkimState: execute("/usr/bin/systemctl", [
            "show",
            "opendkim.service",
            "--property=ActiveState",
            "--no-pager",
          ]),
        });
        return { response: result };
      } catch {
        // Never reflect exec stderr, raw queue records, addresses, paths
        // or SMTP errors through a privileged tool exception.
        return {
          response: {
            schema: "KMJ_ELITE_MAIL_HEALTH_V1",
            mode: "READ_ONLY",
            scope: "kmj-main-platform",
            inspection: "UNAVAILABLE",
            recipientDeliveryProven: false,
            queueDrained: null,
            queueMutation: "NONE",
            dnsMutation: "NONE",
          },
        };
      }
    }

    if (request.op === "elite_server_diagnostics") {
      exactKeys(request, ["op"]);
      const execute = (command, args, maxBuffer = 65536) =>
        run(command, args, { timeout: 5000, maxBuffer });
      return { response: collectEliteServerDiagnostics({ run: execute }) };
    }

    if (request.op === "main_platform_public_receipt_refresh_status") {
      exactKeys(request, ["op"]);
      return { response: attestPublicReceiptRefresh({ run, lstat, readFile }) };
    }
    if (request.op === "main_platform_public_receipt_refresh") {
      exactKeys(request, ["op", "confirmation"]);
      if (request.confirmation !== PUBLIC_REFRESH_CONFIRMATION)
        fail("INVALID_SUPERVISOR_REQUEST");
      if (!attestPublicReceiptRefresh({ run, lstat, readFile }).ready)
        fail("SUPERVISOR_PUBLIC_RECEIPT_REFRESH_NOT_READY");
      return {
        response: {
          accepted: true,
          receiptRefreshVerified: false,
          productionActivation: false,
        },
        afterSend: () => {
          if (attestPublicReceiptRefresh({ run, lstat, readFile }).ready)
            start(PUBLIC_REFRESH_UNIT);
        },
      };
    }
    if (request.op === "main_platform_recovery_receipt_refresh_status") {
      exactKeys(request, ["op"]);
      return {
        response: attestRecoveryReceiptRefresh({ run, lstat, readFile }),
      };
    }
    if (request.op === "main_platform_recovery_receipt_refresh") {
      exactKeys(request, ["op", "confirmation"]);
      if (request.confirmation !== RECOVERY_REFRESH_CONFIRMATION)
        fail("INVALID_SUPERVISOR_REQUEST");
      if (!attestRecoveryReceiptRefresh({ run, lstat, readFile }).ready)
        fail("SUPERVISOR_RECOVERY_RECEIPT_REFRESH_NOT_READY");
      return {
        response: {
          accepted: true,
          receiptRefreshVerified: false,
          approvalMutation: false,
          productionActivation: false,
        },
        afterSend: () => {
          if (attestRecoveryReceiptRefresh({ run, lstat, readFile }).ready)
            start(RECOVERY_REFRESH_UNIT);
        },
      };
    }
    if (request.op === "main_platform_stage_diagnostic_status") {
      exactKeys(request, ["op"]);
      if (profile !== "default" || !checkV3RootHost())
        fail("SUPERVISOR_OPERATION_NOT_ALLOWED");
      return { response: attestStageDiagnostic({ run, lstat, readFile }) };
    }
    if (request.op === "main_platform_stage_diagnostic_start") {
      exactKeys(request, ["op", "confirmation"]);
      if (
        profile !== "default" ||
        !checkV3RootHost() ||
        request.confirmation !== STAGE_DIAGNOSTIC_CONFIRMATION
      )
        fail("INVALID_SUPERVISOR_REQUEST");
      if (!attestStageDiagnostic({ run, lstat, readFile }).ready)
        fail("SUPERVISOR_STAGE_DIAGNOSTIC_NOT_READY");
      return {
        response: {
          accepted: true,
          diagnosticVerified: false,
          all11MigrationsVerified: false,
          approvalMutation: false,
          productionActivation: false,
        },
        afterSend: () => {
          if (
            checkV3RootHost() &&
            attestStageDiagnostic({ run, lstat, readFile }).ready
          )
            start(STAGE_DIAGNOSTIC_UNIT);
        },
      };
    }
    if (request.op === "main_platform_receipt_readback") {
      exactKeys(request, ["op"]);
      return {
        response: runReceiptReadback({ run, lstat, readFile, readdir }),
      };
    }
    if (request.op === "main_platform_production_status") {
      exactKeys(request, ["op"]);
      return { response: productionReleaseState() };
    }
    // Fixed, read-only production maintenance inventory. No caller-provided
    // units, commands, paths or arguments; never triggers a systemd action.
    // A successful individual probe does not grant production release credit.
    if (request.op === "main_platform_maintenance_status") {
      exactKeys(request, ["op"]);
      const targets = {
        offsiteBackup: "kmj-elite-offsite-backup.service",
        healthCheck: "kmj-elite-health-check.service",
        offsiteBackupTimer: "kmj-elite-offsite-backup.timer",
        healthCheckTimer: "kmj-elite-health-check.timer",
        // V3 has its own fixed recurring schedule. An inactive legacy timer
        // alone does not establish whether encrypted backup runs are scheduled.
        v3DualLocalBackupService: "kmj-v3-dual-local-health.service",
        v3DualLocalBackupTimer: "kmj-v3-dual-local-health.timer",
      };
      const services = Object.fromEntries(
        Object.entries(targets).map(([name, unit]) => [
          name,
          fixedUnitStatus(run, unit, [
            "ActiveState",
            "SubState",
            "Result",
            "ExecMainStatus",
            "ExecMainExitTimestamp",
          ]),
        ]),
      );
      return {
        response: {
          mode: "READ_ONLY",
          scope: "kmj-main-platform",
          services,
          recentBackupVerified: false,
          restoreVerified: false,
          productionReleaseApprovedByThisCheck: false,
        },
      };
    }

    // Seq26: fixed local daily PGDMP + encrypted vault receipt presence/freshness.
    // Unlike a generic root command, this op takes NO paths, argv or environment.
    // The result is never proof of restoration, remote SHA readback or unit exit 0.
    if (request.op === "main_platform_local_backup_evidence") {
      exactKeys(request, ["op"]);
      return { response: backupEvidence() };
    }

    // Seq26+: fixed-path inventory and retention PREVIEW only.
    // Nothing here executes a backup, retention, service or root command from
    // a caller-controlled argument. An inventory receipt is NOT restore proof.
    if (request.op === "main_platform_backup_inventory") {
      exactKeys(request, ["op"]);
      const untrustedInventory = backupInventory();
      // Defensive allowlist: the privileged response must never forward
      // unforeseen provider fields, paths or invented proof flags.
      const bounded = (value, limit = 512) =>
        Number.isSafeInteger(value) && value >= 0 && value <= limit ? value : 0;
      const safeStamp = (value) =>
        typeof value === "string" && /^20[0-9]{6}T[0-9]{6}Z$/.test(value)
          ? value
          : null;
      const safeAge = (value) =>
        Number.isFinite(value) && value >= 0 && value < 1000000 ? value : null;
      const daily = untrustedInventory?.daily;
      const vault = untrustedInventory?.vault;
      const preview = untrustedInventory?.retentionPreview;
      const dailyOk = daily?.status === "INSPECTED";
      const vaultOk = vault?.status === "INSPECTED";
      const inventory = {
        schema: "KMJ_FIXED_BACKUP_INVENTORY_V1",
        mode: "READ_ONLY",
        daily: {
          status: dailyOk ? "INSPECTED" : "BLOCKED",
          timestampedDirectoryCount: bounded(daily?.timestampedDirectoryCount),
          validDumpCount: bounded(daily?.validDumpCount),
          missingDumpCount: bounded(daily?.missingDumpCount),
          unrelatedRootEntryCount: bounded(daily?.unrelatedRootEntryCount),
          newestStamp: safeStamp(daily?.newestStamp),
          newestAgeHours: safeAge(daily?.newestAgeHours),
          newestFresh: dailyOk && daily?.newestFresh === true,
        },
        vault: {
          status: vaultOk ? "INSPECTED" : "BLOCKED",
          cipherCount: bounded(vault?.cipherCount),
          sidecarCount: bounded(vault?.sidecarCount),
          pairedCount: bounded(vault?.pairedCount),
          cipherWithoutSidecarCount: bounded(vault?.cipherWithoutSidecarCount),
          sidecarWithoutCipherCount: bounded(vault?.sidecarWithoutCipherCount),
          unrelatedRootEntryCount: bounded(vault?.unrelatedRootEntryCount),
          newestStamp: safeStamp(vault?.newestStamp),
          newestAgeHours: safeAge(vault?.newestAgeHours),
          newestFresh: vaultOk && vault?.newestFresh === true,
          sidecarFormatValidated:
            vaultOk && vault?.sidecarFormatValidated === true,
          cipherDigestComparedToSidecar: false,
          recipientVerified: false,
          remoteRestoreVerified: false,
        },
        correlation: {
          sameNewestStamp:
            dailyOk &&
            vaultOk &&
            safeStamp(daily?.newestStamp) !== null &&
            safeStamp(daily?.newestStamp) === safeStamp(vault?.newestStamp),
          localArtifactsFresh:
            dailyOk &&
            vaultOk &&
            daily?.newestFresh === true &&
            vault?.newestFresh === true,
        },
        retentionPreview: {
          fixedKeepCount: 34,
          candidateDailyCount: bounded(preview?.candidateDailyCount),
          candidateCipherPairCount: bounded(preview?.candidateCipherPairCount),
          exampleOldestDailyStamps: Array.isArray(
            preview?.exampleOldestDailyStamps,
          )
            ? preview.exampleOldestDailyStamps
                .slice(0, 3)
                .map(safeStamp)
                .filter(Boolean)
            : [],
          exampleOldestCipherPairStamps: Array.isArray(
            preview?.exampleOldestCipherPairStamps,
          )
            ? preview.exampleOldestCipherPairStamps
                .slice(0, 3)
                .map(safeStamp)
                .filter(Boolean)
            : [],
          inspectionComplete:
            dailyOk &&
            vaultOk &&
            daily?.missingDumpCount === 0 &&
            vault?.cipherWithoutSidecarCount === 0 &&
            vault?.sidecarWithoutCipherCount === 0 &&
            preview?.inspectionComplete === true,
          policyApproved: false,
          deletionAuthorized: false,
        },
        remoteSftpShaVerified: false,
        healthUnitPassVerified: false,
        independentRestoreVerified: false,
        signedReleaseApproved: false,
        callerSelectedPaths: false,
        shellExecuted: false,
        mutations: "NONE",
      };
      const health = fixedUnitStatus(run, "kmj-elite-health-check.service", [
        "Result",
        "ExecMainStatus",
      ]);
      const offsite = fixedUnitStatus(run, "kmj-elite-offsite-backup.service", [
        "Result",
        "ExecMainStatus",
      ]);
      const healthResult = [
        "success",
        "exit-code",
        "signal",
        "timeout",
      ].includes(health.result)
        ? health.result
        : "unknown";
      const healthExit =
        typeof health.execMainStatus === "string" &&
        /^(?:0|[1-9][0-9]{0,2})$/.test(health.execMainStatus)
          ? health.execMainStatus
          : "unknown";
      const backupResult = [
        "success",
        "exit-code",
        "signal",
        "timeout",
      ].includes(offsite.result)
        ? offsite.result
        : "unknown";
      const inspected =
        inventory?.daily?.status === "INSPECTED" &&
        inventory?.vault?.status === "INSPECTED";
      const localFresh = inventory?.correlation?.localArtifactsFresh === true;
      const verdict = !inspected
        ? "INSPECTION_BLOCKED"
        : !localFresh
          ? "LOCAL_ARTIFACTS_STALE_OR_MISSING"
          : healthResult !== "success" || healthExit !== "0"
            ? "HEALTH_UNIT_NOT_PASSING"
            : "LOCAL_PRESENT_UNIT_MARKER_NOT_ATTESTED";
      return {
        response: {
          ...inventory,
          healthUnit: {
            result: healthResult,
            exitCode: healthExit,
            ownInvocationMarkerVerified: false,
            scheduledTimerRunProven: false,
          },
          backupUnit: {
            result: backupResult,
            exitCode:
              typeof offsite.execMainStatus === "string" &&
              /^(?:0|[1-9][0-9]{0,2})$/.test(offsite.execMainStatus)
                ? offsite.execMainStatus
                : "unknown",
            remoteShaReadbackVerified: false,
          },
          verdict,
          automaticRepairPerformed: false,
          productionReleaseApproved: false,
          mutations: "NONE",
        },
      };
    }

    // Seq26: validate the exact last health UNIT journal invocation, without
    // exposing journal lines or accepting a caller-selected unit/invocation.
    // It cannot establish that the invocation came from a scheduled timer.
    if (request.op === "main_platform_health_unit_receipt") {
      exactKeys(request, ["op"]);
      const unit = fixedUnitStatus(run, "kmj-elite-health-check.service", [
        "Result",
        "ExecMainStatus",
        "InvocationID",
        "ExecMainExitTimestamp",
      ]);
      const invocationAvailable =
        unit.installed && /^[a-f0-9]{32}$/.test(unit.invocationID ?? "");
      let marker = false;
      if (invocationAvailable) {
        try {
          const raw = run(JOURNALCTL, [
            "--no-pager",
            "--output=cat",
            "--lines=150",
            "_SYSTEMD_INVOCATION_ID=" + unit.invocationID,
          ]);
          marker =
            typeof raw === "string" &&
            raw.length <= 65536 &&
            raw.split(/\r?\n/).includes("KMJ_ELITE_HEALTH_PASS");
        } catch {
          marker = false;
        }
      }
      const unitResult = ["success", "exit-code", "signal", "timeout"].includes(
        unit.result,
      )
        ? unit.result
        : "unknown";
      const unitExit =
        typeof unit.execMainStatus === "string" &&
        /^(?:0|[1-9][0-9]{0,2})$/.test(unit.execMainStatus)
          ? unit.execMainStatus
          : "unknown";
      return {
        response: {
          mode: "READ_ONLY",
          scope: "kmj-main-platform",
          unitInstalled: unit.installed,
          invocationAvailable: Boolean(invocationAvailable),
          unitResult,
          unitExit,
          healthPassMarkerInOwnInvocation: marker,
          unitInvocationPass:
            unitResult === "success" && unitExit === "0" && marker,
          scheduledTimerRunProven: false,
          independentRestoreVerified: false,
          rawJournalExposed: false,
          mutations: "NONE",
        },
      };
    }

    // Explicit, no-argument execution of ONE root-owned, hash-pinned, read-only
    // diagnostic. Returns only a categorical, validated result; never raw journal,
    // paths, environment or a backup/restore/release claim.
    if (request.op === "main_platform_offsite_diagnostic") {
      exactKeys(request, ["op", "confirmation"]);
      if (request.confirmation !== OFFSITE_DIAGNOSTIC_CONFIRMATION)
        fail("INVALID_SUPERVISOR_REQUEST");
      const diagnostic = runOffsiteDiagnostic({ run, lstat, readFile });
      return {
        response: {
          mode: "READ_ONLY_FIXED_DIAGNOSTIC",
          scope: "kmj-main-platform",
          unit: "kmj-elite-offsite-backup.service",
          diagnostic,
          mutations: "NONE",
          rawJournalExposed: false,
          recentBackupVerified: false,
          restoreVerified: false,
          productionReleaseApprovedByThisCheck: false,
        },
      };
    }

    // Fixed hash-pinned root read-only writer identity evidence. This is
    // strictly an inspect-only snapshot, never approval/broker installation.
    if (request.op === "main_platform_writer_identity_inspect") {
      exactKeys(request, ["op", "confirmation"]);
      if (request.confirmation !== WRITER_IDENTITY_INSPECT_CONFIRMATION)
        fail("INVALID_SUPERVISOR_REQUEST");
      const diagnostic = runWriterIdentityInspect({ run, lstat, readFile });
      return {
        response: {
          mode: "READ_ONLY_FIXED_DIAGNOSTIC",
          scope: "kmj-main-platform",
          diagnostic,
          rootBrokerInstalled: false,
          releaseApprovalGranted: false,
          productionMutation: "NONE",
          rawProcessDataExposed: false,
        },
      };
    }

    // Root-owned Supervisor reports only fixed development-service readiness.
    // It deliberately does not start an uninstalled/unverified coding worker,
    // accept a command, or grant generic sudo/root privileges.
    if (request.op === "development_privilege_status") {
      exactKeys(request, ["op"]);
      const agent = fixedUnitStatus(run, MAIN_PLATFORM_AGENT_SERVICE, [
        "ActiveState",
        "SubState",
        "NRestarts",
      ]);
      // The SIGNED updater is the stable-update unit; the legacy auto-update unit
      // is a different (unsigned) path and must not be reported as signed.
      const updater = fixedUnitStatus(run, UPDATE_CHECK_SERVICE, [
        "ActiveState",
        "SubState",
      ]);
      const devAttestation = attestDevelopmentCi({ run, lstat, readFile });
      const developmentWorker = fixedUnitStatus(
        run,
        "kmj-codebridge-development-ci.service",
        ["ActiveState", "SubState", "Result", "ExecMainStatus"],
      );
      return {
        response: {
          project: MAIN_PLATFORM_PROJECT_ID,
          permissionModel: "FIXED_OPERATIONS_ONLY",
          unrestrictedRoot: false,
          projectCodeRunsAsRoot: false,
          brokerStartAuthorized: devAttestation.ready,
          devAttestation,
          developmentUnitInstalled: developmentWorker.installed,
          // Root-owned unit attestation is not a running coding worker.
          developmentUnitSecurityVerified: devAttestation.ready,
          developmentWorkerReady: false,
          developmentWorker,
          agent,
          signedUpdaterInstalled: updater.installed,
          signedUpdaterVerified: false,
          productionReleaseApproved: false,
          note: "Read-only capability evidence; not autonomous coding or root activation",
        },
      };
    }

    if (request.op === "development_ci_start") {
      exactKeys(request, ["op", "confirmation"]);
      if (request.confirmation !== "START_PINNED_NONROOT_DEV_PROBE")
        fail("INVALID_SUPERVISOR_REQUEST");
      if (!attestDevelopmentCi({ run, lstat, readFile }).ready)
        fail("SUPERVISOR_DEVELOPMENT_CI_NOT_READY");
      return {
        response: {
          accepted: true,
          unit: DEVELOPMENT_UNIT,
          runsAsRoot: false,
          productionReleaseApproved: false,
        },
        // Reattest after the ACK; a changed helper or unit must never start.
        afterSend: () => {
          if (attestDevelopmentCi({ run, lstat, readFile }).ready)
            start(DEVELOPMENT_UNIT);
        },
      };
    }

    if (request.op === "main_platform_production_activate") {
      exactKeys(request, [
        "op",
        "approvedSha",
        "expectedCurrentRelease",
        "confirmation",
      ]);
      if (
        request.confirmation !== "ACTIVATE_APPROVED_PRODUCTION_RELEASE" ||
        typeof request.approvedSha !== "string" ||
        !FULL_GIT_SHA.test(request.approvedSha) ||
        typeof request.expectedCurrentRelease !== "string" ||
        !MAIN_PLATFORM_RELEASE_NAME.test(request.expectedCurrentRelease)
      )
        fail("INVALID_SUPERVISOR_REQUEST");
      const state = productionReleaseState();
      if (!state.approvalReady) fail("SUPERVISOR_PRODUCTION_APPROVAL_MISSING");
      if (
        state.approvedSha !== request.approvedSha ||
        state.expectedCurrentRelease !== request.expectedCurrentRelease ||
        state.currentRelease !== request.expectedCurrentRelease
      )
        fail("SUPERVISOR_PRODUCTION_RELEASE_MISMATCH");
      if (!state.releaseUnit.installed)
        fail("SUPERVISOR_PRODUCTION_RELEASE_UNAVAILABLE");
      if (
        state.releaseUnit.activeState !== "inactive" ||
        !state.nginxActive ||
        !state.phpFpmActive
      )
        fail("SUPERVISOR_PRODUCTION_PRECHECK_FAILED");
      // The installed fixed systemd unit MUST independently re-check
      // protected approval, live symlink, backup and rollback before moving
      // any production pointer. This response is an ACK, not a deploy PASS.
      return {
        response: { accepted: true, approvedSha: request.approvedSha },
        afterSend: () => start(MAIN_PLATFORM_PRODUCTION_RELEASE_SERVICE),
      };
    }

    if (request.op === "main_platform_refresh_status") {
      exactKeys(request, ["op"]);
      const service = fixedUnitStatus(run, MAIN_PLATFORM_REFRESH_SERVICE, [
        "ActiveState",
        "SubState",
        "Result",
        "ExecMainStatus",
      ]);
      return {
        response: {
          available: service.installed,
          service,
        },
      };
    }

    if (request.op === "main_platform_refresh") {
      exactKeys(request, ["op"]);
      const service = fixedUnitStatus(run, MAIN_PLATFORM_REFRESH_SERVICE, [
        "ActiveState",
        "SubState",
      ]);
      if (!service.installed)
        fail("SUPERVISOR_MAIN_PLATFORM_REFRESH_UNAVAILABLE");
      return {
        response: { accepted: true },
        afterSend: () => start(MAIN_PLATFORM_REFRESH_SERVICE),
      };
    }

    if (request.op === "private_pr322_ci_status") {
      exactKeys(request, ["op"]);
      const service = fixedUnitStatus(run, PRIVATE_PR322_CI_SERVICE, [
        "ActiveState",
        "SubState",
        "Result",
        "ExecMainStatus",
        "ExecMainStartTimestamp",
        "ExecMainExitTimestamp",
      ]);
      const last = privateCiEvidence(
        lstat,
        readFile,
        322,
        PRIVATE_PR322_CI_EVIDENCE,
        { readLog, readdir },
      );
      return { response: { service, last } };
    }

    if (request.op === "private_pr322_ci_start") {
      exactKeys(request, ["op"]);
      const service = fixedUnitStatus(run, PRIVATE_PR322_CI_SERVICE, [
        "ActiveState",
      ]);
      if (!service.installed) fail("SUPERVISOR_PRIVATE_CI_UNAVAILABLE");
      if (service.activeState === "active") fail("SUPERVISOR_PRIVATE_CI_BUSY");
      return {
        response: { accepted: true, target: "private-pr322" },
        afterSend: () => start(PRIVATE_PR322_CI_SERVICE),
      };
    }

    if (request.op === "private_pr337_ci_status") {
      exactKeys(request, ["op"]);
      const service = fixedUnitStatus(run, PRIVATE_PR337_CI_SERVICE, [
        "ActiveState",
        "SubState",
        "Result",
        "ExecMainStatus",
      ]);
      const last = privateCiEvidence(
        lstat,
        readFile,
        337,
        PRIVATE_PR337_CI_EVIDENCE,
        { readLog, readdir },
      );
      return { response: { service, last } };
    }

    if (request.op === "private_pr337_ci_start") {
      exactKeys(request, ["op"]);
      const service = fixedUnitStatus(run, PRIVATE_PR337_CI_SERVICE, [
        "ActiveState",
      ]);
      if (!service.installed) fail("SUPERVISOR_PRIVATE_CI_UNAVAILABLE");
      if (service.activeState === "active") fail("SUPERVISOR_PRIVATE_CI_BUSY");
      return {
        response: { accepted: true, target: "private-pr337" },
        afterSend: () => start(PRIVATE_PR337_CI_SERVICE),
      };
    }

    if (request.op === "private_pr419_ci_status") {
      exactKeys(request, ["op"]);
      const service = fixedUnitStatus(run, PRIVATE_PR419_CI_SERVICE, [
        "ActiveState",
        "SubState",
        "Result",
        "ExecMainStatus",
      ]);
      const last = privateCiEvidence(
        lstat,
        readFile,
        419,
        PRIVATE_PR419_CI_EVIDENCE,
        { readLog, readdir },
      );
      return { response: { service, last } };
    }

    if (request.op === "private_pr419_ci_start") {
      exactKeys(request, ["op"]);
      const service = fixedUnitStatus(run, PRIVATE_PR419_CI_SERVICE, [
        "ActiveState",
      ]);
      if (!service.installed) fail("SUPERVISOR_PRIVATE_CI_UNAVAILABLE");
      if (service.activeState === "active") fail("SUPERVISOR_PRIVATE_CI_BUSY");
      return {
        response: { accepted: true, target: "private-pr419" },
        afterSend: () => start(PRIVATE_PR419_CI_SERVICE),
      };
    }

    if (request.op === "update_check") {
      exactKeys(request, ["op"]);
      const service = fixedUnitStatus(run, UPDATE_CHECK_SERVICE, [
        "ActiveState",
      ]);
      if (!service.installed) fail("SUPERVISOR_UPDATE_UNAVAILABLE");
      // A loaded but active, failed or unverified oneshot is not a safe
      // candidate for another trigger. An ACK is never activation evidence.
      if (service.activeState !== "inactive")
        fail("SUPERVISOR_UPDATE_NOT_IDLE");
      return {
        response: { accepted: true },
        afterSend: () => start(UPDATE_CHECK_SERVICE),
      };
    }

    if (request.op === "release_history") {
      exactKeys(request, ["op"]);
      return { response: readUpdateState() };
    }

    if (request.op === "update_rollback") {
      exactKeys(request, ["op"]);
      const state = readUpdateState();
      if (!state.previous) fail("SUPERVISOR_ROLLBACK_UNAVAILABLE");
      const service = fixedUnitStatus(run, UPDATE_ROLLBACK_SERVICE, [
        "ActiveState",
      ]);
      if (!service.installed) fail("SUPERVISOR_ROLLBACK_UNAVAILABLE");
      return {
        response: { accepted: true, target: "previous" },
        afterSend: () => start(UPDATE_ROLLBACK_SERVICE),
      };
    }

    if (request.op === "update_now") {
      exactKeys(request, ["op"]);
      // A signed stable service is the only correct updater on a production
      // channel host. Prefer the fixed signed unit even if an obsolete
      // development updater also remains installed. The stable oneshot
      // independently enforces the root-owned config, signature, monotonic
      // sequence, immutable archive hash and rollback/health contract.
      const signed = fixedUnitStatus(run, UPDATE_CHECK_SERVICE, [
        "ActiveState",
      ]);
      if (signed.installed) {
        // Never fall back to mutable development updates when the signed
        // unit exists but is running, failed or its state is unverified.
        if (signed.activeState !== "inactive")
          fail("SUPERVISOR_UPDATE_NOT_IDLE");
        return {
          response: { accepted: true, channel: "signed-stable" },
          afterSend: () => start(UPDATE_CHECK_SERVICE),
        };
      }
      // Development-only installations have no signed unit. Retain the
      // existing fixed, bounded development updater for those hosts only.
      const legacy = fixedUnitStatus(run, UPDATE_SERVICE, ["ActiveState"]);
      if (!legacy.installed) fail("SUPERVISOR_UPDATE_UNAVAILABLE");
      if (legacy.activeState !== "inactive") fail("SUPERVISOR_UPDATE_NOT_IDLE");
      return {
        response: { accepted: true, channel: "development" },
        afterSend: () => start(UPDATE_SERVICE),
      };
    }

    fail("SUPERVISOR_OPERATION_NOT_ALLOWED");
  };
}

export async function startSupervisor({
  fd = null,
  socketPath = null,
  idleMs = 60000,
  handler = createSupervisorHandler(),
} = {}) {
  if (process.platform === "win32") fail("SUPERVISOR_UNSUPPORTED");
  if (fd === null && !socketPath) fail("SUPERVISOR_LISTENER_REQUIRED");

  let active = 0;
  let idleTimer = null;
  let closing = false;
  const server = net.createServer((socket) => {
    active += 1;
    if (idleTimer) clearTimeout(idleTimer);
    let received = Buffer.alloc(0);

    const finish = () => {
      active = Math.max(0, active - 1);
      if (fd !== null && active === 0 && !closing) {
        idleTimer = setTimeout(
          () => {
            closing = true;
            server.close();
          },
          Math.max(1000, idleMs),
        );
        idleTimer.unref?.();
      }
    };

    socket.on("data", async (chunk) => {
      received = Buffer.concat([received, chunk]);
      if (received.length > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      const newline = received.indexOf(10);
      if (newline < 0) return;
      const raw = received.subarray(0, newline).toString("utf8");
      socket.pause();
      try {
        const request = JSON.parse(raw);
        const { response, afterSend } = await handler(request);
        socket.end(
          JSON.stringify({ ok: true, result: response }) + "\n",
          () => {
            if (afterSend) setTimeout(afterSend, 750).unref?.();
          },
        );
      } catch (error) {
        socket.end(
          JSON.stringify({ ok: false, error: publicError(error).error }) + "\n",
        );
      }
    });
    socket.once("close", finish);
    socket.once("error", () => {});
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(fd !== null ? { fd } : { path: socketPath }, () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    close: () =>
      new Promise((resolve) => {
        closing = true;
        if (idleTimer) clearTimeout(idleTimer);
        server.close(resolve);
      }),
  };
}
