test("mission contract persists a dependency-aware DAG and resumes after restart", (t) => {
  const { root, journal } = fixture(t);
  const mission = journal.compileMission({
    project: "p1",
    key: "auth-hardening",
    objective: "Make authentication production-ready.",
    acceptanceCriteria: [
      "Authentication tests pass.",
      "Security review evidence is recorded.",
    ],
    requirements: {
      security: ["No plaintext credentials."],
      reliability: ["Restart-safe state."],
      performance: [],
      documentation: ["Document behavior changes."],
    },
    tasks: [
      {
        key: "inspect",
        objective: "Inspect current authentication architecture.",
        priority: 20,
        dependsOn: [],
      },
      {
        key: "tests",
        objective: "Add targeted authentication tests.",
        priority: 10,
        dependsOn: ["inspect"],
      },
      {
        key: "docs",
        objective: "Update authentication documentation.",
        priority: 5,
        dependsOn: ["inspect"],
      },
    ],
    ownerGates: ["Production deployment requires approval."],
    definitionOfDone:
      "All acceptance criteria map to evidence and every mission task succeeds.",
    aiBudget: "balanced",
  });

  assert.equal(mission.state, "active");
  assert.equal(mission.tasks.length, 3);
  assert.equal(mission.tasks[0].key, "inspect");
  const first = journal.claim("p1");
  assert.equal(first.objective, "Inspect current authentication architecture.");
  journal.complete(first.id, "p1", {
    state: "succeeded",
    result: "inspected",
    leaseToken: first.leaseToken,
  });

  const reloaded = new AutopilotJournal(root);
  const resumed = reloaded.missionStatus(mission.id, "p1");
  assert.equal(
    resumed.tasks.find((task) => task.key === "inspect").state,
    "succeeded",
  );
  assert.equal(
    resumed.tasks
      .filter((task) => ["tests", "docs"].includes(task.key))
      .every((task) => task.state === "queued"),
    true,
  );
  assert.equal(reloaded.status("p1").counts.queued, 2);
});

test("mission compilation is idempotent, redacted and rejects dependency cycles", (t) => {
  const { journal } = fixture(t);
  const input = {
    project: "p1",
    key: "secure-mission",
    objective: "token=REAL_SECRET harden auth",
    acceptanceCriteria: ["No leaked credentials."],
    requirements: {
      security: ["password=REAL_SECRET never persists"],
      reliability: [],
      performance: [],
      documentation: [],
    },
    tasks: [
      {
        key: "one",
        objective: "first task",
        priority: 0,
        dependsOn: [],
      },
    ],
    ownerGates: [],
    definitionOfDone: "Evidence complete.",
    aiBudget: "economical",
  };
  const first = journal.compileMission(input);
  const second = journal.compileMission(input);
  assert.equal(second.id, first.id);
  assert.ok(!JSON.stringify(first).includes("REAL_SECRET"));

  assert.throws(
    () =>
      journal.compileMission({
        ...input,
        key: "cycle",
        objective: "cycle",
        tasks: [
          { key: "a", objective: "a", priority: 0, dependsOn: ["b"] },
          { key: "b", objective: "b", priority: 0, dependsOn: ["a"] },
        ],
      }),
    /MISSION_DEPENDENCY_CYCLE/,
  );
});

test("mission succeeds only after task success and acceptance evidence", (t) => {
  const { journal } = fixture(t);
  const mission = journal.compileMission({
    project: "p1",
    key: "evidence",
    objective: "finish with evidence",
    acceptanceCriteria: ["Gate is green."],
    requirements: {
      security: [],
      reliability: [],
      performance: [],
      documentation: [],
    },
    tasks: [
      {
        key: "gate",
        objective: "run gate",
        priority: 0,
        dependsOn: [],
      },
    ],
    ownerGates: [],
    definitionOfDone: "Green gate has evidence.",
    aiBudget: "maximum_assurance",
  });
  const task = journal.claim("p1");
  journal.complete(task.id, "p1", {
    state: "succeeded",
    result: "green",
    leaseToken: task.leaseToken,
  });
  assert.equal(
    journal.missionStatus(mission.id, "p1").state,
    "evidence_pending",
  );
  const complete = journal.missionEvidence(
    mission.id,
    "p1",
    0,
    "CI run 123 succeeded.",
  );
  assert.equal(complete.state, "succeeded");
  assert.equal(complete.evidenceComplete, true);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutopilotJournal } from "../src/autopilot.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-autopilot-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, journal: new AutopilotJournal(root) };
}

