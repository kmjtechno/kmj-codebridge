#!/usr/bin/env node
// Fixed nonroot Elite signer. No PR, review, merge, public write or deployment.
// Install an owner-reviewed, hash-pinned copy outside every source checkout.
import fs from "node:fs";
import path from "node:path";
import { createHash, createPublicKey } from "node:crypto";
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { readJsonLimited } from "../../src/http.js";
import { assessReleaseChecks } from "../release-ci-gate.mjs";
import {
  assessOwnerAutoPolicy,
  makeSignedRelease,
  sourceChanged,
  withinSourceTree,
} from "./owner-auto-sign-stable-v2.mjs";
import {
  evaluateArtifactPublication,
  evaluateArtifactOwnerPolicy,
  evaluateArtifactSourceAdmission,
  readSignedManifest,
} from "./elite-artifact-publication-v3.mjs";
import { acquireEliteArtifactEvidence } from "./elite-artifact-evidence-v3.mjs";
import { V3_FIXED_GIT_DIR } from "./elite-artifact-local-ancestry-v3.mjs";
import {
  requireOwnerSignerIdentity,
  withOwnerSignerFenceAsync,
  V2_V3_SIGNER_HOME,
} from "./elite-v2-v3-shared-signer-fence.mjs";
import {
  openOwnerReleaseSequenceLedger,
  canRecoverOwnerReleaseTransaction,
  readOwnerAcknowledgedReservedArtifact,
} from "./elite-release-sequence-ledger-v3.mjs";
import {
  readOwnerArtifactBundle,
  readOwnerReservedArtifact,
  acknowledgeOwnerArtifactPublication,
  stageVerifiedEliteArtifactUnderFence,
} from "./elite-artifact-spool-v3.mjs";

const REPO = "kmjtechno/kmj-codebridge";
const ORIGIN = "https://github.com/" + REPO + ".git";
const API = "https://api.github.com/repos/" + REPO + "/";
const PIN = "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const SHA = /^[a-f0-9]{40}$/;
const VERSION = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
const MAX_ARCHIVE = 300000000;
const OWNER_POLICY =
  V2_V3_SIGNER_HOME + "/.config/kmj-codebridge/auto-sign-policy.json";
export const V3_ARTIFACT_POLICY =
  "/etc/kmj-codebridge-release/artifact-v3-policy.json";
const GIT = "/usr/bin/git";
const GH = "/usr/bin/gh";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
class Blocked extends Error {}
const need = (condition, code) => {
  if (!condition) throw new Blocked(code);
};
const safeCode = (error) =>
  error instanceof Blocked ||
  /^[A-Z][A-Z0-9_]{3,80}$/.test(error?.message ?? "")
    ? error.message
    : "V3_SIGNER_EVIDENCE_UNVERIFIED";
const result = (state, details = {}) => ({
  state,
  ...details,
  publicationAttempted: false,
  deploymentAttempted: false,
});

function publicKeyObject(bytes, expectedSpki) {
  const key = createPublicKey(bytes);
  need(
    key.asymmetricKeyType === "ed25519" &&
      digest(key.export({ format: "der", type: "spki" })) === expectedSpki,
    "V3_OWNER_PUBLIC_KEY_UNTRUSTED",
  );
  return key;
}

function signedIdentity(bundle, publicKey, expectedIdentity) {
  const manifest = readSignedManifest(
    bundle?.manifest,
    bundle?.signature,
    publicKey,
  );
  const identity = {
    sequence: manifest.sequence,
    revision: manifest.revision,
    manifestSha256: digest(bundle.manifest),
    archiveSha256: manifest.sha256,
  };
  if (expectedIdentity)
    need(
      Object.keys(identity).every(
        (key) => identity[key] === expectedIdentity[key],
      ),
      "V3_RETAINED_SIGNED_HISTORY_MISMATCH",
    );
  if (bundle.archive !== undefined)
    need(
      Buffer.isBuffer(bundle.archive) &&
        bundle.archive.length === manifest.bytes &&
        digest(bundle.archive) === manifest.sha256,
      "V3_RETAINED_ARCHIVE_MISMATCH",
    );
  return { manifest, identity };
}

