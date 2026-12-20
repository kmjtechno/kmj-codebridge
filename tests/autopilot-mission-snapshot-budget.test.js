import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutopilotJournal } from "../src/autopilot.js";

const BUDGET = 8 * 1024 * 1024;
// Exercise UTF-8 bytes and JSON escapes, not just JavaScript string length.
const TEXT = "é\n".repeat(4096);
const AT = "2026-12-04T00:00:00.000Z";
const serializedBytes = (value) => Buffer.byteLength(JSON.stringify(value));

function historicalMission(index) {
  return {
    id: `historical-mission-${index}`,
    project: "p1",
    key: `historical-${index}`,
    fingerprint: "a".repeat(64),
    objective: "Previously verified mission",
    acceptanceCriteria: [],
    requirements: {},
    ownerGates: [],
    definitionOfDone: "Previously verified",
    aiBudget: "balanced",
    taskSpecs: [],
    taskIds: {},
    terminalTaskSnapshots: [],
    evidence: [],
    createdAt: AT,
    updatedAt: AT,
  };
}

function appendHistory(missions, snapshot) {
  let mission = missions.at(-1);
  if (!mission || mission.taskSpecs.length === 50) {
    mission = historicalMission(missions.length);
    missions.push(mission);
  }
  const key = `task-${mission.taskSpecs.length}`;
  mission.taskSpecs.push({ key, objective: key, priority: 0, dependsOn: [] });
  mission.taskIds[key] = snapshot.id;
  mission.terminalTaskSnapshots.push(snapshot);
}

function fullHistory() {
  const missions = [];
  let bytes = 0;
  let index = 0;
  for (;;) {
    const snapshot = {
      id: `historical-task-${index++}`,
      state: "succeeded",
      result: TEXT,
      checkpoint: { summary: TEXT, next: TEXT, at: AT },
    };
    const newMission =
      !missions.length || missions.at(-1).taskSpecs.length === 50;
    const extraBytes = serializedBytes(snapshot) + (newMission ? 2 : 1);
    if (bytes + extraBytes > BUDGET)
      return { missions, bytes, overflow: snapshot };
    appendHistory(missions, snapshot);
    bytes += extraBytes;
  }
}

function fixture(t, withNonmission = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-mission-budget-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const maxTasks = withNonmission ? 2 : 1;
  const journal = new AutopilotJournal(root, { maxTasks });
  const mission = journal.compileMission({
    project: "p1",
    key: "target",
    objective: "Retain exact terminal evidence",
    tasks: [{ key: "target", objective: "Complete work", dependsOn: [] }],
    definitionOfDone: "Verified outcome",
  });
  const task = journal.claim("p1");
  journal.checkpoint(task.id, "p1", {
    summary: TEXT,
    next: TEXT,
    leaseToken: task.leaseToken,
  });
  journal.complete(task.id, "p1", {
    state: "succeeded",
    result: TEXT,
    leaseToken: task.leaseToken,
  });
  journal.get(task.id, "p1").updatedAt = "2020-01-01T00:00:00.000Z";
  let removable = null;
  if (withNonmission) {
    removable = journal.enqueue({
      project: "p1",
      key: "unrelated",
      objective: "Independent completed work",
    });
    const owned = journal.claim("p1");
    journal.complete(owned.id, "p1", {
      state: "succeeded",
      result: "done",
      leaseToken: owned.leaseToken,
    });
  }
  const history = fullHistory();
  assert.equal(
    history.bytes,
    history.missions.reduce(
      (sum, item) => sum + serializedBytes(item.terminalTaskSnapshots),
      0,
    ),
  );
  assert.ok(history.bytes <= BUDGET);
  assert.ok(
    history.bytes +
      serializedBytes([
        {
          id: task.id,
          state: "succeeded",
          result: TEXT,
          checkpoint: journal.get(task.id, "p1").checkpoint,
        },
      ]) >
      BUDGET,
  );
  journal.state.missions.push(...history.missions);
  journal.persist();
  return {
    root,
    maxTasks,
    journal: new AutopilotJournal(root, { maxTasks }),
    mission,
    task,
    removable,
    history,
  };
}

test("exhausted snapshot budget preserves the terminal record, disk and exact evidence", (t) => {
  const f = fixture(t);
  const before = structuredClone(f.journal.state);
  const status = f.journal.missionStatus(f.mission.id, "p1");
  const disk = fs.readFileSync(path.join(f.root, "state.json"), "utf8");
  assert.throws(
    () =>
      f.journal.enqueue({
        project: "p1",
        key: "next",
        objective: "Needs capacity",
      }),
    /AUTOPILOT_JOURNAL_FULL/,
  );
  assert.deepEqual(f.journal.state, before);
  assert.equal(fs.readFileSync(path.join(f.root, "state.json"), "utf8"), disk);
  assert.deepEqual(f.journal.missionStatus(f.mission.id, "p1"), status);
  const reopened = new AutopilotJournal(f.root, { maxTasks: f.maxTasks });
  assert.equal(reopened.get(f.task.id, "p1").state, "succeeded");
  assert.deepEqual(reopened.missionStatus(f.mission.id, "p1"), status);
});

test("snapshot budget does not prevent pruning later nonmission terminal records", (t) => {
  const f = fixture(t, true);
  const original = structuredClone(f.journal.get(f.task.id, "p1"));
  const status = f.journal.missionStatus(f.mission.id, "p1");
  const next = f.journal.enqueue({
    project: "p1",
    key: "next",
    objective: "Independent next work",
  });
  assert.deepEqual(f.journal.get(f.task.id, "p1"), original);
  assert.throws(
    () => f.journal.get(f.removable.id, "p1"),
    /AUTOPILOT_TASK_NOT_FOUND/,
  );
  assert.equal(f.journal.state.tasks.length, 2);
  assert.equal(
    f.journal.getMission(f.mission.id, "p1").terminalTaskSnapshots,
    undefined,
  );
  const reopened = new AutopilotJournal(f.root, { maxTasks: f.maxTasks });
  assert.deepEqual(reopened.missionStatus(f.mission.id, "p1"), status);
  assert.equal(reopened.claim("p1").id, next.id);
});

test("reload rejects aggregate history exceeding eight MiB without rewriting it", (t) => {
  const f = fixture(t);
  const state = structuredClone(f.journal.state);
  const historyMissions = state.missions.slice(1);
  appendHistory(historyMissions, f.history.overflow);
  state.missions = [state.missions[0], ...historyMissions];
  const historyBytes = historyMissions.reduce(
    (sum, mission) => sum + serializedBytes(mission.terminalTaskSnapshots),
    0,
  );
  assert.ok(historyBytes > BUDGET);
  const file = path.join(f.root, "state.json");
  const disk = JSON.stringify(state);
  fs.writeFileSync(file, disk);
  assert.throws(
    () => new AutopilotJournal(f.root, { maxTasks: f.maxTasks }),
    /CORRUPT_AUTOPILOT_STATE/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), disk);
});
