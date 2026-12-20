import { execFile } from "node:child_process";
import { hostname } from "node:os";
import { promisify } from "node:util";

const exec = promisify(execFile);
const TIMER = "kmj-autoops.timer";
const SERVICE = "kmj-autoops.service";
const UNIT_DIR = "/etc/systemd/system/";

function properties(raw) {
  const result = new Map();
  for (const line of raw.trim().split("\n")) {
    const index = line.indexOf("=");
    if (index < 1) continue;
    const key = line.slice(0, index);
    if (result.has(key)) throw new Error("DUPLICATE_PROPERTY");
    result.set(key, line.slice(index + 1));
  }
  return result;
}

function positive(value) {
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
}

export function summarizeAutoOps(timerRaw, serviceRaw) {
  const timer = properties(timerRaw);
  const service = properties(serviceRaw);
  const fixedUnits =
    timer.get("LoadState") === "loaded" &&
    service.get("LoadState") === "loaded" &&
    timer.get("FragmentPath") === UNIT_DIR + TIMER &&
    service.get("FragmentPath") === UNIT_DIR + SERVICE;
  const timerActive =
    fixedUnits &&
    timer.get("ActiveState") === "active" &&
    timer.get("UnitFileState") === "enabled";
  const completed =
    fixedUnits &&
    service.get("Result") === "success" &&
    service.get("ExecMainCode") === "1" &&
    service.get("ExecMainStatus") === "0" &&
    positive(service.get("ExecMainStartTimestampMonotonic")) &&
    positive(service.get("ExecMainExitTimestampMonotonic")) &&
    BigInt(service.get("ExecMainExitTimestampMonotonic")) >=
      BigInt(service.get("ExecMainStartTimestampMonotonic")) &&
    service.get("ActiveState") === "inactive";
  return {
    status:
      timerActive && completed
        ? "FIXED_MAINTENANCE_ACTIVE"
        : fixedUnits
          ? "NOT_VERIFIED"
          : "UNIT_IDENTITY_UNVERIFIED",
    timerActive,
    lastRunSucceeded: completed,
    scheduledTriggerVerified: false,
    privilegedExecutionAuthorized: false,
    source: "LOCAL_SYSTEMD_READBACK",
  };
}

async function read(unit, fields) {
  const { stdout } = await exec(
    "/usr/bin/systemctl",
    ["show", "--no-pager", ...fields.map((v) => "-p" + v), unit],
    {
      encoding: "utf8",
      timeout: 2500,
      maxBuffer: 8192,
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8" },
    },
  );
  return stdout;
}

// No supervisor, sudo, caller-selected unit, path, shell or mutation.
export async function readEliteAutoOps(device, project) {
  if (
    device !== "kmj-codebridge-elite" ||
    project !== "kmj-codebridge" ||
    process.platform !== "linux" ||
    hostname().split(".")[0].toLowerCase() !== "kmj-elite"
  )
    return null;
  try {
    const [timer, service] = await Promise.all([
      read(TIMER, [
        "LoadState",
        "FragmentPath",
        "ActiveState",
        "UnitFileState",
      ]),
      read(SERVICE, [
        "LoadState",
        "FragmentPath",
        "ActiveState",
        "Result",
        "ExecMainCode",
        "ExecMainStatus",
        "ExecMainStartTimestampMonotonic",
        "ExecMainExitTimestampMonotonic",
      ]),
    ]);
    return summarizeAutoOps(timer, service);
  } catch {
    return {
      status: "READBACK_UNAVAILABLE",
      timerActive: null,
      lastRunSucceeded: null,
      scheduledTriggerVerified: false,
      privilegedExecutionAuthorized: false,
      source: "LOCAL_SYSTEMD_READBACK",
    };
  }
}