function checkPolicies(policies, now) {
  need(
    policies &&
      Buffer.isBuffer(policies.ownerBytes) &&
      Buffer.isBuffer(policies.publicationBytes) &&
      assessOwnerAutoPolicy(policies.owner, now) === "PASS",
    "V3_OWNER_SIGNER_POLICY_NOT_APPROVED",
  );
  const policyCheck = evaluateArtifactOwnerPolicy(policies.publication, {
    now,
  });
  need(policyCheck.ready, "V3_ARTIFACT_POLICY_NOT_APPROVED");
}

function sourceAdmission(policies, snapshot, now) {
  checkPolicies(policies, now);
  const admission = evaluateArtifactSourceAdmission(
    { policy: policies.publication, snapshot },
    { now },
  );
  need(admission.ready, admission.reason);
}

// Deterministic orchestration seam for disposable-key tests. The production
// wrapper below supplies only fixed local adapters and the compiled key pin;
// neither this seam nor its evidence is a remote tool or signing capability.
export async function executeArtifactSigningTransaction(
  mode,
  adapter,
  { expectedSpki = PIN, now = Date.now } = {},
) {
  need(mode === "--once" || mode === "--preflight", "V3_SIGNER_MODE_INVALID");
  const policies = adapter.readPolicies();
  checkPolicies(policies, now());
  const publicKeyBytes = Buffer.from(adapter.readPublicKey(policies.owner));
  const publicKey = publicKeyObject(publicKeyBytes, expectedSpki);
  const observed = await adapter.observeMain();
  need(SHA.test(observed?.revision ?? ""), "V3_CURRENT_MAIN_UNVERIFIED");
  const ciAdmission = assessReleaseChecks(observed.checks, observed.revision);
  if (!ciAdmission.ready)
    return result("DEFERRED", {
      reason: "V3_EXACT_MAIN_CI_REQUIRED",
      ciReason: ciAdmission.reason,
    });

  return adapter.withFence(async (fence) => {
    let durableMutationStarted = false;
    try {
      const source = observed.revision;
      adapter.refreshSource(source);
      const baseline = adapter.readSignedGitHistory(source, publicKey);
      const baselineInfo = signedIdentity(baseline, publicKey);
      need(baselineInfo.identity.sequence >= 29, "V3_SIGNED_HISTORY_TOO_OLD");
      let ledger = adapter.openLedger(fence, baselineInfo.identity, {
        readOnly: true,
      });
      let state = ledger.snapshot;
      const predecessor = () => {
        const previous =
          state.latestPublished?.sequence > baselineInfo.identity.sequence
            ? adapter.readBundle(fence, state.latestPublished)
            : baseline;
        return {
          previous,
          prior: signedIdentity(previous, publicKey, state.latestPublished),
        };
      };
      const verifyRetainedCandidate = async (candidate, identity) => {
        signedIdentity(candidate, publicKey, identity);
        const { previous, prior } = predecessor();
        need(
          identity.sequence === prior.identity.sequence + 1 &&
            identity.sequence <= policies.owner.maxSequence &&
            identity.revision === source,
          "V3_RECOVERED_SOURCE_OR_SEQUENCE_MISMATCH",
        );
        const snapshot = await adapter.acquireEvidence(
          source,
          prior.identity.revision,
        );
        await adapter.assertCurrentRemoteSource(source);
        const currentPolicies = adapter.readPolicies();
        checkPolicies(currentPolicies, now());
        need(
          policies.ownerBytes.equals(currentPolicies.ownerBytes) &&
            policies.publicationBytes.equals(currentPolicies.publicationBytes),
          "V3_OWNER_POLICY_CHANGED_DURING_RECOVERY",
        );
        sourceAdmission(currentPolicies, snapshot, now());
        need(
          snapshot.mainSha === source &&
            snapshot.previousRevision === prior.identity.revision,
          "V3_ACQUIRED_SOURCE_MISMATCH",
        );
        adapter.assertCurrentLocalSource(source);
        const evidence = {
          policy: currentPolicies.publication,
          snapshot,
          previous,
          candidate,
          publicKey: publicKeyBytes,
        };
        const admission = evaluateArtifactPublication(evidence, {
          now: now(),
          expectedSpki,
        });
        need(admission.ready, admission.reason);
        return { evidence, admission };
      };
      if (state.pending?.state === "reserved") {
        const recovered =
          mode === "--once"
            ? adapter.readAcknowledgedReserved(fence, state.pending)
            : null;
        if (!recovered) {
          const complete = adapter.readReserved(fence, state.pending);
          if (!complete)
            return result("BLOCKED", {
              reason: "V3_UNCERTAIN_SIGNING_RESERVATION",
            });
          need(
            complete.identity.revision === state.pending.revision &&
              complete.identity.sequence === state.pending.sequence,
            "V3_RECOVERY_IDENTITY_MISMATCH",
          );
          const { evidence, admission } = await verifyRetainedCandidate(
            complete.candidate,
            complete.identity,
          );
          if (mode === "--preflight")
            return result("PREFLIGHT_RECOVERABLE_KEY_UNREAD", {
              revision: admission.revision,
              sequence: admission.sequence,
            });
          // Recover an already complete cryptographic result, not a new
          // signature. The normal stage adapter clears only its exact completed
          // publication lock; unknown partial files remain fenced.
          durableMutationStarted = true;
          const staged = adapter.stage(fence, evidence);
          need(
            staged?.state === "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED" &&
              staged.revision === admission.revision &&
              staged.sequence === admission.sequence &&
              staged.manifestSha256 === admission.manifestSha256 &&
              staged.archiveSha256 === admission.archiveSha256,
            "V3_RECOVERED_STAGING_UNVERIFIED",
          );
          ledger = adapter.openLedger(fence, baselineInfo.identity);
          ledger.recordStaged(complete.identity);
          return result(
            "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED",
            complete.identity,
          );
        }
        signedIdentity(recovered.candidate, publicKey, recovered.identity);
        need(
          recovered.identity.revision === state.pending.revision &&
            recovered.identity.sequence === state.pending.sequence,
          "V3_RECOVERY_IDENTITY_MISMATCH",
        );
        durableMutationStarted = true;
        ledger = adapter.openLedger(fence, baselineInfo.identity);
        ledger.recordStaged(recovered.identity);
        state = ledger.snapshot;
      }
      if (state.pending) {
        need(state.pending.state === "staged", "V3_LEDGER_STATE_UNVERIFIED");
        const pendingBundle = adapter.readBundle(fence, state.pending);
        signedIdentity(pendingBundle, publicKey, state.pending);
        if (mode === "--preflight") {
          await verifyRetainedCandidate(pendingBundle, state.pending);
          return result("PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED", {
            revision: state.pending.revision,
            sequence: state.pending.sequence,
          });
        }
        // The root publisher's exact-byte acknowledgement, never a printed
        // success line, is required before advancing or reusing this spool.
        durableMutationStarted = true;
        const acknowledged = adapter.acknowledge(fence, state.pending);
        if (!acknowledged) {
          durableMutationStarted = false;
          await verifyRetainedCandidate(pendingBundle, state.pending);
          return result("PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED", {
            revision: state.pending.revision,
            sequence: state.pending.sequence,
          });
        }
        ledger = adapter.openLedger(fence, baselineInfo.identity);
        ledger.acknowledgePublished(acknowledged);
        state = ledger.snapshot;
        durableMutationStarted = false;
      }
      const { previous, prior } = predecessor();
      if (
        source === prior.identity.revision ||
        !adapter.sourceChanged(prior.identity.revision, source)
      )
        return result("ALREADY_CURRENT", {
          revision: prior.identity.revision,
          sequence: prior.identity.sequence,
        });
      const sequence = prior.identity.sequence + 1;
      need(
        sequence <= policies.owner.maxSequence &&
          sequence <= policies.publication.maxSequence,
        "V3_SEQUENCE_POLICY_EXHAUSTED",
      );
      let snapshot = await adapter.acquireEvidence(
        source,
        prior.identity.revision,
      );
      sourceAdmission(policies, snapshot, now());
      need(
        snapshot.mainSha === source &&
          snapshot.previousRevision === prior.identity.revision,
        "V3_ACQUIRED_SOURCE_MISMATCH",
      );
      const version = adapter.readVersion(source);
      need(
        typeof version === "string" && VERSION.test(version),
        "V3_SOURCE_VERSION_INVALID",
      );
      adapter.assertNoLegacyReservation(sequence);
      if (mode === "--preflight")
        return result("PREFLIGHT_READY_KEY_UNREAD", {
          revision: source,
          sequence,
        });

      const archive = adapter.packageArchive(source, version);
      need(
        Buffer.isBuffer(archive) &&
          archive.length >= 1024 &&
          archive.length <= MAX_ARCHIVE,
        "V3_SOURCE_ARCHIVE_INVALID",
      );
      adapter.assertNoLegacyReservation(sequence);
      // Repeat complete review/protection/CI acquisition after packaging.
      // Acquisition itself rereads current main at the end and verifies the
      // fixed local graph. No stale caller-provided receipt reaches the key.
      snapshot = await adapter.acquireEvidence(source, prior.identity.revision);
      sourceAdmission(policies, snapshot, now());
      need(
        snapshot.mainSha === source &&
          snapshot.previousRevision === prior.identity.revision,
        "V3_ACQUIRED_SOURCE_MISMATCH",
      );
      await adapter.assertCurrentRemoteSource(source);
      const currentPolicies = adapter.readPolicies();
      checkPolicies(currentPolicies, now());
      need(
        policies.ownerBytes.equals(currentPolicies.ownerBytes) &&
          policies.publicationBytes.equals(currentPolicies.publicationBytes),
        "V3_OWNER_POLICY_CHANGED_BEFORE_KEY",
      );
      sourceAdmission(currentPolicies, snapshot, now());
      adapter.assertCurrentLocalSource(source);
      durableMutationStarted = true;
      ledger = adapter.openLedger(fence, baselineInfo.identity);
      ledger.reserve({ revision: source, sequence });
      let privateKey;
      let signed;
      try {
        privateKey = adapter.readPrivateKey(currentPolicies.owner);
        need(Buffer.isBuffer(privateKey), "V3_PRIVATE_KEY_READ_UNVERIFIED");
        signed = makeSignedRelease({
          revision: source,
          sequence,
          version,
          archive,
          publicKey: publicKeyBytes,
          privateKey,
          publishedAt: new Date(now()).toISOString(),
          expectedSpki,
        });
      } finally {
        if (Buffer.isBuffer(privateKey)) privateKey.fill(0);
      }
      const candidate = {
        manifest: signed.manifestBytes,
        signature: signed.signatureBytes.toString("utf8"),
        archive,
      };
      const evidence = {
        policy: currentPolicies.publication,
        snapshot,
        previous,
        candidate,
        publicKey: publicKeyBytes,
      };
      const admission = evaluateArtifactPublication(evidence, {
        now: now(),
        expectedSpki,
      });
      need(admission.ready, admission.reason);
      const staged = adapter.stage(fence, evidence);
      need(
        staged?.state === "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED" &&
          staged.revision === source &&
          staged.sequence === sequence &&
          staged.manifestSha256 === admission.manifestSha256 &&
          staged.archiveSha256 === admission.archiveSha256,
        "V3_PRIVATE_STAGING_UNVERIFIED",
      );
      ledger.recordStaged({
        revision: source,
        sequence,
        manifestSha256: admission.manifestSha256,
        archiveSha256: admission.archiveSha256,
      });
      return result("PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED", {
        revision: source,
        sequence,
        manifestSha256: admission.manifestSha256,
        archiveSha256: admission.archiveSha256,
      });
    } catch (error) {
      if (durableMutationStarted) throw new Blocked(safeCode(error));
      // Key-free failures and CI changes release the fence normally. A future
      // timer tick may reacquire fresh evidence; no human lock cleanup needed.
      return result("BLOCKED", { reason: safeCode(error) });
    }
  });
}

