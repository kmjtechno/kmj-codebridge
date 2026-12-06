import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { prepareNativeMaintenanceGrant } from "../src/windows-native-maintenance-grant.js";
import {
  inspectNativeMaintenanceIntentLedger,
  planUnsignedNativeMaintenanceIntent,
  planUnsignedNativeMaintenanceTerminal,
} from "../src/windows-native-maintenance-intent.js";

const request = {
  device: "p520",
  project: "kmj-codebridge",
  ownerSid: "S-1-5-21-1-2-3-1001",
  enrollmentId: "1".repeat(32),
  sequence: 61,
  revision: "f".repeat(40),
  serviceName: "KMJ-CodeBridge-SupervisorV2",
  originalJournalSha256: "a".repeat(64),
  stoppedServicePreimageSha256: "b".repeat(64),
  predecessorBackupSha256: "c".repeat(64),
  replacementPairSha256: "d".repeat(64),
  installerSha256: "e".repeat(64),
  grantId: "2".repeat(32),
  issuedAt: 1000,
  expiresAt: 1300,
};
const genesis = {
  schema: 1,
  kind: "genesis",
  device: request.device,
  project: request.project,
  ownerSid: request.ownerSid,
  enrollmentId: request.enrollmentId,
  protectedRootSha256: "a".repeat(64),
  createdAt: 900,
};
const seed = Buffer.from(JSON.stringify(genesis) + "\n");
const grant = prepareNativeMaintenanceGrant(request);
const hex = (value) => createHash("sha256").update(value).digest("hex");
const join = (...buffers) => Buffer.concat(buffers);

test("maintenance intent planning is review-only and binds exact grant bytes", () => {
  const initial = inspectNativeMaintenanceIntentLedger(seed);
  assert.equal(initial.rows, 1);
  assert.equal(initial.pending, null);
  assert.equal(initial.lastCompletedAt, 0);
  assert.equal(initial.safeToApply, false);
  assert.equal(initial.protectedLedgerVerified, false);
  const proposal = planUnsignedNativeMaintenanceIntent(seed, grant);
  assert.equal(proposal.mutationAuthorized, false);
  assert.equal(proposal.protectedIntentConsumed, false);
  assert.equal(proposal.activationAuthorized, false);
  const record = JSON.parse(proposal.proposedAppend.toString("utf8"));
  assert.equal(record.grantId, request.grantId);
  assert.equal(record.grantSha256, hex(grant));
  assert.equal(record.predecessorBackupSha256, request.predecessorBackupSha256);
  const pending = inspectNativeMaintenanceIntentLedger(
    join(seed, proposal.proposedAppend),
  );
  assert.equal(pending.pending.grantId, request.grantId);
  assert.equal(pending.lastSequence, request.sequence);
});

test("pending maintenance remains fenced and cannot consume another grant", () => {
  const proposal = planUnsignedNativeMaintenanceIntent(seed, grant);
  const pending = join(seed, proposal.proposedAppend);
  assert.throws(() => planUnsignedNativeMaintenanceIntent(pending, grant));
  const other = prepareNativeMaintenanceGrant({
    ...request,
    grantId: "3".repeat(32),
  });
  assert.throws(() => planUnsignedNativeMaintenanceIntent(pending, other));
  assert.throws(() =>
    planUnsignedNativeMaintenanceTerminal(
      pending,
      "3".repeat(32),
      "reinstalled",
      "f".repeat(64),
      1400,
    ),
  );
});

test("completed or restored grant IDs cannot be replayed", () => {
  for (const outcome of ["reinstalled", "restored"]) {
    const planned = planUnsignedNativeMaintenanceIntent(seed, grant);
    const pending = join(seed, planned.proposedAppend);
    const terminal = planUnsignedNativeMaintenanceTerminal(
      pending,
      request.grantId,
      outcome,
      "f".repeat(64),
      1400,
    );
    assert.equal(terminal.mutationAuthorized, false);
    const completed = join(pending, terminal.proposedAppend);
    const result = inspectNativeMaintenanceIntentLedger(completed);
    assert.equal(result.pending, null);
    assert.equal(result.rows, 3);
    assert.equal(result.lastCompletedAt, 1400);
    assert.equal(result.usedGrantIds.has(request.grantId), true);
    assert.throws(() => planUnsignedNativeMaintenanceIntent(completed, grant));
    assert.throws(() =>
      inspectNativeMaintenanceIntentLedger(
        join(completed, terminal.proposedAppend),
      ),
    );
  }
});

