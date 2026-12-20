import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AgentCoordination,
  COORDINATION_ARCHIVE_MAX,
  COORDINATION_LOW_WATER,
  COORDINATION_MAX_MESSAGES,
  COORDINATION_MIN_RETENTION_MS,
} from "../src/agent-coordination.js";
import { createDispatcher, definitions } from "../src/tools.js";
import { JobRunner } from "../src/jobs.js";

const now = 1800000000000;
const sample = (overrides = {}) => ({
  actor: "chatgpt",
  recipient: "claude",
  requestKey: "issue-1",
  kind: "issue",
  note: "Check isolated CI evidence for PR424",
  ...overrides,
});

test("project-scoped messages support idempotent replies and cursor paging", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new AgentCoordination(dir, { now: () => now });
  const a = box.post("project1", sample());
  assert.equal(a.stored, true);
  assert.equal(a.reused, false);
  assert.equal(box.post("project1", sample()).reused, true);
  const b = box.post(
    "project1",
    sample({
      actor: "claude",
      recipient: "chatgpt",
      requestKey: "reply-1",
      kind: "analysis",
      note: "PR424 exact-head CI shows five successful jobs",
      replyTo: a.id,
      reportedGate: "pass",
      evidenceSha: "a".repeat(40),
    }),
  );
  assert.equal(b.reused, false);
  const first = box.list("project1", { limit: 1 });
  assert.equal(first.messages.length, 1);
  assert.ok(first.nextCursor);
  const second = box.list("project1", { after: first.nextCursor, limit: 5 });
  assert.equal(second.messages.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(box.list("other").messages.length, 0);
  assert.equal(JSON.stringify(first).includes("leaseToken"), false);
  assert.equal(first.actorLabelsVerified, false);
  assert.equal(first.automaticWorkerStarted, false);
});

test("latest mailbox page returns the tail without changing legacy cursors", (t) => {
  const dir = fs.mkdtempSync(joinTmp());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const box = new AgentCoordination(dir, { now: () => clock++ });
  for (let n = 0; n < 12; n++)
    box.post("project1", sample({ requestKey: "event-" + n }));
  const oldest = box.list("project1", { limit: 5 });
  const latest = box.list("project1", { limit: 5, latest: true });
  assert.deepEqual(
    oldest.messages.map((m) => m.requestKey),
    ["event-0", "event-1", "event-2", "event-3", "event-4"],
  );
  assert.deepEqual(
    latest.messages.map((m) => m.requestKey),
    ["event-7", "event-8", "event-9", "event-10", "event-11"],
  );
  assert.equal(latest.latest, true);
  assert.equal(latest.nextCursor, null);
  assert.equal(latest.totalStored, 12);
  assert.equal(oldest.latest, undefined);
  assert.throws(
    () => box.list("project1", { latest: true, after: oldest.nextCursor }),
    /COORDINATION_INVALID_QUERY/,
  );
  assert.deepEqual(box.list("other", { latest: true }).messages, []);
});

test("retries cannot mutate messages, cross-project replies are denied", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new AgentCoordination(dir);
  const a = box.post("project1", sample());
  assert.throws(
    () => box.post("project1", sample({ note: "Conflicting update" })),
    /COORDINATION_IDEMPOTENCY_CONFLICT/,
  );
  assert.throws(
    () => box.post("other", sample({ replyTo: a.id })),
    /COORDINATION_REPLY_NOT_FOUND/,
  );
  assert.throws(
    () => box.list("project1", { after: "f".repeat(64) }),
    /COORDINATION_CURSOR_UNKNOWN/,
  );
});

test("secrets, URLs, binary/control text and damaged journals fail closed", (t) => {
  const dir = fs.mkdtempSync(joinTmp());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new AgentCoordination(dir);
  for (const note of [
    ["Bear", "er ", "abcdefghijklmnopqrstuvwxyz"].join(""),
    "https://example.com/private",
    "token=topsecretvalue",
    "line one\nline two",
  ]) {
    assert.throws(
      () => box.post("project1", sample({ note })),
      /COORDINATION_SENSITIVE_OR_INVALID_NOTE/,
    );
  }
  const a = box.post("project1", sample());
  fs.writeFileSync(
    path.join(dir, "agent-coordination", "project1", a.id + ".json"),
    "{broken",
  );
  assert.throws(() => box.list("project1"), /COORDINATION_JOURNAL_CORRUPT/);
});

