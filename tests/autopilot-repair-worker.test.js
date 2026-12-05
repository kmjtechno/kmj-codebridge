import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AutopilotJournal } from "../src/autopilot.js";
import {
  IsolatedRepairWorker,
  parseRepairTask,
  startIsolatedRepairWorker,
  verifyRepairCandidate,
} from "../src/autopilot-repair-worker.js";
import { canQueueAutopilotGate } from "../src/autopilot-gate-worker.js";
import { WorktreeLanes } from "../src/worktree-lanes.js";
import { reviewRepairCandidate } from "../src/autopilot-repair-review.js";

function git(dir, ...args) {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function fixture(t, overrides = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cb-isolated-fix-"));
  t.after(() =>
    fs.rmSync(base, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 50,
    }),
  );
  const root = path.join(base, "repo");
  const state = path.join(base, "state");
  fs.mkdirSync(root);
  fs.mkdirSync(state);
  git(root, "init", "-q");
  git(root, "config", "user.name", "CI");
  git(root, "config", "user.email", "ci@example.invalid");
  git(root, "config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "format.js"), "const x=1;\n");
  fs.writeFileSync(path.join(root, "README.md"), "do not change\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  const head = git(root, "rev-parse", "HEAD");
  const journal = new AutopilotJournal(path.join(state, "autopilot"));
  const lanes = new WorktreeLanes(state);
  const jobs = new Map();
  const starts = [];
  const runner = {
    maxConcurrent: 1,
    capacity: () => ({
      blocked: Boolean(overrides.pressure),
      constrained: false,
      activeJobs: overrides.activeJobs ?? 0,
      queuedJobs: overrides.queuedJobs ?? 0,
      effectiveMaxConcurrent: overrides.effectiveMaxConcurrent ?? 1,
    }),
    run: (args) => {
      const id = "job-" + (starts.length + 1);
      const record = {
        id,
        project: args.project,
        state: "running",
        exitCode: null,
      };
      jobs.set(id, record);
      starts.push(args);
      return record;
    },
    get: (id) => jobs.get(id),
  };
  const project = {
    id: "repo",
    root,
    writable: true,
    gates: {
      format: { command: "node", args: ["format.js"], timeoutMs: 1000 },
      check: { command: "node", args: ["check.js"], timeoutMs: 1000 },
    },
    autopilotRepairWorker: {
      enabled: true,
      recipes: {
        format: { fixGate: "format", verifyGate: "check", paths: ["src/"] },
      },
    },
  };
  const worker = new IsolatedRepairWorker({
    projects: [project],
    journal,
    lanes,
    runner,
    licenseProvider: () => ({
      features: overrides.noExecute ? ["read", "write"] : ["execute"],
      limits: { concurrent_jobs: overrides.limit ?? 1 },
    }),
  });
  const enqueue = (key = `auto-repair:format:${head}`) =>
    journal.enqueue({
      project: "repo",
      key,
      objective: "Format only src using approved gate",
    });
  return {
    base,
    root,
    head,
    state,
    journal,
    lanes,
    worker,
    runner,
    project,
    jobs,
    starts,
    enqueue,
  };
}

test("bounded task keys are eligible only for known recipes and exact SHAs", () => {
  const sha = "f".repeat(40);
  assert.deepEqual(
    parseRepairTask(`auto-repair:format:${sha}`, { format: {} }),
    { recipe: "format", expectedHead: sha },
  );
  assert.equal(
    parseRepairTask("auto-repair:format:main", { format: {} }),
    null,
  );
  assert.equal(
    parseRepairTask(`auto-repair:unknown:${sha}`, { format: {} }),
    null,
  );
  assert.equal(
    canQueueAutopilotGate(`auto-repair:format:${sha}`, ["write"]),
    false,
  );
  assert.equal(
    canQueueAutopilotGate(`auto-repair:format:${sha}`, ["write", "execute"]),
    true,
  );
});

test("24x7 worker prepares clean isolated lane without modifying dirty original", (t) => {
  const f = fixture(t);
  const preserved = path.join(f.root, "claude-untracked.txt");
  fs.writeFileSync(preserved, "preserve");
  const task = f.enqueue();
  f.worker.tick();
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0].gate, "format");
  assert.notEqual(f.starts[0].cwd, f.root);
  assert.equal(fs.readFileSync(preserved, "utf8"), "preserve");
  assert.equal(f.journal.get(task.id, "repo").state, "running");
  assert.equal(
    f.journal.get(task.id, "repo").checkpoint.next,
    "REPAIR_MUTATION_MAY_HAVE_STARTED",
  );
});

