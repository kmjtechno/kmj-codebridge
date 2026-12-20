import { createHash } from "node:crypto";

export const RECOVERY_REFRESH_UNIT =
  "kmj-main-platform-recovery-refresh.service";
export const RECOVERY_REFRESH_UNIT_PATH =
  "/etc/systemd/system/" + RECOVERY_REFRESH_UNIT;
export const RECOVERY_REFRESH_DIR = "/opt/kmj-main-platform-recovery-refresh";
export const RECOVERY_REFRESH_HELPER =
  RECOVERY_REFRESH_DIR + "/elite_recovery_receipt_refresh.py";
export const RECOVERY_REFRESH_SHA256 =
  "9e583ebe7aea8ee6497a4945dea5120f8408b00a77b2be656032a0b429318f19";
export const RECOVERY_REFRESH_CONFIRMATION = "REFRESH_FIXED_RECOVERY_RECEIPTS";
export const RECOVERY_REFRESH_UNIT_CONTENT =
  "[Unit]\nDescription=KMJ Elite exact recovery receipt refresh and approval preflight\n[Service]\nType=oneshot\nUser=root\nGroup=root\nWorkingDirectory=/\nExecStart=/usr/bin/python3 -I -B /opt/kmj-main-platform-recovery-refresh/elite_recovery_receipt_refresh.py\nNoNewPrivileges=yes\nProtectSystem=strict\nProtectHome=read-only\nTemporaryFileSystem=/root:rw,mode=0700\nPrivateTmp=yes\nPrivateDevices=yes\nProtectKernelTunables=yes\nProtectKernelModules=yes\nProtectControlGroups=yes\nRestrictSUIDSGID=yes\nLockPersonality=yes\nCapabilityBoundingSet=CAP_CHOWN CAP_DAC_OVERRIDE CAP_FOWNER CAP_SETUID CAP_SETGID CAP_KILL\nAmbientCapabilities=\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nReadWritePaths=/root /etc/kmj-codebridge /var/lib/kmj-release-rehearsal /var/lib/kmj-release-receipts /var/backups/kmj-platform /run/lock\nReadOnlyPaths=/etc/kmj-codebridge/main-platform-production-release.json\nTimeoutStartSec=7200\nMemoryMax=1073741824\nTasksMax=64\nUMask=0077\n";

const required = {
  LoadState: "loaded",
  FragmentPath: RECOVERY_REFRESH_UNIT_PATH,
  DropInPaths: "",
  NeedDaemonReload: "no",
  User: "root",
  Group: "root",
  NoNewPrivileges: "yes",
  ProtectSystem: "strict",
  ProtectHome: "read-only",
  AmbientCapabilities: "",
  TemporaryFileSystem: "/root:rw,mode=0700",
  PrivateDevices: "yes",
  PrivateTmp: "yes",
  ReadOnlyPaths: "/etc/kmj-codebridge/main-platform-production-release.json",
};
const properties = [
  ...Object.keys(required),
  "CapabilityBoundingSet",
  "ReadWritePaths",
  "ActiveState",
  "Result",
  "ExecMainStatus",
  "ExecMainStartTimestampMonotonic",
];

const expectedCaps = [
  "cap_chown",
  "cap_dac_override",
  "cap_fowner",
  "cap_setuid",
  "cap_setgid",
  "cap_kill",
];
const expectedWrites = [
  "/root",
  "/etc/kmj-codebridge",
  "/var/lib/kmj-release-rehearsal",
  "/var/lib/kmj-release-receipts",
  "/var/backups/kmj-platform",
  "/run/lock",
];
function sameWords(raw, expected) {
  const actual = raw.split(" ");
  return (
    actual.length === expected.length &&
    new Set(actual).size === expected.length &&
    expected.every((word) => actual.includes(word))
  );
}

export function attestRecoveryReceiptRefresh({ run, lstat, readFile }) {
  const blocked = (reason) => ({
    ready: false,
    reason,
    receiptRefreshVerified: false,
    approvalMutation: false,
    productionActivation: false,
  });
  try {
    for (const directory of [
      "/",
      "/opt",
      RECOVERY_REFRESH_DIR,
      "/etc",
      "/etc/systemd",
      "/etc/systemd/system",
    ]) {
      const s = lstat(directory);
      if (
        !s.isDirectory() ||
        s.isSymbolicLink() ||
        s.uid !== 0 ||
        s.mode & 0o7022
      )
        return blocked("ROOT_DIRECTORY_UNTRUSTED");
    }
    for (const file of [RECOVERY_REFRESH_UNIT_PATH, RECOVERY_REFRESH_HELPER]) {
      const s = lstat(file);
      if (
        !s.isFile() ||
        s.isSymbolicLink() ||
        s.uid !== 0 ||
        s.nlink !== 1 ||
        s.mode & 0o7022 ||
        s.size <= 0 ||
        s.size > 32768
      )
        return blocked("ROOT_FILE_UNTRUSTED");
    }
    if (
      readFile(RECOVERY_REFRESH_UNIT_PATH) !== RECOVERY_REFRESH_UNIT_CONTENT ||
      createHash("sha256")
        .update(readFile(RECOVERY_REFRESH_HELPER))
        .digest("hex") !== RECOVERY_REFRESH_SHA256
    )
      return blocked("SOURCE_PIN_MISMATCH");
    const output = run(
      "/usr/bin/systemctl",
      [
        "show",
        RECOVERY_REFRESH_UNIT,
        ...properties.map((name) => "--property=" + name),
        // Request empty properties explicitly. An omitted value remains unsafe.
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
    for (const line of output.replace(/\n$/, "").split("\n")) {
      const i = line.indexOf("=");
      const key = line.slice(0, i);
      if (i < 1 || !properties.includes(key) || Object.hasOwn(state, key))
        return blocked("UNIT_PROPERTIES_INVALID");
      state[key] = line.slice(i + 1);
    }
    // Only return names from the fixed allowlist, never systemd values.
    const mismatchedProperties = properties.filter((key) => {
      if (!Object.hasOwn(state, key)) return true;
      if (key === "CapabilityBoundingSet")
        return !sameWords(state[key], expectedCaps);
      if (key === "ReadWritePaths")
        return !sameWords(state[key], expectedWrites);
      return Object.hasOwn(required, key) && state[key] !== required[key];
    });
    if (mismatchedProperties.length)
      return { ...blocked("UNIT_PROPERTIES_UNSAFE"), mismatchedProperties };
    const active = state.ActiveState;
    if (
      !["inactive", "activating", "active", "deactivating", "failed"].includes(
        active,
      )
    )
      return blocked("UNIT_STATE_UNKNOWN");
    return {
      ready: active === "inactive" || active === "failed",
      reason: "PINNED_UNIT_VERIFIED",
      activeState: active,
      lastUnitSuccess:
        active === "inactive" &&
        /^[1-9][0-9]{0,19}$/.test(state.ExecMainStartTimestampMonotonic) &&
        state.Result === "success" &&
        state.ExecMainStatus === "0",
      receiptRefreshVerified: false,
      approvalMutation: false,
      productionActivation: false,
    };
  } catch {
    return blocked("FIXED_UNIT_NOT_READY");
  }
}
