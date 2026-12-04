import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutopilotJournal } from "../src/autopilot.js";

function fixture(t, maxTasks = 500) {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "cb-dependency-retention-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, journal: new AutopilotJournal(root, { maxTasks }) };
}

function finish(journal, key, state = "succeeded") {
  const task = journal.enqueue({ project: "p1", key, objective: key });
  const owned = journal.claim("p1", {
    eligible: (candidate) => candidate.id === task.id,
  });
  journal.complete(task.id, "p1", {
    state,
    result: "finished",
    leaseToken: owned.leaseToken,
  });
  return task;
}

test("admitting a dependent cannot prune its successful prerequisite", (t) => {
  const { root, journal } = fixture(t, 2);
  const parent = finish(journal, "parent");
  const unrelated = finish(journal, "unrelated");
  journal.get(parent.id, "p1").updatedAt = "2026-01-01T00:00:00.000Z";
  journal.get(unrelated.id, "p1").updatedAt = "2026-01-02T00:00:00.000Z";

  const child = journal.enqueue({
    project: "p1",
    key: "child",
    objective: "after parent",
    dependsOn: [parent.id],
  });
  assert.equal(journal.get(parent.id, "p1").state, "succeeded");
  assert.throws(
    () => journal.get(unrelated.id, "p1"),
    /AUTOPILOT_TASK_NOT_FOUND/,
  );
  const reopened = new AutopilotJournal(root, { maxTasks: 2 });
  assert.equal(reopened.claim("p1").id, child.id);
});

test("full journal refuses admission instead of deleting the only prerequisite", (t) => {
  const { root, journal } = fixture(t, 1);
  const parent = finish(journal, "parent");
  const before = structuredClone(journal.state);
  const durableBefore = fs.readFileSync(path.join(root, "state.json"), "utf8");
  assert.throws(
    () =>
      journal.enqueue({
        project: "p1",
        key: "child",
        objective: "after parent",
        dependsOn: [parent.id],
      }),
    /AUTOPILOT_JOURNAL_FULL/,
  );
  assert.deepEqual(journal.state, before);
  assert.equal(
    fs.readFileSync(path.join(root, "state.json"), "utf8"),
    durableBefore,
  );
});

for (const state of ["failed", "cancelled"]) {
  test(`a new dependent of an already ${state} task fails durably`, (t) => {
    const { root, journal } = fixture(t);
    const parent = finish(journal, "parent", state);
    const input = {
      project: "p1",
      key: "child",
      objective: "must not run",
      dependsOn: [parent.id],
    };
    const child = journal.enqueue(input);
    assert.equal(child.state, "failed");
    assert.equal(child.lastReason, "dependency_failed");
    assert.equal(journal.claim("p1"), null);
    assert.equal(journal.enqueue(input).id, child.id);
    const reopened = new AutopilotJournal(root);
    assert.equal(reopened.get(child.id, "p1").state, "failed");
    assert.equal(reopened.status("p1").counts.queued, 0);
  });
}
