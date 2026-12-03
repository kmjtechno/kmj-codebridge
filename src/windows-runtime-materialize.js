import fs from "node:fs";
import path from "node:path";
import { inspectWindowsRuntimeArchive } from "./windows-runtime-archive.js";
import { windowsReleaseMarkerBytes } from "./windows-reserved-release-marker.js";

// Local only: caller holds the updater lock and independently verifies ACLs.
// Re-read the complete tree before dependency installation. No symlink,
// hardlink, unexpected file or case alias may stand in for signed source.
// This is not native ACL verification, process health or activation.
function assertNoReleaseMarker(inspected) {
  // A release marker is written only by the later finalization step.
  if (
    inspected.entries.some(
      (entry) =>
        entry.name.toLowerCase().replace(/\/$/, "") ===
        inspected.root.toLowerCase() + "/.codebridge-release.json",
    )
  )
    throw new Error("WINDOWS_UPDATE_RESERVED_MARKER");
}

function verifyStageTree(
  inspected,
  stage,
  afterInstall = false,
  expectedMarker,
) {
  const reject = () => {
    throw new Error("WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH");
  };
  const expected = new Map();
  for (const entry of inspected.entries) {
    if (entry.name === inspected.root + "/") continue;
    const relative = entry.name
      .slice(inspected.root.length + 1)
      .replace(/\/$/, "");
    for (let parent = path.posix.dirname(relative); parent !== ".";) {
      if (!expected.has(parent)) expected.set(parent, null);
      parent = path.posix.dirname(parent);
    }
    expected.set(relative, entry.directory ? null : entry.data);
  }
  if (
    afterInstall &&
    [...expected.keys()].some(
      (key) => key.split("/")[0].toLowerCase() === "node_modules",
    )
  )
    reject();
  if (expectedMarker) expected.set(".codebridge-release.json", expectedMarker);
  let dependencyRootSeen = false;
  const stack = [{ directory: stage, relative: "" }];
  const rootStat = fs.lstatSync(stage);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) reject();
  let seen = 0;
  while (stack.length) {
    const { directory, relative } = stack.pop();
    const handle = fs.opendirSync(directory);
    try {
      for (let item = handle.readSync(); item; item = handle.readSync()) {
        const key = relative ? relative + "/" + item.name : item.name;
        if (afterInstall && key === "node_modules") {
          const stat = fs.lstatSync(path.join(stage, key));
          if (
            dependencyRootSeen ||
            !stat.isDirectory() ||
            stat.isSymbolicLink()
          )
            reject();
          dependencyRootSeen = true;
          continue;
        }
        if (!expected.has(key) || ++seen > expected.size) reject();
        const target = path.join(directory, item.name);
        const stat = fs.lstatSync(target);
        const bytes = expected.get(key);
        if (stat.isSymbolicLink()) reject();
        if (bytes === null) {
          if (!stat.isDirectory()) reject();
          stack.push({ directory: target, relative: key });
        } else {
          if (
            !stat.isFile() ||
            stat.nlink !== 1 ||
            stat.size !== bytes.length ||
            !fs.readFileSync(target).equals(bytes)
          )
            reject();
        }
      }
    } finally {
      handle.closeSync();
    }
  }
  if (seen !== expected.size || (afterInstall && !dependencyRootSeen)) reject();
  return { sourceTreeVerified: true, objects: seen };
}

// Re-inspection is read-only and must run under the same trusted local
// transaction lock, prior to npm or other writes into the candidate.
function verifyExistingStage(
  archive,
  verifiedManifest,
  stage,
  afterInstall,
  expectedMarker,
) {
  const inspected = inspectWindowsRuntimeArchive(archive, verifiedManifest);
  assertNoReleaseMarker(inspected);
  const candidateName = new RegExp(
    "^candidate-" + inspected.revision + "-[A-Za-z0-9]{6}$",
  );
  if (
    typeof stage !== "string" ||
    !path.isAbsolute(stage) ||
    path.resolve(stage) !== stage ||
    path.basename(stage).length !== 57 ||
    !candidateName.test(path.basename(stage))
  )
    throw new Error("WINDOWS_UPDATE_STAGE_ROOT_UNTRUSTED");
  for (let current = stage; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("WINDOWS_UPDATE_STAGE_ROOT_UNTRUSTED");
    if (path.dirname(current) === current) break;
  }
  const canonical = fs.realpathSync.native(stage);
  const normalize = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (normalize(canonical) !== normalize(stage))
    throw new Error("WINDOWS_UPDATE_STAGE_ROOT_UNTRUSTED");
  return {
    ...verifyStageTree(inspected, stage, afterInstall, expectedMarker),
    revision: inspected.revision,
    sequence: inspected.sequence,
    protectedStageVerified: false,
    runtimePreflightVerified: false,
    activationAttempted: false,
  };
}

export function verifyWindowsStagedSource(archive, verifiedManifest, stage) {
  return verifyExistingStage(archive, verifiedManifest, stage, false);
}

// The sole permitted derived root is the exact top-level node_modules
// directory. Its inventory and content need separate verification under
// the native protected lock. Never grant runtime or activation credit here.
export function verifyWindowsPostInstallSource(
  archive,
  verifiedManifest,
  stage,
) {
  return {
    ...verifyExistingStage(archive, verifiedManifest, stage, true),
    postInstallSourceVerified: true,
    dependencyContentVerified: false,
    dependencyInventoryVerified: false,
  };
}

// Finalized source requires the exact marker as well as every signed source
// file. It is not permitted to ignore any extra marker or use it to choose
// a release. The caller independently binds identity to the journal.
export function verifyWindowsFinalizedSource(
  archive,
  verifiedManifest,
  stage,
  identity,
) {
  if (
    identity?.sequence !== verifiedManifest.sequence ||
    identity.revision !== verifiedManifest.revision ||
    identity.archiveSha256 !== verifiedManifest.sha256 ||
    identity.archiveBytes !== verifiedManifest.bytes ||
    !/^[a-f0-9]{64}$/.test(identity.manifestSha256 ?? "") ||
    !/^[a-f0-9]{64}$/.test(identity.nativePairManifestSha256 ?? "") ||
    !/^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(
      identity.nativePairCandidateName ?? "",
    ) ||
    !identity.nativePairCandidateName.startsWith(
      "candidate-" + identity.revision + "-",
    ) ||
    identity.nativeRuntimeCandidateName !== path.basename(stage) ||
    identity.nativePairCandidateName.toLowerCase() ===
      identity.nativeRuntimeCandidateName.toLowerCase()
  )
    throw new Error("WINDOWS_UPDATE_STAGE_IDENTITY_UNVERIFIED");
  return {
    ...verifyExistingStage(
      archive,
      verifiedManifest,
      stage,
      true,
      windowsReleaseMarkerBytes(identity),
    ),
    finalizedMarkerVerified: true,
    postInstallSourceVerified: true,
    dependencyContentVerified: false,
    dependencyInventoryVerified: false,
  };
}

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
  for (let current = privateStageRoot; ; current = path.dirname(current)) {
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

  assertNoReleaseMarker(inspected);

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
  const readback = verifyStageTree(inspected, stage);
  return {
    ...readback,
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
