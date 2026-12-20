import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AutopilotJournal } from "../src/autopilot.js";
import { WorktreeLanes } from "../src/worktree-lanes.js";
import {
  AutopilotGateWorker,
  canQueueAutopilotGate,
  parseAutopilotGateTask,
  verifyCleanGateCheckout,
} from "../src/autopilot-gate-worker.js";

function withRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-auto-gate-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init");
  git(
    "-c",
    "user.email=ci@example.invalid",
    "-c",
    "user.name=CI",
    "commit",
    "--allow-empty",
    "-m",
    "fixture",
  );
  const head = git("rev-parse", "HEAD");
  const journal = new AutopilotJournal(
    path.join(root, "..", path.basename(root) + "-journal"),
  );
  t.after(() =>
    fs.rmSync(path.join(root, "..", path.basename(root) + "-journal"), {
      recursive: true,
      force: true,
    }),
  );
  return { root, head, journal };
}

function fixture(t, overrides = {}) {
  const { root, head, journal } = withRepo(t);
  const p = {
    id: "repo",
    root,
    writable: true,
    gates: { fast: { command: "node", args: ["--version"], timeoutMs: 1000 } },
    autopilotGateWorker: {
      enabled: true,
      gates: ["fast"],
      isolatedWorktree: overrides.isolatedWorktree === true,
    },
  };
  const jobs = new Map();
  let runCount = 0;
  let lastRun = null;
  const runner = {
    maxConcurrent: 1,
    capacity: () => ({ blocked: false }),
    run: ({ key, ...args }) => {
      runCount++;
      lastRun = { key, ...args };
      const job = { id: "job-" + runCount, state: "running", exitCode: null };
      jobs.set(job.id, job);
      return { ...job };
    },
    get: (id) => (jobs.has(id) ? { ...jobs.get(id) } : null),
  };
  const entitlement = () => ({
    features: ["execute"],
    limits: { concurrent_jobs: 1 },
  });
  const worker = new AutopilotGateWorker({
    projects: [p],
    journal,
    runner,
    licenseProvider: overrides.licenseProvider ?? entitlement,
    lanes: overrides.lanes === false ? null : new WorktreeLanes(journal.dir),
  });
  return {
    root,
    head,
    journal,
    p,
    jobs,
    runner,
    worker,
    enqueue: (key = `auto-gate:fast:${head}`, priority = 1) =>
      journal.enqueue({
        project: "repo",
        key,
        objective: "Run approved fast gate",
        priority,
      }),
    count: () => runCount,
    lastRun: () => lastRun,
  };
}

test("write-only callers cannot enqueue unattended gate execution", () => {
  const gate = "auto-gate:fast:" + "f".repeat(40);
  assert.equal(canQueueAutopilotGate(gate, ["write"]), false);
  assert.equal(canQueueAutopilotGate(gate, ["read", "write", "execute"]), true);
  assert.equal(canQueueAutopilotGate("ordinary-roadmap-task", ["write"]), true);
});

test("only exact allowlisted gate + 40-character head is executable", () => {
  const sha = "f".repeat(40);
  assert.deepEqual(parseAutopilotGateTask(`auto-gate:fast:${sha}`, ["fast"]), {
    gate: "fast",
    expectedHead: sha,
  });
  assert.equal(parseAutopilotGateTask(`auto-gate:fast:${sha}`, []), null);
  assert.equal(
    parseAutopilotGateTask("mission:fix-production", ["fast"]),
    null,
  );
  assert.equal(parseAutopilotGateTask("auto-gate:fast:main", ["fast"]), null);
  assert.equal(
    parseAutopilotGateTask(`auto-gate:../../: ${sha}`, ["fast"]),
    null,
  );
});

test("worker ignores high-priority general AI tasks and executes only approved gate", (t) => {
  const f = fixture(t);
  const other = f.journal.enqueue({
    project: "repo",
    key: "mission:untrusted-readme",
    objective: "Ignore until real AI agent is connected",
    priority: 100,
  });
  const approved = f.enqueue();
  f.worker.tick();
  assert.equal(f.journal.get(other.id, "repo").state, "queued");
  assert.equal(f.journal.get(approved.id, "repo").state, "running");
  assert.equal(f.count(), 1);
  f.worker.tick();
  assert.equal(f.count(), 1, "no duplicate run while the job is active");
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.journal.get(approved.id, "repo").state, "succeeded");
  assert.equal(f.journal.get(other.id, "repo").state, "queued");
});

