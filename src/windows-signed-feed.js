import { createHash, createPublicKey } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  downloadPinnedHttpsBytes,
  downloadVerifiedReleaseArchive,
  releaseManifestSchema,
  verifyReleaseManifest,
  verifyReleaseArchive,
} from "./update.js";
import { inspectWindowsRuntimeArchive } from "./windows-runtime-archive.js";
import { fetchWindowsNativeSignedPair } from "./windows-native-pair-feed.js";
import { checkWindowsSignedSourceSyntax } from "./windows-source-syntax.js";
import { installWindowsOfflineDependencies } from "./windows-offline-dependencies.js";
import { verifyWindowsOfflineCache } from "./windows-offline-cache.js";
import { verifyWindowsInstalledRuntimeImports } from "./windows-runtime-import-preflight.js";
import { writeWindowsReservedReleaseMarker } from "./windows-reserved-release-marker.js";
import { assertWindowsUpdateLockHeld } from "./windows-update-lock.js";
import { readWindowsNativeRetainedIdentities } from "./windows-update-journal-storage.js";
import {
  inspectWindowsNativeCandidate,
  inspectWindowsNativeWorkspace,
} from "./windows-native-journal-flush.js";
import {
  materializeWindowsRuntimeArchive,
  verifyWindowsStagedSource,
} from "./windows-runtime-materialize.js";

const FEED = "https://kmjtechno.com/codebridge/releases/stable";
const OWNER_KEY_ID = "kmj-release-2026";
const OWNER_FINGERPRINT =
  "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const SHA = /^[a-f0-9]{40}$/;

function blocked(code) {
  throw new Error(code);
}

function checkState(accepted, runningRevision) {
  if (
    !accepted ||
    !Number.isSafeInteger(accepted.sequence) ||
    accepted.sequence < 1 ||
    typeof accepted.revision !== "string" ||
    !SHA.test(accepted.revision) ||
    typeof runningRevision !== "string" ||
    !SHA.test(runningRevision)
  )
    blocked("WINDOWS_UPDATE_TRUSTED_BASELINE_REQUIRED");
}

// A pure decision after signature verification. This is not an activation
// receipt or an authorization to write the Windows updater watermark.
export function planVerifiedWindowsRelease(
  manifest,
  { accepted, runningRevision, nodeMajor },
) {
  checkState(accepted, runningRevision);
  const verified = releaseManifestSchema.parse(manifest);
  const archive =
    FEED +
    "/" +
    verified.revision +
    "/kmj-codebridge-" +
    verified.version +
    "-" +
    verified.revision.slice(0, 12) +
    ".tar.gz";
  if (
    verified.channel !== "stable" ||
    verified.keyId !== OWNER_KEY_ID ||
    verified.archive !== archive ||
    verified.nodeMajor !== nodeMajor
  )
    blocked("WINDOWS_UPDATE_CHANNEL_OR_RUNTIME_REJECTED");
  if (verified.sequence < accepted.sequence)
    blocked("WINDOWS_UPDATE_SEQUENCE_REPLAY");
  if (
    verified.sequence === accepted.sequence &&
    verified.revision !== accepted.revision
  )
    blocked("WINDOWS_UPDATE_SEQUENCE_COLLISION");
  // The protected journal cannot reserve a new sequence for an already
  // accepted source revision. Reject before archive download or staging.
  if (
    verified.sequence > accepted.sequence &&
    verified.revision === accepted.revision
  )
    blocked("WINDOWS_UPDATE_REVISION_REPLAY");
  if (runningRevision !== accepted.revision)
    blocked("WINDOWS_UPDATE_BASELINE_RECONCILIATION_REQUIRED");
  return {
    state:
      verified.sequence === accepted.sequence
        ? "CURRENT_ACCEPTED_REVISION"
        : "NEW_SIGNED_RELEASE_CANDIDATE",
    sequence: verified.sequence,
    revision: verified.revision,
    runningRevision,
    archiveSha256: verified.sha256,
    archiveBytes: verified.bytes,
    activationAttempted: false,
    archiveVerified: false,
    healthyActivationVerified: false,
  };
}