test("claims highest-priority dependency-ready task", (t) => {
  const { journal } = fixture(t);
  const first = journal.enqueue({
    project: "p1",
    key: "foundation",
    objective: "finish foundation",
    priority: 1,
  });
  journal.enqueue({
    project: "p1",
    key: "blocked-high",
    objective: "depends on foundation",
    priority: 100,
    dependsOn: [first.id],
  });
  const independent = journal.enqueue({
    project: "p1",
    key: "independent",
    objective: "safe independent work",
    priority: 10,
  });
  assert.equal(journal.claim("p1").id, independent.id);
});

test("waiting task does not block independent queued work", (t) => {
  const { journal } = fixture(t);
  const blocked = journal.enqueue({
    project: "p1",
    key: "blocked",
    objective: "needs owner action",
    priority: 20,
  });
  journal.enqueue({
    project: "p1",
    key: "ready",
    objective: "continue independently",
    priority: 10,
  });
  const claimed = journal.claim("p1");
  assert.equal(claimed.id, blocked.id);
  journal.wait(blocked.id, "p1", "owner approval required", claimed.leaseToken);
  assert.equal(journal.claim("p1").key, "ready");
});

test("restart requeues running task and preserves checkpoint", (t) => {
  const { root, journal } = fixture(t);
  const task = journal.enqueue({
    project: "p1",
    key: "resume",
    objective: "long autonomous task",
  });
  const claimed = journal.claim("p1");
  journal.checkpoint(task.id, "p1", {
    summary: "phase one complete",
    next: "continue phase two",
    leaseToken: claimed.leaseToken,
  });

  const reloaded = new AutopilotJournal(root);
  const status = reloaded.status("p1");
  const recovered = status.tasks.find((candidate) => candidate.id === task.id);
  assert.equal(recovered.state, "queued");
  assert.equal(recovered.recoveries, 1);
  assert.equal(recovered.checkpoint.next, "continue phase two");
  assert.equal(recovered.lastReason, "agent_restart");
});

test("idempotency key never creates duplicate work", (t) => {
  const { journal } = fixture(t);
  const input = {
    project: "p1",
    key: "same",
    objective: "one task only",
    priority: 2,
  };
  const first = journal.enqueue(input);
  const second = journal.enqueue(input);
  assert.equal(second.id, first.id);
  assert.throws(
    () => journal.enqueue({ ...input, objective: "different objective" }),
    /AUTOPILOT_IDEMPOTENCY_CONFLICT/,
  );
});

test("dependency becomes runnable only after success", (t) => {
  const { journal } = fixture(t);
  const parent = journal.enqueue({
    project: "p1",
    key: "parent",
    objective: "parent task",
    priority: 1,
  });
  const child = journal.enqueue({
    project: "p1",
    key: "child",
    objective: "child task",
    priority: 100,
    dependsOn: [parent.id],
  });
  const claimedParent = journal.claim("p1");
  assert.equal(claimedParent.id, parent.id);
  journal.complete(parent.id, "p1", {
    state: "succeeded",
    result: "done",
    leaseToken: claimedParent.leaseToken,
  });
  assert.equal(journal.claim("p1").id, child.id);
});

test("persisted task text is redacted", (t) => {
  const { journal } = fixture(t);
  const task = journal.enqueue({
    project: "p1",
    key: "redact",
    objective: "token=" + "REAL_" + "SECRET continue safely",
  });
  assert.doesNotMatch(task.objective, /REAL_SECRET/);
  assert.match(task.objective, /\[REDACTED\]/);
});

test("bounded retention prunes only unreferenced terminal history", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-autopilot-prune-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = new AutopilotJournal(root, { maxTasks: 2 });

  const old = journal.enqueue({
    project: "p1",
    key: "old",
    objective: "old completed work",
  });
  const claimedOld = journal.claim("p1");
  journal.complete(old.id, "p1", {
    state: "succeeded",
    result: "done",
    leaseToken: claimedOld.leaseToken,
  });

  journal.enqueue({
    project: "p1",
    key: "current",
    objective: "current work",
  });
  journal.enqueue({
    project: "p1",
    key: "next",
    objective: "next work",
  });

  const status = journal.status("p1", 10);
  assert.equal(status.tasks.length, 2);
  assert.ok(status.tasks.every((task) => task.id !== old.id));
});

