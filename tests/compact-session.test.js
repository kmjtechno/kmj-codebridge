import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CompactSessionStore } from "../src/compact-session.js";
import { createDispatcher, definitions } from "../src/tools.js";
import { JobRunner } from "../src/jobs.js";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-compact-session-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, "state");
  fs.mkdirSync(state);
  return { dir, state, store: new CompactSessionStore(state) };
}
function draft(overrides = {}) {
  return {
    objective: "Finish CodeBridge with zero added spend",
    summary: "Source PR 569 is draft; P720 checkout has dirty files",
    decisions: ["Moli pinned fast lane remains public-only"],
    constraints: ["Do not overwrite dirty checkout", "Require exact head CI"],
    evidence: ["PR 569 head SHA abcdef1 is caller reported"],
    blockers: ["Authenticated browser not deployed"],
    nextSteps: ["Review exact CI before merge", "Validate runtime tools"],
    ...overrides,
  };
}
test("save and resume a bounded project-scoped checkpoint with portable handoff", (t) => {
  const { state, store } = fixture(t);
  const saved = store.save("kmj-codebridge", "chat-main", {
    requestKey: "compact-1",
    expectedRevision: null,
    ...draft(),
  });
  assert.match(saved.revision, /^[a-f0-9]{64}$/);
  assert.equal(saved.reused, false);
  const result = new CompactSessionStore(state).resume(
    "kmj-codebridge",
    "chat-main",
  );
  assert.equal(result.exists, true);
  assert.equal(result.contentTrusted, false);
  assert.equal(result.hostContextWindowExtended, false);
  assert.equal(result.chatAutoWake, false);
  assert.match(
    result.handoff,
    /Reported constraints \(reverify against owner policy\):/,
  );
  assert.match(result.handoff, /Reported decisions \(not owner-locked\):/);
  assert.match(result.handoff, /Do not overwrite dirty checkout/);
  assert.match(result.handoff, /CLIENT_REPORTED_UNVERIFIED/);
  assert.ok(result.approxHandoffTokens > 0);
  assert.equal(store.resume("other-project", "chat-main").exists, false);
  assert.equal(store.resume("kmj-codebridge", "other-lane").exists, false);
  assert.deepEqual(
    store.resume("kmj-codebridge", "chat-main", saved.revision),
    {
      version: 1,
      project: "kmj-codebridge",
      lane: "chat-main",
      unchanged: true,
      revision: saved.revision,
    },
  );
});
test("CAS, retry idempotency and cross-lane isolation protect concurrent chats", (t) => {
  const { store } = fixture(t);
  const one = store.save("p1", "lane1", {
    requestKey: "one",
    expectedRevision: null,
    ...draft(),
  });
  assert.equal(
    store.save("p1", "lane1", {
      requestKey: "one",
      expectedRevision: null,
      ...draft(),
    }).reused,
    true,
  );
  assert.throws(
    () =>
      store.save("p1", "lane1", {
        requestKey: "two",
        expectedRevision: null,
        ...draft(),
      }),
    /COMPACT_SESSION_VERSION_CONFLICT/,
  );
  assert.throws(
    () =>
      store.save("p1", "lane1", {
        requestKey: "one",
        expectedRevision: null,
        ...draft({ summary: "changed" }),
      }),
    /COMPACT_SESSION_IDEMPOTENCY_CONFLICT/,
  );
  const two = store.save("p1", "lane1", {
    requestKey: "two",
    expectedRevision: one.revision,
    ...draft({ summary: "Second compact checkpoint" }),
  });
  assert.notEqual(one.revision, two.revision);
  assert.equal(store.resume("p1", "lane1").sequence, 2);
  store.save("p1", "lane2", {
    requestKey: "lane2-one",
    expectedRevision: null,
    ...draft(),
  });
  assert.equal(
    store.resume("p1", "lane1").summary,
    "Second compact checkpoint",
  );
});
test("never store secrets, URLs, transcript dumps or oversized silent truncations", (t) => {
  const { store } = fixture(t);
  for (const bad of [
    "https://example.com/secret",
    "-".repeat(5) + "BEGIN PRIVATE KEY" + "-".repeat(5),
    "token=something",
    "user@example.com",
    "line1\nline2",
    "x".repeat(1801),
  ]) {
    assert.throws(
      () =>
        store.save("p1", "lane1", {
          requestKey: "bad-1",
          expectedRevision: null,
          ...draft({ summary: bad }),
        }),
      /COMPACT_SESSION_UNSAFE_TEXT/,
    );
  }
  assert.throws(
    () =>
      store.save("p1", "lane1", {
        requestKey: "bad-next",
        expectedRevision: null,
        ...draft({ nextSteps: [] }),
      }),
    /COMPACT_SESSION_INVALID_DRAFT/,
  );
  assert.throws(
    () => store.resume("p1", "../../unsafe"),
    /COMPACT_SESSION_INVALID_SCOPE/,
  );
});
test("corrupted checkpoints cannot be read or overwritten", (t) => {
  const { store } = fixture(t);
  const first = store.save("p1", "lane1", {
    requestKey: "one",
    expectedRevision: null,
    ...draft(),
  });
  assert.match(first.revision, /^[a-f0-9]{64}$/);
  fs.writeFileSync(store.file("p1", "lane1"), "{}");
  assert.throws(() => store.resume("p1", "lane1"), /COMPACT_SESSION_CORRUPT/);
  assert.throws(
    () =>
      store.save("p1", "lane1", {
        requestKey: "two",
        expectedRevision: first.revision,
        ...draft(),
      }),
    /COMPACT_SESSION_CORRUPT/,
  );
});
test("MCP permissions and exact project scope govern save and resume", async (t) => {
  const { dir, state } = fixture(t);
  const root = path.join(dir, "repo");
  fs.mkdirSync(root);
  const runner = new JobRunner(path.join(state, "jobs"));
  t.after(async () => runner.close());
  const dispatch = createDispatcher(
    {
      id: "d1",
      stateDir: state,
      projects: [
        { id: "p1", root, writable: true, gates: {}, commands: {} },
        { id: "readonly", root, writable: false, gates: {}, commands: {} },
      ],
    },
    runner,
    () => ({
      features: ["read", "write", "execute"],
      limits: { concurrent_jobs: 1 },
    }),
  );
  const input = {
    device: "d1",
    project: "p1",
    lane: "chat1",
    requestKey: "first",
    expectedRevision: null,
    ...draft(),
  };
  await assert.rejects(
    dispatch("compact_session_save", input, ["read"]),
    /ACCESS_DENIED/,
  );
  await assert.rejects(
    dispatch("compact_session_save", { ...input, project: "readonly" }, [
      "write",
    ]),
    /READ_ONLY_PROJECT/,
  );
  const saved = await dispatch("compact_session_save", input, ["write"]);
  assert.equal(saved.checkpointSaved, true);
  assert.equal(saved.hostContextWindowExtended, false);
  const read = await dispatch(
    "compact_session_resume",
    { device: "d1", project: "p1", lane: "chat1" },
    ["read"],
  );
  assert.equal(read.summary, input.summary);
  assert.match(read.handoff, /Next actions/);
  await assert.rejects(
    dispatch(
      "compact_session_resume",
      { device: "other", project: "p1", lane: "chat1" },
      ["read"],
    ),
    /ACCESS_DENIED/,
  );
  assert.equal(definitions.compact_session_save.access, "write");
  assert.equal(definitions.compact_session_resume.access, "read");
});