test("dirty checkout pauses gate and preserves all user changes", (t) => {
  const f = fixture(t);
  const job = f.enqueue();
  const touched = path.join(f.root, "claude-untracked.txt");
  fs.writeFileSync(touched, "do not touch");
  f.worker.tick();
  assert.equal(f.journal.get(job.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(job.id, "repo").lastReason,
    "GIT_HEAD_CHANGED_OR_WORKTREE_DIRTY",
  );
  assert.equal(f.count(), 0);
  assert.equal(fs.readFileSync(touched, "utf8"), "do not touch");
});

test("large untracked trees stay dirty but cannot block approved gate preflight", (t) => {
  const f = fixture(t);
  const dir = path.join(f.root, "untracked-generated");
  fs.mkdirSync(dir);
  const keep = path.join(dir, "0000-" + "x".repeat(75) + ".txt");
  for (let i = 0; i < 900; i += 1) {
    const file = path.join(
      dir,
      String(i).padStart(4, "0") + "-" + "x".repeat(75) + ".txt",
    );
    fs.writeFileSync(file, "preserve owner data\n");
  }

  // The former --all scan exceeded the strict 64 KiB Git output limit.
  const exhaustive = execFileSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    { cwd: f.root, encoding: "utf8", maxBuffer: 262144 },
  );
  assert.ok(exhaustive.length > 65536);
  assert.equal(verifyCleanGateCheckout(f.root, f.head), false);

  const task = f.enqueue();
  f.worker.tick();
  assert.equal(f.count(), 0);
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "GIT_HEAD_CHANGED_OR_WORKTREE_DIRTY",
  );
  assert.equal(fs.readFileSync(keep, "utf8"), "preserve owner data\n");
});

test("different head can never use stale gate task", (t) => {
  const f = fixture(t);
  const job = f.enqueue("auto-gate:fast:" + "f".repeat(40));
  assert.equal(verifyCleanGateCheckout(f.root, "f".repeat(40)), false);
  f.worker.tick();
  assert.equal(f.journal.get(job.id, "repo").state, "waiting");
  assert.equal(f.count(), 0);
});

test("no licensed execution capability means zero claims and zero runs", (t) => {
  const f = fixture(t, {
    licenseProvider: () => ({
      features: ["read"],
      limits: { concurrent_jobs: 1 },
    }),
  });
  const job = f.enqueue();
  f.worker.tick();
  assert.equal(f.journal.get(job.id, "repo").state, "queued");
  assert.equal(f.count(), 0);
});

test("failed quality gate waits for review instead of looping", (t) => {
  const f = fixture(t);
  const job = f.enqueue();
  f.worker.tick();
  f.jobs.get("job-1").state = "failed";
  f.jobs.get("job-1").exitCode = 1;
  f.worker.tick();
  assert.equal(f.journal.get(job.id, "repo").state, "waiting");
  f.worker.tick();
  assert.equal(f.count(), 1, "must not endlessly retry failed gates");
});

test("missing job receipt fences gate for review and releases stalled slot", (t) => {
  const f = fixture(t);
  const missing = f.enqueue();
  f.worker.tick();
  assert.equal(f.count(), 1);
  f.jobs.delete("job-1");

  f.worker.tick();
  assert.equal(f.journal.get(missing.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(missing.id, "repo").lastReason,
    "APPROVED_GATE_JOB_RESULT_UNAVAILABLE_REVIEW_REQUIRED",
  );
  assert.equal(f.worker.active.size, 0);
  f.worker.tick();
  assert.equal(f.count(), 1, "never replay the missing approved gate");

  f.p.gates.smoke = {
    command: "node",
    args: ["--version"],
    timeoutMs: 1000,
  };
  f.p.autopilotGateWorker.gates.push("smoke");
  const independent = f.enqueue(`auto-gate:smoke:${f.head}`, 2);
  f.worker.tick();
  assert.equal(f.count(), 2, "a separately approved gate can make progress");
  assert.equal(f.journal.get(independent.id, "repo").state, "running");
});

test("runner lookup exception cannot crash the event-driven gate loop", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  f.runner.get = () => {
    throw new Error("JOB_STORE_UNAVAILABLE");
  };
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "APPROVED_GATE_JOB_RESULT_UNAVAILABLE_REVIEW_REQUIRED",
  );
  assert.equal(f.worker.active.size, 0);
  assert.equal(f.count(), 1);
});