function joinTmp() {
  return path.join(os.tmpdir(), "cb-collab-");
}

test("atomic publish hides partial files from concurrent reader", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-atomic-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new AgentCoordination(dir);
  const link = fs.linkSync;
  let beforeChecked = false;
  let afterChecked = false;
  try {
    fs.linkSync = (staging, finalPath) => {
      const before = box.list("project1");
      assert.equal(before.messages.length, 0);
      assert.equal(fs.readdirSync(path.dirname(finalPath)).length, 0);
      beforeChecked = true;
      link(staging, finalPath);
      const after = box.list("project1");
      assert.equal(after.messages.length, 1);
      assert.equal(after.messages[0].note, sample().note);
      afterChecked = true;
    };
    const result = box.post("project1", sample());
    assert.equal(result.stored, true);
  } finally {
    fs.linkSync = link;
  }
  assert.equal(beforeChecked, true);
  assert.equal(afterChecked, true);
  assert.deepEqual(
    fs.readdirSync(path.join(dir, "agent-coordination", ".staging")),
    [],
  );
  assert.equal(box.list("project1").messages.length, 1);
});

test("external hardlinks remain forbidden after atomic publication", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-atomic-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new AgentCoordination(dir);
  const { id } = box.post("project1", sample());
  const published = path.join(
    dir,
    "agent-coordination",
    "project1",
    id + ".json",
  );
  fs.linkSync(published, path.join(dir, "other-hardlink.json"));
  assert.throws(() => box.list("project1"), /COORDINATION_JOURNAL_CORRUPT/);
});

test("MCP dispatcher isolates messages by project and enforces write grants", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "project");
  fs.mkdirSync(root);
  const runner = new JobRunner(path.join(dir, "jobs"));
  t.after(async () => runner.close());
  const dispatch = createDispatcher(
    {
      id: "device1",
      stateDir: path.join(dir, "state"),
      projects: [
        { id: "project1", root, writable: true, gates: {}, commands: {} },
      ],
    },
    runner,
    () => ({
      features: ["read", "write"],
      limits: { concurrent_jobs: 1 },
    }),
  );
  const scope = { device: "device1", project: "project1" };
  const request = { ...scope, ...sample() };
  assert.ok(definitions.coordination_post);
  assert.ok(definitions.coordination_list);
  await assert.rejects(
    dispatch("coordination_post", request, ["read"]),
    /ACCESS_DENIED/,
  );
  const posted = await dispatch("coordination_post", request, ["write"]);
  assert.ok(posted.id);
  const list = await dispatch("coordination_list", scope, ["read"]);
  assert.equal(list.messages.length, 1);
  assert.equal(list.messages[0].note, request.note);
  await assert.rejects(
    dispatch("coordination_list", { ...scope, project: "other" }, ["read"]),
    /PROJECT_NOT_FOUND/,
  );
});

test("full mailbox evicts only expired oldest notes and stays fail-closed for fresh bursts", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const box = new AgentCoordination(dir, { now: () => clock });
  const post = (i) =>
    box.post(
      "project1",
      sample({ requestKey: `note-${i}`, note: `Note ${i}` }),
    );
  for (let i = 0; i < COORDINATION_MAX_MESSAGES; i++) {
    clock = now + i;
    post(i);
  }
  // Every note is fresh: capacity still fails closed and nothing is erased.
  clock = now + COORDINATION_MAX_MESSAGES;
  assert.throws(() => post("fresh-burst"), /COORDINATION_CAPACITY_REACHED/);
  assert.equal(
    box.list("project1", { limit: 1 }).totalStored,
    COORDINATION_MAX_MESSAGES,
  );
  // After the retention age, the next post evicts the oldest notes down to
  // the low-water mark and succeeds; the newest notes remain.
  clock = now + COORDINATION_MIN_RETENTION_MS + COORDINATION_MAX_MESSAGES;
  const result = post("after-retention");
  assert.equal(result.stored, true);
  assert.equal(
    result.evicted,
    COORDINATION_MAX_MESSAGES - COORDINATION_LOW_WATER,
  );
  const page = box.list("project1", { limit: 50 });
  assert.equal(page.totalStored, COORDINATION_LOW_WATER + 1);
  assert.equal(
    page.messages[0].requestKey,
    `note-${COORDINATION_MAX_MESSAGES - COORDINATION_LOW_WATER}`,
  );
  assert.equal(
    box.list("other").messages.length,
    0,
    "eviction never touches another project's mailbox",
  );
});