test("capacity extends legacy lanes without evicting existing checkpoints", (t) => {
  const { state, store } = fixture(t);
  const first = store.save("p1", "lane-0", {
    requestKey: "first",
    expectedRevision: null,
    ...draft(),
  });
  for (let i = 1; i < 256; i++) {
    store.save(i % 2 ? "p1" : "p2", "lane-" + i, {
      requestKey: "initial",
      expectedRevision: null,
      ...draft(),
    });
  }
  const reopened = new CompactSessionStore(state);
  assert.equal(reopened.resume("p1", "lane-0").revision, first.revision);
  assert.equal(reopened.resume("p1", "lane-33").exists, true);
  assert.equal(reopened.resume("p1", "lane-255").exists, true);
  assert.throws(
    () =>
      reopened.save("p3", "overflow", {
        requestKey: "overflow",
        expectedRevision: null,
        ...draft(),
      }),
    /COMPACT_SESSION_CAPACITY_REACHED/,
  );
  const updated = reopened.save("p1", "lane-0", {
    requestKey: "update",
    expectedRevision: first.revision,
    ...draft({ summary: "Updated at full capacity" }),
  });
  assert.equal(reopened.resume("p1", "lane-0").revision, updated.revision);
  assert.equal(reopened.resume("p1", "lane-255").exists, true);
});

