import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { makeSignedRelease } from "../scripts/production/owner-auto-sign-stable-v2.mjs";
import { REQUIRED_RELEASE_CHECKS } from "../scripts/release-ci-gate.mjs";
import { evaluateArtifactPublication } from "../scripts/production/elite-artifact-publication-v3.mjs";
import {
  executeArtifactSigningTransaction,
  readProtectedSignerFile,
  packageGitSourceArchive,
} from "../scripts/production/elite-auto-sign-artifact-v3.mjs";
import { withPrivateSignerFenceAsync } from "../scripts/production/elite-v2-v3-shared-signer-fence.mjs";
import {
  openPrivateReleaseSequenceLedger,
  readPrivateAcknowledgedReservedArtifact,
  canRecoverPrivateReleaseTransaction,
} from "../scripts/production/elite-release-sequence-ledger-v3.mjs";
import {
  readPrivateArtifactBundle,
  readPrivateReservedArtifactBundle,
  stagePrivateArtifactBundle,
  acknowledgePrivateArtifactPublication,
  publicationAcknowledgment,
} from "../scripts/production/elite-artifact-spool-v3.mjs";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const OLD = "b".repeat(40);
const SOURCE = "a".repeat(40);
const HEAD = "c".repeat(40);
const NEXT = "d".repeat(40);
const REPO = "kmjtechno/kmj-codebridge";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fixture() {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey.export({ type: "spki", format: "pem" });
  const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" });
  const expectedSpki = hash(
    pair.publicKey.export({ type: "spki", format: "der" }),
  );
  const archive = Buffer.alloc(2048, 7);
  const signed = makeSignedRelease({
    revision: OLD,
    version: "0.3.2",
    sequence: 51,
    archive,
    publicKey,
    privateKey,
    expectedSpki,
    publishedAt: new Date(NOW - 86400000).toISOString(),
  });
  const baseline = {
    manifest: signed.manifestBytes,
    signature: signed.signatureBytes.toString(),
  };
  const baselineIdentity = {
    revision: OLD,
    sequence: 51,
    manifestSha256: hash(baseline.manifest),
    archiveSha256: hash(archive),
  };
  const owner = {
    schema: 1,
    enabled: true,
    repo: REPO,
    profile: "owner-host-auto-sign-stable-only",
    ownerConsent: "AUTO_SIGN_REVIEWED_MAIN_ONLY",
    keyId: "kmj-release-2026",
    maxSequence: 100,
    approvedAt: new Date(NOW - 86400000).toISOString(),
    expiresAt: new Date(NOW + 86400000).toISOString(),
    repoPath: "/fixture/source",
    keyFile: "/fixture/secrets/key.pem",
    publicKeyFile: "/fixture/secrets/public.pem",
  };
  const policy = {
    schema: 3,
    mode: "reviewed-source-artifact-only",
    repository: REPO,
    enabled: true,
    approvedAt: NOW - 86400000,
    expiresAt: NOW + 86400000,
    maxSequence: 100,
    reviewers: ["owner-reviewer"],
  };
  const checks = (revision) => ({
    total_count: REQUIRED_RELEASE_CHECKS.length,
    check_runs: REQUIRED_RELEASE_CHECKS.map((name) => ({
      name,
      head_sha: revision,
      app: { slug: "github-actions", id: 15368 },
      status: "completed",
      conclusion: "success",
    })),
  });
  const snapshot = (source, previous) => ({
    repository: REPO,
    mainSha: source,
    previousRevision: previous,
    observedAt: NOW,
    ancestorVerified: true,
    reviewEvidenceComplete: true,
    protection: {
      required_pull_request_reviews: { required_approving_review_count: 1 },
      enforce_admins: { enabled: true },
      required_status_checks: {
        strict: true,
        contexts: [...REQUIRED_RELEASE_CHECKS],
        checks: REQUIRED_RELEASE_CHECKS.map((context) => ({
          context,
          app_id: 15368,
        })),
      },
    },
    pullRequest: {
      merged: true,
      merge_commit_sha: source,
      base: { ref: "main", repo: { full_name: REPO } },
      head: { sha: HEAD },
      user: { login: "source-author" },
      merged_at: new Date(NOW - 30000).toISOString(),
    },
    reviews: [
      {
        id: 1,
        state: "APPROVED",
        user: { login: "owner-reviewer" },
        commit_id: HEAD,
        submitted_at: new Date(NOW - 60000).toISOString(),
      },
    ],
    checks: checks(source),
  });
  const events = [];
  const state = {
    baseline: baselineIdentity,
    latestPublished: baselineIdentity,
    pending: null,
  };
  const bundles = new Map();
  const f = {
    owner,
    policy,
    state,
    events,
    bundles,
    publicKey,
    pair,
    expectedSpki,
    baseline,
    archive,
    snapshot,
    source: SOURCE,
    lockHeld: false,
    keys: [],
    acknowledged: false,
    acquisitions: 0,
    policyReads: 0,
  };
  const adapter = {
    readPolicies() {
      events.push("policies");
      f.policyReads++;
      f.onPolicyRead?.();
      return {
        owner: structuredClone(owner),
        publication: structuredClone(policy),
        ownerBytes: Buffer.from(JSON.stringify(owner)),
        publicationBytes: Buffer.from(JSON.stringify(policy)),
      };
    },
    readPublicKey() {
      events.push("public-key");
      return publicKey;
    },
    readPrivateKey() {
      events.push("private-key");
      f.onKeyRead?.();
      const bytes = Buffer.from(privateKey);
      f.keys.push(bytes);
      return bytes;
    },
    async observeMain() {
      events.push("observe-main");
      const observed = { revision: f.source, checks: checks(f.source) };
      f.onObserve?.(observed);
      return observed;
    },
    async withFence(operation) {
      assert.equal(
        f.lockHeld,
        false,
        "a previous uncertain transaction retained its lock",
      );
      events.push("lock");
      f.lockHeld = true;
      const answer = await operation({ fixtureFence: true });
      events.push("unlock");
      f.lockHeld = false;
      return answer;
    },
    refreshSource(source) {
      events.push("fetch");
      assert.equal(source, f.source);
    },
    readSignedGitHistory() {
      events.push("git-history");
      return baseline;
    },
    openLedger(fence, identity, options = {}) {
      assert.equal(fence.fixtureFence, true);
      assert.deepEqual(identity, baselineIdentity);
      const readOnly = options.readOnly === true;
      events.push(readOnly ? "ledger-read" : "ledger-write");
      return {
        get snapshot() {
          return structuredClone(state);
        },
        reserve(identity) {
          events.push("reserve");
          assert.equal(readOnly, false);
          assert.equal(state.pending, null);
          assert.equal(identity.sequence, state.latestPublished.sequence + 1);
          state.pending = { state: "reserved", ...identity };
          f.onReserve?.();
        },
        recordStaged(identity) {
          events.push("record-staged");
          assert.equal(readOnly, false);
          assert.equal(state.pending.state, "reserved");
          assert.equal(state.pending.sequence, identity.sequence);
          state.pending = { state: "staged", ...identity };
        },
        acknowledgePublished(identity) {
          events.push("record-published");
          assert.equal(readOnly, false);
          assert.equal(state.pending.state, "staged");
          state.latestPublished = identity;
          state.pending = null;
        },
      };
    },
    readBundle(fence, identity) {
      events.push("read-bundle");
      assert.equal(fence.fixtureFence, true);
      const value = bundles.get(identity.sequence);
      assert.ok(value, "only real retained bundles can be used");
      return value;
    },
    readAcknowledgedReserved(fence, pending) {
      events.push("read-acknowledged-reservation");
      if (!f.acknowledged || !bundles.has(pending.sequence)) return null;
      const candidate = bundles.get(pending.sequence);
      const manifest = JSON.parse(candidate.manifest);
      return {
        candidate,
        identity: {
          sequence: pending.sequence,
          revision: pending.revision,
          manifestSha256: hash(candidate.manifest),
          archiveSha256: manifest.sha256,
        },
      };
    },
    readReserved(_fence, pending) {
      if (!bundles.has(pending.sequence)) return null;
      const candidate = bundles.get(pending.sequence);
      const manifest = JSON.parse(candidate.manifest);
      return {
        candidate,
        identity: {
          sequence: pending.sequence,
          revision: pending.revision,
          manifestSha256: hash(candidate.manifest),
          archiveSha256: manifest.sha256,
        },
      };
    },
    acknowledge(fence, identity) {
      events.push("root-ack");
      assert.equal(fence.fixtureFence, true);
      return f.acknowledged ? { ...identity, state: undefined } : null;
    },
    sourceChanged() {
      events.push("source-diff");
      return f.changed !== false;
    },
    async acquireEvidence(source, previous) {
      events.push("source-evidence");
      f.acquisitions++;
      const evidence = snapshot(source, previous);
      f.onEvidence?.(evidence, f.acquisitions);
      return evidence;
    },
    readVersion() {
      events.push("version");
      return "0.3.2";
    },
    assertNoLegacyReservation() {
      events.push("legacy-reservation-check");
      f.onLegacy?.();
    },
    packageArchive() {
      events.push("archive");
      f.onArchive?.();
      return Buffer.from(archive);
    },
    async assertCurrentRemoteSource(source) {
      events.push("final-remote-main");
      assert.equal(source, f.source);
      f.onFinalRemote?.();
    },
    assertCurrentLocalSource(source) {
      events.push("final-local-main");
      assert.equal(source, f.source);
      f.onFinalLocal?.();
    },
    stage(fence, evidence) {
      events.push("stage");
      assert.equal(fence.fixtureFence, true);
      const admission = evaluateArtifactPublication(evidence, {
        now: NOW,
        expectedSpki,
      });
      assert.equal(admission.ready, true, admission.reason);
      f.onStage?.(evidence);
      bundles.set(admission.sequence, {
        manifest: Buffer.from(evidence.candidate.manifest),
        signature: evidence.candidate.signature,
        archive: Buffer.from(evidence.candidate.archive),
      });
      return { state: "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED", ...admission };
    },
  };
  f.adapter = adapter;
  f.run = (mode = "--once") =>
    executeArtifactSigningTransaction(mode, adapter, {
      expectedSpki,
      now: () => NOW,
    });
  return f;
}