function ownerPublicKey(pem) {
  if (
    typeof pem !== "string" ||
    pem.length > 8192 ||
    !pem.startsWith("-----BEGIN PUBLIC KEY-----") ||
    pem.includes("PRIVATE KEY")
  )
    blocked("WINDOWS_UPDATE_OWNER_KEY_REQUIRED");
  let key;
  try {
    key = createPublicKey(pem);
  } catch {
    blocked("WINDOWS_UPDATE_OWNER_KEY_UNTRUSTED");
  }
  if (
    key.asymmetricKeyType !== "ed25519" ||
    createHash("sha256")
      .update(key.export({ type: "spki", format: "der" }))
      .digest("hex") !== OWNER_FINGERPRINT
  )
    blocked("WINDOWS_UPDATE_OWNER_KEY_UNTRUSTED");
  return key.export({ type: "spki", format: "pem" });
}

// Local trusted updater use only. No remote path, URL, signer or sequence-floor
// override. The caller must load the public key and accepted baseline from a
// separately ACL-protected local store, never from a chat or gateway request.
async function readVerifiedWindowsFeed({
  trustedPublicKeyPem,
  accepted,
  runningRevision,
}) {
  checkState(accepted, runningRevision);
  const key = ownerPublicKey(trustedPublicKeyPem);
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor !== 24) blocked("WINDOWS_UPDATE_NODE_INCOMPATIBLE");
  const [raw, signature] = await Promise.all([
    downloadPinnedHttpsBytes(FEED + "/latest/release-manifest.json"),
    downloadPinnedHttpsBytes(FEED + "/latest/release-manifest.sig", {
      maxBytes: 1024,
    }),
  ]);
  const text = signature.toString("ascii").trim();
  if (
    !/^[A-Za-z0-9_-]{86}$/.test(text) ||
    Buffer.from(text, "base64url").toString("base64url") !== text
  )
    blocked("WINDOWS_UPDATE_SIGNATURE_INVALID");
  const manifest = verifyReleaseManifest(raw, text, {
    [OWNER_KEY_ID]: key,
  });
  const plan = {
    ...planVerifiedWindowsRelease(manifest, {
      accepted,
      runningRevision,
      nodeMajor,
    }),
    manifestSha256: createHash("sha256").update(raw).digest("hex"),
  };
  return { manifest, plan, rawManifest: raw, detachedSignature: text };
}

// Offline exact-release verification. The identity must be obtained from
// the independently protected journal, never chosen from the retained files.
// No latest-feed lookup, sequence reservation, process launch or rollback.
export function verifyRetainedWindowsRuntime(
  evidence,
  archive,
  identity,
  trustedPublicKeyPem,
) {
  const key = ownerPublicKey(trustedPublicKeyPem);
  const raw = evidence?.rawManifest;
  const signature = evidence?.detachedSignature;
  if (
    !Buffer.isBuffer(raw) ||
    raw.length < 2 ||
    raw.length > 65536 ||
    typeof signature !== "string" ||
    !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
    Buffer.from(signature, "base64url").toString("base64url") !== signature
  )
    blocked("WINDOWS_UPDATE_RETAINED_MANIFEST_UNVERIFIED");
  const manifest = verifyReleaseManifest(raw, signature, {
    [OWNER_KEY_ID]: key,
  });
  const plan = planVerifiedWindowsRelease(manifest, {
    accepted: { sequence: identity?.sequence, revision: identity?.revision },
    runningRevision: identity?.revision,
    nodeMajor: 24,
  });
  if (
    plan.state !== "CURRENT_ACCEPTED_REVISION" ||
    plan.sequence !== identity.sequence ||
    plan.revision !== identity.revision ||
    plan.archiveSha256 !== identity.archiveSha256 ||
    plan.archiveBytes !== identity.archiveBytes ||
    plan.archiveBytes > 64 * 1024 * 1024 ||
    createHash("sha256").update(raw).digest("hex") !== identity.manifestSha256
  )
    blocked("WINDOWS_UPDATE_RETAINED_MANIFEST_UNVERIFIED");
  verifyReleaseArchive(archive, manifest);
  return manifest;
}

