#!/usr/bin/env node
// Owner-local fixed first-install post-provisioning step. This finalizes the
// retained signed runtime source/marker, not the SCM service or agent process.
// Run only from an independently trusted, reviewed Node 24 installation.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readOfflineFirstInstallBundle } from "./provision-native-first-install.mjs";
import { finalizeWindowsDormantRuntime } from "../../src/windows-dormant-runtime-finalize.js";
import { inspectWindowsNativeWorkspace } from "../../src/windows-native-journal-flush.js";
import { readWindowsUpdateJournalFile } from "../../src/windows-update-journal-storage.js";

function reject() {
  throw new Error("WINDOWS_DORMANT_FINALIZE_ENTRYPOINT_UNVERIFIED");
}

export function fixedDormantFinalizeWorkspace(programFiles) {
  if (
    typeof programFiles !== "string" ||
    !path.win32.isAbsolute(programFiles) ||
    !/^[A-Za-z]:\\\\/.test(programFiles) ||
    path.win32.resolve(programFiles) !== programFiles ||
    !programFiles.endsWith("Program Files")
  )
    reject();
  return path.win32.join(programFiles, "KMJ-CodeBridge-SignedUpdate");
}

export async function main() {
  if (
    process.platform !== "win32" ||
    process.arch !== "x64" ||
    process.versions.node.split(".")[0] !== "24" ||
    process.argv.length !== 3 ||
    process.argv[2] !== "--owner-approves-retained-runtime-finalization"
  )
    reject();
  const root = fixedDormantFinalizeWorkspace(process.env.ProgramFiles);
  inspectWindowsNativeWorkspace(root);
  const evidence = readOfflineFirstInstallBundle(
    path.join(root, "downloads", "native-first-install"),
  );
  // The expected journal is the one guarded by the signed initial genesis
  // readback, not a caller-supplied path, release, or sequence number.
  const expected = readWindowsUpdateJournalFile(root);
  const receipt = await finalizeWindowsDormantRuntime(
    root,
    evidence,
    expected.sha256,
  );
  console.log(JSON.stringify(receipt));
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main().catch(() => {
    console.log("WINDOWS_DORMANT_RUNTIME_FINALIZATION=BLOCKED");
    process.exitCode = 2;
  });
}