test("V3 preflight proves reviewed source and CI without private-key or ledger writes", async () => {
  const f = fixture();
  const result = await f.run("--preflight");
  assert.equal(result.state, "PREFLIGHT_READY_KEY_UNREAD");
  assert.equal(result.revision, SOURCE);
  assert.equal(result.sequence, 52);
  assert.equal(f.acquisitions, 1);
  for (const absent of [
    "private-key",
    "archive",
    "ledger-write",
    "reserve",
    "stage",
    "root-ack",
  ])
    assert.equal(f.events.includes(absent), false, absent);
  assert.equal(f.lockHeld, false);
});

test("V3 signs real bytes only after reservation and final current-source checks", async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.state, "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED");
  assert.equal(result.sequence, 52);
  assert.equal(result.publicationAttempted, false);
  assert.equal(result.deploymentAttempted, false);
  const bundle = f.bundles.get(52);
  assert.equal(
    verify(
      null,
      bundle.manifest,
      f.pair.publicKey,
      Buffer.from(bundle.signature.trim(), "base64url"),
    ),
    true,
  );
  const manifest = JSON.parse(bundle.manifest);
  assert.equal(manifest.revision, SOURCE);
  assert.equal(manifest.sha256, hash(bundle.archive));
  assert.equal(manifest.bytes, bundle.archive.length);
  assert.equal(result.manifestSha256, hash(bundle.manifest));
  assert.equal(f.acquisitions, 2);
  assert.ok(
    f.events.indexOf("reserve") > f.events.indexOf("final-remote-main"),
  );
  assert.ok(f.events.indexOf("private-key") > f.events.indexOf("reserve"));
  assert.ok(f.events.indexOf("private-key") > f.events.lastIndexOf("policies"));
  assert.equal(f.keys.length, 1);
  assert.equal(
    f.keys[0].every((byte) => byte === 0),
    true,
  );
  assert.equal(f.state.pending.state, "staged");
  assert.equal(f.lockHeld, false);
});

