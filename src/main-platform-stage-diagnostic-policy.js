import { createHash } from "node:crypto";

export const STAGE_DIAGNOSTIC_UNIT =
  "kmj-main-platform-stage-diagnostic.service";
export const STAGE_DIAGNOSTIC_CONFIRMATION = "RUN_FIXED_STAGE_DIAGNOSTIC";
const root = "/opt/kmj-main-platform-stage-diagnostic";
const unitPath = "/etc/systemd/system/" + STAGE_DIAGNOSTIC_UNIT;
const pins = {
  "elite_stage_diagnostic_coordinator.py":
    "93e640d6c33291845e879b02bbfc35cbd7354473226ed57c9bf9db61fc595b4f",
  "elite_stage_diagnostic_isolated_runner.py":
    "ea6e772e9f50b49f56e805a878ac97774cb249ad3c98677b9480273f585197a7",
  "elite_stage_exact_11_rehearsal.py":
    "32e0b62071f56fe1e7bf93ec6d31b9bec59897f69a0ed1dcfdf586c6459bd7b8",
  "elite-preapproval-disposable-rehearsal.py":
    "c000b971267de4f08c79ba1d654e6039e2ab92e87e21065abf8ea87d44efd726",
  "rehearse-app-http-db-rollback-20261029.py":
    "839aecb416d917b8d6576634920a159129638481f1ef96b81cb1353ce4821dc9",
};
const unitPin =
  "b6987300ca96dcbd68ef34663cd86af2cdb16d62605a743e019038eec18ba9ff";
const SD_UNIT_STARTED = "39f53479d3a045ac8e11786248231fbf";
const SD_UNIT_FAILED = "be02cf6855d2428ba40df7e9d022f03d";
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
function exact11SchemaClasses(lines) {
  const observed = new Set(
    lines.filter((line) => line.startsWith("EXACT11_REAPPLY_SCHEMA_CLASS=")),
  );
  if (
    [...observed].some(
      (line) =>
        ![
          "EXACT11_REAPPLY_SCHEMA_CLASS=IDENTICAL",
          "EXACT11_REAPPLY_SCHEMA_CLASS=PHYSICAL_SLOT_ADVANCE_ONLY",
        ].includes(line),
    )
  )
    return new Set();
  return observed;
}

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
  const schemaClasses = exact11SchemaClasses(lines);
  return (
    schemaClasses.size === 1 &&
    lastUnitSuccess === true &&
    required.every((marker) => {
      const key = marker.slice(0, marker.indexOf("=") + 1);
      const observed = new Set(lines.filter((line) => line.startsWith(key)));
      return observed.size === 1 && observed.has(marker);
    })
  );
}

function validInvocationId(value) {
  return (
    typeof value === "string" &&
    /^[a-f0-9]{32}$/.test(value) &&
    !/^0+$/.test(value)
  );
}

