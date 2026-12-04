import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutopilotJournal } from "../src/autopilot.js";

function fixture(t, { state = "succeeded", evidence = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-mission-retention-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = new AutopilotJournal(root, { maxTasks: 1 });
  const input = {
    project: "p1",
    key: "mission",
    objective: "Preserve verified mission outcomes",
    acceptanceCriteria: ["Verification recorded"],
    tasks: [{ key: "first", objective: "bounded work", dependsOn: [] }],
    definitionOfDone: "Verified task and evidence",
  };
  const mission = journal.compileMission(input);
  const task = journal.claim("p1");
  journal.checkpoint(task.id, "p1", {
    summary: "verified step",
    next: "report",
    leaseToken: task.leaseToken,
  });
  journal.complete(task.id, "p1", {
    state,
    result: "Exact verified outcome",
    leaseToken: task.leaseToken,
  });
  if (evidence)
    journal.missionEvidence(mission.id, "p1", 0, "Recorded verification");
  const before = journal.missionStatus(mission.id, "p1");
  journal.enqueue({
    project: "p1",
    key: "filler",
    objective: "New work at capacity",
  });
  return { root, journal, mission, input, task, before };
}

for (const options of [
  { state: "succeeded", evidence: true, expected: "succeeded" },
  { state: "succeeded", evidence: false, expected: "evidence_pending" },
  { state: "failed", evidence: true, expected: "failed" },
  { state: "cancelled", evidence: true, expected: "failed" },
]) {
  test(`pruned mission outcome survives restart: ${options.state}, evidence=${options.evidence}`, (t) => {
    const f = fixture(t, options);
    assert.throws(
      () => f.journal.get(f.task.id, "p1"),
      /AUTOPILOT_TASK_NOT_FOUND/,
    );
    assert.equal(f.journal.state.tasks.length, 1);
    assert.deepEqual(f.journal.missionStatus(f.mission.id, "p1"), f.before);
    assert.equal(f.journal.compileMission(f.input).state, options.expected);
    const reopened = new AutopilotJournal(f.root, { maxTasks: 1 });
    assert.deepEqual(reopened.missionStatus(f.mission.id, "p1"), f.before);
    assert.equal(reopened.compileMission(f.input).id, f.mission.id);
    assert.equal(reopened.state.tasks.length, 1);
    assert.throws(
      () => reopened.missionStatus(f.mission.id, "other"),
      /MISSION_NOT_FOUND/,
    );
    assert.doesNotMatch(
      JSON.stringify(reopened.state.missions),
      new RegExp(f.task.leaseToken),
    );
  });
}

test("missing legacy mission tasks remain unverified without terminal snapshots", (t) => {
  const f = fixture(t);
  const state = JSON.parse(
    fs.readFileSync(path.join(f.root, "state.json"), "utf8"),
  );
  delete state.missions[0].terminalTaskSnapshots;
  fs.writeFileSync(path.join(f.root, "state.json"), JSON.stringify(state));
  const reopened = new AutopilotJournal(f.root, { maxTasks: 1 });
  const status = reopened.missionStatus(f.mission.id, "p1");
  assert.equal(status.state, "active");
  assert.equal(status.tasks[0].state, "pending_materialization");
});

function partialMissionInput() {
  return {
    project: "p1",
    key: "partial",
    objective: "Resume materialization after capacity returns",
    tasks: [
      { key: "parent", objective: "first", dependsOn: [] },
      { key: "child", objective: "second", dependsOn: ["parent"] },
    ],
    definitionOfDone: "Both tasks verified",
  };
}

test("partial mission protects prerequisites until its children are materialized", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-partial-mission-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = new AutopilotJournal(root, { maxTasks: 2 });
  journal.enqueue({
    project: "p1",
    key: "filler",
    objective: "Occupy capacity",
  });
  const input = partialMissionInput();
  assert.throws(() => journal.compileMission(input), /AUTOPILOT_JOURNAL_FULL/);
  const mission = journal.state.missions[0];
  const parentId = mission.taskIds.parent;
  assert.equal(mission.taskIds.child, undefined);
  for (const key of [parentId, null]) {
    const task = journal.claim("p1", {
      eligible: (candidate) => key === null || candidate.id === key,
    });
    journal.complete(task.id, "p1", {
      state: "succeeded",
      result: "verified",
      leaseToken: task.leaseToken,
    });
  }
  journal.get(parentId, "p1").updatedAt = "2026-01-01T00:00:00.000Z";
  journal.enqueue({
    project: "p1",
    key: "unrelated",
    objective: "Independent next work",
  });
  assert.equal(journal.get(parentId, "p1").state, "succeeded");
  const independent = journal.claim("p1");
  journal.complete(independent.id, "p1", {
    state: "succeeded",
    result: "verified",
    leaseToken: independent.leaseToken,
  });

  const resumed = journal.compileMission(input);
  const child = journal.claim("p1");
  assert.equal(child.id, resumed.tasks[1].taskId);
  assert.deepEqual(child.dependsOn, [parentId]);
  journal.complete(child.id, "p1", {
    state: "succeeded",
    result: "verified",
    leaseToken: child.leaseToken,
  });
  journal.enqueue({
    project: "p1",
    key: "future",
    objective: "Completed mission must not pin capacity",
  });
  const reopened = new AutopilotJournal(root, { maxTasks: 2 });
  assert.equal(reopened.missionStatus(mission.id, "p1").state, "succeeded");
  assert.equal(reopened.state.tasks.length, 2);
});