test("approved edit runs a verification gate and preserves a review-only patch", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  const lane = f.starts[0].cwd;
  fs.writeFileSync(path.join(lane, "src", "format.js"), "const x = 1;\n");
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.starts.length, 2);
  assert.equal(f.starts[1].gate, "check");
  assert.equal(f.starts[1].cwd, lane);
  f.jobs.get("job-2").state = "succeeded";
  f.jobs.get("job-2").exitCode = 0;
  f.worker.tick();
  const result = f.journal.get(task.id, "repo");
  assert.equal(result.state, "waiting");
  assert.equal(result.lastReason, "VERIFIED_PATCH_AWAITING_REVIEW");
  assert.equal(result.checkpoint.next, "VERIFIED_PATCH_AWAITING_REVIEW");
  assert.match(result.checkpoint.summary, /format.js/);
  assert.equal(
    fs.readFileSync(path.join(f.root, "src", "format.js"), "utf8"),
    "const x=1;\n",
  );
  assert.equal(f.starts.length, 2);
  f.worker.tick();
  assert.equal(f.starts.length, 2, "no duplicate execution after waiting");

  const review = reviewRepairCandidate({
    project: f.project,
    journal: f.journal,
    lanes: f.lanes,
    taskId: task.id,
    includePatch: true,
  });
  assert.equal(review.publishStatus, "NOT_PUBLISHED");
  assert.equal(review.verificationJobId, "job-2");
  assert.match(review.patchSha256, /^[a-f0-9]{64}$/);
  assert.match(review.preview, /const x = 1/);
  assert.deepEqual(review.files, ["src/format.js"]);
  assert.equal(review.previewTruncated, false);

  // A verified worktree that changes after its gate is NOT the same review
  // candidate, even when it touches the same allowed file and byte count.
  fs.writeFileSync(path.join(lane, "src", "format.js"), "const y = 1;\n");
  assert.throws(
    () =>
      reviewRepairCandidate({
        project: f.project,
        journal: f.journal,
        lanes: f.lanes,
        taskId: task.id,
      }),
    /AUTOPILOT_REPAIR_PATCH_CHANGED/,
  );
});

test("disallowed touched paths never run follow-up verification", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  const lane = f.starts[0].cwd;
  fs.writeFileSync(path.join(lane, "README.md"), "FORBIDDEN\n");
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.starts.length, 1);
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_REPAIR_UNSAFE_OR_EMPTY_PATCH",
  );
});

test("untracked files and empty fixes never claim success", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  fs.writeFileSync(path.join(f.starts[0].cwd, "src", "new.js"), "untracked");
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(f.starts.length, 1);
  assert.equal(verifyRepairCandidate(f.starts[0].cwd, ["src/"]), null);
});

test("lost repair job result safely releases active slot without replay", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  assert.equal(f.starts.length, 1);
  const preserved = path.join(f.starts[0].cwd, "owner-review.txt");
  fs.writeFileSync(preserved, "keep uncommitted repair evidence\n");
  f.jobs.delete("job-1");

  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_REPAIR_JOB_RESULT_UNAVAILABLE_REVIEW_REQUIRED",
  );
  assert.equal(f.worker.active.size, 0);
  f.worker.tick();
  assert.equal(f.starts.length, 1, "uncertain formatter cannot replay");
  assert.equal(
    fs.readFileSync(preserved, "utf8"),
    "keep uncommitted repair evidence\n",
  );

  f.project.gates.otherFix = {
    command: "node",
    args: ["--version"],
    timeoutMs: 1000,
  };
  f.project.autopilotRepairWorker.recipes.other = {
    fixGate: "otherFix",
    verifyGate: "check",
    paths: ["src/"],
  };
  const independent = f.enqueue(`auto-repair:other:${f.head}`);
  f.worker.tick();
  assert.equal(f.starts.length, 2, "separate approved task can progress");
  assert.equal(f.journal.get(independent.id, "repo").state, "running");
});

