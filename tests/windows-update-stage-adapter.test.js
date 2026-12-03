import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { withWindowsUpdateLock } from "../src/windows-update-lock.js";
import {
  prepareJournalBoundWindowsOfflineStage,
  prepareJournalBoundWindowsStage,
  prepareJournalBoundWindowsStageUnderLock,
  prepareLockedWindowsStage,
} from "../src/windows-update-stage-adapter.js";
import {
  parseWindowsUpdateJournal,
  reserveWindowsUpdateJournal,
} from "../src/windows-update-journal.js";

function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-update-stage-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("locked stage refuses missing workspace before loading state", async (t) => {
  const root = fixture(t);
  const never = () => assert.fail("state loader must not run");
  await assert.rejects(
    prepareLockedWindowsStage(root, never),
    /WINDOWS_UPDATE_WORKSPACE_UNTRUSTED/,
  );
  assert.ok(fs.existsSync(path.join(root, "update-transaction.lock")));
  await assert.rejects(
    prepareLockedWindowsStage(root, never),
    /WINDOWS_UPDATE_LOCK_BUSY_OR_STALE/,
  );
});

test("trusted-state loading occurs under lock and wrong signer fails closed", async (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "downloads"));
  fs.mkdirSync(path.join(root, "stages"));
  const { publicKey } = generateKeyPairSync("ed25519");
  const revision = "a".repeat(40);
  await assert.rejects(
    prepareLockedWindowsStage(root, () => {
      assert.ok(fs.existsSync(path.join(root, "update-transaction.lock")));
      return {
        accepted: { sequence: 46, revision },
        runningRevision: revision,
        trustedPublicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
      };
    }),
    /WINDOWS_UPDATE_OWNER_KEY_UNTRUSTED/,
  );
  assert.deepEqual(fs.readdirSync(path.join(root, "downloads")), []);
  assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
  assert.ok(fs.existsSync(path.join(root, "update-transaction.lock")));
});

const baseline = parseWindowsUpdateJournal({
  schema: 1,
  state: "READY",
  device: "studio",
  project: "calibration",
  active: { sequence: 47, revision: "a".repeat(40) },
  highestAcceptedSequence: 47,
});
const health = {
  ...baseline.active,
  device: baseline.device,
  project: baseline.project,
  authenticated: true,
  processIdentityVerified: true,
  catalogVerified: true,
  freshObservationVerified: true,
  admissionOpen: true,
  admissionClosed: false,
  activeJobs: 0,
  queuedJobs: 0,
};

function journalFixture(t) {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "downloads"));
  fs.mkdirSync(path.join(root, "stages"));
  const file = path.join(root, "update-journal.jsonl");
  fs.writeFileSync(file, JSON.stringify(baseline) + "\n", { flag: "wx" });
  return { root, file };
}

test("journal-bound staging refuses pending state before loading context", async (t) => {
  const { root, file } = journalFixture(t);
  const pending = reserveWindowsUpdateJournal(baseline, {
    sequence: 48,
    revision: "b".repeat(40),
    archiveSha256: "c".repeat(64),
    manifestSha256: "d".repeat(64),
    archiveBytes: 1024,
  });
  fs.appendFileSync(file, JSON.stringify(pending) + "\n");
  await assert.rejects(
    prepareJournalBoundWindowsStage(root, () => {
      assert.fail("pending journal cannot load context");
    }),
    /WINDOWS_UPDATE_JOURNAL_RECONCILIATION_REQUIRED/,
  );
  assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
  assert.ok(fs.existsSync(path.join(root, "update-transaction.lock")));
});

test("journal-bound staging rejects mismatched running identity before feed", async (t) => {
  const { root } = journalFixture(t);
  await assert.rejects(
    prepareJournalBoundWindowsStage(root, () => ({
      health: { ...health, project: "other" },
    })),
    /WINDOWS_UPDATE_JOURNAL_HEALTH_MISMATCH/,
  );
  assert.deepEqual(fs.readdirSync(path.join(root, "downloads")), []);
});