// Systemd garbage-collects unreferenced inactive Type=oneshot units after clean
// completion, clearing InvocationID and ExecMainStartTimestampMonotonic. Read
// only the latest current-boot invocation and require PID 1 completion proof.
function resolveBootJournalInvocation(run) {
  try {
    const latest = run(
      "/usr/bin/journalctl",
      [
        "--boot",
        "--unit=" + STAGE_DIAGNOSTIC_UNIT,
        "--output=json",
        "--reverse",
        "--lines=1",
        "--no-pager",
      ],
      { timeout: 1800, maxBuffer: 16384 },
    );
    if (typeof latest !== "string" || !latest.trim() || latest.length > 16384)
      return { invocationId: null, unitSuccess: false };
    const entry = JSON.parse(latest.trim().split("\n")[0]);
    // PID 1 emits completion/accounting entries in init.scope. Its UNIT and
    // INVOCATION_ID identify the subject; trusted _SYSTEMD_* fields identify
    // the emitter instead. Non-manager entries must use the trusted fields.
    const managerEntry = entry._PID === "1";
    const unit = managerEntry ? entry.UNIT : entry._SYSTEMD_UNIT;
    const id = managerEntry
      ? entry.INVOCATION_ID
      : entry._SYSTEMD_INVOCATION_ID;
    if (unit !== STAGE_DIAGNOSTIC_UNIT || !validInvocationId(id))
      return { invocationId: null, unitSuccess: false };
    const manager = run(
      "/usr/bin/journalctl",
      [
        "--boot",
        "_PID=1",
        "UNIT=" + STAGE_DIAGNOSTIC_UNIT,
        "INVOCATION_ID=" + id,
        "--output=json",
        "--no-pager",
        "--lines=20",
      ],
      { timeout: 1800, maxBuffer: 16384 },
    );
    if (typeof manager !== "string" || manager.length > 16384)
      return { invocationId: id, unitSuccess: false };
    let sawSuccess = false;
    let sawFailure = false;
    for (const rawLine of manager.split("\n")) {
      if (!rawLine.trim()) continue;
      const rec = JSON.parse(rawLine);
      if (rec.UNIT !== STAGE_DIAGNOSTIC_UNIT || rec.INVOCATION_ID !== id)
        continue;
      if (
        rec.MESSAGE_ID === SD_UNIT_FAILED ||
        (typeof rec.UNIT_RESULT === "string" && rec.UNIT_RESULT !== "done")
      ) {
        sawFailure = true;
      }
      if (rec.UNIT_RESULT === "done" || rec.MESSAGE_ID === SD_UNIT_STARTED) {
        sawSuccess = true;
      }
    }
    return { invocationId: id, unitSuccess: sawSuccess && !sawFailure };
  } catch {
    return { invocationId: null, unitSuccess: false };
  }
}

export function evaluateStageDiagnosticState(state, run) {
  // An exit status is not the actual migration/rollback or approval receipt.
  let lastUnitSuccess =
    state.ActiveState === "inactive" &&
    /^[1-9][0-9]{0,19}$/.test(state.ExecMainStartTimestampMonotonic) &&
    state.Result === "success" &&
    state.ExecMainStatus === "0";
  let invocationId = validInvocationId(state.InvocationID)
    ? state.InvocationID
    : null;
  if (
    !invocationId &&
    state.ActiveState === "inactive" &&
    state.Result === "success" &&
    state.ExecMainStartTimestampMonotonic === "0"
  ) {
    const recovered = resolveBootJournalInvocation(run);
    invocationId = recovered.invocationId;
    if (recovered.unitSuccess) lastUnitSuccess = true;
  }
  let lastDiagnostic = "UNVERIFIED";
  let all11MigrationsVerified = false;
  let missingClass = null;
  let exact11Failure = null;
  let exact11SchemaClass = null;
  if (invocationId) {
    try {
      const journal = run(
        "/usr/bin/journalctl",
        [
          "--unit=" + STAGE_DIAGNOSTIC_UNIT,
          "_SYSTEMD_INVOCATION_ID=" + invocationId,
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
        const failures = new Set(
          lines.filter((line) =>
            /^EXACT11_DISPOSABLE_REHEARSAL=(FAIL|BLOCKED):[A-Z0-9_]{1,64}$/.test(
              line,
            ),
          ),
        );
        if (failures.size === 1)
          exact11Failure = [...failures][0].split("=")[1];
        const classes = exact11SchemaClasses(lines);
        if (all11MigrationsVerified && classes.size === 1)
          exact11SchemaClass = [...classes][0].split("=")[1];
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
    lastUnitSuccess,
    lastDiagnostic,
    missingClass,
    exact11Failure,
    exact11SchemaClass,
    all11MigrationsVerified,
  };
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
    const evaluated = evaluateStageDiagnosticState(state, run);
    return {
      ready: ["inactive", "failed"].includes(state.ActiveState),
      reason: "PINNED_FIXED_DIAGNOSTIC_VERIFIED",
      activeState: state.ActiveState,
      ...noAuthority,
      ...evaluated,
    };
  } catch {
    return blocked("FIXED_DIAGNOSTIC_NOT_ENROLLED");
  }
}
