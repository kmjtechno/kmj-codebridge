// Owner-local staging entrypoint for a preexisting enrolled Windows 10/11 PC.
// It never installs a lease, edits agent.json, restarts a service or generates
// new device grants. A separately reviewed native PowerShell wrapper MUST
// precreate exact private, owner-ACL-protected empty stage files and attest
// the running process and signed-runtime provenance before invoking this.
import fs from "node:fs";
import path from "node:path";
import { prepareUniversalWindowsOwnerStage } from "../../src/windows-owner-signed-stage.js";
import { verifyInstalledSignedRuntime } from "./prepare-p520-owner-activation.mjs";

function denied() {
  throw new Error("WINDOWS_OWNER_STAGE_DENIED");
}

// Path and held-handle validation is necessary but not sufficient for
// Windows NTFS owner/DACL verification, which belongs to the trusted wrapper.
export function writePrecreatedOwnerStage(file, directory, content) {
  if (
    typeof file !== "string" ||
    typeof directory !== "string" ||
    typeof content !== "string" ||
    Buffer.byteLength(content, "utf8") === 0 ||
    Buffer.byteLength(content, "utf8") > 256 * 1024 ||
    !path.isAbsolute(file) ||
    !path.isAbsolute(directory) ||
    path.dirname(path.resolve(file)) !== path.resolve(directory)
  )
    denied();

  const before = fs.lstatSync(file);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1 ||
    before.size !== 0
  )
    denied();
  const fd = fs.openSync(
    file,
    fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0),
  );
  try {
    const held = fs.fstatSync(fd);
    if (
      !held.isFile() ||
      held.nlink !== 1 ||
      held.size !== 0 ||
      held.ino !== before.ino ||
      held.dev !== before.dev
    )
      denied();
    fs.writeFileSync(fd, content, "utf8");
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
    if (
      process.platform !== "win32" ||
      process.argv.length !== 15 ||
      typeof process.env.LOCALAPPDATA !== "string" ||
      typeof process.env.COMPUTERNAME !== "string"
    )
      denied();

    const [
      configPath,
      keysPath,
      keysSha256,
      configSha256,
      configStage,
      leaseStage,
      runtime,
      reviewedRevision,
      releaseKeyPath,
      deviceId,
      tenantId,
      projectId,
      projectRoot,
    ] = process.argv.slice(2);

    const base = path.join(
      process.env.LOCALAPPDATA,
      "KMJ-CodeBridge",
      "private",
      "devices",
      deviceId,
    );
    const state = path.join(base, "state");
    if (
      path.resolve(configPath).toLowerCase() !==
        path.join(base, "agent.json").toLowerCase() ||
      path.resolve(keysPath).toLowerCase() !==
        path.join(base, "owner-public-keys.json").toLowerCase() ||
      path.resolve(releaseKeyPath).toLowerCase() !==
        path.join(base, "trusted-stable-release-key.pem").toLowerCase() ||
      path.dirname(path.resolve(configStage)).toLowerCase() !==
        base.toLowerCase() ||
      path.dirname(path.resolve(leaseStage)).toLowerCase() !==
        state.toLowerCase()
    )
      denied();

    // P520 module exports a reusable, device-neutral signed archive verifier.
    // Its trusted Elite public-key fingerprint and fixed stable feed remain
    // unchanged, and every installed runtime byte must match that archive.
    await verifyInstalledSignedRuntime({
      runtime,
      revision: reviewedRevision,
      releaseKey: fs.readFileSync(releaseKeyPath, "utf8"),
      workDir: state,
    });

    const staged = await prepareUniversalWindowsOwnerStage({
      configText: fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""),
      configSha256,
      keysText: fs.readFileSync(keysPath, "utf8"),
      keysSha256,
      attested: {
        hostName: process.env.COMPUTERNAME,
        deviceId,
        tenantId,
        projectId,
        projectRoot,
        stateDir: state,
      },
    });
    // All files must already be private, empty and owned by the trusted
    // wrapper. No paths or credentials appear in the bounded result.
    writePrecreatedOwnerStage(leaseStage, state, staged.token);
    writePrecreatedOwnerStage(configStage, base, staged.config);
    console.log("WINDOWS_OWNER_SIGNED_STAGE=PASS");
    console.log("AGENT_CONFIG_COMMITTED=NO");
    console.log("AGENT_RESTARTED=NO");
    console.log("SECRET_OUTPUT=NONE");
  } catch {
    console.error("WINDOWS_OWNER_SIGNED_STAGE=BLOCKED");
    console.error("SECRET_OUTPUT=NONE");
    process.exitCode = 2;
  }
}