// No symlink or mutable parent can redirect a policy/key read. File contents
// are read through one descriptor and checked again before being returned.
export function readProtectedSignerFile(
  file,
  { ownerUid, privateOnly, maxBytes },
) {
  need(
    typeof file === "string" &&
      path.posix.isAbsolute(file) &&
      path.posix.normalize(file) === file &&
      !file.includes("\0"),
    "V3_OWNER_FILE_UNTRUSTED",
  );
  for (
    let parent = path.posix.dirname(file);
    ;
    parent = path.posix.dirname(parent)
  ) {
    const st = fs.lstatSync(parent);
    need(
      st.isDirectory() &&
        !st.isSymbolicLink() &&
        (st.uid === 0 || st.uid === ownerUid) &&
        !(st.mode & 0o022),
      "V3_OWNER_FILE_PARENT_UNTRUSTED",
    );
    if (parent === "/") break;
  }
  need(fs.realpathSync(file) === file, "V3_OWNER_FILE_UNTRUSTED");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd);
    need(
      before.isFile() &&
        before.uid === ownerUid &&
        before.nlink === 1 &&
        !(before.mode & (privateOnly ? 0o077 : 0o022)) &&
        before.size > 0 &&
        before.size <= maxBytes,
      "V3_OWNER_FILE_UNTRUSTED",
    );
    const bytes = fs.readFileSync(fd);
    const after = fs.fstatSync(fd);
    need(
      bytes.length === before.size &&
        before.dev === after.dev &&
        before.ino === after.ino &&
        before.size === after.size &&
        before.mtimeMs === after.mtimeMs &&
        before.ctimeMs === after.ctimeMs,
      "V3_OWNER_FILE_CHANGED",
    );
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

