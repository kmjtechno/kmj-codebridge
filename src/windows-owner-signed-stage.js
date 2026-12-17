// Source-only signed owner-plan staging contract for any *existing enrolled*
// Windows 10/11 PC. The separately reviewed native owner-local wrapper must
// attest the exact ACL-protected enrollment, signed installed runtime and
// immutable config readback BEFORE calling this function. This module never
// signs a lease, writes a file, starts a service or grants an execution slot.
import path from "node:path";
import { createHash, createPublicKey } from "node:crypto";
import { enrolledAgentSchema } from "./config.js";
import { requestRenewal } from "./renewal.js";
import { OWNER_ADMIN_RENEWAL_URL } from "./owner-admin-activation.js";

const MAX_CONFIG = 256 * 1024;
const MAX_KEYS = 32 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const HOST = /^[A-Za-z0-9_.-]{1,63}$/;
const GATEWAY = "https://kmjtechno.com/";

function deny() {
  throw new Error("WINDOWS_OWNER_SIGNED_STAGE_DENIED");
}

function exactWindowsPath(value) {
  if (
    typeof value !== "string" ||
    value.length < 4 ||
    value.length > 260 ||
    !/^[A-Za-z]:\\/.test(value) ||
    value.includes("/") ||
    /[<>:"|?*\u0000-\u001f]/.test(value.slice(2)) ||
    value.split("\\").some((part) => part === "." || part === "..")
  )
    return false;
  return path.win32.normalize(value) === value;
}

function outsideProject(project, state) {
  const relative = path.win32.relative(project, state);
  return (
    relative !== "" &&
    (relative === ".." ||
      relative.startsWith(".." + path.win32.sep) ||
      path.win32.isAbsolute(relative))
  );
}

function hostSuffix(hostName) {
  if (typeof hostName !== "string" || !HOST.test(hostName)) deny();
  return hostName
    .replace(/[^A-Za-z0-9_-]/g, "-")
    .toLowerCase()
    .slice(0, 40);
}

// All attested values are required to come from a separate owner-local
// native observation of the exact already-approved agent; caller-provided
// network metadata, paths and browser claims are never accepted as authority.
export async function prepareUniversalWindowsOwnerStage({
  configText,
  configSha256,
  keysText,
  keysSha256,
  attested,
  fetchImpl,
  now,
} = {}) {
  if (
    typeof configText !== "string" ||
    Buffer.byteLength(configText) > MAX_CONFIG ||
    typeof keysText !== "string" ||
    Buffer.byteLength(keysText) > MAX_KEYS ||
    !SHA256.test(configSha256) ||
    !SHA256.test(keysSha256) ||
    createHash("sha256").update(configText).digest("hex") !== configSha256 ||
    createHash("sha256").update(keysText).digest("hex") !== keysSha256 ||
    !attested ||
    typeof attested !== "object" ||
    Array.isArray(attested) ||
    !ID.test(attested.deviceId ?? "") ||
    !ID.test(attested.tenantId ?? "") ||
    !ID.test(attested.projectId ?? "") ||
    !exactWindowsPath(attested.projectRoot) ||
    !exactWindowsPath(attested.stateDir)
  )
    deny();
  let config;
  let keys;
  try {
    // Validate the original enrolled bytes but do not replace them with
    // schema-defaulted objects. Existing project grants and optional
    // command profiles must be preserved exactly in the staged config.
    config = JSON.parse(configText);
    enrolledAgentSchema.parse(config);
    keys = JSON.parse(keysText);
  } catch {
    deny();
  }
  if (
    !keys ||
    typeof keys !== "object" ||
    Array.isArray(keys) ||
    Object.keys(keys).length < 1 ||
    Object.keys(keys).length > 8
  )
    deny();
  for (const [kid, keyText] of Object.entries(keys)) {
    if (
      !/^[A-Za-z0-9_-]{1,128}$/.test(kid) ||
      typeof keyText !== "string" ||
      !keyText.startsWith("-----BEGIN PUBLIC KEY-----") ||
      keyText.includes("PRIVATE KEY")
    )
      deny();
    try {
      if (createPublicKey(keyText).asymmetricKeyType !== "ed25519") deny();
    } catch {
      deny();
    }
  }
  const suffix = hostSuffix(attested.hostName);
  const stateSuffix =
    "\\KMJ-CodeBridge\\private\\devices\\" + attested.deviceId + "\\state";
  if (
    !config ||
    config.id !== attested.deviceId ||
    config.tenant !== attested.tenantId ||
    !config.id.toLowerCase().endsWith("-" + suffix) ||
    config.gateway !== GATEWAY ||
    config.license.mode !== "free" ||
    typeof config.token !== "string" ||
    config.token.length < 32 ||
    config.token.length > 4096 ||
    config.gatewayTokenFile !== undefined ||
    !Array.isArray(config.projects) ||
    config.projects.length !== 1 ||
    config.projects[0].id !== attested.projectId ||
    !exactWindowsPath(config.projects[0].root) ||
    !exactWindowsPath(config.stateDir) ||
    config.projects[0].root.toLowerCase() !==
      attested.projectRoot.toLowerCase() ||
    config.stateDir.toLowerCase() !== attested.stateDir.toLowerCase() ||
    !config.stateDir.toLowerCase().endsWith(stateSuffix.toLowerCase()) ||
    !outsideProject(config.projects[0].root, config.stateDir)
  )
    deny();

  // This endpoint verifies the existing device credential and returns a
  // genuine tenant/device-bound, Ed25519-signed owner-plan lease.
  // No local/self-signed trial, free-mode shortcut or inferred four slots.
  const renewal = {
    endpoint: OWNER_ADMIN_RENEWAL_URL,
    credential: config.token,
    intervalSeconds: 3600,
  };
  let token;
  let claims;
  try {
    ({ token, claims } = await requestRenewal(
      renewal,
      keys,
      { tenant: config.tenant, device: config.id },
      -1,
      { fetch: fetchImpl, now },
    ));
  } catch {
    deny();
  }
  if (
    claims?.state !== "ACTIVE" ||
    claims.owner_unlimited !== true ||
    claims.limits?.concurrent_jobs !== 16 ||
    claims.limits?.devices !== 2147483647 ||
    !["read", "write", "execute"].every((f) => claims.features?.includes(f))
  )
    deny();

  const updated = {
    ...config,
    license: {
      mode: "signed",
      tokenFile: path.win32.join(
        config.stateDir,
        "owner-admin-entitlement.jws",
      ),
      keys,
      renewal,
      fallbackToFree: false,
    },
  };
  try {
    enrolledAgentSchema.parse(updated);
  } catch {
    deny();
  }
  return {
    // Sensitive bytes remain with the owner-local native staging caller.
    // The standalone module never prints, installs, restarts or publishes.
    config: JSON.stringify(updated, null, 2) + "\n",
    token: token + "\n",
  };
}