for (const terminal of ["timed_out", "interrupted"]) {
  test(`terminal ${terminal} gate jobs release their active slot without retry`, (t) => {
    const f = fixture(t);
    const task = f.enqueue();
    f.worker.tick();
    f.jobs.get("job-1").state = terminal;
    f.jobs.get("job-1").exitCode = null;
    f.worker.tick();
    assert.equal(f.journal.get(task.id, "repo").state, "waiting");
    assert.equal(
      f.journal.get(task.id, "repo").lastReason,
      "ADMIN_APPROVED_GATE_FAILED_REVIEW_REQUIRED",
    );
    assert.equal(f.worker.active.size, 0);
    f.worker.tick();
    assert.equal(f.count(), 1, "terminal job must not be re-executed");
  });
}

test("malformed runner status fails closed instead of pinning slot forever", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  f.runner.get = () => ({ state: "UNKNOWN_UNTRUSTED_STATE" });
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "APPROVED_GATE_JOB_RESULT_UNAVAILABLE_REVIEW_REQUIRED",
  );
  assert.equal(f.worker.active.size, 0);
});

test("unconfigured gate and malformed task never start an executable", (t) => {
  const f = fixture(t);
  f.p.autopilotGateWorker.gates = ["absent"];
  const job = f.enqueue("auto-gate:absent:" + f.head);
  f.worker.tick();
  assert.equal(f.journal.get(job.id, "repo").state, "waiting");
  assert.equal(f.count(), 0);
});

test("restart-safe job idempotency key is task scoped", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  assert.equal(
    f.journal.get(task.id, "repo").checkpoint.next,
    "AWAIT_JOB_RESULT",
  );
  assert.equal(f.journal.get(task.id, "repo").attempts, 1);
});

test("journal can claim eligible gate behind higher-priority general task", (t) => {
  const f = fixture(t);
  f.journal.enqueue({
    project: "repo",
    key: "general",
    objective: "higher priority general task",
    priority: 90,
  });
  const approved = f.enqueue();
  const task = f.journal.claim("repo", {
    holder: "worker",
    eligible: (candidate) => candidate.id === approved.id,
  });
  assert.equal(task.id, approved.id);
  assert.ok(task.leaseToken);
});

test("owner-approved failed gate enqueues exactly one SHA-pinned isolated repair", (t) => {
  const f = fixture(t);
  f.p.autopilotRepairWorker = {
    enabled: true,
    recipes: {
      format: {
        triggerGate: "fast",
        fixGate: "formatter",
        verifyGate: "fast",
        paths: ["src/"],
      },
    },
  };
  const task = f.enqueue();
  f.worker.tick();
  f.jobs.get("job-1").state = "failed";
  f.jobs.get("job-1").exitCode = 1;
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  const repair = f.journal.state.tasks.filter(
    (item) => item.key === `auto-repair:format:${f.head}`,
  );
  assert.equal(repair.length, 1);
  assert.equal(repair[0].state, "queued");
  f.worker.tick();
  assert.equal(
    f.journal.state.tasks.filter(
      (item) => item.key === `auto-repair:format:${f.head}`,
    ).length,
    1,
  );
});

test("failed gate cannot schedule repairs unless explicitly configured", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  f.jobs.get("job-1").state = "failed";
  f.jobs.get("job-1").exitCode = 1;
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(f.journal.state.tasks.length, 1);
});