test("V3 pending main CI defers before acquiring a signing lock", async () => {
  const f = fixture();
  f.onObserve = (s) => {
    s.checks.check_runs[0].status = "in_progress";
  };
  assert.equal((await f.run()).state, "DEFERRED");
  assert.equal(f.events.includes("lock"), false);
  assert.equal(f.keys.length, 0);
  assert.equal(f.state.pending, null);
});

test("V3 rereads complete source review and live required checks before key access", async () => {
  const cases = [
    (s) => {
      s.reviews[0].commit_id = OLD;
    },
    (s) => {
      s.reviews[0].state = "DISMISSED";
    },
    (s) => {
      s.protection.enforce_admins.enabled = false;
    },
    (s) => {
      s.protection.required_status_checks.contexts.push("new-server-check");
    },
    (s) => {
      s.checks.check_runs[0].status = "in_progress";
    },
    (s) => {
      s.checks.check_runs[0].conclusion = "failure";
    },
    (s) => {
      s.checks.check_runs.pop();
    },
    (s) => {
      s.mainSha = NEXT;
    },
    (s) => {
      s.previousRevision = NEXT;
    },
    (s) => {
      s.observedAt = NOW - 120001;
    },
  ];
  for (const change of cases) {
    const f = fixture();
    f.onEvidence = (snapshot, count) => {
      if (count === 2) change(snapshot);
    };
    const result = await f.run();
    assert.equal(result.state, "BLOCKED", String(change));
    assert.equal(f.keys.length, 0);
    assert.equal(f.events.includes("reserve"), false);
    assert.equal(f.events.includes("ledger-write"), false);
    assert.equal(f.lockHeld, false);
  }
});

