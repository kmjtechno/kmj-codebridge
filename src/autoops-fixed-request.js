import { execFile } from "node:child_process";
import { hostname, userInfo } from "node:os";
import { promisify } from "node:util";

const exec = promisify(execFile);
const CONFIRMATION = "RUN_FIXED_KMJ_AUTOOPS_MAINTENANCE";
const PYTHON = "/usr/bin/python3";
const CLIENT = "/usr/local/libexec/kmj-autoops-client.py";
const ARGV = Object.freeze(["-I", "-B", CLIENT]);
const ALLOWED_BLOCKERS = new Set([
  "UNIT_IDENTITY_UNVERIFIED",
  "OWNER_TIMER_NOT_ENABLED",
  "UNIT_USER_MISMATCH",
  "UNIT_NOT_IDLE",
  "PREVIOUS_FAILURE_OWNER_REVIEW",
  "RECENT_RUN_RATE_LIMIT",
  "COMPLETION_NOT_VERIFIED",
  "PEER_NOT_AUTHORIZED",
  "PIN_MISMATCH",
  "HOST_OPERATION_UNVERIFIED",
  "CLIENT_REQUEST_UNVERIFIED",
]);

export function parseAutoOpsFixedReceipt(stdout, exitCode) {
  if (typeof stdout !== "string" || stdout.length > 4096) {
    return { status: "BLOCKED", reason: "RECEIPT_UNVERIFIED" };
  }
  // Exact order and single-line JSON are deliberately required: unlike
  // ordinary JSON.parse, this rejects duplicate keys and extra fields.
  if (
    exitCode === 0 &&
    stdout ===
      '{"status":"FIXED_JOB_COMPLETED","lastRunSucceeded":true,"triggerProven":false,"arbitraryRootAuthorized":false}\n'
  ) {
    return {
      status: "FIXED_JOB_COMPLETED",
      lastRunSucceeded: true,
      triggerProven: false,
      arbitraryRootAuthorized: false,
    };
  }
  const blocked =
    /^\{"status":"BLOCKED","reason":"([A-Z_]+)","lastRunSucceeded":false\}\n$/.exec(
      stdout,
    );
  if (exitCode === 2 && blocked && ALLOWED_BLOCKERS.has(blocked[1])) {
    return { status: "BLOCKED", reason: blocked[1], lastRunSucceeded: false };
  }
  return { status: "BLOCKED", reason: "RECEIPT_UNVERIFIED" };
}

// This is a fixed, owner-enrolled systemd request client, NOT a root shell.
// All host escalation authority remains in the independently pinned socket.
export async function requestAutoOpsFixedMaintenance(
  { device, project, confirmation },
  {
    run = exec,
    platform = process.platform,
    host = hostname(),
    user = null,
  } = {},
) {
  if (
    device !== "kmj-codebridge-elite" ||
    project !== "kmj-codebridge" ||
    confirmation !== CONFIRMATION ||
    platform !== "linux" ||
    host.split(".")[0].toLowerCase() !== "kmj-elite"
  ) {
    return { status: "BLOCKED", reason: "SCOPE_OR_CONFIRMATION_DENIED" };
  }
  try {
    const identity = user ?? userInfo();
    if (identity.username !== "kmjdev" || identity.uid === 0) {
      return { status: "BLOCKED", reason: "CLIENT_IDENTITY_UNVERIFIED" };
    }
    const options = {
      timeout: 215000,
      maxBuffer: 4096,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
    };
    try {
      const { stdout } = await run(PYTHON, [...ARGV], options);
      return parseAutoOpsFixedReceipt(stdout, 0);
    } catch (error) {
      return parseAutoOpsFixedReceipt(error?.stdout, error?.code);
    }
  } catch {
    return { status: "BLOCKED", reason: "CLIENT_REQUEST_UNVERIFIED" };
  }
}