test("eviction stops at notes younger than the retention age", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const box = new AgentCoordination(dir, { now: () => clock });
  // 10 old notes, then the rest fresh.
  for (let i = 0; i < COORDINATION_MAX_MESSAGES; i++) {
    clock = i < 10 ? now + i : now + COORDINATION_MIN_RETENTION_MS + i;
    box.post("project1", sample({ requestKey: `n-${i}`, note: `Note ${i}` }));
  }
  clock = now + COORDINATION_MIN_RETENTION_MS + 20;
  const result = box.post(
    "project1",
    sample({ requestKey: "next", note: "Next note" }),
  );
  assert.equal(result.evicted, 10);
  assert.equal(
    box.list("project1", { limit: 1 }).totalStored,
    COORDINATION_MAX_MESSAGES - 10 + 1,
  );
});

test("a damaged journal is not repaired by eviction", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const box = new AgentCoordination(dir, { now: () => clock });
  for (let i = 0; i < COORDINATION_MAX_MESSAGES; i++) {
    clock = now + i;
    box.post("project1", sample({ requestKey: `d-${i}`, note: `Note ${i}` }));
  }
  const mailbox = path.join(dir, "agent-coordination", "project1");
  const victim = fs.readdirSync(mailbox).sort()[0];
  fs.writeFileSync(path.join(mailbox, victim), "{}", { mode: 0o600 });
  clock = now + COORDINATION_MIN_RETENTION_MS + COORDINATION_MAX_MESSAGES;
  assert.throws(
    () => box.post("project1", sample({ requestKey: "x", note: "X note" })),
    /COORDINATION_JOURNAL_CORRUPT/,
  );
  assert.equal(fs.readdirSync(mailbox).length, COORDINATION_MAX_MESSAGES);
});

test("eviction is lossless: notes move byte-identical into the archive, nothing is deleted", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const box = new AgentCoordination(dir, { now: () => clock });
  const mailbox = path.join(dir, "agent-coordination", "project1");
  for (let i = 0; i < COORDINATION_MAX_MESSAGES; i++) {
    clock = now + i;
    box.post("project1", sample({ requestKey: `l-${i}`, note: `Note ${i}` }));
  }
  const before = new Map(
    fs
      .readdirSync(mailbox)
      .map((name) => [name, fs.readFileSync(path.join(mailbox, name))]),
  );
  clock = now + COORDINATION_MIN_RETENTION_MS + COORDINATION_MAX_MESSAGES;
  const result = box.post("project1", sample({ requestKey: "n", note: "New" }));
  const archive = path.join(dir, "agent-coordination-archive", "project1");
  const archived = fs.readdirSync(archive);
  assert.equal(archived.length, result.evicted);
  // Every original note still exists exactly once: live or archived.
  const live = new Set(fs.readdirSync(mailbox));
  for (const [name, bytes] of before) {
    if (live.has(name)) continue;
    const id = name.slice(0, 64);
    const copy = archived.find((entry) => entry.startsWith(id + "."));
    assert.ok(copy, "evicted note must be archived: " + name);
    assert.deepEqual(fs.readFileSync(path.join(archive, copy)), bytes);
  }
  assert.equal(live.size + archived.length, before.size + 1);
  // The archive is invisible to list() and never breaks journal validation.
  assert.equal(
    box.list("project1", { limit: 1 }).totalStored,
    COORDINATION_LOW_WATER + 1,
  );
});

test("a full archive stops eviction and posting fails closed", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const box = new AgentCoordination(dir, { now: () => clock });
  for (let i = 0; i < COORDINATION_MAX_MESSAGES; i++) {
    clock = now + i;
    box.post("project1", sample({ requestKey: `f-${i}`, note: `Note ${i}` }));
  }
  const archive = path.join(dir, "agent-coordination-archive", "project1");
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
  fs.chmodSync(path.join(dir, "agent-coordination-archive"), 0o700);
  const original = fs.readdirSync;
  t.mock.method(fs, "readdirSync", (target, ...rest) =>
    path.resolve(String(target)) === archive
      ? Array.from({ length: COORDINATION_ARCHIVE_MAX }, (_, i) => `x${i}`)
      : original.call(fs, target, ...rest),
  );
  clock = now + COORDINATION_MIN_RETENTION_MS + COORDINATION_MAX_MESSAGES;
  assert.throws(
    () => box.post("project1", sample({ requestKey: "z", note: "Z note" })),
    /COORDINATION_CAPACITY_REACHED/,
  );
  t.mock.restoreAll();
  assert.equal(
    fs.readdirSync(path.join(dir, "agent-coordination", "project1")).length,
    COORDINATION_MAX_MESSAGES,
  );
});