test("V3 detects policy revocation and final remote or local source drift before key use", async () => {
  for (const scenario of ["policy", "remote", "local", "legacy"]) {
    const f = fixture();
    if (scenario === "policy")
      f.onPolicyRead = () => {
        if (f.policyReads === 2) f.owner.maxSequence = 99;
      };
    if (scenario === "remote")
      f.onFinalRemote = () => {
        throw Error("V3_REMOTE_SOURCE_MOVED_BEFORE_KEY");
      };
    if (scenario === "local")
      f.onFinalLocal = () => {
        throw Error("V3_LOCAL_SOURCE_MOVED_BEFORE_KEY");
      };
    if (scenario === "legacy")
      f.onLegacy = () => {
        throw Error("V3_LEGACY_SEQUENCE_ALREADY_RESERVED");
      };
    const result = await f.run();
    assert.equal(result.state, "BLOCKED", scenario);
    assert.equal(f.keys.length, 0);
    assert.equal(f.events.includes("reserve"), false);
    assert.equal(f.lockHeld, false);
  }
});

test("V3 intersects both policy expiry and sequence caps", async () => {
  for (const which of [
    "owner-expired",
    "artifact-expired",
    "owner-cap",
    "artifact-cap",
  ]) {
    const f = fixture();
    if (which === "owner-expired")
      f.owner.expiresAt = new Date(NOW).toISOString();
    if (which === "artifact-expired") f.policy.expiresAt = NOW;
    if (which === "owner-cap") f.owner.maxSequence = 51;
    if (which === "artifact-cap") f.policy.maxSequence = 51;
    let result;
    try {
      result = await f.run();
    } catch {
      result = { state: "BLOCKED" };
    }
    assert.equal(result.state, "BLOCKED", which);
    assert.equal(f.keys.length, 0);
    assert.equal(f.state.pending, null);
  }
});

test("V3 never re-signs a staged bundle and requires exact root publication acknowledgment", async () => {
  const f = fixture();
  const first = await f.run();
  const bundle = f.bundles.get(52);
  const second = await f.run();
  assert.equal(second.state, first.state);
  assert.equal(f.keys.length, 1);
  assert.equal(f.events.filter((e) => e === "reserve").length, 1);
  assert.equal(f.bundles.get(52), bundle);
  assert.equal(f.state.pending.state, "staged");
  assert.equal(f.lockHeld, false);
});

test("V3 acknowledged history supplies the next predecessor without a manifest PR", async () => {
  const f = fixture();
  await f.run();
  f.acknowledged = true;
  f.source = NEXT;
  const result = await f.run();
  assert.equal(result.sequence, 53);
  assert.equal(result.revision, NEXT);
  assert.equal(f.keys.length, 2);
  assert.equal(f.state.baseline.sequence, 51);
  assert.equal(f.state.latestPublished.sequence, 52);
  assert.equal(f.state.pending.sequence, 53);
  assert.equal(f.bundles.size, 2);
  assert.ok(
    f.events.indexOf("record-published") < f.events.lastIndexOf("reserve"),
  );
});

test("V3 preflight leaves a pending signed bundle and root ACK untouched", async () => {
  const f = fixture();
  await f.run();
  f.acknowledged = true;
  const before = f.events.length;
  assert.equal(
    (await f.run("--preflight")).state,
    "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED",
  );
  assert.equal(f.events.slice(before).includes("root-ack"), false);
  assert.equal(f.state.pending.state, "staged");
  assert.equal(f.keys.length, 1);
});

