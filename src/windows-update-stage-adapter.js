import fs from "node:fs";
import path from "node:path";
import {
  inspectWindowsSignedFeed,
  stageWindowsSignedRuntime,
} from "./windows-signed-feed.js";
import { withWindowsUpdateLock } from "./windows-update-lock.js";

function workspaceChild(root, name) {
  const child = path.join(root, name);
  const reject = () => {
    throw new Error("WINDOWS_UPDATE_WORKSPACE_UNTRUSTED");
  };
  try {
    const stat = fs.lstatSync(child);
    if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
    const normalize = (value) =>
      process.platform === "win32" ? value.toLowerCase() : value;
    if (normalize(fs.realpathSync.native(child)) !== normalize(child)) reject();
  } catch {
    reject();
  }
  return child;
}

// Local-only staging methods for the existing transaction orchestrator.
// The native wrapper must first verify the fixed root/child ACLs, process
// identity and trusted local state. These methods never credit activation,
// durable reservation, protected-stage ACL evidence or runtime preflight.
export async function prepareLockedWindowsStage(privateRoot, loadTrustedState) {
  if (typeof loadTrustedState !== "function")
    throw new Error("WINDOWS_UPDATE_TRUSTED_STATE_LOADER_REQUIRED");
  return withWindowsUpdateLock(privateRoot, async () => {
    const downloads = workspaceChild(privateRoot, "downloads");
    const stages = workspaceChild(privateRoot, "stages");
    const options = await loadTrustedState();
    const plan = await inspectWindowsSignedFeed(options);
    if (plan.state === "CURRENT_ACCEPTED_REVISION") return plan;
    return stageWindowsSignedRuntime(options, plan, downloads, stages);
  });
}