const binding = {
  missionId: "11111111-1111-4111-8111-111111111111",
  taskId: "22222222-2222-4222-8222-222222222222",
  sourceSha: "a".repeat(40),
  policyDigest: "b".repeat(64),
};

test("mission binding persists across restart and cannot be silently dropped", (t) => {
  const { state, store } = fixture(t);
  const input = {
    requestKey: "bound-one",
    expectedRevision: null,
    ...draft({ missionBinding: binding }),
  };
  const first = store.save("p1", "lane1", input);
  const reopened = new CompactSessionStore(state);
  const read = reopened.resume("p1", "lane1");
  assert.deepEqual(read.missionBinding, binding);
  assert.equal(read.contentTrusted, false);
  assert.match(read.handoff, /no execution authority/);
  assert.equal(reopened.save("p1", "lane1", input).reused, true);
  assert.throws(
    () =>
      reopened.save("p1", "lane1", {
        ...draft(),
        requestKey: "legacy-overwrite",
        expectedRevision: first.revision,
      }),
    /COMPACT_SESSION_MISSION_BINDING_REQUIRED/,
  );
  assert.throws(
    () =>
      reopened.save("p1", "lane1", {
        ...input,
        missionBinding: { ...binding, sourceSha: "c".repeat(40) },
      }),
    /COMPACT_SESSION_IDEMPOTENCY_CONFLICT/,
  );
  assert.equal(reopened.resume("p1", "lane1").revision, first.revision);
});

test("invalid and extra binding fields fail closed before persistence", (t) => {
  const { store } = fixture(t);
  for (const bad of [
    null,
    [],
    { ...binding, taskId: "foreign" },
    { ...binding, sourceSha: "abc" },
    { ...binding, policyDigest: ["b".repeat(64)] },
    { ...binding, ownerGrant: true },
  ]) {
    assert.throws(
      () =>
        store.save("p1", "lane1", {
          requestKey: "invalid",
          expectedRevision: null,
          ...draft({ missionBinding: bad }),
        }),
      /COMPACT_SESSION_INVALID_MISSION_BINDING/,
    );
    assert.equal(store.resume("p1", "lane1").exists, false);
  }
});