test("new intent reserves room for a terminal record at the row cap", () => {
  const rows = [seed];
  for (let sequence = 1; sequence <= 511; sequence++) {
    const grantId = sequence.toString(16).padStart(32, "0");
    const issuedAt = 1000 + sequence * 2;
    const intent = {
      schema: 1,
      kind: "intent",
      grantId,
      grantSha256: "a".repeat(64),
      sequence,
      revision: "f".repeat(40),
      originalJournalSha256: "a".repeat(64),
      stoppedServicePreimageSha256: "b".repeat(64),
      predecessorBackupSha256: "c".repeat(64),
      replacementPairSha256: "d".repeat(64),
      installerSha256: "e".repeat(64),
      issuedAt,
      expiresAt: issuedAt + 300,
    };
    const terminal = {
      schema: 1,
      kind: "terminal",
      grantId,
      outcome: "restored",
      receiptSha256: "f".repeat(64),
      completedAt: issuedAt + 1,
    };
    rows.push(
      Buffer.from(JSON.stringify(intent) + "\n"),
      Buffer.from(JSON.stringify(terminal) + "\n"),
    );
  }
  const almostFull = join(...rows);
  const observed = inspectNativeMaintenanceIntentLedger(almostFull);
  assert.equal(observed.rows, 1023);
  assert.equal(observed.pending, null);
  const next = prepareNativeMaintenanceGrant({
    ...request,
    sequence: 512,
    grantId: "f".repeat(32),
    issuedAt: 2024,
    expiresAt: 2324,
  });
  assert.throws(() => planUnsignedNativeMaintenanceIntent(almostFull, next));
});

test("maintenance journal enforces exact enrolled identity and monotonic release", () => {
  for (const changed of [
    { device: "p720" },
    { project: "wrong-project" },
    { ownerSid: "S-1-5-21-1-2-3-1002" },
    { enrollmentId: "3".repeat(32) },
    { issuedAt: 800, expiresAt: 1100 },
  ]) {
    const candidate = prepareNativeMaintenanceGrant({ ...request, ...changed });
    assert.throws(() => planUnsignedNativeMaintenanceIntent(seed, candidate));
  }
  const recorded = join(
    seed,
    planUnsignedNativeMaintenanceIntent(seed, grant).proposedAppend,
  );
  const completed = join(
    recorded,
    planUnsignedNativeMaintenanceTerminal(
      recorded,
      request.grantId,
      "reinstalled",
      "f".repeat(64),
      1400,
    ).proposedAppend,
  );
  const downgrade = prepareNativeMaintenanceGrant({
    ...request,
    sequence: 60,
    grantId: "3".repeat(32),
  });
  assert.throws(() =>
    planUnsignedNativeMaintenanceIntent(completed, downgrade),
  );
  const repeatedSequence = prepareNativeMaintenanceGrant({
    ...request,
    grantId: "3".repeat(32),
    issuedAt: 1401,
    expiresAt: 1701,
  });
  assert.throws(() =>
    planUnsignedNativeMaintenanceIntent(completed, repeatedSequence),
  );
  const backdated = prepareNativeMaintenanceGrant({
    ...request,
    sequence: 62,
    grantId: "3".repeat(32),
    issuedAt: 1300,
    expiresAt: 1600,
  });
  assert.throws(() =>
    planUnsignedNativeMaintenanceIntent(completed, backdated),
  );
  const nextRelease = prepareNativeMaintenanceGrant({
    ...request,
    sequence: 62,
    grantId: "3".repeat(32),
    issuedAt: 1401,
    expiresAt: 1701,
  });
  assert.equal(
    planUnsignedNativeMaintenanceIntent(completed, nextRelease)
      .mutationAuthorized,
    false,
  );
});

test("altered JSONL bytes, injected keys and duplicate genesis fail closed", () => {
  const text = seed.toString("utf8");
  for (const corrupted of [
    Buffer.alloc(0),
    Buffer.from(text.trimEnd()),
    Buffer.from(text + "\n"),
    Buffer.from(text + text),
    Buffer.from(text.replace('"schema":1', '"schema":1,"schema":1')),
    Buffer.from(text.replace('"kind":"genesis"', '"kind":"genesis","extra":1')),
    Buffer.from(text.replace('"device":"p520"', '"device":"p\\u003520"')),
    Buffer.from(JSON.stringify({ ...genesis, device: 520 }) + "\n"),
    Buffer.from(JSON.stringify({ ...genesis, project: 123 }) + "\n"),
    Buffer.from(
      text.replace('"schema":1,"kind"', '"kind":"genesis","schema":1,"kind"'),
    ),
    Buffer.from(text.replace(/\n$/, "\r\n")),
    Buffer.concat([seed, Buffer.from([0xff])]),
  ]) {
    assert.throws(() => inspectNativeMaintenanceIntentLedger(corrupted));
  }
  assert.throws(() =>
    inspectNativeMaintenanceIntentLedger(Buffer.alloc(1024 * 1024 + 1)),
  );
});