test("rejected enqueue never prunes or mutates existing tasks", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-autopilot-reject-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = new AutopilotJournal(root, { maxTasks: 2 });
  for (const key of ["k1", "k2"]) {
    const task = journal.enqueue({ project: "p1", key, objective: "done" });
    const claimed = journal.claim("p1");
    journal.complete(task.id, "p1", {
      state: "succeeded",
      result: "ok",
      leaseToken: claimed.leaseToken,
    });
  }
  const before = journal.state.tasks.length;
  assert.throws(
    () =>
      journal.enqueue({
        project: "p1",
        key: "bad",
        objective: "missing dependency",
        dependsOn: ["does-not-exist"],
      }),
    /AUTOPILOT_DEPENDENCY_NOT_FOUND/,
  );
  assert.equal(journal.state.tasks.length, before);
});

test("failed dependency cascades so the journal never deadlocks", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-autopilot-fail-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = new AutopilotJournal(root, { maxTasks: 2 });
  const parent = journal.enqueue({
    project: "p1",
    key: "parent",
    objective: "fails",
  });
  const child = journal.enqueue({
    project: "p1",
    key: "child",
    objective: "depends on parent",
    dependsOn: [parent.id],
  });
  const claimedParent = journal.claim("p1");
  journal.complete(parent.id, "p1", {
    state: "failed",
    result: "boom",
    leaseToken: claimedParent.leaseToken,
  });
  assert.equal(journal.get(child.id, "p1").state, "failed");
  assert.equal(journal.get(child.id, "p1").lastReason, "dependency_failed");
  for (let i = 0; i < 4; i++) {
    const filler = journal.enqueue({
      project: "p1",
      key: `filler${i}`,
      objective: "terminal filler",
    });
    const claimedFiller = journal.claim("p1");
    journal.complete(filler.id, "p1", {
      state: "succeeded",
      result: "ok",
      leaseToken: claimedFiller.leaseToken,
    });
  }
  assert.ok(journal.state.tasks.length <= 2);
});

test("dependency failure cascades transitively", (t) => {
  const { journal } = fixture(t);
  const first = journal.enqueue({
    project: "p1",
    key: "first",
    objective: "root",
  });
  const second = journal.enqueue({
    project: "p1",
    key: "second",
    objective: "middle",
    dependsOn: [first.id],
  });
  const third = journal.enqueue({
    project: "p1",
    key: "third",
    objective: "leaf",
    dependsOn: [second.id],
  });
  const claimedFirst = journal.claim("p1");
  journal.complete(first.id, "p1", {
    state: "failed",
    result: "boom",
    leaseToken: claimedFirst.leaseToken,
  });
  assert.equal(journal.get(second.id, "p1").state, "failed");
  assert.equal(journal.get(third.id, "p1").state, "failed");
});

test("successful dependency does not cascade failure", (t) => {
  const { journal } = fixture(t);
  const parent = journal.enqueue({
    project: "p1",
    key: "parent",
    objective: "succeeds",
  });
  const child = journal.enqueue({
    project: "p1",
    key: "child",
    objective: "waits for parent",
    dependsOn: [parent.id],
  });
  const claimedParent = journal.claim("p1");
  journal.complete(parent.id, "p1", {
    state: "succeeded",
    result: "ok",
    leaseToken: claimedParent.leaseToken,
  });
  assert.equal(journal.get(child.id, "p1").state, "queued");
  assert.equal(journal.claim("p1").id, child.id);
});

test("restart retries are bounded so a poison task cannot loop forever", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-autopilot-poison-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let journal = new AutopilotJournal(root, { maxAttempts: 3 });
  const task = journal.enqueue({
    project: "p1",
    key: "poison",
    objective: "always crashes",
  });
  for (let i = 0; i < 3; i++) {
    journal.claim("p1");
    journal = new AutopilotJournal(root, { maxAttempts: 3 });
  }
  const exhausted = journal.get(task.id, "p1");
  assert.equal(exhausted.state, "failed");
  assert.equal(exhausted.lastReason, "max_attempts_exceeded");
  assert.match(exhausted.result, /3 attempts/);
});

test("exhausted task cascades failure to its dependents", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-autopilot-exhaust-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let journal = new AutopilotJournal(root, { maxAttempts: 1 });
  const parent = journal.enqueue({
    project: "p1",
    key: "parent",
    objective: "poison",
  });
  const child = journal.enqueue({
    project: "p1",
    key: "child",
    objective: "depends on poison",
    dependsOn: [parent.id],
  });
  journal.claim("p1");
  journal = new AutopilotJournal(root, { maxAttempts: 1 });
  assert.equal(journal.get(parent.id, "p1").state, "failed");
  assert.equal(journal.get(child.id, "p1").state, "failed");
});

