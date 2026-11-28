import fs from "node:fs";
import path from "node:path";
import { inspectWindowsRuntimeArchive } from "./windows-runtime-archive.js";

// Local updater primitive only. The caller must independently verify the
// signed manifest and ACL of the private staging root, hold the updater lock,
// and never expose this path to a gateway caller. No activation or npm here.
export function materializeWindowsRuntimeArchive(
  archive,
  verifiedManifest,
  privateStageRoot,
) {
  const inspected = inspectWindowsRuntimeArchive(archive, verifiedManifest);
  if (
    typeof privateStageRoot !== "string" ||
    !path.isAbsolute(privateStageRoot) ||
    path.resolve(privateStageRoot) !== privateStageRoot
  )
    throw new Error("WINDOWS_UPDATE_STAGE_ROOT_UNTRUSTED");
  for (
    let current = privateStageRoot;
    ;
    current = path.dirname(current)
  ) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("WINDOWS_UPDATE_STAGE_ROOT_UNTRUSTED");
    if (path.dirname(current) === current) break;
  }
  // Reject aliases/junctions in the existing root. The independently
  // protected ACL is required to prevent concurrent replacement after this.
  const canonical = fs.realpathSync.native(privateStageRoot);
  const normalize = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (normalize(canonical) !== normalize(privateStageRoot))
    throw new Error("WINDOWS_UPDATE_STAGE_ROOT_UNTRUSTED");

  // A release marker is written only by the later finalization step.
  if (
    inspected.entries.some(
      (entry) =>
        entry.name.toLowerCase().replace(/\/$/, "") ===
        inspected.root.toLowerCase() + "/.codebridge-release.json",
    )
  )
    throw new Error("WINDOWS_UPDATE_RESERVED_MARKER");

  const stage = fs.mkdtempSync(
    path.join(privateStageRoot, "candidate-" + inspected.revision + "-"),
  );
  let files = 0;
  // The validated archive permits only regular files and directories. The
  // new directory is exclusively owned by this transaction. Never reuse an
  // existing release or follow a link. A partial stage is not an activation;
  // leave it for bounded operator reconciliation, not recursive cleanup.
  for (const entry of inspected.entries) {
    if (entry.name === inspected.root + "/") continue;
    const relative = entry.name
      .slice(inspected.root.length + 1)
      .replace(/\/$/, "");
    const destination = path.join(stage, ...relative.split("/"));
    if (entry.directory) {
      fs.mkdirSync(destination, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, entry.data, { flag: "wx", mode: 0o600 });
      if (!fs.readFileSync(destination).equals(entry.data))
        throw new Error("WINDOWS_UPDATE_STAGE_READBACK_FAILED");
      files++;
    }
  }
  return {
    stage,
    revision: inspected.revision,
    sequence: inspected.sequence,
    files,
    archiveVerified: true,
    materializationVerified: true,
    protectedStageVerified: false,
    runtimePreflightVerified: false,
    activationAttempted: false,
  };
}