test("boundary: 255 notes accept one more without eviction, 256 fresh notes fail closed", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const box = new AgentCoordination(dir, { now: () => clock });
  for (let i = 0; i < COORDINATION_MAX_MESSAGES - 1; i++) {
    clock = now + i;
    box.post("project1", sample({ requestKey: `b-${i}`, note: `Note ${i}` }));
  }
  clock = now + COORDINATION_MAX_MESSAGES;
  const last = box.post("project1", sample({ requestKey: "b-last" }));
  assert.equal(last.stored, true);
  assert.equal(last.evicted, undefined, "no eviction below capacity");
  assert.equal(
    box.list("project1", { limit: 1 }).totalStored,
    COORDINATION_MAX_MESSAGES,
  );
  assert.throws(
    () => box.post("project1", sample({ requestKey: "b-over" })),
    /COORDINATION_CAPACITY_REACHED/,
  );
  const archiveDir = path.join(dir, "agent-coordination-archive", "project1");
  assert.deepEqual(
    fs.existsSync(archiveDir) ? fs.readdirSync(archiveDir) : [],
    [],
    "nothing is archived while every note is fresh",
  );
});

test("restart and a stale second writer: no loss, idempotent retry, archived cursor fails closed", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const writerA = new AgentCoordination(dir, { now: () => clock });
  for (let i = 0; i < COORDINATION_MAX_MESSAGES; i++) {
    clock = now + i;
    writerA.post(
      "project1",
      sample({ requestKey: `r-${i}`, note: `Note ${i}` }),
    );
  }
  clock = now + COORDINATION_MIN_RETENTION_MS + COORDINATION_MAX_MESSAGES;
  // A new instance models a gateway restart over the same state directory.
  const writerB = new AgentCoordination(dir, { now: () => clock });
  const body = sample({ requestKey: "after-restart", note: "From B" });
  const first = writerB.post("project1", body);
  assert.equal(
    first.evicted,
    COORDINATION_MAX_MESSAGES - COORDINATION_LOW_WATER,
  );
  // The pre-restart writer retries the same request: reused, not duplicated.
  const retry = writerA.post("project1", body);
  assert.equal(retry.reused, true);
  assert.equal(retry.id, first.id);
  assert.throws(
    () => writerA.post("project1", { ...body, note: "Changed" }),
    /COORDINATION_IDEMPOTENCY_CONFLICT/,
  );
  const live = fs.readdirSync(path.join(dir, "agent-coordination", "project1"));
  const archive = path.join(dir, "agent-coordination-archive", "project1");
  const archived = fs.readdirSync(archive);
  assert.equal(live.length + archived.length, COORDINATION_MAX_MESSAGES + 1);
  // A surviving note is a valid cursor for both instances.
  const page = writerA.list("project1", { limit: 50 });
  assert.ok(page.messages.length > 1);
  assert.equal(
    writerB.list("project1", { limit: 5, after: page.messages[0].id }).messages
      .length,
    5,
  );
  // An archived note is no longer a cursor: fail closed, never skip silently.
  assert.throws(
    () => writerB.list("project1", { after: archived[0].slice(0, 64) }),
    /COORDINATION_CURSOR_UNKNOWN/,
  );
});

