import fs from "node:fs";
import path from "node:path";
import {
  inspectWindowsSignedFeed,
  prepareWindowsNativeSignedPair,
  stageWindowsNativeSignedOfflineRuntime,
  stageWindowsSignedOfflineRuntime,
  stageWindowsSignedRuntime,
} from "./windows-signed-feed.js";
import {
  assertWindowsUpdateLockHeld,
  withWindowsUpdateLock,
} from "./windows-update-lock.js";
import { readWindowsUpdateJournalFile } from "./windows-update-journal-storage.js";
import { stageWindowsNativePairUnderLock } from "./windows-native-pair-stage.js";
import { nativePairHealthMatches } from "./windows-update-recovery.js";
import {
  flushWindowsJournalSnapshot,
  inspectWindowsNativeWorkspace,
  inspectWindowsNativeCandidate,
} from "./windows-native-journal-flush.js";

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

// Bind the staging transaction to the existing protected journal and a
// fresh independently observed running process. The native local caller
// must admit ACLs before invoking this entrypoint. No caller-provided
// sequence floor, task activation, journal mutation or recovery action.
export async function prepareJournalBoundWindowsStage(
  privateRoot,
  loadTrustedContext,
) {
  return prepareJournalBoundStage(privateRoot, loadTrustedContext, false);
}

// Separate opt-in local entrypoint. Keep the existing source-only path
// unchanged. Never accept this mode from a remote gateway request.
export async function prepareJournalBoundWindowsOfflineStage(
  privateRoot,
  loadTrustedContext,
) {
  return prepareJournalBoundStage(privateRoot, loadTrustedContext, true);
}

// Owner-local native staging entrypoint. The trusted caller still independently
// admits the installed Node/npm distribution and authenticated process health.
// Native ACLs are checked before staging and the signed candidate is inspected
// again while the same exclusive journal lock is held. No process activation.
export async function prepareNativeJournalBoundWindowsOfflineStage(
  privateRoot,
  loadTrustedContext,
) {
  inspectWindowsNativeWorkspace(privateRoot);
  return prepareJournalBoundStage(privateRoot, loadTrustedContext, true, true);
}

// Used by the owner-local transaction adapter after taking the SAME lock.
// A path, a stale directory or a fabricated object cannot authorize staging.
export async function prepareNativeJournalBoundWindowsOfflineStageUnderLock(
  privateRoot,
  loadTrustedContext,
  capability,
) {
  assertWindowsUpdateLockHeld(privateRoot, capability);
  inspectWindowsNativeWorkspace(privateRoot);
  return prepareJournalBoundStage(
    privateRoot,
    loadTrustedContext,
    true,
    true,
    capability,
  );
}

// Complete signed component staging for the future native transaction
// adapter. Keep legacy runtime-only callers unchanged. No activation.
export async function prepareNativeWindowsPairAndRuntimeUnderLock(
  privateRoot,
  loadTrustedContext,
  capability,
) {
  assertWindowsUpdateLockHeld(privateRoot, capability);
  inspectWindowsNativeWorkspace(privateRoot);
  return prepareJournalBoundStage(
    privateRoot,
    loadTrustedContext,
    true,
    true,
    capability,
    true,
  );
}

// The source-only form is also useful to local callers composing a single
// transaction. It never asserts native ACL or runtime preflight evidence.
export async function prepareJournalBoundWindowsStageUnderLock(
  privateRoot,
  loadTrustedContext,
  capability,
) {
  assertWindowsUpdateLockHeld(privateRoot, capability);
  return prepareJournalBoundStage(
    privateRoot,
    loadTrustedContext,
    false,
    false,
    capability,
  );
}

