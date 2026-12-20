import assert from "node:assert/strict";
import test from "node:test";
import { startAutopilotContinuationBridge } from "../src/autopilot-continuation-bridge.js";

const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const wake = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, projects, post) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  let reads = 0;
  const subscribers = new Set();
  const bridge = startAutopilotContinuationBridge({
    journal: {
      status() {
        reads++;
        return { tasks: [], next: { id } };
      },
      subscribe(fn) {
        subscribers.add(fn);
        return () => subscribers.delete(fn);
      },
    },
    stateDir: "unused",
    projects,
    now: () => now,
    coordination: { post },
  });
  t.after(() => bridge.close());
  return {
    bridge,
    reads: () => reads,
    emit: () => {
      for (const fn of subscribers) fn();
    },
    async advance(ms) {
      now += ms;
      t.mock.timers.tick(ms);
      await wake();
    },
  };
}

test("quiet journal retries after cooldown and returns to event-only delivery", async (t) => {
  let attempts = 0;
  const f = fixture(t, ["p1"], (_project, record) => {
    assert.equal(record.requestKey, "next-" + id);
    assert.equal(record.reportedGate, "unknown");
    if (++attempts === 1) throw new Error("Transient mailbox failure");
  });
  await wake();
  assert.equal(attempts, 1);
  assert.equal(f.bridge.status("p1").lastError, "COORDINATION_HANDOFF_FAILED");
  await f.advance(59_999);
  assert.equal(attempts, 1);
  await f.advance(1);
  assert.equal(attempts, 2);
  assert.equal(f.bridge.status("p1").lastError, null);
  const reads = f.reads();
  await f.advance(120_000);
  assert.equal(f.reads(), reads);
  assert.equal(f.bridge.status("p1").deliveredThisProcess, 1);
});

test("persistent failures are bounded and close cancels the retry", async (t) => {
  let attempts = 0;
  const f = fixture(t, ["p1"], () => {
    attempts++;
    throw new Error("Unavailable mailbox");
  });
  await wake();
  for (let i = 0; i < 20; i++) f.emit();
  await wake();
  assert.equal(attempts, 1);
  await f.advance(60_000);
  assert.equal(attempts, 2);
  await f.advance(60_000);
  assert.equal(attempts, 3);
  f.bridge.close();
  const reads = f.reads();
  await f.advance(120_000);
  f.emit();
  await wake();
  assert.equal(f.reads(), reads);
  assert.equal(attempts, 3);
});

test("successful independent delivery does not hide a pending failure", async (t) => {
  const posted = [];
  let recovered = false;
  const f = fixture(t, ["p1", "p2"], (project) => {
    if (project === "p1" && !recovered) throw new Error("Unavailable mailbox");
    posted.push(project);
  });
  await wake();
  assert.deepEqual(posted, ["p2"]);
  assert.equal(f.bridge.status("p1").lastError, "COORDINATION_HANDOFF_FAILED");
  recovered = true;
  await f.advance(60_000);
  assert.deepEqual(posted, ["p2", "p1"]);
  assert.equal(f.bridge.status("p1").lastError, null);
  assert.equal(f.bridge.status("p1").automaticChatWake, false);
  assert.equal(f.bridge.status("p1").backgroundInference, false);
});