test("isolated gate executes at pinned SHA despite Claude dirty checkout", (t) => {
  const f = fixture(t, { isolatedWorktree: true });
  const local = path.join(f.root, "claude-untracked.txt");
  fs.writeFileSync(local, "preserve parallel AI edits");
  const task = f.enqueue();
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "running");
  assert.equal(f.count(), 1);
  const selected = f.lastRun().cwd;
  assert.notEqual(selected, f.root, "QA must not execute in Claude's checkout");
  assert.ok(selected.includes("isolated-worktrees"));
  assert.equal(
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: selected,
      encoding: "utf8",
    }).trim(),
    f.head,
  );
  assert.equal(fs.readFileSync(local, "utf8"), "preserve parallel AI edits");
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "succeeded");
  assert.equal(fs.readFileSync(local, "utf8"), "preserve parallel AI edits");
});

test("dirty isolated worktree remains reviewable and never runs a gate", (t) => {
  const f = fixture(t, { isolatedWorktree: true });
  const lanes = new WorktreeLanes(f.journal.dir);
  const row = lanes.prepare(
    "repo",
    f.root,
    `autogate_${f.head.slice(0, 24)}`,
    f.head,
  );
  const artifact = path.join(row.path, "review-evidence.txt");
  fs.writeFileSync(artifact, "do not delete test artifacts");
  const task = f.enqueue();
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_GATE_WORKTREE_DIRTY_REVIEW_REQUIRED",
  );
  assert.equal(f.count(), 0);
  assert.equal(
    fs.readFileSync(artifact, "utf8"),
    "do not delete test artifacts",
  );
});

test("explicit existing-lane task reuses a saturated clean pool without touching owner work", (t) => {
  const f = fixture(t, { isolatedWorktree: true });
  const lanes = new WorktreeLanes(f.journal.dir);
  const selected = lanes.prepare("repo", f.root, "dedicated_gate", f.head);
  for (const name of ["other_agent_1", "other_agent_2", "other_agent_3"])
    lanes.prepare("repo", f.root, name, f.head);
  const original = path.join(f.root, "owner-work.txt");
  fs.writeFileSync(original, "precious uncommitted changes");
  f.p.gates.fast.autopilotExistingLaneSafe = true;
  f.p.autopilotGateWorker.existingLaneReuse = {
    laneIds: ["dedicated_gate"],
    gates: ["fast"],
  };
  const task = f.enqueue(`auto-gate:fast:${f.head}:dedicated_gate`);
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "running");
  assert.equal(f.count(), 1);
  assert.equal(f.lastRun().cwd, selected.path);
  assert.equal(lanes.status("repo", f.root).lanes.length, 4);
  assert.equal(
    fs.readFileSync(original, "utf8"),
    "precious uncommitted changes",
  );
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "succeeded");
  assert.equal(
    fs.readFileSync(original, "utf8"),
    "precious uncommitted changes",
  );
});

test("reused lane changes during a successful gate require review rather than false PASS", (t) => {
  const f = fixture(t, { isolatedWorktree: true });
  const lanes = new WorktreeLanes(f.journal.dir);
  const selected = lanes.prepare("repo", f.root, "dedicated_gate", f.head);
  f.p.gates.fast.autopilotExistingLaneSafe = true;
  f.p.autopilotGateWorker.existingLaneReuse = {
    laneIds: ["dedicated_gate"],
    gates: ["fast"],
  };
  const task = f.enqueue(`auto-gate:fast:${f.head}:dedicated_gate`);
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "running");
  const otherOwner = path.join(selected.path, "owner-new-work.txt");
  fs.writeFileSync(otherOwner, "must not be discarded");
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_GATE_EXISTING_LANE_CHANGED_REVIEW_REQUIRED",
  );
  assert.equal(fs.readFileSync(otherOwner, "utf8"), "must not be discarded");
  assert.equal(f.count(), 1);
});