test("V3 uncertain reservation and tampered retained bytes cannot be resigned", async () => {
  const reserved = fixture();
  reserved.state.pending = {
    state: "reserved",
    revision: SOURCE,
    sequence: 52,
  };
  assert.equal(
    (await reserved.run()).reason,
    "V3_UNCERTAIN_SIGNING_RESERVATION",
  );
  assert.equal(reserved.keys.length, 0);
  const tampered = fixture();
  await tampered.run();
  tampered.bundles.get(52).archive[0] ^= 1;
  assert.equal((await tampered.run()).reason, "V3_RETAINED_ARCHIVE_MISMATCH");
  assert.equal(tampered.keys.length, 1);
  assert.equal(tampered.events.includes("root-ack"), false);
});

test("V3 failures after durable reservation retain the fence and erase key bytes", async () => {
  for (const phase of ["reserve", "key", "stage"]) {
    const f = fixture();
    const fail = () => {
      throw Error("V3_DISPOSABLE_FIXTURE_FAILURE");
    };
    if (phase === "reserve") f.onReserve = fail;
    if (phase === "key") f.onKeyRead = fail;
    if (phase === "stage") f.onStage = fail;
    await assert.rejects(f.run(), /V3_DISPOSABLE_FIXTURE_FAILURE/);
    assert.equal(f.lockHeld, true, phase);
    assert.equal(f.state.pending.state, "reserved", phase);
    assert.equal(f.events.includes("record-staged"), false);
    if (phase === "stage")
      assert.equal(
        f.keys[0].every((b) => b === 0),
        true,
      );
  }
});

test("V3 recovers a fully staged reserved sequence only with an exact root ACK and valid signature", async () => {
  const f = fixture();
  await f.run();
  f.state.pending = {
    state: "reserved",
    sequence: 52,
    revision: SOURCE,
    manifestSha256: null,
    archiveSha256: null,
  };
  f.acknowledged = true;
  assert.equal((await f.run()).state, "ALREADY_CURRENT");
  assert.equal(f.keys.length, 1);
  assert.equal(f.state.latestPublished.sequence, 52);
  assert.equal(f.state.pending, null);
  const bad = fixture();
  await bad.run();
  bad.state.pending = {
    state: "reserved",
    sequence: 52,
    revision: SOURCE,
    manifestSha256: null,
    archiveSha256: null,
  };
  bad.acknowledged = true;
  bad.bundles.get(52).signature = "A".repeat(86) + "\n";
  assert.equal((await bad.run()).state, "BLOCKED");
  assert.equal(bad.keys.length, 1);
  assert.equal(bad.state.pending.state, "reserved");
});

test("V3 complete reserved bytes recover before root ACK only after fresh source admission", async () => {
  for (const revoke of [false, true]) {
    const f = fixture();
    await f.run();
    const original = f.bundles.get(52);
    f.state.pending = {
      state: "reserved",
      sequence: 52,
      revision: SOURCE,
      manifestSha256: null,
      archiveSha256: null,
    };
    f.onEvidence = (snapshot) => {
      if (revoke) snapshot.reviews[0].state = "DISMISSED";
    };
    const outcome = await f.run();
    assert.equal(
      outcome.state,
      revoke ? "BLOCKED" : "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED",
    );
    assert.equal(f.keys.length, 1);
    assert.equal(f.events.filter((e) => e === "reserve").length, 1);
    assert.deepEqual(f.bundles.get(52), original);
    assert.equal(f.state.pending.state, revoke ? "reserved" : "staged");
    assert.equal(f.lockHeld, false);
  }
});

test("V3 pending-bundle preflight rechecks current reviewer policy without changing evidence", async () => {
  const f = fixture();
  await f.run();
  const before = structuredClone(f.state);
  f.policy.reviewers = ["different-reviewer"];
  const outcome = await f.run("--preflight");
  assert.equal(outcome.reason, "V3_INDEPENDENT_REVIEW_REQUIRED");
  assert.equal(f.keys.length, 1);
  assert.deepEqual(f.state, before);
  assert.equal(f.lockHeld, false);
});