async function prepareJournalBoundStage(
  privateRoot,
  loadTrustedContext,
  offline,
  native = false,
  heldCapability,
  nativePair = false,
) {
  if (typeof loadTrustedContext !== "function")
    throw new Error("WINDOWS_UPDATE_TRUSTED_STATE_LOADER_REQUIRED");
  const run = async (capability) => {
    assertWindowsUpdateLockHeld(privateRoot, capability);
    const downloads = workspaceChild(privateRoot, "downloads");
    const stages = workspaceChild(privateRoot, "stages");
    if (offline) workspaceChild(privateRoot, "npm-cache");
    const before = readWindowsUpdateJournalFile(privateRoot);
    const row = before.row;
    if (row.state !== "READY")
      throw new Error("WINDOWS_UPDATE_JOURNAL_RECONCILIATION_REQUIRED");
    if (native) inspectWindowsNativeWorkspace(privateRoot);
    const context = await loadTrustedContext();
    const health = context?.health;
    if (
      health?.authenticated !== true ||
      health.processIdentityVerified !== true ||
      health.catalogVerified !== true ||
      health.freshObservationVerified !== true ||
      health.admissionOpen !== true ||
      health.admissionClosed !== false ||
      !Number.isSafeInteger(health.activeJobs) ||
      health.activeJobs < 0 ||
      !Number.isSafeInteger(health.queuedJobs) ||
      health.queuedJobs < 0 ||
      health.device !== row.device ||
      health.project !== row.project ||
      health.revision !== row.active.revision ||
      health.sequence !== row.active.sequence ||
      !nativePairHealthMatches(health, row.active)
    )
      throw new Error("WINDOWS_UPDATE_JOURNAL_HEALTH_MISMATCH");
    const unchanged = () => {
      assertWindowsUpdateLockHeld(privateRoot, capability);
      const observed = readWindowsUpdateJournalFile(privateRoot);
      if (observed.sha256 !== before.sha256)
        throw new Error("WINDOWS_UPDATE_JOURNAL_CHANGED");
    };
    unchanged();
    // Authenticated busy observations are ordinary scheduler deferrals,
    // not failed transactions. No feed, archive or npm work has begun.
    // Returning normally releases only this tick's exclusive lock.
    if (health.activeJobs > 0 || health.queuedJobs > 0) {
      return {
        state:
          health.activeJobs > 0
            ? "DEFERRED_ACTIVE_JOBS"
            : "DEFERRED_QUEUED_JOBS",
        sequence: row.active.sequence,
        revision: row.active.revision,
        journalSnapshotSha256: before.sha256,
        journalScopeMatched: true,
        journalDurabilityVerified: false,
        protectedStageVerified: false,
        runtimePreflightVerified: false,
        activationAttempted: false,
      };
    }
    if (native) {
      flushWindowsJournalSnapshot(privateRoot, before.sha256);
      unchanged();
    }
    const options = {
      trustedPublicKeyPem: context.trustedPublicKeyPem,
      accepted: row.active,
      runningRevision: health.revision,
    };
    const plan = await inspectWindowsSignedFeed(options);
    unchanged();
    let staged = plan;
    if (plan.state !== "CURRENT_ACCEPTED_REVISION") {
      if (native) {
        staged = await stageWindowsNativeSignedOfflineRuntime(
          options,
          plan,
          privateRoot,
        );
      } else {
        staged = offline
          ? await stageWindowsSignedOfflineRuntime(options, plan, privateRoot)
          : await stageWindowsSignedRuntime(options, plan, downloads, stages);
      }
    }
    unchanged();
    let nativeStage = {};
    let pairStage = {};
    let nativeRuntimeCandidateName;
    if (native && plan.state === "NEW_SIGNED_RELEASE_CANDIDATE") {
      const candidateName = path.basename(staged.stage ?? "");
      if (
        staged.stage !== path.join(stages, candidateName) ||
        !candidateName.startsWith("candidate-" + plan.revision + "-") ||
        staged.revision !== plan.revision ||
        staged.sequence !== plan.sequence ||
        staged.archiveVerified !== true ||
        staged.postInstallSourceVerified !== true ||
        staged.dependencyInventoryVerified !== true ||
        staged.dependencyContentVerified !== true ||
        staged.runtimeImportsVerified !== true ||
        staged.protectedStageVerified !== true
      )
        throw new Error("WINDOWS_NATIVE_STAGE_CONTENT_UNVERIFIED");
      nativeStage = inspectWindowsNativeCandidate(privateRoot, candidateName);
      if (nativePair) nativeRuntimeCandidateName = candidateName;
      if (nativePair) {
        const pair = await prepareWindowsNativeSignedPair(
          options,
          plan,
          downloads,
        );
        unchanged();
        pairStage = stageWindowsNativePairUnderLock(
          privateRoot,
          capability,
          plan,
          pair,
          options.trustedPublicKeyPem,
        );
        unchanged();
      }
      flushWindowsJournalSnapshot(privateRoot, before.sha256);
      unchanged();
    }
    return {
      ...staged,
      ...nativeStage,
      ...pairStage,
      ...(nativeRuntimeCandidateName ? { nativeRuntimeCandidateName } : {}),
      journalSnapshotSha256: before.sha256,
      journalScopeMatched: true,
      journalDurabilityVerified: false,
      protectedStageVerified: nativeStage.stageAclSnapshotVerified === true,
      runtimePreflightVerified: false,
      activationAttempted: false,
    };
  };
  if (heldCapability !== undefined) return run(heldCapability);
  return withWindowsUpdateLock(privateRoot, run);
}