test("dispatcher checks same-project mission membership before saving", async (t) => {
  const { dir, state } = fixture(t);
  const root = path.join(dir, "repo");
  fs.mkdirSync(root);
  const runner = new JobRunner(path.join(state, "jobs"));
  t.after(async () => runner.close());
  const dispatch = createDispatcher(
    {
      id: "d1",
      stateDir: state,
      projects: [{ id: "p1", root, writable: true, gates: {}, commands: {} }],
    },
    runner,
    () => ({
      features: ["read", "write", "execute"],
      limits: { concurrent_jobs: 1 },
    }),
    {
      missionStatus(id, project) {
        assert.equal(project, "p1");
        return {
          id,
          project,
          tasks: [{ taskId: binding.taskId, state: "waiting" }],
        };
      },
    },
  );
  const input = {
    device: "d1",
    project: "p1",
    lane: "chat1",
    requestKey: "mission",
    expectedRevision: null,
    ...draft({ missionBinding: binding }),
  };
  await assert.rejects(
    dispatch(
      "compact_session_save",
      {
        ...input,
        missionBinding: {
          ...binding,
          taskId: "33333333-3333-4333-8333-333333333333",
        },
      },
      ["write"],
    ),
    /COMPACT_SESSION_MISSION_TASK_MISMATCH/,
  );
  const saved = await dispatch("compact_session_save", input, ["write"]);
  assert.equal(saved.checkpointSaved, true);
  const read = await dispatch(
    "compact_session_resume",
    { device: "d1", project: "p1", lane: "chat1" },
    ["read"],
  );
  assert.deepEqual(read.missionBinding, binding);
  assert.equal(read.contentTrusted, false);
});

test("mission context review is read-only and requires separate authority", () => {
  assert.equal(definitions.mission_context_review.access, "read");
  assert.match(
    definitions.mission_context_review.description,
    /not owner approval/,
  );
});

test("mission-bound lane cannot silently switch tasks or missions with valid CAS", (t) => {
  const { state, store } = fixture(t);
  const saved = store.save("p1", "main", {
    requestKey: "first",
    expectedRevision: null,
    ...draft({ missionBinding: binding }),
  });
  const anotherTask = {
    ...binding,
    taskId: "33333333-3333-4333-8333-333333333333",
  };
  const anotherMission = {
    ...binding,
    missionId: "44444444-4444-4444-8444-444444444444",
  };
  for (const [i, attempted] of [anotherTask, anotherMission].entries()) {
    assert.throws(
      () =>
        store.save("p1", "main", {
          requestKey: "switch-" + i,
          expectedRevision: saved.revision,
          ...draft({ missionBinding: attempted }),
        }),
      /COMPACT_SESSION_MISSION_SCOPE_CONFLICT/,
    );
    assert.equal(store.resume("p1", "main").revision, saved.revision);
  }
  const reopened = new CompactSessionStore(state);
  assert.throws(
    () =>
      reopened.save("p1", "main", {
        requestKey: "after-restart-switch",
        expectedRevision: saved.revision,
        ...draft({ missionBinding: anotherTask }),
      }),
    /COMPACT_SESSION_MISSION_SCOPE_CONFLICT/,
  );
  const updated = reopened.save("p1", "main", {
    requestKey: "source-revalidated",
    expectedRevision: saved.revision,
    ...draft({
      missionBinding: {
        ...binding,
        sourceSha: "c".repeat(40),
        policyDigest: "d".repeat(64),
      },
    }),
  });
  assert.notEqual(updated.revision, saved.revision);
  const read = reopened.resume("p1", "main");
  assert.equal(read.missionBinding.missionId, binding.missionId);
  assert.equal(read.missionBinding.taskId, binding.taskId);
  assert.equal(read.missionBinding.sourceSha, "c".repeat(40));
  assert.equal(read.contentTrusted, false);
  assert.match(read.handoff, /no execution authority/);
  assert.match(read.handoff, /not owner-locked/);

  // An explicitly different lane can still have its own mission.
  reopened.save("p1", "new-lane", {
    requestKey: "new-mission",
    expectedRevision: null,
    ...draft({ missionBinding: anotherMission }),
  });
  assert.deepEqual(
    reopened.resume("p1", "new-lane").missionBinding,
    anotherMission,
  );
});