test("archived requests and replies remain idempotent after restart", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const box = new AgentCoordination(dir, { now: () => clock });
  const original = sample({ requestKey: "k-0", note: "Note 0" });
  const firstId = box.post("project1", original).id;
  clock++;
  const reply = sample({
    requestKey: "archived-reply",
    kind: "analysis",
    replyTo: firstId,
  });
  const replyId = box.post("project1", reply).id;
  for (let i = 2; i < COORDINATION_MAX_MESSAGES - 1; i++) {
    clock = now + i;
    box.post("project1", sample({ requestKey: `k-${i}`, note: `Note ${i}` }));
  }
  clock = now + COORDINATION_MAX_MESSAGES - 1;
  const liveReply = { ...reply, requestKey: "live-reply" };
  const liveReplyId = box.post("project1", liveReply).id;
  clock = now + COORDINATION_MIN_RETENTION_MS + COORDINATION_MAX_MESSAGES;
  box.post("project1", sample({ requestKey: "trigger", note: "Trigger" }));
  const archive = path.join(dir, "agent-coordination-archive", "project1");
  const copy = fs
    .readdirSync(archive)
    .find((name) => name.startsWith(firstId + "."));
  assert.ok(copy, "oldest note was archived");
  const archivedBytes = fs.readFileSync(path.join(archive, copy));
  clock += 1;
  const restarted = new AgentCoordination(dir, { now: () => clock });
  const before = restarted.list("project1", { limit: 1 }).totalStored;
  const again = restarted.post("project1", original);
  assert.deepEqual(again, {
    project: "project1",
    id: firstId,
    reused: true,
    stored: true,
    archived: true,
  });
  assert.deepEqual(restarted.post("project1", reply), {
    project: "project1",
    id: replyId,
    reused: true,
    stored: true,
    archived: true,
  });
  assert.deepEqual(restarted.post("project1", liveReply), {
    project: "project1",
    id: liveReplyId,
    reused: true,
    stored: true,
  });
  assert.throws(
    () => restarted.post("project1", { ...original, note: "Changed" }),
    /COORDINATION_IDEMPOTENCY_CONFLICT/,
  );
  assert.throws(
    () => restarted.post("project1", { ...reply, requestKey: "new-reply" }),
    /COORDINATION_REPLY_NOT_FOUND/,
  );
  assert.equal(restarted.post("other", original).reused, false);
  assert.equal(restarted.list("project1", { limit: 1 }).totalStored, before);
  assert.deepEqual(
    fs.readFileSync(path.join(archive, copy)),
    archivedBytes,
    "archived copy is never overwritten",
  );
  const duplicate = copy.replace(/\.json$/, ".1.json");
  fs.copyFileSync(path.join(archive, copy), path.join(archive, duplicate));
  assert.equal(restarted.post("project1", original).archived, true);
  fs.writeFileSync(path.join(archive, duplicate), "{}", { mode: 0o600 });
  assert.throws(
    () => restarted.post("project1", original),
    /COORDINATION_JOURNAL_CORRUPT/,
  );
  assert.equal(restarted.list("project1", { limit: 1 }).totalStored, before);
  assert.deepEqual(fs.readFileSync(path.join(archive, copy)), archivedBytes);
});

test("oversized messages do not archive existing notes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-collab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = now;
  const box = new AgentCoordination(dir, { now: () => clock });
  for (let i = 0; i < COORDINATION_MAX_MESSAGES; i++) {
    clock = now + i;
    box.post("project1", sample({ requestKey: "size-" + i }));
  }
  clock = now + COORDINATION_MIN_RETENTION_MS + COORDINATION_MAX_MESSAGES;
  assert.throws(
    () =>
      box.post(
        "project1",
        sample({
          actor: "a".repeat(96),
          recipient: "b".repeat(96),
          requestKey: "large-note",
          note: "漢".repeat(500),
          evidenceSha: "a".repeat(40),
        }),
      ),
    /COORDINATION_MESSAGE_TOO_LARGE/,
  );
  assert.equal(
    box.list("project1", { limit: 1 }).totalStored,
    COORDINATION_MAX_MESSAGES,
  );
  assert.equal(
    fs.existsSync(path.join(dir, "agent-coordination-archive", "project1")),
    false,
  );
});

test("a live snapshot retries when a validated note moves to the archive", (t) => {
  const dir = fs.mkdtempSync(joinTmp());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new AgentCoordination(dir, { now: () => now });
  const body = sample();
  const { id } = box.post("project1", body);
  const survivor = box.post("project1", sample({ requestKey: "survivor" }));
  const live = path.join(dir, "agent-coordination", "project1", id + ".json");
  const archive = path.join(dir, "agent-coordination-archive", "project1");
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
  const target = path.join(archive, `${id}.${now}.json`);
  const original = fs.readFileSync;
  const bytes = original(live);
  let moved = false;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === live && !moved) {
      moved = true;
      fs.renameSync(live, target);
    }
    return original(file, ...args);
  });
  const page = box.list("project1");
  assert.equal(moved, true);
  assert.equal(page.totalStored, 1);
  assert.deepEqual(
    page.messages.map((row) => row.id),
    [survivor.id],
  );
  assert.deepEqual(original(target), bytes);
  assert.equal(box.post("project1", body).archived, true);
});