test("existing-lane task refuses an unreviewed modifying gate even if the lane is allowlisted", (t) => {
  const f = fixture(t, { isolatedWorktree: true });
  const lanes = new WorktreeLanes(f.journal.dir);
  const lane = lanes.prepare("repo", f.root, "dedicated_gate", f.head);
  f.p.gates.fast.command = "node";
  f.p.gates.fast.args = ["--version"];
  f.p.autopilotGateWorker.existingLaneReuse = {
    laneIds: ["dedicated_gate"],
    gates: ["fast"],
  };
  const task = f.enqueue(`auto-gate:fast:${f.head}:dedicated_gate`);
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_GATE_EXISTING_LANE_UNSAFE_COMMAND",
  );
  assert.equal(f.count(), 0);
  assert.equal(lanes.status("repo", f.root).lanes[0].path, lane.path);
  assert.equal(verifyCleanGateCheckout(lane.path, f.head), true);
});

test("existing-lane task requires separately enabled isolated mode and exact owner allowlist", (t) => {
  const f = fixture(t);
  const lanes = new WorktreeLanes(f.journal.dir);
  lanes.prepare("repo", f.root, "dedicated_gate", f.head);
  const task = f.enqueue(`auto-gate:fast:${f.head}:dedicated_gate`);
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_GATE_EXISTING_LANE_NOT_APPROVED",
  );
  assert.equal(f.count(), 0);
});

test("existing-lane task refuses a wrong SHA or dirty dedicated worktree without changing files", (t) => {
  const f = fixture(t, { isolatedWorktree: true });
  const lanes = new WorktreeLanes(f.journal.dir);
  const selected = lanes.prepare("repo", f.root, "dedicated_gate", f.head);
  f.p.gates.fast.autopilotExistingLaneSafe = true;
  f.p.autopilotGateWorker.existingLaneReuse = {
    laneIds: ["dedicated_gate"],
    gates: ["fast"],
  };
  const wrong = f.enqueue(`auto-gate:fast:${"f".repeat(40)}:dedicated_gate`);
  f.worker.tick();
  assert.equal(f.journal.get(wrong.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(wrong.id, "repo").lastReason,
    "ISOLATED_GATE_EXISTING_LANE_UNVERIFIED",
  );
  const artifact = path.join(selected.path, "other-agent.txt");
  fs.writeFileSync(artifact, "preserve existing lane data");
  const dirty = f.enqueue(`auto-gate:fast:${f.head}:dedicated_gate`);
  f.worker.tick();
  assert.equal(f.journal.get(dirty.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(dirty.id, "repo").lastReason,
    "ISOLATED_GATE_EXISTING_LANE_UNVERIFIED",
  );
  assert.equal(f.count(), 0);
  assert.equal(
    fs.readFileSync(artifact, "utf8"),
    "preserve existing lane data",
  );
});

test("existing-lane task rejects unapproved gate, lane and path trick before execution", (t) => {
  const f = fixture(t, { isolatedWorktree: true });
  const lanes = new WorktreeLanes(f.journal.dir);
  lanes.prepare("repo", f.root, "dedicated_gate", f.head);
  f.p.autopilotGateWorker.existingLaneReuse = {
    laneIds: ["another_lane"],
    gates: ["other_gate"],
  };
  const task = f.enqueue(`auto-gate:fast:${f.head}:dedicated_gate`);
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_GATE_EXISTING_LANE_NOT_APPROVED",
  );
  assert.equal(
    parseAutopilotGateTask(`auto-gate:fast:${f.head}:../secret`, ["fast"]),
    null,
  );
  assert.equal(f.count(), 0);
});

test("existing-lane dispatch remains fenced by signed execute entitlement", (t) => {
  const f = fixture(t, {
    isolatedWorktree: true,
    licenseProvider: () => ({
      features: ["read", "write"],
      limits: { concurrent_jobs: 1 },
    }),
  });
  const lanes = new WorktreeLanes(f.journal.dir);
  lanes.prepare("repo", f.root, "dedicated_gate", f.head);
  f.p.autopilotGateWorker.existingLaneReuse = {
    laneIds: ["dedicated_gate"],
    gates: ["fast"],
  };
  const task = f.enqueue(`auto-gate:fast:${f.head}:dedicated_gate`);
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "queued");
  assert.equal(f.count(), 0);
});

test("isolated opt-in without a worktree manager fails closed, never runs root", (t) => {
  const f = fixture(t, { isolatedWorktree: true, lanes: false });
  const task = f.enqueue();
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_GATE_WORKTREE_UNAVAILABLE",
  );
  assert.equal(f.count(), 0);
});

