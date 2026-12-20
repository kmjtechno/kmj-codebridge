import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutopilotJournal } from "../src/autopilot.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-invalid-transition-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let clock = Date.parse("2026-12-04T00:00:00.000Z");
  const journal = new AutopilotJournal(root, {
    now: () => clock,
    leaseMs: 60000,
  });
  journal.enqueue({
    project: "p1",
    key: "parent",
    objective: "verified parent",
  });
  const parent = journal.claim("p1");
  const child = journal.enqueue({
    project: "p1",
    key: "child",
    objective: "after parent",
    dependsOn: [parent.id],
  });
  return {
    root,
    journal,
    parent,
    child,
    advance: () => {
      clock += 10000;
    },
  };
}

function assertUnchanged(f, operation, error) {
  const before = structuredClone(f.journal.state);
  const durableBefore = fs.readFileSync(
    path.join(f.root, "state.json"),
    "utf8",
  );
  assert.throws(operation, error);
  assert.deepEqual(f.journal.state, before);
  assert.equal(
    fs.readFileSync(path.join(f.root, "state.json"), "utf8"),
    durableBefore,
  );
}

test("rejected completion cannot publish success or unblock dependent work", (t) => {
  const f = fixture(t);
  assertUnchanged(
    f,
    () =>
      f.journal.complete(f.parent.id, "p1", {
        state: "succeeded",
        result: null,
        leaseToken: f.parent.leaseToken,
      }),
    /INVALID_AUTOPILOT_TEXT/,
  );
  assert.equal(
    f.journal.hasReady("p1", (task) => task.id === f.child.id),
    false,
  );
  f.journal.complete(f.parent.id, "p1", {
    state: "succeeded",
    result: "verified",
    leaseToken: f.parent.leaseToken,
  });
  assert.equal(f.journal.claim("p1").id, f.child.id);
});

test("rejected wait preserves the current running state and fencing token", (t) => {
  const f = fixture(t);
  assertUnchanged(
    f,
    () => f.journal.wait(f.parent.id, "p1", null, f.parent.leaseToken),
    /INVALID_AUTOPILOT_TEXT/,
  );
  assert.equal(
    f.journal.wait(f.parent.id, "p1", "blocked", f.parent.leaseToken).state,
    "waiting",
  );
});

for (const [payload, error] of [
  [{ summary: null, next: "continue" }, /INVALID_AUTOPILOT_TEXT/],
  [{ summary: "done", next: null }, /INVALID_AUTOPILOT_TEXT/],
  [
    { summary: "done", next: "continue", modelUsage: {} },
    /INVALID_MODEL_ATTRIBUTION/,
  ],
]) {
  test(`rejected checkpoint does not renew its lease: ${JSON.stringify(payload)}`, (t) => {
    const f = fixture(t);
    f.advance();
    assertUnchanged(
      f,
      () =>
        f.journal.checkpoint(f.parent.id, "p1", {
          ...payload,
          leaseToken: f.parent.leaseToken,
        }),
      error,
    );
    f.journal.checkpoint(f.parent.id, "p1", {
      summary: "valid",
      next: "continue",
      leaseToken: f.parent.leaseToken,
    });
    assert.notEqual(
      f.journal.get(f.parent.id, "p1").lease.expiresAt,
      f.parent.lease.expiresAt,
    );
  });
}