test("unreadable job store does not crash autonomous repair loop", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  f.runner.get = () => {
    throw new Error("JOB_STORE_READ_FAILED");
  };
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_REPAIR_JOB_RESULT_UNAVAILABLE_REVIEW_REQUIRED",
  );
  assert.equal(f.worker.active.size, 0);
  assert.equal(f.starts.length, 1);
});

test("malformed runner job state pauses for review, not indefinite running", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  f.jobs.get("job-1").state = "UNTRUSTED_STATE";
  f.worker.tick();
  assert.equal(f.journal.get(task.id, "repo").state, "waiting");
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_REPAIR_JOB_RESULT_UNAVAILABLE_REVIEW_REQUIRED",
  );
  assert.equal(f.worker.active.size, 0);
});

test("lost verification result never publishes an unverified patch", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  const lane = f.starts[0].cwd;
  fs.writeFileSync(path.join(lane, "src", "format.js"), "const x = 1;\n");
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.starts.length, 2);
  f.jobs.delete("job-2");
  f.worker.tick();
  const result = f.journal.get(task.id, "repo");
  assert.equal(result.state, "waiting");
  assert.equal(
    result.lastReason,
    "ISOLATED_REPAIR_JOB_RESULT_UNAVAILABLE_REVIEW_REQUIRED",
  );
  assert.equal(f.worker.active.size, 0);
  assert.equal(f.starts.length, 2);
  assert.equal(
    fs.readFileSync(path.join(lane, "src", "format.js"), "utf8"),
    "const x = 1;\n",
  );
  assert.throws(
    () =>
      reviewRepairCandidate({
        project: f.project,
        journal: f.journal,
        lanes: f.lanes,
        taskId: task.id,
      }),
    /AUTOPILOT_REPAIR_NOT_VERIFIED/,
  );
});

test("failed fixing command does not run tests or loop forever", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  f.jobs.get("job-1").state = "failed";
  f.jobs.get("job-1").exitCode = 1;
  f.worker.tick();
  f.worker.tick();
  assert.equal(f.starts.length, 1);
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_FIX_FAILED_REVIEW_REQUIRED",
  );
});

test("failed verification never becomes a successful patch candidate", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  fs.writeFileSync(
    path.join(f.starts[0].cwd, "src", "format.js"),
    "const x = 1;\n",
  );
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  f.jobs.get("job-2").state = "failed";
  f.jobs.get("job-2").exitCode = 1;
  f.worker.tick();
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "ISOLATED_VERIFY_FAILED_REVIEW_REQUIRED",
  );
});

test("stale SHA, insufficient resources and absent execution rights fail closed", (t) => {
  const f = fixture(t, { noExecute: true });
  const task = f.enqueue();
  f.worker.tick();
  assert.equal(f.starts.length, 0);
  assert.equal(f.journal.get(task.id, "repo").state, "queued");
  const second = fixture(t);
  const mismatch = second.enqueue("auto-repair:format:" + "f".repeat(40));
  second.worker.tick();
  assert.equal(second.starts.length, 0);
  assert.equal(second.journal.get(mismatch.id, "repo").state, "waiting");
  const third = fixture(t, { pressure: true });
  const pressureTask = third.enqueue();
  third.worker.tick();
  assert.equal(third.starts.length, 0);
  assert.equal(third.journal.get(pressureTask.id, "repo").state, "queued");
});

test("restart with previous mutation checkpoint never repeats a fix", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  const recovered = new AutopilotJournal(path.join(f.state, "autopilot"));
  const worker = new IsolatedRepairWorker({
    projects: [f.project],
    journal: recovered,
    lanes: f.lanes,
    runner: f.runner,
    licenseProvider: () => ({
      features: ["execute"],
      limits: { concurrent_jobs: 1 },
    }),
  });
  worker.tick();
  assert.equal(f.starts.length, 1);
  assert.equal(recovered.get(task.id, "repo").state, "waiting");
  assert.equal(
    recovered.get(task.id, "repo").lastReason,
    "PREVIOUS_ISOLATED_REPAIR_REQUIRES_REVIEW",
  );
});