export async function inspectWindowsSignedFeed(options) {
  const { plan } = await readVerifiedWindowsFeed(options);
  return plan;
}

// Compare every artifact identity field from a fresh verified feed. Never
// silently follow a newer "latest" release during an admitted transaction.
export function assertWindowsCandidateUnchanged(expected, actual) {
  const keys = [
    "state",
    "sequence",
    "revision",
    "runningRevision",
    "archiveSha256",
    "archiveBytes",
    "manifestSha256",
  ];
  if (
    !expected ||
    !actual ||
    expected.state !== "NEW_SIGNED_RELEASE_CANDIDATE" ||
    !/^[a-f0-9]{64}$/.test(expected.manifestSha256 ?? "") ||
    keys.some((key) => expected[key] !== actual[key])
  )
    blocked("WINDOWS_UPDATE_CANDIDATE_CHANGED");
}

// Local trusted updater only. workDir must already be an independently
// verified private ACL-protected directory; no remotely selected paths.
// A fresh signature and exact identity check precede archive download.
// This does not materialize a runtime, run npm or activate any process.
async function withVerifiedWindowsArchive(options, expected, workDir, use) {
  const { manifest, plan, rawManifest, detachedSignature } =
    await readVerifiedWindowsFeed(options);
  assertWindowsCandidateUnchanged(expected, plan);
  if (manifest.bytes > 64 * 1024 * 1024)
    blocked("WINDOWS_UPDATE_ARCHIVE_TOO_LARGE");
  const downloaded = await downloadVerifiedReleaseArchive(manifest, workDir);
  try {
    const archive = fs.readFileSync(downloaded.path);
    return await use(archive, manifest, plan, {
      rawManifest,
      detachedSignature,
    });
  } finally {
    fs.unlinkSync(downloaded.path);
  }
}

export async function prepareWindowsSignedRuntime(options, expected, workDir) {
  return withVerifiedWindowsArchive(
    options,
    expected,
    workDir,
    (archive, manifest, plan) => {
      const inspected = inspectWindowsRuntimeArchive(archive, manifest);
      return {
        ...plan,
        archiveVerified: true,
        root: inspected.root,
        entries: inspected.entries,
      };
    },
  );
}

// Local-only composition. Both roots must be independently ACL-admitted and
// the caller must hold the updater lock. This is not a task or activation API.
export async function stageWindowsSignedRuntime(
  options,
  expected,
  workDir,
  privateStageRoot,
) {
  return withVerifiedWindowsArchive(
    options,
    expected,
    workDir,
    (archive, manifest, plan) => ({
      ...plan,
      ...checkWindowsSignedSourceSyntax(archive, manifest),
      ...materializeWindowsRuntimeArchive(archive, manifest, privateStageRoot),
    }),
  );
}

// Local native updater composition only. The caller must already hold the
// transaction lock and independently admit the protected workspace, Node/npm
// distribution and cache. No activation, watermark or ACL evidence is granted.
export async function stageWindowsSignedOfflineRuntime(
  options,
  expected,
  privateRoot,
) {
  return stageWindowsOfflineRuntime(options, expected, privateRoot, false);
}

// Local native updater only. The caller still owns the transaction lock
// and independently admits the running Node/npm distribution. Check ACLs
// before executing installed code, not merely after its import probe.
export async function stageWindowsNativeSignedOfflineRuntime(
  options,
  expected,
  privateRoot,
) {
  return stageWindowsOfflineRuntime(options, expected, privateRoot, true);
}