test("legacy snapshot-only prerequisite cannot authorize new task execution", (t) => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "cb-legacy-partial-mission-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = new AutopilotJournal(root, { maxTasks: 1 });
  const input = partialMissionInput();
  assert.throws(() => journal.compileMission(input), /AUTOPILOT_JOURNAL_FULL/);
  const parent = journal.claim("p1");
  journal.complete(parent.id, "p1", {
    state: "succeeded",
    result: "verified",
    leaseToken: parent.leaseToken,
  });
  const state = structuredClone(journal.state);
  const task = state.tasks[0];
  state.tasks = [];
  state.missions[0].terminalTaskSnapshots = [
    {
      id: task.id,
      state: task.state,
      result: task.result,
      checkpoint: task.checkpoint,
    },
  ];
  fs.writeFileSync(path.join(root, "state.json"), JSON.stringify(state));
  const reopened = new AutopilotJournal(root, { maxTasks: 2 });
  assert.throws(
    () => reopened.compileMission(input),
    /AUTOPILOT_DEPENDENCY_NOT_FOUND/,
  );
  assert.equal(reopened.claim("p1"), null);
  const status = reopened.missionStatus(state.missions[0].id, "p1");
  assert.equal(status.state, "active");
  assert.equal(status.tasks[1].state, "pending_materialization");
  assert.equal(status.tasks[1].taskId, null);
});

test("prototype-named mission keys materialize, complete and retain dependencies", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-mission-own-keys-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = new AutopilotJournal(root, { maxTasks: 3 });
  const mission = journal.compileMission({
    project: "p1",
    key: "prototype-keys",
    objective: "All accepted task keys work",
    tasks: [
      { key: "__proto__", objective: "first", dependsOn: [] },
      { key: "constructor", objective: "second", dependsOn: ["__proto__"] },
      { key: "toString", objective: "third", dependsOn: ["constructor"] },
    ],
    definitionOfDone: "All three verified",
  });
  for (const expected of mission.tasks) {
    assert.equal(typeof expected.taskId, "string");
    const task = journal.claim("p1");
    assert.equal(task.id, expected.taskId);
    journal.complete(task.id, "p1", {
      state: "succeeded",
      result: expected.key,
      leaseToken: task.leaseToken,
    });
  }
  const before = journal.missionStatus(mission.id, "p1");
  assert.equal(before.state, "succeeded");
  for (let i = 0; i < 3; i++) {
    journal.enqueue({ project: "p1", key: `new-${i}`, objective: "Next work" });
  }
  const reopened = new AutopilotJournal(root, { maxTasks: 3 });
  assert.deepEqual(reopened.missionStatus(mission.id, "p1"), before);
  assert.equal(reopened.state.missions[0].terminalTaskSnapshots.length, 3);
});

const corruptions = [
  [
    "nonterminal outcome",
    (mission) => {
      mission.terminalTaskSnapshots[0].state = "queued";
    },
  ],
  [
    "foreign task ID",
    (mission) => {
      mission.terminalTaskSnapshots[0].id = "foreign";
    },
  ],
  [
    "unknown snapshot field",
    (mission) => {
      mission.terminalTaskSnapshots[0].leaseToken = "forged";
    },
  ],
  [
    "duplicate outcome",
    (mission) => {
      mission.terminalTaskSnapshots.push(mission.terminalTaskSnapshots[0]);
    },
  ],
  [
    "non-string result",
    (mission) => {
      mission.terminalTaskSnapshots[0].result = {};
    },
  ],
  [
    "oversized result",
    (mission) => {
      mission.terminalTaskSnapshots[0].result = "x".repeat(8193);
    },
  ],
  [
    "unknown checkpoint field",
    (mission) => {
      mission.terminalTaskSnapshots[0].checkpoint.verified = true;
    },
  ],
  [
    "invalid checkpoint time",
    (mission) => {
      mission.terminalTaskSnapshots[0].checkpoint.at = "invalid";
    },
  ],
  [
    "forged model receipt",
    (mission) => {
      mission.terminalTaskSnapshots[0].checkpoint.modelUsage = {
        provider: "forged",
      };
    },
  ],
  [
    "oversized snapshot list",
    (mission) => {
      mission.terminalTaskSnapshots = Array(51).fill(
        mission.terminalTaskSnapshots[0],
      );
    },
  ],
];

for (const [name, corrupt] of corruptions) {
  test(`restart rejects malformed mission history: ${name}`, (t) => {
    const f = fixture(t);
    const file = path.join(f.root, "state.json");
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    corrupt(state.missions[0]);
    fs.writeFileSync(file, JSON.stringify(state));
    assert.throws(
      () => new AutopilotJournal(f.root, { maxTasks: 1 }),
      /CORRUPT_AUTOPILOT_STATE/,
    );
  });
}