for (const phase of ["after-rename", "before-ledger-staged"]) {
  test(
    `V3 orchestrator recovers a real ${phase} crash without root ACK or another signature`,
    {
      skip: process.platform !== "linux" || process.getuid?.() === 0,
    },
    async (t) => {
      const f = fixture();
      const first = await f.run();
      const candidate = f.bundles.get(52);
      const identity = {
        sequence: first.sequence,
        revision: first.revision,
        manifestSha256: first.manifestSha256,
        archiveSha256: first.archiveSha256,
      };
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "kmj-v3-sign-crash-"),
      );
      const spool = path.join(directory, "v3-spool");
      const ackDirectory = fs.mkdtempSync(
        path.join(os.tmpdir(), "kmj-v3-sign-no-ack-"),
      );
      fs.mkdirSync(spool, { mode: 0o700 });
      t.after(() => {
        fs.rmSync(directory, { recursive: true, force: true });
        fs.rmSync(ackDirectory, { recursive: true, force: true });
      });
      const modules = new URL("../scripts/production/", import.meta.url).href;
      const childScript = `
      import fs from 'node:fs';
      import {withPrivateSignerFence} from ${JSON.stringify(modules + "elite-v2-v3-shared-signer-fence.mjs")};
      import {openPrivateReleaseSequenceLedger} from ${JSON.stringify(modules + "elite-release-sequence-ledger-v3.mjs")};
      import {stagePrivateArtifactBundle} from ${JSON.stringify(modules + "elite-artifact-spool-v3.mjs")};
      const [directory,spool,baseline,identity,phase,encoded]=process.argv.slice(1).map(JSON.parse);
      const candidate={manifest:Buffer.from(encoded.manifest,'base64'),signature:encoded.signature,archive:Buffer.from(encoded.archive,'base64')};
      withPrivateSignerFence({filesystem:fs,directory,parentDirs:[],ownerUid:process.getuid(),operation:(fence)=>{
        const ledger=openPrivateReleaseSequenceLedger(fence,baseline);
        ledger.reserve({revision:identity.revision,sequence:identity.sequence});
        if(phase==='after-rename'){
          const unlink=fs.unlinkSync;
          fs.unlinkSync=(file)=>{if(file===spool+'/publication.lock')process.exit(0);return unlink(file);};
        }
        stagePrivateArtifactBundle(spool,{ready:true,...identity},candidate);
        process.exit(0);
      }});`;
      const child = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          childScript,
          ...[
            directory,
            spool,
            f.state.baseline,
            identity,
            phase,
            {
              manifest: candidate.manifest.toString("base64"),
              signature: candidate.signature,
              archive: candidate.archive.toString("base64"),
            },
          ].map((value) => JSON.stringify(value)),
        ],
        { encoding: "utf8", timeout: 10000 },
      );
      assert.equal(child.status, 0, child.stderr);
      assert.ok(fs.existsSync(path.join(directory, "single-flight.lock")));
      assert.equal(
        fs.existsSync(path.join(spool, "publication.lock")),
        phase === "after-rename",
      );
      const options = {
        ackDirectory,
        ackUid: process.getuid(),
        publicKey: f.publicKey,
        expectedSpki: f.expectedSpki,
      };
      Object.assign(f.adapter, {
        withFence: (operation) =>
          withPrivateSignerFenceAsync({
            filesystem: fs,
            directory,
            parentDirs: [],
            ownerUid: process.getuid(),
            operation,
            recoverAbandoned: (fence) =>
              canRecoverPrivateReleaseTransaction(fence, options),
          }),
        openLedger: (fence, baseline, extra) =>
          openPrivateReleaseSequenceLedger(fence, baseline, {
            ...options,
            ...extra,
          }),
        readBundle: (_fence, entry) => readPrivateArtifactBundle(spool, entry),
        readReserved: (_fence, entry) =>
          readPrivateReservedArtifactBundle(spool, entry),
        readAcknowledgedReserved: (fence, entry) =>
          readPrivateAcknowledgedReservedArtifact(fence, entry, options),
        acknowledge: (_fence, entry) =>
          acknowledgePrivateArtifactPublication(
            spool,
            entry,
            ackDirectory,
            options,
          ),
        stage: (_fence, evidence) => {
          const admission = evaluateArtifactPublication(evidence, {
            now: NOW,
            expectedSpki: f.expectedSpki,
          });
          assert.equal(admission.ready, true, admission.reason);
          return stagePrivateArtifactBundle(
            spool,
            admission,
            evidence.candidate,
            { recoverCompleted: true },
          );
        },
      });
      const recovered = await f.run();
      assert.equal(recovered.state, "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED");
      assert.equal(recovered.manifestSha256, first.manifestSha256);
      assert.equal(f.keys.length, 1);
      assert.deepEqual(fs.readdirSync(ackDirectory), []);
      assert.equal(
        fs.existsSync(path.join(directory, "single-flight.lock")),
        false,
      );
      assert.equal(fs.existsSync(path.join(spool, "publication.lock")), false);
      const ledger = JSON.parse(
        fs.readFileSync(
          path.join(directory, "release-sequence-ledger-v3.json"),
        ),
      );
      assert.equal(ledger.entries.length, 1);
      assert.equal(ledger.entries[0].state, "staged");
      assert.deepEqual(readPrivateArtifactBundle(spool, identity), candidate);
    },
  );
}