const COMMAND_ENV = Object.freeze({
  PATH: "/usr/bin:/bin",
  HOME: V2_V3_SIGNER_HOME,
  USER: "kmjsigner",
  LOGNAME: "kmjsigner",
  LANG: "C",
  LC_ALL: "C",
  GH_HOST: "github.com",
  GH_PROMPT_DISABLED: "1",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
});

function fixedCommand(binary, args, maxBuffer = 1048576) {
  try {
    return execFileSync(binary, args, {
      cwd: "/",
      env: COMMAND_ENV,
      timeout: 60000,
      maxBuffer,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch {
    throw new Blocked("V3_FIXED_READ_COMMAND_FAILED");
  }
}

function git(args, maxBuffer) {
  return fixedCommand(
    GIT,
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "protocol.file.allow=never",
      "-c",
      "protocol.ext.allow=never",
      "--git-dir=" + V3_FIXED_GIT_DIR,
      ...args,
    ],
    maxBuffer,
  );
}

// Only immutable Git objects are packaged. gzip runs in this process; no
// configured tar command, source build script, package hook or checkout runs.
export function packageGitSourceArchive(readGit, source, version) {
  need(
    SHA.test(source ?? "") && VERSION.test(version ?? ""),
    "V3_SOURCE_IDENTITY_INVALID",
  );
  const tar = readGit(
    [
      "archive",
      "--format=tar",
      "--prefix=kmj-codebridge-" + version + "-" + source.slice(0, 12) + "/",
      source,
    ],
    MAX_ARCHIVE + 1,
  );
  need(
    Buffer.isBuffer(tar) && tar.length >= 1024 && tar.length <= MAX_ARCHIVE,
    "V3_SOURCE_ARCHIVE_INVALID",
  );
  return gzipSync(tar, { level: 9 });
}

function trustedSource(uid) {
  for (const [dir, owner, mask] of [
    ["/", 0, 0o022],
    ["/var", 0, 0o022],
    ["/var/lib", 0, 0o022],
    [V3_FIXED_GIT_DIR, uid, 0o077],
  ]) {
    const st = fs.lstatSync(dir);
    need(
      st.isDirectory() &&
        !st.isSymbolicLink() &&
        st.uid === owner &&
        !(st.mode & mask) &&
        fs.realpathSync(dir) === dir,
      "V3_PRIVATE_SOURCE_UNTRUSTED",
    );
  }
  // A newly provisioned bare repository needs only these three core values.
  // Reject includes, URL rewrites, helpers, filters and custom archive commands
  // before executing Git. Remote source data can never become local config.
  const config = readProtectedSignerFile(V3_FIXED_GIT_DIR + "/config", {
    ownerUid: uid,
    privateOnly: false,
    maxBytes: 4096,
  })
    .toString("utf8")
    .replace(/\r\n/g, "\n")
    .trim();
  need(
    /^\[core\]\n\s*repositoryformatversion = 0\n\s*filemode = true\n\s*bare = true$/.test(
      config,
    ),
    "V3_PRIVATE_GIT_CONFIG_UNTRUSTED",
  );
  for (const name of ["shallow", "info/grafts", "objects/info/alternates"])
    need(
      !fs.existsSync(path.join(V3_FIXED_GIT_DIR, name)),
      "V3_PRIVATE_GIT_GRAPH_UNTRUSTED",
    );
  need(
    git(["rev-parse", "--is-bare-repository"]).toString().trim() === "true",
    "V3_PRIVATE_SOURCE_NOT_BARE",
  );
}

function productionAdapter(uid) {
  let token;
  let cachedPublicKey;
  async function github(resource) {
    if (!token) {
      token = fixedCommand(
        GH,
        ["auth", "token", "--hostname", "github.com"],
        1024,
      )
        .toString("utf8")
        .trim();
      need(
        token.length >= 16 &&
          token.length <= 512 &&
          !/[\x00-\x20\x7f]/.test(token),
        "V3_OWNER_GITHUB_CREDENTIAL_UNVERIFIED",
      );
    }
    const response = await fetch(API + resource, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(10000),
    });
    need(
      response.ok &&
        response.body &&
        !/rel="next"/.test(response.headers.get("link") ?? ""),
      "V3_CURRENT_GITHUB_EVIDENCE_UNVERIFIED",
    );
    return readJsonLimited(response.body, 2 * 1024 * 1024);
  }
  const localHead = () =>
    git(["rev-parse", "--verify", "refs/heads/main^{commit}"])
      .toString()
      .trim();
  return {
    readPolicies() {
      const ownerBytes = readProtectedSignerFile(OWNER_POLICY, {
        ownerUid: uid,
        privateOnly: true,
        maxBytes: 65536,
      });
      const publicationBytes = readProtectedSignerFile(V3_ARTIFACT_POLICY, {
        ownerUid: 0,
        privateOnly: false,
        maxBytes: 65536,
      });
      const owner = JSON.parse(ownerBytes.toString("utf8"));
      for (const file of [owner.keyFile, owner.publicKeyFile]) {
        need(
          typeof file === "string" && path.posix.isAbsolute(file),
          "V3_OWNER_KEY_PATH_UNTRUSTED",
        );
        const actual = fs.realpathSync(file);
        need(
          actual === file &&
            !withinSourceTree(V3_FIXED_GIT_DIR, actual) &&
            !withinSourceTree(fs.realpathSync(owner.repoPath), actual),
          "V3_OWNER_KEY_INSIDE_SOURCE",
        );
      }
      return {
        ownerBytes,
        publicationBytes,
        owner,
        publication: JSON.parse(publicationBytes.toString("utf8")),
      };
    },
    readPublicKey: (policy) => {
      cachedPublicKey = readProtectedSignerFile(policy.publicKeyFile, {
        ownerUid: uid,
        privateOnly: true,
        maxBytes: 8192,
      });
      return cachedPublicKey;
    },
    readPrivateKey: (policy) =>
      readProtectedSignerFile(policy.keyFile, {
        ownerUid: uid,
        privateOnly: true,
        maxBytes: 8192,
      }),
    async observeMain() {
      const main = await github("git/ref/heads/main");
      need(
        main.ref === "refs/heads/main" && SHA.test(main.object?.sha ?? ""),
        "V3_CURRENT_MAIN_UNVERIFIED",
      );
      return {
        revision: main.object.sha,
        checks: await github(
          "commits/" + main.object.sha + "/check-runs?per_page=100&filter=all",
        ),
      };
    },
    withFence: (operation) =>
      withOwnerSignerFenceAsync(operation, {
        recoverAbandoned: (fence) =>
          canRecoverOwnerReleaseTransaction(fence, {
            publicKey: cachedPublicKey,
          }),
      }),
    refreshSource(source) {
      trustedSource(uid);
      git([
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "--no-recurse-submodules",
        "--no-filter",
        ORIGIN,
        "refs/heads/main:refs/heads/main",
      ]);
      need(localHead() === source, "V3_SOURCE_MOVED_DURING_FETCH");
    },
    readSignedGitHistory(source, key) {
      const names = git([
        "ls-tree",
        "-r",
        "--name-only",
        source,
        "--",
        "releases/stable/",
      ])
        .toString("utf8")
        .trim()
        .split("\n")
        .filter((name) =>
          /^releases\/stable\/[a-f0-9]{40}\/release-manifest\.json$/.test(name),
        );
      need(
        names.length > 0 && names.length <= 256,
        "V3_SIGNED_HISTORY_UNBOUNDED",
      );
      const sequences = new Set();
      let latest;
      for (const name of names) {
        const bundle = {
          manifest: git(["show", source + ":" + name], 4096),
          signature: git(
            ["show", source + ":" + name.replace(/\.json$/, ".sig")],
            1024,
          ).toString("utf8"),
        };
        const entry = signedIdentity(bundle, key);
        need(
          entry.identity.revision === name.split("/")[2] &&
            !sequences.has(entry.identity.sequence),
          "V3_SIGNED_HISTORY_AMBIGUOUS",
        );
        sequences.add(entry.identity.sequence);
        if (!latest || latest.sequence < entry.identity.sequence)
          latest = { sequence: entry.identity.sequence, bundle };
      }
      return latest.bundle;
    },
    sourceChanged(previous, current) {
      const names = git([
        "diff",
        "--name-only",
        previous + ".." + current,
        "--",
      ])
        .toString("utf8")
        .trim();
      return sourceChanged(names ? names.split("\n") : []);
    },
    acquireEvidence: (expectedSha, previousRevision) =>
      acquireEliteArtifactEvidence({ expectedSha, previousRevision, token }),
    readVersion: (source) =>
      JSON.parse(
        git(["show", source + ":package.json"], 65536).toString("utf8"),
      ).version,
    packageArchive: (source, version) =>
      packageGitSourceArchive(git, source, version),
    assertCurrentLocalSource: (source) =>
      need(localHead() === source, "V3_LOCAL_SOURCE_MOVED_BEFORE_KEY"),
    async assertCurrentRemoteSource(source) {
      const main = await github("git/ref/heads/main");
      need(
        main.ref === "refs/heads/main" && main.object?.sha === source,
        "V3_REMOTE_SOURCE_MOVED_BEFORE_KEY",
      );
    },
    assertNoLegacyReservation(sequence) {
      need(
        git(
          [
            "ls-remote",
            "--heads",
            ORIGIN,
            "refs/heads/release/stable-seq" + sequence,
          ],
          4096,
        ).length === 0,
        "V3_LEGACY_SEQUENCE_ALREADY_RESERVED",
      );
    },
    openLedger: openOwnerReleaseSequenceLedger,
    readAcknowledgedReserved: readOwnerAcknowledgedReservedArtifact,
    readReserved: readOwnerReservedArtifact,
    readBundle: readOwnerArtifactBundle,
    acknowledge: acknowledgeOwnerArtifactPublication,
    stage: stageVerifiedEliteArtifactUnderFence,
  };
}

// Only this fixed wrapper is installed. No argument, environment variable or
// source file can select a key, policy, repository, URL, branch or output path.
export async function runEliteArtifactSigner(mode) {
  const uid = requireOwnerSignerIdentity();
  return executeArtifactSigningTransaction(mode, productionAdapter(uid));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    need(
      process.argv.length === 3 &&
        ["--once", "--preflight"].includes(process.argv[2]),
      "V3_FIXED_SIGNER_MODE_REQUIRED",
    );
    const outcome = await runEliteArtifactSigner(process.argv[2]);
    console.log(JSON.stringify(outcome));
    if (outcome.state === "BLOCKED") process.exitCode = 2;
  } catch (error) {
    console.log(JSON.stringify(result("BLOCKED", { reason: safeCode(error) })));
    process.exitCode = 2;
  }
}
