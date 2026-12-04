import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readOfflineFirstInstallBundle } from "./provision-native-first-install.mjs";
import { fixedDormantFinalizeWorkspace } from "./finalize-native-dormant-runtime.mjs";
import { inspectWindowsNativeFirstActivation } from "../../src/windows-native-msi-admission.js";

const ACCEPTED_OWNER =
  "SUPERVISOR_V2_ACTIVATION_OWNER_TOKEN=VERIFIED\nACTIVATION_VERIFIED=NO\n";
const ACCEPTED_DATABASE =
  "SUPERVISOR_V2_FIXED_MSI_TABLES=VERIFIED\nACTIVATION_VERIFIED=NO\n";
function reject() {
  throw new Error("WINDOWS_NATIVE_ACTIVATION_OWNER_PREFLIGHT_BLOCKED");
}

export function exactNativeActivationReadback(stdout, stderr, status, kind) {
  if (
    status !== 0 ||
    stderr !== "" ||
    !(
      (kind === "owner" && stdout === ACCEPTED_OWNER) ||
      (kind === "database" && stdout === ACCEPTED_DATABASE)
    )
  )
    reject();
  return true;
}

function invokeSignedControl(exe, args, kind) {
  const result = spawnSync(exe, args, {
    windowsHide: true,
    shell: false,
    encoding: "utf8",
    timeout: 10000,
    maxBuffer: 4096,
    env: { SystemRoot: process.env.SystemRoot ?? "C:\\Windows" },
  });
  if (result.error || result.signal) reject();
  return exactNativeActivationReadback(
    result.stdout,
    result.stderr,
    result.status,
    kind,
  );
}

// Read-only. A full owner-approved activation has separate commit and
// rollback gates; this check never calls msiexec or starts the Windows service.
// Source must be from an independently reviewed signed release. No arbitrary
// command, MSI, root path, signer or external network is accepted.
export async function inspectOwnerActivation() {
  if (
    process.platform !== "win32" ||
    process.arch !== "x64" ||
    process.versions.node.split(".")[0] !== "24" ||
    process.argv.length !== 3 ||
    process.argv[2] !== "--owner-inspects-exact-native-first-activation"
  )
    reject();
  const root = fixedDormantFinalizeWorkspace(process.env.ProgramFiles);
  const bundle = readOfflineFirstInstallBundle(
    path.join(root, "downloads", "native-first-install"),
  );
  const receipt = await inspectWindowsNativeFirstActivation(
    root,
    bundle,
    Math.floor(Date.now() / 1000),
  );
  if (
    receipt.eliteSignatureVerified !== true ||
    receipt.exactMsiBytesVerified !== true ||
    receipt.signedNativeImagesVerified !== true ||
    !/^[a-f0-9]{64}$/.test(receipt.journalSha256) ||
    receipt.sequence !== bundle.ownerEvidence.expected.sequence ||
    receipt.revision !== bundle.ownerEvidence.expected.revision ||
    receipt.activationAuthorized !== false
  )
    reject();
  // Source images were byte-for-byte checked against retained signed pair.
  // The native EXE independently verifies the actual elevated enrolled
  // interactive TokenUser and a fixed MSI table allowlist, without mutation.
  const exe = path.join(path.dirname(root), "KMJ", "kmj-supervisorctl.exe");
  invokeSignedControl(
    exe,
    ["attest-activation-owner", receipt.ownerSid],
    "owner",
  );
  invokeSignedControl(exe, ["inspect-bootstrap"], "database");
  console.log(
    JSON.stringify({
      journalSha256: receipt.journalSha256,
      nativePairManifestSha256: receipt.nativePairManifestSha256,
      exactOwnerSidVerified: true,
      exactProtectedMsiTablesVerified: true,
      eliteActivationGrantVerified: true,
      installerExecuted: false,
      activationVerified: false,
      agentHealthVerified: false,
    }),
  );
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  inspectOwnerActivation().catch(() => {
    console.log("WINDOWS_NATIVE_ACTIVATION_OWNER_PREFLIGHT=BLOCKED");
    process.exitCode = 2;
  });
}