test(
  "V3 orchestrator advances the real private ledger and spool only after signed publication ACK",
  {
    skip: process.platform !== "linux" || process.getuid?.() === 0,
  },
  async (t) => {
    const f = fixture();
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "kmj-v3-sign-transaction-"),
    );
    const spool = path.join(directory, "v3-spool");
    const ackDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), "kmj-v3-sign-ack-"),
    );
    fs.mkdirSync(spool, { mode: 0o700 });
    t.after(() => {
      fs.rmSync(directory, { recursive: true, force: true });
      fs.rmSync(ackDirectory, { recursive: true, force: true });
    });
    const options = { ackDirectory, ackUid: process.getuid() };
    Object.assign(f.adapter, {
      withFence: (operation) =>
        withPrivateSignerFenceAsync({
          filesystem: fs,
          directory,
          parentDirs: [],
          ownerUid: process.getuid(),
          operation,
        }),
      openLedger: (fence, baseline, extra) =>
        openPrivateReleaseSequenceLedger(fence, baseline, {
          ...options,
          ...extra,
        }),
      readBundle: (_fence, identity) =>
        readPrivateArtifactBundle(spool, identity),
      readAcknowledgedReserved: (fence, pending) =>
        readPrivateAcknowledgedReservedArtifact(fence, pending, options),
      acknowledge: (_fence, identity) =>
        acknowledgePrivateArtifactPublication(
          spool,
          identity,
          ackDirectory,
          options,
        ),
      stage: (_fence, evidence) => {
        const admission = evaluateArtifactPublication(evidence, {
          now: NOW,
          expectedSpki: f.expectedSpki,
        });
        assert.equal(admission.ready, true, admission.reason);
        return stagePrivateArtifactBundle(spool, admission, evidence.candidate);
      },
    });
    const first = await f.run();
    assert.equal(first.sequence, 52);
    assert.equal(first.state, "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED");
    const firstIdentity = {
      sequence: first.sequence,
      revision: first.revision,
      manifestSha256: first.manifestSha256,
      archiveSha256: first.archiveSha256,
    };
    assert.equal(
      verify(
        null,
        readPrivateArtifactBundle(spool, firstIdentity).manifest,
        f.pair.publicKey,
        Buffer.from(
          readPrivateArtifactBundle(spool, firstIdentity).signature.trim(),
          "base64url",
        ),
      ),
      true,
    );
    assert.equal((await f.run()).sequence, 52);
    assert.equal(f.keys.length, 1);
    fs.writeFileSync(
      path.join(ackDirectory, `seq-52-${SOURCE}.json`),
      JSON.stringify(publicationAcknowledgment(firstIdentity)) + "\n",
      { mode: 0o644 },
    );
    f.source = NEXT;
    const next = await f.run();
    assert.equal(next.sequence, 53);
    assert.equal(f.keys.length, 2);
    assert.ok(
      fs.existsSync(
        path.join(
          spool,
          "archive",
          `seq-52-${SOURCE}`,
          "release-manifest.json",
        ),
      ),
    );
    assert.ok(
      fs.existsSync(
        path.join(spool, `seq-53-${NEXT}`, "release-manifest.json"),
      ),
    );
    const ledger = JSON.parse(
      fs.readFileSync(path.join(directory, "release-sequence-ledger-v3.json")),
    );
    assert.deepEqual(
      ledger.entries.map((entry) => [entry.sequence, entry.state]),
      [
        [52, "published"],
        [53, "staged"],
      ],
    );
    assert.equal(
      fs.existsSync(path.join(directory, "single-flight.lock")),
      false,
    );
  },
);