async function stageWindowsOfflineRuntime(
  options,
  expected,
  privateRoot,
  native,
) {
  if (
    process.platform !== "win32" ||
    typeof privateRoot !== "string" ||
    !path.isAbsolute(privateRoot) ||
    path.resolve(privateRoot) !== privateRoot
  )
    blocked("WINDOWS_UPDATE_OFFLINE_STAGE_UNAVAILABLE");
  if (native) inspectWindowsNativeWorkspace(privateRoot);
  const downloads = path.join(privateRoot, "downloads");
  const stages = path.join(privateRoot, "stages");
  return withVerifiedWindowsArchive(
    options,
    expected,
    downloads,
    (archive, manifest, plan) => {
      const syntax = checkWindowsSignedSourceSyntax(archive, manifest);
      const cache = verifyWindowsOfflineCache(archive, manifest, privateRoot);
      const staged = materializeWindowsRuntimeArchive(
        archive,
        manifest,
        stages,
      );
      const candidateName = path.basename(staged.stage);
      if (native) inspectWindowsNativeCandidate(privateRoot, candidateName);
      const dependencies = installWindowsOfflineDependencies(
        archive,
        manifest,
        privateRoot,
        candidateName,
      );
      if (native) inspectWindowsNativeCandidate(privateRoot, candidateName);
      const imports = verifyWindowsInstalledRuntimeImports(
        archive,
        manifest,
        privateRoot,
        candidateName,
      );
      const nativeStage = native
        ? inspectWindowsNativeCandidate(privateRoot, candidateName)
        : {};
      return {
        ...plan,
        ...syntax,
        ...cache,
        ...staged,
        ...dependencies,
        ...imports,
        ...nativeStage,
        protectedStageVerified: nativeStage.stageAclSnapshotVerified === true,
        runtimePreflightVerified: false,
        activationAttempted: false,
      };
    },
  );
}

// Local trusted updater only. Derive the existing stage from a generated
// candidate name, never accept an arbitrary path or remote stage identifier.
// Caller holds the updater lock and independently admits both private roots.
export async function verifyWindowsSignedStage(
  options,
  expected,
  workDir,
  privateStageRoot,
  candidateName,
) {
  if (
    typeof candidateName !== "string" ||
    !/^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(candidateName) ||
    typeof expected?.revision !== "string" ||
    !SHA.test(expected.revision) ||
    !candidateName.startsWith("candidate-" + expected.revision + "-") ||
    typeof privateStageRoot !== "string" ||
    !path.isAbsolute(privateStageRoot) ||
    path.resolve(privateStageRoot) !== privateStageRoot
  )
    blocked("WINDOWS_UPDATE_STAGE_ROOT_UNTRUSTED");
  const stage = path.join(privateStageRoot, candidateName);
  return withVerifiedWindowsArchive(
    options,
    expected,
    workDir,
    (archive, manifest, plan) => ({
      ...plan,
      ...checkWindowsSignedSourceSyntax(archive, manifest),
      ...verifyWindowsStagedSource(archive, manifest, stage),
      archiveVerified: true,
    }),
  );
}