test("unconfigured worker creates no background activity", async () => {
  const service = startIsolatedRepairWorker({
    projects: [],
    journal: null,
    runner: null,
    licenseProvider: null,
    lanes: null,
  });
  assert.deepEqual(service.enabledProjects, []);
  await service.close();
});

test("review action fails before a verified repair checkpoint", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  assert.throws(
    () =>
      reviewRepairCandidate({
        project: f.project,
        journal: f.journal,
        lanes: f.lanes,
        taskId: task.id,
        includePatch: true,
      }),
    /AUTOPILOT_REPAIR_NOT_VERIFIED/,
  );
});

test("maintenance allows verification of an existing repair while stopping new claims", (t) => {
  const f = fixture(t),
    task = f.enqueue();
  f.worker.tick();
  f.worker.canStart = () => false;
  const lane = f.starts[0].cwd;
  fs.writeFileSync(path.join(lane, "src", "format.js"), "const x = 1;\n");
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.worker.tick();
  assert.equal(f.starts.length, 2);
  assert.equal(f.starts[1].gate, "check");
  assert.equal(f.worker.active.size, 1);
  f.jobs.get("job-2").state = "succeeded";
  f.jobs.get("job-2").exitCode = 0;
  f.worker.tick();
  assert.equal(f.worker.active.size, 0);
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "VERIFIED_PATCH_AWAITING_REVIEW",
  );
});

for (const revoked of ["missing", "expired", "invalid-limit"]) {
  test(`repair does not dispatch verification with ${revoked} execute entitlement`, (t) => {
    const f = fixture(t);
    const task = f.enqueue();
    f.worker.tick();
    const lane = f.starts[0].cwd;
    fs.writeFileSync(path.join(lane, "src", "format.js"), "const x = 1;\n");
    f.jobs.get("job-1").state = "succeeded";
    f.jobs.get("job-1").exitCode = 0;
    f.worker.licenseProvider = () => {
      if (revoked === "expired") throw new Error("LICENSE_EXPIRED");
      return {
        features: revoked === "missing" ? ["read"] : ["execute"],
        limits: { concurrent_jobs: 0 },
      };
    };
    f.worker.tick();
    assert.equal(f.starts.length, 1);
    assert.equal(f.worker.active.size, 0);
    assert.equal(f.journal.get(task.id, "repo").state, "waiting");
    assert.equal(
      f.journal.get(task.id, "repo").lastReason,
      "ISOLATED_VERIFY_ENTITLEMENT_UNAVAILABLE_REVIEW_REQUIRED",
    );
    assert.equal(
      fs.readFileSync(path.join(lane, "src", "format.js"), "utf8"),
      "const x = 1;\n",
    );
    f.worker.tick();
    assert.equal(
      f.starts.length,
      1,
      "revoked verification never replays the fix",
    );
  });
}

test("stale repair lease cannot start verification or overwrite the new holder", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  const previous = f.worker.active.get("repo");
  fs.writeFileSync(
    path.join(f.starts[0].cwd, "src", "format.js"),
    "const x = 1;\n",
  );
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  f.journal.wait(task.id, "repo", "OWNER_REASSIGNED", previous.leaseToken);
  f.journal.resume(task.id, "repo");
  const current = f.journal.claim("repo", { holder: "another-worker" });
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(f.starts.length, 1);
  assert.equal(f.worker.active.size, 0);
  assert.equal(f.journal.get(task.id, "repo").lease.token, current.leaseToken);
  assert.equal(f.journal.get(task.id, "repo").state, "running");
});