test("a retry consults the archive when the live note moves during its read", (t) => {
  const dir = fs.mkdtempSync(joinTmp());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new AgentCoordination(dir, { now: () => now });
  const body = sample();
  const { id } = box.post("project1", body);
  const live = path.join(dir, "agent-coordination", "project1", id + ".json");
  const archive = path.join(dir, "agent-coordination-archive", "project1");
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
  const target = path.join(archive, `${id}.${now}.json`);
  const original = fs.readFileSync;
  const bytes = original(live);
  let moved = false;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === live && !moved) {
      moved = true;
      fs.renameSync(live, target);
    }
    return original(file, ...args);
  });
  assert.deepEqual(box.post("project1", body), {
    project: "project1",
    id,
    reused: true,
    stored: true,
    archived: true,
  });
  assert.equal(moved, true);
  assert.equal(box.list("project1").totalStored, 0);
  assert.deepEqual(original(target), bytes);
});

test("persistent snapshot instability is bounded and never reported as empty", (t) => {
  const dir = fs.mkdtempSync(joinTmp());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new AgentCoordination(dir, { now: () => now });
  const { id } = box.post("project1", sample());
  const live = path.join(dir, "agent-coordination", "project1", id + ".json");
  const original = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === live) {
      reads++;
      throw Object.assign(new Error("simulated disappearing note"), {
        code: "ENOENT",
      });
    }
    return original(file, ...args);
  });
  assert.throws(() => box.list("project1"), /COORDINATION_MAILBOX_BUSY/);
  assert.equal(reads, 3);
  t.mock.restoreAll();
  assert.equal(box.list("project1").totalStored, 1);
});

test("concurrent writers cannot overbook the last mailbox slot", (t) => {
  const dir = fs.mkdtempSync(joinTmp());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = new AgentCoordination(dir, { now: () => now });
  const b = new AgentCoordination(dir, { now: () => now });
  for (let i = 0; i < COORDINATION_MAX_MESSAGES - 1; i++)
    a.post("project1", sample({ requestKey: "slot-" + i }));
  const link = fs.linkSync;
  let interleaved = false;
  t.mock.method(fs, "linkSync", (staged, finalPath) => {
    if (!interleaved) {
      interleaved = true;
      assert.throws(
        () => b.post("project1", sample({ requestKey: "racing-writer" })),
        /COORDINATION_MAILBOX_BUSY/,
      );
      assert.equal(
        b.post("other", sample({ requestKey: "independent" })).stored,
        true,
      );
    }
    return link(staged, finalPath);
  });
  const last = a.post("project1", sample({ requestKey: "last-slot" }));
  assert.equal(interleaved, true);
  assert.equal(last.stored, true);
  assert.equal(a.list("project1").totalStored, COORDINATION_MAX_MESSAGES);
  assert.throws(
    () => b.post("project1", sample({ requestKey: "racing-writer" })),
    /COORDINATION_CAPACITY_REACHED/,
  );
  assert.equal(
    b.post("project1", sample({ requestKey: "last-slot" })).reused,
    true,
  );
});

test("an abandoned mailbox writer lock fails closed without erasing notes", (t) => {
  const dir = fs.mkdtempSync(joinTmp());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const box = new AgentCoordination(dir, { now: () => now });
  box.post("project1", sample());
  const lock = path.join(
    dir,
    "agent-coordination",
    ".writer-locks",
    "project1",
  );
  fs.mkdirSync(lock, { mode: 0o700 });
  const restarted = new AgentCoordination(dir, { now: () => now });
  assert.throws(
    () => restarted.post("project1", sample({ requestKey: "next" })),
    /COORDINATION_MAILBOX_BUSY/,
  );
  assert.equal(fs.existsSync(lock), true);
  assert.equal(restarted.list("project1").totalStored, 1);
  assert.equal(restarted.post("other", sample()).stored, true);
});