test("mission readiness exposes blocking dependencies and keeps project isolation", (t) => {
  const { journal } = fixture(t);
  const mission = journal.compileMission({
    project: "p1",
    key: "readiness",
    objective: "Run dependency-ready work",
    tasks: [
      { key: "first", objective: "first", dependsOn: [] },
      {
        key: "second",
        objective: "second",
        dependsOn: ["first"],
        priority: 100,
      },
    ],
    definitionOfDone: "both complete",
  });
  const unrelated = journal.enqueue({
    project: "p2",
    key: "unrelated",
    objective: "unrelated",
    priority: 100,
  });
  assert.equal(mission.tasks[0].ready, true);
  assert.equal(mission.tasks[1].ready, false);
  assert.deepEqual(mission.tasks[1].blockingDependencies, ["first"]);
  assert.equal(journal.status("p1").next.id, mission.tasks[0].taskId);
  assert.equal(journal.status("p2").next.id, unrelated.id);
  const first = journal.claim("p1");
  journal.complete(first.id, "p1", {
    state: "succeeded",
    result: "verified",
    leaseToken: first.leaseToken,
  });
  const after = journal.missionStatus(mission.id, "p1");
  assert.equal(after.tasks[1].ready, true);
  assert.deepEqual(after.tasks[1].blockingDependencies, []);
  assert.equal(journal.claim("p1").id, after.tasks[1].taskId);
});

test("restart reconciles a mission interrupted after task persistence", (t) => {
  const { root, journal } = fixture(t);
  const input = {
    project: "p1",
    key: "interrupted-mission",
    objective: "Recover partial mission materialization",
    tasks: [
      { key: "a", objective: "first", dependsOn: [] },
      { key: "b", objective: "second", dependsOn: ["a"] },
    ],
    definitionOfDone: "Both task mappings survive restart",
  };
  const persist = journal.persist.bind(journal);
  let writes = 0;
  journal.persist = () => {
    // Mission and first task are on disk; its mapping is not.
    if (++writes === 3) throw new Error("SIMULATED_POWER_LOSS");
    persist();
  };
  assert.throws(() => journal.compileMission(input), /SIMULATED_POWER_LOSS/);
  const disk = JSON.parse(
    fs.readFileSync(path.join(root, "state.json"), "utf8"),
  );
  assert.equal(disk.tasks.length, 1);
  assert.deepEqual(disk.missions[0].taskIds, {});
  const recovered = new AutopilotJournal(root);
  const mission = recovered.missionStatus(disk.missions[0].id, "p1");
  assert.equal(mission.tasks[0].taskId, disk.tasks[0].id);
  assert.equal(mission.tasks[0].ready, true);
  assert.equal(mission.tasks[1].ready, false);
  assert.equal(recovered.status("p1").counts.queued, 2);
  assert.deepEqual(
    new AutopilotJournal(root)
      .missionStatus(mission.id, "p1")
      .tasks.map((task) => task.taskId),
    mission.tasks.map((task) => task.taskId),
  );
});

test("restart keeps an incomplete mission visible at journal capacity", (t) => {
  const { root } = fixture(t);
  const journal = new AutopilotJournal(root, { maxTasks: 1 });
  assert.throws(
    () =>
      journal.compileMission({
        project: "p1",
        key: "capacity-recovery",
        objective: "Keep incomplete mission observable",
        tasks: [
          { key: "a", objective: "first", dependsOn: [] },
          { key: "b", objective: "second", dependsOn: ["a"] },
        ],
        definitionOfDone: "Both tasks admitted",
      }),
    /AUTOPILOT_JOURNAL_FULL/,
  );
  const disk = JSON.parse(
    fs.readFileSync(path.join(root, "state.json"), "utf8"),
  );
  const recovered = new AutopilotJournal(root, { maxTasks: 1 });
  const mission = recovered.missionStatus(disk.missions[0].id, "p1");
  assert.equal(mission.tasks[0].taskId, disk.tasks[0].id);
  assert.equal(mission.tasks[1].state, "pending_materialization");
  assert.equal(mission.state, "active");
});