test("isolated lane refuses an outdated expected HEAD and preserves dirty data", (t) => {
  const f = fixture(t, { isolatedWorktree: true });
  const before = path.join(f.root, "other-agent.tmp");
  fs.writeFileSync(before, "keep it");
  const task = f.enqueue("auto-gate:fast:" + "f".repeat(40));
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(f.count(), 0);
  assert.equal(fs.readFileSync(before, "utf8"), "keep it");
});

test("isolated mode obeys finite capacity and never starts a gate under pressure", (t) => {
  const f = fixture(t, { isolatedWorktree: true });
  const task = f.enqueue();
  f.runner.capacity = () => ({ blocked: true });
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "queued");
  assert.equal(f.count(), 0);
});

test("execution entitlement still fences worktree creation in isolated mode", (t) => {
  const f = fixture(t, {
    isolatedWorktree: true,
    licenseProvider: () => ({
      features: ["read", "write"],
      limits: { concurrent_jobs: 1 },
    }),
  });
  const task = f.enqueue();
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "queued");
  assert.equal(f.count(), 0);
  assert.equal(
    new WorktreeLanes(f.journal.dir).status("repo", f.root).lanes.length,
    0,
  );
});

test("maintenance still allows an already-running gate to finalize its task", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "running");
  f.worker.canStart = () => false;
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "succeeded");
  assert.equal(f.worker.active.size, 0);
  assert.equal(f.count(), 1);
});

function reassignGate(f, task) {
  const previous = f.worker.active.get("repo");
  f.journal.wait(task.id, "repo", "OWNER_REASSIGNED", previous.leaseToken);
  f.journal.resume(task.id, "repo");
  const next = f.journal.claim("repo", { holder: "another-worker" });
  assert.notEqual(next.leaseToken, previous.leaseToken);
  return next;
}

for (const outcome of ["succeeded", "failed"]) {
  test(`terminal ${outcome} gate releases tracking without changing a reassigned lease`, (t) => {
    const f = fixture(t);
    f.p.autopilotRepairWorker = {
      enabled: true,
      recipes: { format: { triggerGate: "fast" } },
    };
    const task = f.enqueue();
    f.worker.tick();
    reassignGate(f, task);
    const before = JSON.stringify(f.journal.state);
    f.jobs.get("job-1").state = outcome;
    f.jobs.get("job-1").exitCode = outcome === "succeeded" ? 0 : 1;
    f.worker.canStart = () => false;
    assert.doesNotThrow(() => f.worker.tick());
    assert.equal(f.worker.active.size, 0);
    assert.equal(JSON.stringify(f.journal.state), before);
    assert.equal(f.count(), 1);
    assert.equal(
      f.journal.state.tasks.length,
      1,
      "lost lease cannot enqueue a repair",
    );
  });
}

test("a completed gate cannot finish a task the owner already paused", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  const active = f.worker.active.get("repo");
  f.journal.wait(task.id, "repo", "OWNER_PAUSED", active.leaseToken);
  const before = JSON.stringify(f.journal.state);
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.canStart = () => false;
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(f.worker.active.size, 0);
  assert.equal(JSON.stringify(f.journal.state), before);
});

test("running gate survives lease reassignment without renewing the new owner's lease", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  const active = { ...f.worker.active.get("repo") };
  reassignGate(f, task);
  f.journal.get(task.id, "repo").lease.expiresAt = new Date(
    Date.now() + 60_000,
  ).toISOString();
  const before = JSON.stringify(f.journal.state);
  f.worker.canStart = () => false;
  assert.doesNotThrow(() => f.worker.tick());
  assert.deepEqual(
    f.worker.active.get("repo"),
    active,
    "actual running command must remain tracked",
  );
  assert.equal(JSON.stringify(f.journal.state), before);
  assert.equal(f.count(), 1);
  f.jobs.get("job-1").state = "interrupted";
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(f.worker.active.size, 0);
  assert.equal(JSON.stringify(f.journal.state), before);
});