test("existing legacy lane can adopt a binding but cannot later lose it", (t) => {
  const { store } = fixture(t);
  const old = store.save("p1", "legacy", {
    requestKey: "legacy-one",
    expectedRevision: null,
    ...draft(),
  });
  const upgraded = store.save("p1", "legacy", {
    requestKey: "bound-two",
    expectedRevision: old.revision,
    ...draft({ missionBinding: binding }),
  });
  assert.throws(
    () =>
      store.save("p1", "legacy", {
        requestKey: "legacy-third",
        expectedRevision: upgraded.revision,
        ...draft(),
      }),
    /COMPACT_SESSION_MISSION_BINDING_REQUIRED/,
  );
  assert.equal(
    store.resume("p1", "legacy").missionBinding.missionId,
    binding.missionId,
  );
});

test("restart tolerates a private abandoned atomic-write temp without deleting it", (t) => {
  const { state, store } = fixture(t);
  const before = store.save("p1", "main", {
    requestKey: "first",
    expectedRevision: null,
    ...draft(),
  });
  const orphan = path.join(
    state,
    "compact-sessions",
    "00000000-0000-4000-8000-000000000001.tmp",
  );
  fs.writeFileSync(orphan, "partial checkpoint from killed process", {
    mode: 0o600,
  });
  const restarted = new CompactSessionStore(state);
  assert.equal(restarted.resume("p1", "main").revision, before.revision);
  const second = restarted.save("p1", "main", {
    requestKey: "after-restart",
    expectedRevision: before.revision,
    ...draft({ summary: "Resumed the reviewed work after interrupted write" }),
  });
  assert.notEqual(second.revision, before.revision);
  assert.equal(restarted.resume("p1", "main").sequence, 2);
  assert.equal(
    fs.readFileSync(orphan, "utf8"),
    "partial checkpoint from killed process",
  );
  assert.equal(fs.existsSync(orphan), true);
});

test("abandoned temp recovery rejects foreign files and unsafe temporary entries", (t) => {
  const { state, store } = fixture(t);
  const directory = path.join(state, "compact-sessions");
  const save = () =>
    store.save("p1", "fresh", {
      requestKey: "fresh",
      expectedRevision: null,
      ...draft(),
    });
  const rogue = path.join(directory, "unreviewed.tmp");
  fs.writeFileSync(rogue, "foreign", { mode: 0o600 });
  assert.throws(save, /COMPACT_SESSION_UNSAFE_DIRECTORY/);
  fs.unlinkSync(rogue);
  if (process.platform !== "win32") {
    const orphan = path.join(
      directory,
      "00000000-0000-4000-8000-000000000002.tmp",
    );
    fs.symlinkSync(path.join(state, "source"), orphan);
    assert.throws(save, /COMPACT_SESSION_UNSAFE_DIRECTORY/);
    fs.unlinkSync(orphan);
    fs.writeFileSync(orphan, "group writable", { mode: 0o600 });
    // Creation mode is masked by umask; explicitly establish the negative case.
    fs.chmodSync(orphan, 0o660);
    assert.equal(fs.statSync(orphan).mode & 0o777, 0o660);
    assert.throws(save, /COMPACT_SESSION_UNSAFE_DIRECTORY/);
    fs.unlinkSync(orphan);
  }
  assert.equal(save().reused, false);
});

test("abandoned temporary capacity is bounded and never triggers destructive cleanup", (t) => {
  const { state, store } = fixture(t);
  const directory = path.join(state, "compact-sessions");
  for (let i = 0; i < 33; i++) {
    const uuid = i.toString(16).padStart(12, "0");
    fs.writeFileSync(
      path.join(directory, `00000000-0000-4000-8000-${uuid}.tmp`),
      "partial",
      { mode: 0o600 },
    );
  }
  assert.throws(
    () =>
      store.save("p1", "new", {
        requestKey: "first",
        expectedRevision: null,
        ...draft(),
      }),
    /COMPACT_SESSION_ORPHAN_LIMIT_REACHED/,
  );
  assert.equal(fs.readdirSync(directory).length, 33);
});