test("V3 archive contains exact committed source without running candidate hooks or package scripts", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-v3-archive-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Git for Windows cannot use Node's \\.\nul device path as a config file.
  // A real empty file isolates the fixture from user settings on every host.
  const globalConfig = path.join(root, "fixture-global.gitconfig");
  fs.writeFileSync(globalConfig, "");
  const git = (args) =>
    execFileSync("git", ["-C", root, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: globalConfig,
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      },
    });
  git(["init", "--quiet"]);
  const marker = path.join(root, "hook-must-not-run");
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      version: "0.3.2",
      scripts: {
        prepare:
          "node -e \"require('fs').writeFileSync('hook-must-not-run','unsafe')\"",
      },
    }),
  );
  fs.writeFileSync(path.join(root, "runtime.txt"), "EXACT_COMMITTED_SOURCE\n");
  git(["add", "--", "package.json", "runtime.txt"]);
  git(["commit", "--quiet", "-m", "disposable immutable source"]);
  const source = git(["rev-parse", "HEAD"]).toString().trim();
  fs.writeFileSync(
    path.join(root, ".git", "hooks", "post-checkout"),
    "#!/bin/sh\ntouch hook-must-not-run\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(root, "runtime.txt"),
    "UNCOMMITTED_WORKTREE_CHANGE\n",
  );
  const archive = packageGitSourceArchive(git, source, "0.3.2");
  const tar = gunzipSync(archive).toString("utf8");
  assert.match(tar, /EXACT_COMMITTED_SOURCE/);
  assert.doesNotMatch(tar, /UNCOMMITTED_WORKTREE_CHANGE/);
  assert.doesNotMatch(tar, /fixture-global\.gitconfig/);
  assert.match(
    tar,
    new RegExp("kmj-codebridge-0\\.3\\.2-" + source.slice(0, 12) + "/"),
  );
  assert.equal(fs.existsSync(marker), false);
});

test("V3 a completed ACK followed by pending CI releases its known-consistent fence", async () => {
  const f = fixture();
  await f.run();
  f.acknowledged = true;
  f.source = NEXT;
  f.onEvidence = (snapshot) => {
    snapshot.checks.check_runs[0].status = "in_progress";
  };
  assert.equal((await f.run()).state, "BLOCKED");
  assert.equal(f.state.latestPublished.sequence, 52);
  assert.equal(f.state.pending, null);
  assert.equal(f.lockHeld, false);
  assert.equal(f.keys.length, 1);
});

test(
  "V3 key file reader rejects aliases, shared files and mutable parents",
  {
    skip: process.platform !== "linux",
  },
  () => {
    const dir = fs.mkdtempSync(
      path.join(process.cwd(), "signer-file-fixture-"),
    );
    const file = path.join(dir, "key.pem");
    const options = {
      ownerUid: process.getuid(),
      privateOnly: true,
      maxBytes: 8192,
    };
    try {
      fs.chmodSync(dir, 0o700);
      fs.writeFileSync(file, "disposable-file", { mode: 0o600 });
      assert.equal(
        readProtectedSignerFile(file, options).toString(),
        "disposable-file",
      );
      const alias = path.join(dir, "alias.pem");
      fs.symlinkSync(file, alias);
      assert.throws(() => readProtectedSignerFile(alias, options));
      const linked = path.join(dir, "hardlink.pem");
      fs.linkSync(file, linked);
      assert.throws(() => readProtectedSignerFile(file, options));
      fs.unlinkSync(linked);
      fs.chmodSync(file, 0o644);
      assert.throws(() => readProtectedSignerFile(file, options));
      fs.chmodSync(file, 0o600);
      fs.chmodSync(dir, 0o777);
      assert.throws(() => readProtectedSignerFile(file, options));
      fs.chmodSync(dir, 0o700);
      assert.throws(() =>
        readProtectedSignerFile(file, { ...options, maxBytes: 2 }),
      );
    } finally {
      fs.chmodSync(dir, 0o700);
      fs.rmSync(dir, { recursive: true });
    }
  },
);

test("V3 production CLI rejects a caller-selected source or key before any work", () => {
  for (const args of [["--once", SOURCE], ["--key", "/tmp/key"], []]) {
    const run = spawnSync(
      process.execPath,
      ["scripts/production/elite-auto-sign-artifact-v3.mjs", ...args],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(run.status, 2);
    assert.equal(
      JSON.parse(run.stdout).reason,
      "V3_FIXED_SIGNER_MODE_REQUIRED",
    );
    assert.equal(run.stderr, "");
  }
});