test("terminal proposal rejects wrong grant, missing receipt, stale time and unknown outcome", () => {
  const planned = planUnsignedNativeMaintenanceIntent(seed, grant);
  const pending = join(seed, planned.proposedAppend);
  for (const change of [
    { grantId: "0".repeat(32) },
    { outcome: "aborted" },
    { outcome: "activated" },
    { receipt: "0".repeat(64) },
    { receipt: "f".repeat(63) },
    { completedAt: 999 },
  ]) {
    assert.throws(() =>
      planUnsignedNativeMaintenanceTerminal(
        pending,
        change.grantId ?? request.grantId,
        change.outcome ?? "restored",
        change.receipt ?? "f".repeat(64),
        change.completedAt ?? 1400,
      ),
    );
  }
  assert.throws(() =>
    planUnsignedNativeMaintenanceTerminal(
      seed,
      request.grantId,
      "restored",
      "f".repeat(64),
      1400,
    ),
  );
});

test("terminal rows and pending ledger cannot be forged by changing identities", () => {
  const planned = planUnsignedNativeMaintenanceIntent(seed, grant);
  const pending = join(seed, planned.proposedAppend);
  const terminal = planUnsignedNativeMaintenanceTerminal(
    pending,
    request.grantId,
    "restored",
    "f".repeat(64),
    1400,
  );
  const original = terminal.proposedAppend.toString("utf8");
  for (const modified of [
    original.replace(request.grantId, "3".repeat(32)),
    original.replace('"outcome":"restored"', '"outcome":"unknown"'),
    original.replace('"receiptSha256"', '"additional"'),
    original.replace('"completedAt":1400', '"completedAt":1'),
    original.replace('"kind":"terminal"', '"kind":"genesis"'),
  ]) {
    assert.throws(() =>
      inspectNativeMaintenanceIntentLedger(
        join(pending, Buffer.from(modified)),
      ),
    );
  }
});

test("no maintenance-intent planner performs storage or SCM mutation", () => {
  const planned = planUnsignedNativeMaintenanceIntent(seed, grant);
  assert.deepEqual(
    Object.keys(planned).sort(),
    [
      "proposedAppend",
      "protectedIntentConsumed",
      "mutationAuthorized",
      "activationAuthorized",
    ].sort(),
  );
  assert.equal(planned.activationAuthorized, false);
  assert.equal(planned.protectedIntentConsumed, false);
});

test("maintenance journal nonces require canonical nonzero strings", () => {
  const record = JSON.parse(
    planUnsignedNativeMaintenanceIntent(seed, grant).proposedAppend.toString(
      "utf8",
    ),
  );
  const pending = join(seed, Buffer.from(JSON.stringify(record) + "\n"));
  const terminal = JSON.parse(
    planUnsignedNativeMaintenanceTerminal(
      pending,
      request.grantId,
      "restored",
      "f".repeat(64),
      1400,
    ).proposedAppend.toString("utf8"),
  );
  const row = (value) => Buffer.from(JSON.stringify(value) + "\n");

  // RegExp.test coerces arrays to strings. Canonical JSON alone cannot
  // enforce the native protocol's string-valued identity contract.
  for (const value of [
    [request.enrollmentId],
    [[request.enrollmentId]],
    { id: request.enrollmentId },
    123,
    null,
    "0".repeat(32),
  ]) {
    assert.throws(
      () =>
        inspectNativeMaintenanceIntentLedger(
          row({ ...genesis, enrollmentId: value }),
        ),
      /WINDOWS_NATIVE_MAINTENANCE_INTENT_UNVERIFIED/,
    );
  }
  for (const value of [
    [request.grantId],
    [[request.grantId]],
    { id: request.grantId },
    123,
    null,
    "0".repeat(32),
  ]) {
    assert.throws(
      () =>
        inspectNativeMaintenanceIntentLedger(
          join(seed, row({ ...record, grantId: value })),
        ),
      /WINDOWS_NATIVE_MAINTENANCE_INTENT_UNVERIFIED/,
    );
    assert.throws(
      () =>
        inspectNativeMaintenanceIntentLedger(
          join(pending, row({ ...terminal, grantId: value })),
        ),
      /WINDOWS_NATIVE_MAINTENANCE_INTENT_UNVERIFIED/,
    );
  }
  const completed = inspectNativeMaintenanceIntentLedger(
    join(pending, row(terminal)),
  );
  assert.equal(completed.pending, null);
  assert.equal(completed.usedGrantIds.has(request.grantId), true);
  assert.equal(completed.safeToApply, false);
});
