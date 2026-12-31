import { createHash } from "node:crypto";

export const STAGE_DIAGNOSTIC_UNIT =
  "kmj-main-platform-stage-diagnostic.service";
export const STAGE_DIAGNOSTIC_CONFIRMATION = "RUN_FIXED_STAGE_DIAGNOSTIC";
const root = "/opt/kmj-main-platform-stage-diagnostic";
const unitPath = "/etc/systemd/system/" + STAGE_DIAGNOSTIC_UNIT;
const pins = {
  "elite_stage_diagnostic_coordinator.py":
    "04479e10f9d4aab54badb06ab27b42f77e7dcf5b919e7f9957367935a2c6aca5",
  "elite_stage_diagnostic_isolated_runner.py":
    "ea6e772e9f50b49f56e805a878ac97774cb249ad3c98677b9480273f585197a7",
  "elite_stage_exact_11_rehearsal.py":
    "08ca13365d6f95db80b2b148bb9f079f1b2c6f3742048992bfe3f1da47f012cc",
  "elite-preapproval-disposable-rehearsal.py":
    "c000b971267de4f08c79ba1d654e6039e2ab92e87e21065abf8ea87d44efd726",
  "rehearse-app-http-db-rollback-20261029.py":
    "839aecb416d917b8d6576634920a159129638481f1ef96b81cb1353ce4821dc9",
};
const unitPin =
  "b6987300ca96dcbd68ef34663cd86af2cdb16d62605a743e019038eec18ba9ff";
const required = {
  LoadState: "loaded",
  FragmentPath: unitPath,
  DropInPaths: "",
  NeedDaemonReload: "no",
  User: "root",
  Group: "root",
  Type: "oneshot",
  NoNewPrivileges: "yes",
  ProtectSystem: "strict",
  ProtectHome: "read-only",
  PrivateTmp: "yes",
  PrivateDevices: "yes",
  ProtectKernelTunables: "yes",
  ProtectKernelModules: "yes",
  ProtectControlGroups: "yes",
  RestrictSUIDSGID: "yes",
  RestrictAddressFamilies: "AF_UNIX",
  AmbientCapabilities: "",
};
const properties = [
  ...Object.keys(required),
  "ReadWritePaths",
  "ActiveState",
  "Result",
  "ExecMainStatus",
  "ExecMainStartTimestampMonotonic",
  "InvocationID",
];

function hash(raw) {
  return createHash("sha256").update(raw).digest("hex");
}

function safeFile(lstat, path, privateFile) {
  const s = lstat(path);
  return (
    s.isFile() &&
    !s.isSymbolicLink() &&
    s.uid === 0 &&
    s.gid === 0 &&
    s.nlink === 1 &&
    !(s.mode & 0o7022) &&
    (!privateFile || (s.mode & 0o777) === 0o600) &&
    s.size > 0 &&
    s.size <= 65536
  );
}

// All markers must belong to the same completed fixed unit invocation.
// Missing or conflicting values never become a migration or approval pass.
export function exact11Evidence(lines, lastUnitSuccess) {
  const required = [
    "KMJ_FIXED_STAGE_DIAGNOSTIC=PASS",
    "KMJ_FIXED_STAGE_EXACT11=PASS",
    "ALL_11_MIGRATIONS_REHEARSED=VERIFIED",
    "EXACT11_DB=DISPOSABLE_PG18_ATTESTED",
    "EXACT11_BASELINE_COUNT=77",
    "EXACT11_CANDIDATE_REGISTRY_COUNT=88",
    "EXACT11_PENDING_COUNT=11",
    "EXACT11_DIRECT_MIGRATE=PASS",
    "EXACT11_FORWARD_COUNT=88",
    "EXACT11_ADDITIVE_SCHEMA=PASS",
    "EXACT11_ROLLBACK_LEDGER_AND_SCHEMA=PASS",
    "EXACT11_ROLLBACK_COUNT=77",
    "EXACT11_REAPPLY_LEDGER_AND_SCHEMA=PASS",
    "EXACT11_REAPPLY_COUNT=88",
    "EXACT11_DISPOSABLE_REHEARSAL=PASS",
  ];
  return (
    lastUnitSuccess === true &&
    required.every((marker) => {
      const key = marker.slice(0, marker.indexOf("=") + 1);
      const observed = new Set(lines.filter((line) => line.startsWith(key)));
      return observed.size === 1 && observed.has(marker);
    })
  );
}