test("mission CI binding replaces old evidence and survives restart", (t) => {
  const { root, journal } = fixture(t);
  const mission = journal.compileMission({
    project: "p1",
    key: "ci-binding",
    objective: "Observe one stable candidate",
    tasks: [{ key: "inspect", objective: "Inspect", dependsOn: [] }],
    definitionOfDone: "Independent proof",
  });
  const first = {
    repository: "kmjtechno/kmj-codebridge",
    branch: "integration/mission-ci-binding",
    number: 42,
    base: "a".repeat(40),
    head: "b".repeat(40),
    policyDigest: "c".repeat(64),
    runId: 101,
    runAttempt: 2,
    status: "completed",
    conclusion: "success",
    observedAt: 1000,
  };
  journal.recordMissionCiObservation(mission.id, "p1", first);
  const reopened = new AutopilotJournal(root);
  assert.equal(
    reopened.missionStatus(mission.id, "p1").ciObservation.conclusion,
    "success",
  );
  for (const mutation of [
    { number: 43 },
    { branch: "integration/mission-other" },
  ]) {
    assert.throws(
      () =>
        reopened.recordMissionCiObservation(mission.id, "p1", {
          ...first,
          ...mutation,
        }),
      /MISSION_CI_CANDIDATE_CONFLICT/,
    );
  }
  assert.throws(
    () =>
      reopened.recordMissionCiObservation(mission.id, "p1", {
        ...first,
        runAttempt: 1,
      }),
    /MISSION_CI_OBSERVATION_STALE/,
  );
  for (const mutation of [
    { status: "in_progress", conclusion: null, observedAt: 2000 },
    { conclusion: "failure", observedAt: 2000 },
    { head: "d".repeat(40), observedAt: 2000 },
    { policyDigest: "e".repeat(64), observedAt: 2000 },
  ]) {
    assert.throws(
      () =>
        reopened.recordMissionCiObservation(mission.id, "p1", {
          ...first,
          ...mutation,
        }),
      /MISSION_CI_OBSERVATION_STALE/,
    );
  }
  const second = {
    ...first,
    head: "d".repeat(40),
    policyDigest: "e".repeat(64),
    runId: 102,
    runAttempt: 1,
    observedAt: 2000,
    status: "queued",
    conclusion: null,
  };
  reopened.recordMissionCiObservation(mission.id, "p1", second);
  const observed = new AutopilotJournal(root).missionStatus(mission.id, "p1");
  assert.equal(observed.ciObservation.head, second.head);
  assert.equal(observed.ciObservation.policyDigest, second.policyDigest);
  assert.equal(observed.ciObservation.conclusion, null);
  assert.equal(observed.ciObservation.mergeAuthorized, false);
  assert.equal(observed.ciObservation.independentReviewVerified, false);
  assert.equal(observed.tasks[0].ready, true);
  const afterRestart = new AutopilotJournal(root);
  assert.throws(
    () =>
      afterRestart.recordMissionCiObservation(mission.id, "p1", {
        ...first,
        observedAt: 3000,
      }),
    /MISSION_CI_OBSERVATION_STALE/,
  );
  const rerun = { ...second, runAttempt: 2, observedAt: 3000 };
  afterRestart.recordMissionCiObservation(mission.id, "p1", rerun);
  assert.equal(
    afterRestart.missionStatus(mission.id, "p1").ciObservation.runAttempt,
    2,
  );
  assert.throws(
    () => reopened.recordMissionCiObservation(mission.id, "other", second),
    /MISSION_NOT_FOUND/,
  );
});

test("optional specification persists mapped handoffs without granting work", (t) => {
  const { root, journal } = fixture(t);
  const input = {
    project: "p1",
    key: "spec-v1",
    objective: "Fix scoped behavior",
    acceptanceCriteria: ["Reproduction", "Regression"],
    tasks: [
      { key: "fix", objective: "Repair", dependsOn: ["inspect"] },
      { key: "inspect", objective: "Reproduce", dependsOn: [] },
    ],
    definitionOfDone: "Evidence required",
    specification: {
      mode: "bug",
      sourceSha: "a".repeat(40),
      policyDigest: "b".repeat(64),
      constitution: ["No bypass"],
      taskCriteria: [
        { key: "fix", criteria: [1] },
        { key: "inspect", criteria: [0] },
      ],
    },
  };
  const mission = journal.compileMission(input);
  const resumed = new AutopilotJournal(root).missionStatus(mission.id, "p1");
  assert.equal(resumed.specificationRevision, mission.specificationRevision);
  const handoff = resumed.tasks[0].specHandoff;
  assert.deepEqual(handoff.acceptance, ["Regression"]);
  assert.equal(handoff.workAuthorized, false);
  assert.equal(handoff.specRevision, mission.specificationRevision);
  assert.equal(journal.compileMission(input).id, mission.id);
  assert.throws(
    () =>
      journal.compileMission({
        ...input,
        specification: { ...input.specification, mode: "feature" },
      }),
    /MISSION_IDEMPOTENCY_CONFLICT/,
  );
});