// Finalize only after the local native transaction has committed the exact
// pending reservation and holds its exclusive lock. Re-authenticate the feed,
// re-read the signed source and dependency bytes, and repeat isolated imports
// before exclusively writing the marker. This is NOT process activation.
export async function finalizeWindowsSignedOfflineStage(
  options,
  expected,
  privateRoot,
  candidateName,
  expectedJournalSha,
  binding,
) {
  if (
    process.platform !== "win32" ||
    typeof privateRoot !== "string" ||
    !path.isAbsolute(privateRoot) ||
    path.resolve(privateRoot) !== privateRoot ||
    typeof candidateName !== "string" ||
    !/^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(candidateName) ||
    typeof expected?.revision !== "string" ||
    !SHA.test(expected.revision) ||
    !candidateName.startsWith("candidate-" + expected.revision + "-") ||
    typeof expectedJournalSha !== "string" ||
    !/^[a-f0-9]{64}$/.test(expectedJournalSha)
  )
    blocked("WINDOWS_UPDATE_FINALIZATION_UNAVAILABLE");
  const finalize = (archive, manifest, plan) => {
    const imports = verifyWindowsInstalledRuntimeImports(
      archive,
      manifest,
      privateRoot,
      candidateName,
    );
    if (
      imports.revision !== plan.revision ||
      imports.sequence !== plan.sequence ||
      imports.postInstallSourceVerified !== true ||
      imports.dependencyInventoryVerified !== true ||
      imports.dependencyContentVerified !== true ||
      imports.runtimeImportsVerified !== true
    )
      blocked("WINDOWS_UPDATE_FINALIZATION_UNAVAILABLE");
    return {
      ...imports,
      ...writeWindowsReservedReleaseMarker(
        privateRoot,
        candidateName,
        expectedJournalSha,
        {
          ...plan,
          ...(expected.nativePairManifestSha256
            ? {
                nativePairManifestSha256: expected.nativePairManifestSha256,
                nativePairCandidateName: expected.nativePairCandidateName,
                nativeRuntimeCandidateName: expected.nativeRuntimeCandidateName,
              }
            : {}),
        },
        binding,
      ),
    };
  };
  if (expected.nativePairManifestSha256) {
    assertWindowsUpdateLockHeld(privateRoot, binding?.capability);
    const snapshot = readWindowsNativeRetainedIdentities(privateRoot);
    if (
      snapshot.sha256 !== expectedJournalSha ||
      snapshot.state !== "PENDING" ||
      snapshot.device !== binding?.device ||
      snapshot.project !== binding?.project ||
      snapshot.pending?.nativeRuntimeCandidateName !== candidateName ||
      ![
        "sequence",
        "revision",
        "archiveSha256",
        "archiveBytes",
        "manifestSha256",
        "nativePairManifestSha256",
        "nativePairCandidateName",
        "nativeRuntimeCandidateName",
      ].every((key) => snapshot.pending[key] === expected[key])
    )
      blocked("WINDOWS_UPDATE_FINALIZATION_UNAVAILABLE");
    const {
      observeRetainedWindowsNativePair,
      observeRetainedWindowsFinalizedRuntime,
    } = await import("./windows-native-pair-stage.js");
    const retained = observeRetainedWindowsNativePair(
      privateRoot,
      binding.capability,
      expected,
      options?.trustedPublicKeyPem,
    );
    inspectWindowsNativeCandidate(privateRoot, candidateName);
    if (
      readWindowsNativeRetainedIdentities(privateRoot).sha256 !==
      expectedJournalSha
    )
      blocked("WINDOWS_UPDATE_FINALIZATION_UNAVAILABLE");
    const receipt = finalize(
      retained.artifacts.runtimeArchive,
      retained.runtimeManifest,
      expected,
    );
    const readback = observeRetainedWindowsFinalizedRuntime(
      privateRoot,
      binding.capability,
      expected,
      options?.trustedPublicKeyPem,
    );
    return { ...receipt, ...readback };
  }
  return withVerifiedWindowsArchive(
    options,
    expected,
    path.join(privateRoot, "downloads"),
    finalize,
  );
}

// One signed identity for the native executables and the runtime archive.
// The native installer must independently verify protected file custody
// and retain the old slot. This method does not write or launch binaries.
export async function prepareWindowsNativeSignedPair(
  options,
  expected,
  workDir,
) {
  return withVerifiedWindowsArchive(
    options,
    expected,
    workDir,
    async (archive, _manifest, plan, runtimeEvidence) => ({
      ...(await fetchWindowsNativeSignedPair(
        plan,
        archive,
        options.trustedPublicKeyPem,
      )),
      runtimeEvidence,
    }),
  );
}
