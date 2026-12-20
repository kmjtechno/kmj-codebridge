import { createHash } from "node:crypto";

export const PUBLIC_REFRESH_UNIT =
  "kmj-main-platform-public-receipt-refresh.service";
export const PUBLIC_REFRESH_UNIT_PATH =
  "/etc/systemd/system/" + PUBLIC_REFRESH_UNIT;
export const PUBLIC_REFRESH_DIR =
  "/opt/kmj-main-platform-public-receipt-refresh";
export const PUBLIC_REFRESH_HELPER =
  PUBLIC_REFRESH_DIR + "/elite_public_receipt_refresh.py";
export const PUBLIC_REFRESH_SHA256 =
  "70d83c8fd45dd0345ca8e325d15f4fbe131f61f5f26a8bb3ecef90597157dc36";
export const PUBLIC_REFRESH_CONFIRMATION = "REFRESH_FIXED_PUBLIC_RECEIPTS";
export const PUBLIC_REFRESH_UNIT_CONTENT =
  "[Unit]\nDescription=KMJ Elite fixed staging public receipt refresh\n[Service]\nType=oneshot\nUser=root\nGroup=root\nWorkingDirectory=/\nExecStart=/usr/bin/python3 -I -B /opt/kmj-main-platform-public-receipt-refresh/elite_public_receipt_refresh.py\nNoNewPrivileges=yes\nProtectSystem=strict\nProtectHome=read-only\nPrivateTmp=yes\nPrivateDevices=yes\nProtectKernelTunables=yes\nProtectKernelModules=yes\nProtectControlGroups=yes\nRestrictSUIDSGID=yes\nLockPersonality=yes\nCapabilityBoundingSet=\nAmbientCapabilities=\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nReadWritePaths=/var/lib/kmj-release-receipts\nInaccessiblePaths=-/etc/kmj-codebridge -/var/backups\nTimeoutStartSec=150\nMemoryMax=134217728\nTasksMax=16\nUMask=0077\n";

const required = {
  LoadState: "loaded",
  FragmentPath: PUBLIC_REFRESH_UNIT_PATH,
  DropInPaths: "",
  NeedDaemonReload: "no",
  User: "root",
  Group: "root",
  NoNewPrivileges: "yes",
  ProtectSystem: "strict",
  ProtectHome: "read-only",
  CapabilityBoundingSet: "",
  AmbientCapabilities: "",
  ReadWritePaths: "/var/lib/kmj-release-receipts",
};
const properties = [
  ...Object.keys(required),
  "ActiveState",
  "Result",
  "ExecMainStatus",
  "ExecMainStartTimestampMonotonic",
];

export function attestPublicReceiptRefresh({ run, lstat, readFile }) {
  const blocked = (reason) => ({
    ready: false,
    reason,
    receiptRefreshVerified: false,
    productionActivation: false,
  });
  try {
    for (const directory of [
      "/",
      "/opt",
      PUBLIC_REFRESH_DIR,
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
    for (const file of [PUBLIC_REFRESH_UNIT_PATH, PUBLIC_REFRESH_HELPER]) {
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
      readFile(PUBLIC_REFRESH_UNIT_PATH) !== PUBLIC_REFRESH_UNIT_CONTENT ||
      createHash("sha256")
        .update(readFile(PUBLIC_REFRESH_HELPER))
        .digest("hex") !== PUBLIC_REFRESH_SHA256
    )
      return blocked("SOURCE_PIN_MISMATCH");
    const output = run(
      "/usr/bin/systemctl",
      [
        "show",
        PUBLIC_REFRESH_UNIT,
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
      productionActivation: false,
    };
  } catch {
    return blocked("FIXED_UNIT_NOT_READY");
  }
}