for (const outcome of ["revoked", "failed", "empty", "verified"]) {
  test(`repair ignores ${outcome} terminal receipt after its task lease changes`, (t) => {
    const f = fixture(t);
    const task = f.enqueue();
    f.worker.tick();
    if (outcome !== "empty")
      fs.writeFileSync(
        path.join(f.starts[0].cwd, "src", "format.js"),
        "const x = 1;\n",
      );
    f.jobs.get("job-1").state = outcome === "failed" ? "failed" : "succeeded";
    f.jobs.get("job-1").exitCode = outcome === "failed" ? 1 : 0;
    if (outcome === "verified") {
      f.worker.tick();
      f.jobs.get("job-2").state = "succeeded";
      f.jobs.get("job-2").exitCode = 0;
    }
    const previous = f.worker.active.get("repo");
    f.journal.wait(task.id, "repo", "OWNER_REASSIGNED", previous.leaseToken);
    f.journal.resume(task.id, "repo");
    const current = f.journal.claim("repo", { holder: "another-worker" });
    if (outcome === "revoked")
      f.worker.licenseProvider = () => {
        throw new Error("LICENSE_REVOKED");
      };
    assert.doesNotThrow(() => f.worker.tick());
    assert.equal(f.starts.length, outcome === "verified" ? 2 : 1);
    assert.equal(f.worker.active.size, 0);
    assert.equal(
      f.journal.get(task.id, "repo").lease.token,
      current.leaseToken,
    );
    assert.equal(f.journal.get(task.id, "repo").state, "running");
  });
}

test("running repair keeps job tracking but cannot renew another holder's lease", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  const previous = f.worker.active.get("repo");
  f.journal.wait(task.id, "repo", "OWNER_REASSIGNED", previous.leaseToken);
  f.journal.resume(task.id, "repo");
  const current = f.journal.claim("repo", { holder: "another-worker" });
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  f.journal.get(task.id, "repo").lease.expiresAt = expiresAt;
  assert.doesNotThrow(() => f.worker.tick());
  assert.equal(
    f.worker.active.size,
    1,
    "the actual running job is still tracked",
  );
  assert.equal(f.journal.get(task.id, "repo").lease.token, current.leaseToken);
  assert.equal(f.journal.get(task.id, "repo").lease.expiresAt, expiresAt);
});

test("a dispatched verification stays tracked when its follow-up checkpoint fails", (t) => {
  const f = fixture(t);
  const task = f.enqueue();
  f.worker.tick();
  fs.writeFileSync(
    path.join(f.starts[0].cwd, "src", "format.js"),
    "const x = 1;\n",
  );
  f.jobs.get("job-1").state = "succeeded";
  f.jobs.get("job-1").exitCode = 0;
  const checkpoint = f.journal.checkpoint.bind(f.journal);
  f.journal.checkpoint = (id, project, entry) => {
    if (entry.summary === "ISOLATED_PATCH_VERIFY_RUNNING")
      throw new Error("JOURNAL_PERSIST_FAILED");
    return checkpoint(id, project, entry);
  };
  f.worker.tick();
  assert.equal(f.starts.length, 2);
  assert.equal(f.worker.active.get("repo")?.jobId, "job-2");
  assert.equal(f.journal.get(task.id, "repo").state, "running");
  f.worker.tick();
  assert.equal(f.starts.length, 2, "verification is never dispatched twice");
  f.journal.checkpoint = checkpoint;
  f.jobs.get("job-2").state = "succeeded";
  f.jobs.get("job-2").exitCode = 0;
  f.worker.tick();
  assert.equal(f.worker.active.size, 0);
  assert.equal(
    f.journal.get(task.id, "repo").lastReason,
    "VERIFIED_PATCH_AWAITING_REVIEW",
  );
});

test("repair uses only genuinely free signed parallel slots", (t) => {
  for (const [options, expected] of [
    [{ limit: 2, effectiveMaxConcurrent: 2, activeJobs: 1 }, 1],
    [{ limit: 1, effectiveMaxConcurrent: 2, activeJobs: 1 }, 0],
    [{ limit: 3, effectiveMaxConcurrent: 1, activeJobs: 1 }, 0],
    [{ limit: 2, effectiveMaxConcurrent: 2, activeJobs: 1, queuedJobs: 1 }, 0],
    [{ limit: 2, effectiveMaxConcurrent: 2, pressure: true }, 0],
    [{ limit: 2, effectiveMaxConcurrent: 0 }, 0],
  ]) {
    const f = fixture(t, options);
    f.enqueue();
    f.worker.tick();
    assert.equal(f.starts.length, expected);
    if (expected) {
      assert.notEqual(f.starts[0].cwd, f.root);
      f.worker.tick();
      assert.equal(f.starts.length, 1);
    }
  }
});