test("native active pair must match before any signed staging", async (t) => {
  const { root, file } = journalFixture(t);
  const active = {
    ...baseline.active,
    nativePairManifestSha256: "f".repeat(64),
  };
  const row = parseWindowsUpdateJournal({ ...baseline, active });
  const original = JSON.stringify(row) + "\n";
  fs.writeFileSync(file, original);
  await assert.rejects(
    prepareJournalBoundWindowsStage(root, () => ({
      health: {
        ...health,
        nativePairManifestSha256: active.nativePairManifestSha256,
        nativeSupervisorProcessIdentityVerified: true,
        nativeRuntimeProcessIdentityVerified: false,
        nativeOwnerControlFileIdentityVerified: true,
      },
    })),
    /WINDOWS_UPDATE_JOURNAL_HEALTH_MISMATCH/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
  assert.deepEqual(fs.readdirSync(path.join(root, "downloads")), []);
});

test("journal-bound staging detects changed snapshot before contacting feed", async (t) => {
  const { root, file } = journalFixture(t);
  await assert.rejects(
    prepareJournalBoundWindowsStage(root, () => {
      const changed = parseWindowsUpdateJournal({
        ...baseline,
        active: { ...baseline.active, sequence: 48 },
        highestAcceptedSequence: 48,
      });
      fs.writeFileSync(file, JSON.stringify(changed) + "\n");
      return { health };
    }),
    /WINDOWS_UPDATE_JOURNAL_CHANGED/,
  );
  assert.deepEqual(fs.readdirSync(path.join(root, "downloads")), []);
});

test("journal-bound stage still requires the pinned owner signer", async (t) => {
  const { root, file } = journalFixture(t);
  const before = fs.readFileSync(file);
  const { publicKey } = generateKeyPairSync("ed25519");
  await assert.rejects(
    prepareJournalBoundWindowsStage(root, () => ({
      health,
      trustedPublicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    })),
    /WINDOWS_UPDATE_OWNER_KEY_UNTRUSTED/,
  );
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
});

test("offline staging refuses missing protected cache before loading context", async (t) => {
  const { root } = journalFixture(t);
  await assert.rejects(
    prepareJournalBoundWindowsOfflineStage(root, () => {
      assert.fail("missing cache cannot load trusted context");
    }),
    /WINDOWS_UPDATE_WORKSPACE_UNTRUSTED/,
  );
  assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
  assert.ok(fs.existsSync(path.join(root, "update-transaction.lock")));
});

test("offline staging preserves the journal identity gate", async (t) => {
  const { root, file } = journalFixture(t);
  fs.mkdirSync(path.join(root, "npm-cache"));
  const before = fs.readFileSync(file);
  await assert.rejects(
    prepareJournalBoundWindowsOfflineStage(root, () => ({
      health: { ...health, freshObservationVerified: false },
    })),
    /WINDOWS_UPDATE_JOURNAL_HEALTH_MISMATCH/,
  );
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
  assert.deepEqual(fs.readdirSync(path.join(root, "npm-cache")), []);
});

test("signed staging refuses ambiguous or contradictory runtime before contacting feed", async (t) => {
  for (const patch of [
    { activeJobs: 1.5 },
    { activeJobs: undefined },
    { activeJobs: -1 },
    { queuedJobs: -1 },
    { queuedJobs: undefined },
    { queuedJobs: 1.5 },
    { queuedJobs: Number.NaN },
    { admissionOpen: false },
    { admissionOpen: undefined },
    { admissionClosed: true },
    { admissionClosed: undefined },
    { admissionOpen: true, admissionClosed: true },
  ]) {
    const { root, file } = journalFixture(t);
    const original = fs.readFileSync(file);
    await assert.rejects(
      prepareJournalBoundWindowsStage(root, () => ({
        health: { ...health, ...patch },
      })),
      /WINDOWS_UPDATE_JOURNAL_HEALTH_MISMATCH/,
    );
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(fs.readdirSync(path.join(root, "downloads")), []);
    assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
  }
});

test("authenticated queued work defers signed staging without fetching or mutation", async (t) => {
  for (const stage of [
    prepareJournalBoundWindowsStage,
    prepareJournalBoundWindowsOfflineStage,
  ]) {
    const { root, file } = journalFixture(t);
    fs.mkdirSync(path.join(root, "npm-cache"));
    const original = fs.readFileSync(file);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await stage(root, () => ({
        health: { ...health, activeJobs: 0, queuedJobs: 1 },
        trustedPublicKeyPem: "NO_NETWORK_OR_FEED_SHOULD_BE_ACCESSED",
      }));
      assert.equal(result.state, "DEFERRED_QUEUED_JOBS");
      assert.equal(result.activationAttempted, false);
      assert.equal(result.protectedStageVerified, false);
      assert.equal(result.sequence, baseline.active.sequence);
      assert.equal(result.revision, baseline.active.revision);
      assert.equal(
        fs.existsSync(path.join(root, "update-transaction.lock")),
        false,
      );
    }
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(fs.readdirSync(path.join(root, "downloads")), []);
    assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
    assert.deepEqual(fs.readdirSync(path.join(root, "npm-cache")), []);
  }
});

test("authenticated busy staging defers without a sticky lock or cache mutation", async (t) => {
  for (const stage of [
    prepareJournalBoundWindowsStage,
    prepareJournalBoundWindowsOfflineStage,
  ]) {
    const { root, file } = journalFixture(t);
    fs.mkdirSync(path.join(root, "npm-cache"));
    const original = fs.readFileSync(file);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await stage(root, () => ({
        health: { ...health, activeJobs: 2 },
      }));
      assert.equal(result.state, "DEFERRED_ACTIVE_JOBS");
      assert.equal(result.activationAttempted, false);
      assert.equal(result.protectedStageVerified, false);
      assert.equal(result.sequence, baseline.active.sequence);
      assert.equal(result.revision, baseline.active.revision);
      assert.equal(
        fs.existsSync(path.join(root, "update-transaction.lock")),
        false,
      );
    }
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(fs.readdirSync(path.join(root, "npm-cache")), []);
    assert.deepEqual(fs.readdirSync(path.join(root, "downloads")), []);
    assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
  }
});

test("staging under outer transaction lock does not acquire or release it twice", async (t) => {
  const { root, file } = journalFixture(t);
  const original = fs.readFileSync(file);
  const lock = path.join(root, "update-transaction.lock");
  await withWindowsUpdateLock(root, async (capability) => {
    const result = await prepareJournalBoundWindowsStageUnderLock(
      root,
      () => ({ health: { ...health, queuedJobs: 1 } }),
      capability,
    );
    assert.equal(result.state, "DEFERRED_QUEUED_JOBS");
    assert.equal(result.activationAttempted, false);
    assert.ok(fs.existsSync(lock));
    await assert.rejects(
      prepareJournalBoundWindowsStageUnderLock(
        root,
        () => assert.fail("fabricated capability"),
        {},
      ),
      /WINDOWS_UPDATE_LOCK_OWNERSHIP_REQUIRED/,
    );
  });
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(fs.readFileSync(file), original);
});
