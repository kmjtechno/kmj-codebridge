import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  WindowsAgentDrainGuard,
  WindowsNativeAgentDrainGuard,
} from "../src/windows-agent-drain.js";

const token = "a".repeat(8) + "-aaaa-aaaa-aaaa-" + "a".repeat(12);

function fixture(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-win-drain-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const request = path.join(stateDir, "windows-update-drain.json");
  const ack = path.join(stateDir, "windows-update-drained.json");
  let idle = true;
  const create = (agentOwner = "agent-one") =>
    new WindowsAgentDrainGuard({
      stateDir,
      agentOwner,
      isIdle: () => idle,
    });
  return {
    create,
    request,
    ack,
    setIdle: (value) => {
      idle = value;
    },
    drain: () =>
      fs.writeFileSync(
        request,
        JSON.stringify({ schema: 1, phase: "drain", token }),
      ),
  };
}

test("Windows agent drain blocks new jobs and waits for result delivery", async (t) => {
  const f = fixture(t);
  const guard = f.create();
  assert.equal(guard.canStart(), true);
  let finish;
  const delivery = guard.track(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  f.drain();
  assert.equal(guard.canStart(), false);
  await assert.rejects(
    guard.run(async () => assert.fail("ran")),
    /UPDATE_MAINTENANCE/,
  );
  guard.refresh();
  assert.equal(fs.existsSync(f.ack), false);
  finish();
  await delivery;
  f.setIdle(false);
  guard.refresh();
  assert.equal(fs.existsSync(f.ack), false);
  f.setIdle(true);
  guard.refresh();
  const receipt = JSON.parse(fs.readFileSync(f.ack, "utf8"));
  assert.equal(receipt.token, token);
  assert.equal(receipt.agentOwner, "agent-one");
  assert.equal(receipt.pid, process.pid);
  assert.equal(receipt.cooperativeIdle, true);
  assert.equal(receipt.nativeActivationVerified, false);
  const replacement = f.create("agent-two");
  assert.equal(replacement.canStart(), false);
  replacement.refresh();
  assert.equal(
    JSON.parse(fs.readFileSync(f.ack, "utf8")).agentOwner,
    "agent-two",
  );
  fs.unlinkSync(f.request);
  assert.equal(replacement.canStart(), true);
});

test("invalid Windows drain markers deny admission without acknowledging idle", (t) => {
  const f = fixture(t);
  const guard = f.create();
  for (const contents of [
    "{",
    "x".repeat(4097),
    JSON.stringify({ schema: 1, phase: "resume", token }),
  ]) {
    fs.writeFileSync(f.request, contents);
    assert.equal(guard.canStart(), false);
    guard.refresh();
    assert.equal(fs.existsSync(f.ack), false);
  }
  fs.unlinkSync(f.request);
  fs.mkdirSync(f.request);
  assert.equal(guard.canStart(), false);
  guard.refresh();
  assert.equal(fs.existsSync(f.ack), false);
});

test("missing or stale cooperative receipt is reconciled only while idle", (t) => {
  const f = fixture(t);
  const guard = f.create();
  f.drain();
  guard.refresh();
  const expected = fs.readFileSync(f.ack, "utf8");
  fs.unlinkSync(f.ack);
  f.setIdle(false);
  guard.refresh();
  assert.equal(fs.existsSync(f.ack), false);
  assert.equal(guard.canStart(), false);
  f.setIdle(true);
  guard.refresh();
  assert.equal(fs.readFileSync(f.ack, "utf8"), expected);
  fs.writeFileSync(f.ack, "{}");
  guard.refresh();
  assert.equal(fs.readFileSync(f.ack, "utf8"), expected);
  const prior = fs.statSync(f.ack, { bigint: true });
  guard.refresh();
  const after = fs.statSync(f.ack, { bigint: true });
  assert.equal(after.mtimeNs, prior.mtimeNs);
  assert.equal(after.ino, prior.ino);
});

test("unsafe receipt path is never overwritten by drain reconciliation", (t) => {
  const f = fixture(t);
  const guard = f.create();
  f.drain();
  fs.mkdirSync(f.ack);
  guard.refresh();
  assert.equal(fs.statSync(f.ack).isDirectory(), true);
  assert.equal(guard.canStart(), false);
  fs.rmdirSync(f.ack);
  guard.refresh();
  assert.equal(
    JSON.parse(fs.readFileSync(f.ack, "utf8")).nativeActivationVerified,
    false,
  );
});

function nativeFixture(t, { isIdle } = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-native-drain-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  let work = { activeJobs: 0, queuedJobs: 0, workersIdle: true };
  const guard = new WindowsNativeAgentDrainGuard({
    stateDir,
    agentOwner: "owner-process",
    isIdle:
      isIdle ??
      (() =>
        work.activeJobs === 0 && work.queuedJobs === 0 && work.workersIdle),
    snapshotWork: () => work,
  });
  t.after(() => guard.close());
  return {
    guard,
    request: path.join(stateDir, "windows-update-drain.json"),
    ack: path.join(stateDir, "windows-update-drained.json"),
    setWork: (value) => {
      work = value;
    },
  };
}

test("native owner-session admission begins closed until an explicit local reopen", async (t) => {
  const { guard } = nativeFixture(t);
  assert.equal(guard.canStart(), false);
  await assert.rejects(
    guard.run(() => assert.fail("started closed")),
    /UPDATE_MAINTENANCE/,
  );
  assert.deepEqual(guard.snapshot(), {
    admission: "closed",
    activeRequests: 0,
    pendingResponses: 0,
    activeJobs: 0,
    queuedJobs: 0,
    workersIdle: true,
  });
  assert.equal(guard.reopenAdmission().admission, "open");
  assert.equal(await guard.run(async () => 42), 42);
  assert.equal(guard.closeAdmission().admission, "closed");
  await assert.rejects(
    guard.run(() => assert.fail("started draining")),
    /UPDATE_MAINTENANCE/,
  );
  assert.equal(
    Object.hasOwn(guard.snapshot(), "nativeActivationVerified"),
    false,
  );
});

test("native drain preserves in-flight handler and response delivery counts until settlement", async (t) => {
  const { guard } = nativeFixture(t);
  guard.reopenAdmission();
  let finishHandler, finishResponse;
  const handler = guard.run(
    () =>
      new Promise((resolve) => {
        finishHandler = resolve;
      }),
  );
  const response = guard.trackResponse(
    () =>
      new Promise((resolve) => {
        finishResponse = resolve;
      }),
  );
  const draining = guard.closeAdmission();
  assert.equal(draining.activeRequests, 1);
  assert.equal(draining.pendingResponses, 1);
  finishHandler();
  await handler;
  assert.equal(guard.snapshot().activeRequests, 0);
  assert.equal(guard.snapshot().pendingResponses, 1);
  finishResponse();
  await response;
  assert.equal(guard.snapshot().pendingResponses, 0);
  // Existing completion callbacks still run while admission is closed.
  await assert.rejects(
    guard.trackResponse(async () => {
      throw new Error("delivery failed");
    }),
    /delivery failed/,
  );
  assert.equal(guard.snapshot().pendingResponses, 0);
  assert.equal(guard.canStart(), false);
});

test("native cooperative idle acknowledgement waits for pending response delivery", async (t) => {
  const { guard, request, ack } = nativeFixture(t);
  fs.writeFileSync(
    request,
    JSON.stringify({ schema: 1, phase: "drain", token }),
  );
  let finish;
  const response = guard.trackResponse(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  t.after(() => finish());
  assert.equal(guard.snapshot().activeRequests, 0);
  assert.equal(guard.snapshot().pendingResponses, 1);
  guard.refresh();
  assert.equal(
    fs.existsSync(ack),
    false,
    "unfinished response is not cooperative idle",
  );
  finish();
  await response;
  guard.refresh();
  const receipt = JSON.parse(fs.readFileSync(ack, "utf8"));
  assert.equal(receipt.token, token);
  assert.equal(receipt.cooperativeIdle, true);
  assert.equal(receipt.nativeActivationVerified, false);
});

test("permanently closed native guard cannot regenerate a cooperative idle acknowledgement", (t) => {
  const { guard, request, ack } = nativeFixture(t);
  fs.writeFileSync(
    request,
    JSON.stringify({ schema: 1, phase: "drain", token }),
  );
  guard.refresh();
  assert.equal(fs.existsSync(ack), true);
  guard.close();
  fs.unlinkSync(ack);
  guard.refresh();
  assert.equal(fs.existsSync(ack), false);
});

test("native cooperative receipt requires a valid idle snapshot despite an optimistic legacy idle callback", (t) => {
  const { guard, request, ack, setWork } = nativeFixture(t, {
    isIdle: () => true,
  });
  fs.writeFileSync(
    request,
    JSON.stringify({ schema: 1, phase: "drain", token }),
  );
  for (const work of [
    { activeJobs: 1, queuedJobs: 0, workersIdle: true },
    { activeJobs: 0, queuedJobs: 1, workersIdle: true },
    { activeJobs: 0, queuedJobs: 0, workersIdle: false },
    { activeJobs: 0, queuedJobs: 0, workersIdle: true, authenticated: true },
    { activeJobs: 0, queuedJobs: 0, workersIdle: "true" },
    { activeJobs: -1, queuedJobs: 0, workersIdle: true },
  ]) {
    setWork(work);
    assert.doesNotThrow(() => guard.refresh());
    assert.equal(fs.existsSync(ack), false);
  }
  setWork({ activeJobs: 0, queuedJobs: 0, workersIdle: true });
  guard.refresh();
  assert.equal(JSON.parse(fs.readFileSync(ack, "utf8")).cooperativeIdle, true);
});

test("native snapshot includes all runner queues and worker activity without inferring idle", (t) => {
  const { guard, setWork } = nativeFixture(t);
  setWork({ activeJobs: 2, queuedJobs: 3, workersIdle: false });
  assert.deepEqual(guard.closeAdmission(), {
    admission: "closed",
    activeRequests: 0,
    pendingResponses: 0,
    activeJobs: 2,
    queuedJobs: 3,
    workersIdle: false,
  });
  setWork({ activeJobs: 0, queuedJobs: 0, workersIdle: false });
  assert.equal(guard.snapshot().workersIdle, false);
  setWork({ activeJobs: 0, queuedJobs: 0, workersIdle: true });
  assert.equal(guard.snapshot().workersIdle, true);
});

test("native reopen cannot override owner maintenance or an invalid marker", (t) => {
  const { guard, request } = nativeFixture(t);
  for (const contents of [
    JSON.stringify({ schema: 1, phase: "drain", token }),
    "{",
  ]) {
    fs.writeFileSync(request, contents);
    assert.throws(() => guard.reopenAdmission(), /REOPEN_UNVERIFIED/);
    assert.equal(guard.canStart(), false);
    assert.equal(guard.snapshot().admission, "closed");
    assert.equal(fs.readFileSync(request, "utf8"), contents);
  }
  fs.unlinkSync(request);
  assert.equal(guard.canStart(), false);
  assert.equal(guard.reopenAdmission().admission, "open");
});

for (const [description, contents] of [
  [
    "valid maintenance marker",
    JSON.stringify({ schema: 1, phase: "drain", token }),
  ],
  ["invalid maintenance marker", "{"],
]) {
  test(`failed native reopen from an open guard stays closed after removing the ${description}`, async (t) => {
    const { guard, request } = nativeFixture(t);
    assert.equal(guard.reopenAdmission().admission, "open");
    assert.equal(guard.canStart(), true);
    fs.writeFileSync(request, contents);

    assert.throws(() => guard.reopenAdmission(), /REOPEN_UNVERIFIED/);
    assert.equal(guard.canStart(), false);
    assert.equal(fs.readFileSync(request, "utf8"), contents);
    fs.unlinkSync(request);

    assert.equal(
      guard.canStart(),
      false,
      "failed reopen must discard the previous open state",
    );
    assert.equal(guard.snapshot().admission, "closed");
    await assert.rejects(
      guard.run(() =>
        assert.fail("work started without a new successful reopen"),
      ),
      /UPDATE_MAINTENANCE/,
    );
    assert.equal(guard.reopenAdmission().admission, "open");
    assert.equal(
      await guard.run(async () => "explicitly reopened"),
      "explicitly reopened",
    );
  });
}

test("invalid native counters cannot reopen admission or manufacture an observation", (t) => {
  const { guard, setWork } = nativeFixture(t);
  for (const work of [
    null,
    { activeJobs: -1, queuedJobs: 0, workersIdle: true },
    { activeJobs: 0, queuedJobs: 0x100000000, workersIdle: true },
    { activeJobs: 0, queuedJobs: 0, workersIdle: 1 },
    { activeJobs: 0, queuedJobs: 0, workersIdle: true, authenticated: true },
    { activeJobs: 0, queuedJobs: -0, workersIdle: true },
  ]) {
    setWork(work);
    assert.throws(() => guard.snapshot(), /ACTIVITY_UNVERIFIED/);
    assert.throws(() => guard.reopenAdmission(), /ACTIVITY_UNVERIFIED/);
    assert.equal(guard.canStart(), false);
  }
});

test("closing the native guard is permanent and cannot leak a reopened gate", async (t) => {
  const { guard } = nativeFixture(t);
  guard.reopenAdmission();
  guard.close();
  guard.close();
  assert.equal(guard.canStart(), false);
  assert.throws(() => guard.snapshot(), /ACTIVITY_CLOSED/);
  assert.throws(() => guard.reopenAdmission(), /ACTIVITY_CLOSED/);
  assert.throws(() => guard.closeAdmission(), /ACTIVITY_CLOSED/);
  await assert.rejects(
    guard.track(async () => assert.fail("started after close")),
    /UPDATE_MAINTENANCE/,
  );
  await assert.rejects(
    guard.trackResponse(async () => assert.fail("response after close")),
    /UPDATE_MAINTENANCE/,
  );
});