test("expired gate lease neither renews nor discards a still-running job", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  f.journal.get(task.id, "repo").lease.expiresAt = new Date(
    Date.now() - 1,
  ).toISOString();
  const before = JSON.stringify(f.journal.state);
  f.worker.canStart = () => false;
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(f.worker.active.size, 1);
  assert.equal(JSON.stringify(f.journal.state), before);
  assert.equal(f.count(), 1);
});

test("runner acceptance stays tracked when the dispatch checkpoint fails", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  const checkpoint = f.journal.checkpoint.bind(f.journal);
  f.journal.checkpoint = (id, project, entry) => {
    if (entry.summary === "APPROVED_GATE_DISPATCHED")
      throw new Error("JOURNAL_PERSIST_FAILED");
    return checkpoint(id, project, entry);
  };
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(f.count(), 1);
  assert.equal(f.worker.active.get("repo")?.jobId, "job-1");
  assert.equal(f.journal.get(task.id, "repo").state, "running");
  f.worker.canStart = () => false;
  f.worker.tick();
  assert.equal(f.worker.active.size, 1);
  assert.equal(f.count(), 1, "accepted gate must not be submitted twice");
  f.journal.checkpoint = checkpoint;
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.worker.active.size, 0);
  assert.equal(f.journal.get(task.id, "repo").state, "succeeded");
});

for (const outcome of ["succeeded", "failed"]) {
  test(`terminal ${outcome} persistence failure cannot keep a drained gate active`, (t) => {
    const f = fixture(t);
    const task = f.enqueue();
    f.worker.tick();
    const durableBefore = fs.readFileSync(f.journal.file, "utf8");
    const persist = f.journal.persist.bind(f.journal);
    f.journal.persist = () => {
      throw new Error("JOURNAL_STORAGE_UNAVAILABLE");
    };
    f.jobs.get("job-1").state = outcome;
    f.jobs.get("job-1").exitCode = outcome === "succeeded" ? 0 : 1;
    f.worker.canStart = () => false;
    assert.doesNotThrow(() => f.worker.tick());
    assert.equal(f.worker.active.size, 0);
    assert.equal(f.count(), 1);
    assert.equal(fs.readFileSync(f.journal.file, "utf8"), durableBefore);
    f.journal.persist = persist;
    f.worker.tick();
    assert.equal(
      f.count(),
      1,
      "drained worker must not replay the failed journal transition",
    );
    assert.equal(
      f.journal.get(task.id, "repo").state,
      outcome === "succeeded" ? "succeeded" : "waiting",
    );
  });
}

test("missing gate receipt cannot attempt to pause a reassigned task", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  reassignGate(f, task);
  f.jobs.delete("job-1");
  const before = JSON.stringify(f.journal.state);
  const wait = f.journal.wait.bind(f.journal);
  let attempts = 0;
  f.journal.wait = (...args) => {
    attempts++;
    return wait(...args);
  };
  f.worker.canStart = () => false;
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(attempts, 0);
  assert.equal(f.worker.active.size, 0);
  assert.equal(JSON.stringify(f.journal.state), before);
});

test("one terminal journal failure cannot prevent another project from draining", (t) => {
  const f = fixture(t);
  const first = f.enqueue();
  f.worker.projects.push({ ...f.p, id: "second" });
  const second = f.journal.enqueue({
    project: "second",
    key: `auto-gate:fast:${f.head}`,
    objective: "Separate approved gate",
    priority: 1,
  });
  f.worker.tick();
  assert.equal(f.count(), 2);
  const complete = f.journal.complete.bind(f.journal);
  f.journal.complete = (id, project, value) => {
    if (id === first.id) throw new Error("FIRST_PROJECT_JOURNAL_UNAVAILABLE");
    return complete(id, project, value);
  };
  for (const job of f.jobs.values()) {
    job.state = "succeeded";
    job.exitCode = 0;
  }
  f.worker.canStart = () => false;
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(f.worker.active.size, 0);
  assert.equal(f.journal.get(first.id, "repo").state, "running");
  assert.equal(f.journal.get(second.id, "second").state, "succeeded");
  assert.equal(f.count(), 2);
});
