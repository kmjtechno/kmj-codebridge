import fs from "node:fs";
import path from "node:path";
import { createHash, createPublicKey } from "node:crypto";
import { enrolledAgentSchema } from "../../src/config.js";
import { requestRenewal } from "../../src/renewal.js";
import { OWNER_ADMIN_RENEWAL_URL } from "../../src/owner-admin-activation.js";

const DEVICE = "kmj-kmj-calibration-studio-desktop-5fvjmet";
const PROJECT = "kmj-calibration-studio";

function requireFact(ok) {
  if (!ok) throw new Error("OWNER_ACTIVATION_PREPARE_DENIED");
}

// The native owner-only wrapper verifies the protected NTFS ACLs and creates
// the two empty staging files with exclusive ownership before calling this
// module. This module never replaces agent.json or restarts the agent.
export async function prepareOwnerActivation({
  configText,
  keysText,
  keysSha256,
  expectedStateDir,
  expectedProjectRoot,
  fetchImpl,
  now,
}) {
  requireFact(
    /^[a-f0-9]{64}$/.test(keysSha256) &&
      createHash("sha256").update(keysText).digest("hex") === keysSha256,
  );
  const cfg = JSON.parse(configText);
  enrolledAgentSchema.parse(cfg);
  requireFact(
    cfg.id === DEVICE &&
      cfg.license.mode === "free" &&
      new URL(cfg.gateway).href === "https://kmjtechno.com/" &&
      cfg.projects.length === 1 &&
      cfg.projects[0].id === PROJECT &&
      path.resolve(cfg.projects[0].root).toLowerCase() ===
        expectedProjectRoot.toLowerCase() &&
      path.resolve(cfg.stateDir).toLowerCase() ===
        expectedStateDir.toLowerCase() &&
      typeof cfg.token === "string" &&
      cfg.token.length >= 32 &&
      cfg.token.length <= 4096 &&
      !cfg.gatewayTokenFile,
  );
  const keys = JSON.parse(keysText);
  requireFact(
    keys &&
      typeof keys === "object" &&
      !Array.isArray(keys) &&
      Object.keys(keys).length >= 1 &&
      Object.keys(keys).length <= 8,
  );
  for (const [kid, pem] of Object.entries(keys)) {
    requireFact(
      /^[A-Za-z0-9_-]{1,128}$/.test(kid) &&
        typeof pem === "string" &&
        pem.startsWith("-----BEGIN PUBLIC KEY-----") &&
        !pem.includes("PRIVATE KEY") &&
        createPublicKey(pem).asymmetricKeyType === "ed25519",
    );
  }
  const renewal = {
    endpoint: OWNER_ADMIN_RENEWAL_URL,
    credential: cfg.token,
    intervalSeconds: 3600,
  };
  const { token, claims } = await requestRenewal(
    renewal,
    keys,
    { tenant: cfg.tenant, device: cfg.id },
    -1,
    { fetch: fetchImpl, now },
  );
  requireFact(
    claims.state === "ACTIVE" &&
      claims.owner_unlimited === true &&
      claims.limits.concurrent_jobs === 16 &&
      claims.limits.devices === 2147483647 &&
      ["read", "write", "execute"].every((f) => claims.features.includes(f)),
  );
  const updated = {
    ...cfg,
    license: {
      mode: "signed",
      tokenFile: path.join(cfg.stateDir, "owner-admin-entitlement.jws"),
      keys,
      renewal,
      fallbackToFree: false,
    },
  };
  enrolledAgentSchema.parse(updated);
  return {
    config: JSON.stringify(updated, null, 2) + "\n",
    token: token + "\n",
  };
}

function writeStage(file, value) {
  const info = fs.lstatSync(file);
  requireFact(info.isFile() && info.nlink === 1 && info.size === 0);
  const fd = fs.openSync(file, "r+");
  try {
    const opened = fs.fstatSync(fd);
    requireFact(
      opened.isFile() &&
        opened.nlink === 1 &&
        opened.size === 0 &&
        opened.ino === info.ino &&
        opened.dev === info.dev,
    );
    fs.writeFileSync(fd, value, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
) {
  try {
    requireFact(process.platform === "win32" && process.argv.length === 7);
    const [cfgFile, keysFile, pin, configStage, leaseStage] =
      process.argv.slice(2);
    const base = path.join(
      process.env.LOCALAPPDATA,
      "KMJ-CodeBridge",
      "private",
      "devices",
      DEVICE,
    );
    const state = path.join(base, "state");
    requireFact(
      path.resolve(cfgFile).toLowerCase() ===
        path.join(base, "agent.json").toLowerCase() &&
        path.dirname(path.resolve(configStage)).toLowerCase() ===
          base.toLowerCase() &&
        path.dirname(path.resolve(leaseStage)).toLowerCase() ===
          state.toLowerCase(),
    );
    const prepared = await prepareOwnerActivation({
      configText: fs.readFileSync(cfgFile, "utf8").replace(/^\uFEFF/, ""),
      keysText: fs.readFileSync(keysFile, "utf8"),
      keysSha256: pin,
      expectedStateDir: state,
      expectedProjectRoot: "D:\\KMJ Calibration Studio",
    });
    writeStage(leaseStage, prepared.token);
    writeStage(configStage, prepared.config);
    console.log("OWNER_SIGNED_STAGE=PASS");
  } catch {
    console.error("OWNER_SIGNED_STAGE=BLOCKED");
    process.exitCode = 2;
  }
}