export function attestStageDiagnostic({ run, lstat, readFile }) {
  const noAuthority = {
    receiptRefreshVerified: false,
    all11MigrationsVerified: false,
    approvalMutation: false,
    productionActivation: false,
  };
  const blocked = (reason) => ({ ready: false, reason, ...noAuthority });
  try {
    for (const path of [
      "/",
      "/opt",
      root,
      "/etc",
      "/etc/systemd",
      "/etc/systemd/system",
    ]) {
      const s = lstat(path);
      if (
        !s.isDirectory() ||
        s.isSymbolicLink() ||
        s.uid !== 0 ||
        s.mode & 0o7022 ||
        (path === root && (s.mode & 0o777) !== 0o700)
      )
        return blocked("ROOT_DIRECTORY_UNTRUSTED");
    }
    for (const [file, digest] of Object.entries(pins)) {
      const path = root + "/" + file;
      if (!safeFile(lstat, path, true) || hash(readFile(path)) !== digest)
        return blocked("CLOSURE_PIN_MISMATCH");
    }
    if (
      !safeFile(lstat, unitPath, false) ||
      hash(readFile(unitPath)) !== unitPin
    )
      return blocked("UNIT_PIN_MISMATCH");
    const identity = root + "/identity.json";
    if (!safeFile(lstat, identity, true))
      return blocked("BINDING_NOT_ENROLLED");
    const raw = readFile(identity);
    const binding = JSON.parse(raw);
    if (
      !binding ||
      Object.keys(binding).sort().join(",") !==
        "candidateSeal,schema,stageSeal" ||
      binding.schema !== "kmj.elite.stage-diagnostic-binding.v1" ||
      !/^[a-f0-9]{64}$/.test(binding.stageSeal) ||
      !/^[a-f0-9]{64}$/.test(binding.candidateSeal)
    )
      return blocked("BINDING_INVALID");
    const output = run(
      "/usr/bin/systemctl",
      [
        "show",
        STAGE_DIAGNOSTIC_UNIT,
        ...properties.map((name) => "--property=" + name),
        "--all",
        "--no-pager",
      ],
      { timeout: 1800, maxBuffer: 8192 },
    );
    if (
      typeof output !== "string" ||
      output.length > 8192 ||
      /[\r\0]/.test(output)
    )
      return blocked("UNIT_PROPERTIES_INVALID");
    const state = Object.create(null);
    for (const line of output.trimEnd().split("\n")) {
      const i = line.indexOf("=");
      const key = line.slice(0, i);
      if (i < 1 || !properties.includes(key) || Object.hasOwn(state, key))
        return blocked("UNIT_PROPERTIES_INVALID");
      state[key] = line.slice(i + 1);
    }
    if (
      properties.some((key) => !Object.hasOwn(state, key)) ||
      Object.entries(required).some(([key, value]) => state[key] !== value) ||
      state.ReadWritePaths.split(" ").sort().join(" ") !== "/run/lock /var/lib"
    )
      return blocked("UNIT_PROPERTIES_UNSAFE");
    if (
      !["inactive", "activating", "active", "deactivating", "failed"].includes(
        state.ActiveState,
      )
    )
      return blocked("UNIT_STATE_UNKNOWN");
    // An exit status is not the actual migration/rollback or approval receipt.
    const lastUnitSuccess =
      state.ActiveState === "inactive" &&
      /^[1-9][0-9]{0,19}$/.test(state.ExecMainStartTimestampMonotonic) &&
      state.Result === "success" &&
      state.ExecMainStatus === "0";
    let lastDiagnostic = "UNVERIFIED";
    let all11MigrationsVerified = false;
    let missingClass = null;
    if (
      /^[a-f0-9]{32}$/.test(state.InvocationID) &&
      !/^0+$/.test(state.InvocationID)
    ) {
      try {
        const journal = run(
          "/usr/bin/journalctl",
          [
            "--unit=" + STAGE_DIAGNOSTIC_UNIT,
            "_SYSTEMD_INVOCATION_ID=" + state.InvocationID,
            "--output=cat",
            "--no-pager",
            "--lines=80",
          ],
          { timeout: 1800, maxBuffer: 16384 },
        );
        if (typeof journal === "string" && journal.length <= 16384) {
          const lines = journal.split("\n");
          if (lines.includes("KMJ_FIXED_STAGE_DIAGNOSTIC=BLOCKED"))
            lastDiagnostic = "BLOCKED";
          if (
            lastUnitSuccess &&
            lastDiagnostic !== "BLOCKED" &&
            lines.includes("KMJ_FIXED_STAGE_DIAGNOSTIC=PASS") &&
            lines.includes("PREAPPROVAL_ISOLATED_DB_AND_CODE_ROLLBACK=PASS")
          )
            lastDiagnostic = "ISOLATED_DIAGNOSTIC_PASS";
          all11MigrationsVerified = exact11Evidence(lines, lastUnitSuccess);
          const names = lines.filter((line) =>
            /^MISSING_CLASS=[A-Za-z_][A-Za-z0-9_\\]{0,159}$/.test(line),
          );
          if (new Set(names).size === 1)
            missingClass = names[0].slice("MISSING_CLASS=".length);
        }
      } catch {
        // Missing journal evidence must never be promoted to PASS.
      }
    }
    return {
      ready: ["inactive", "failed"].includes(state.ActiveState),
      reason: "PINNED_FIXED_DIAGNOSTIC_VERIFIED",
      activeState: state.ActiveState,
      lastUnitSuccess,
      lastDiagnostic,
      missingClass,
      ...noAuthority,
      all11MigrationsVerified,
    };
  } catch {
    return blocked("FIXED_DIAGNOSTIC_NOT_ENROLLED");
  }
}
