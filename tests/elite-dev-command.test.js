import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createDispatcher } from "../src/tools.js";
import { expandCommandPresets } from "../src/command-presets.js";
import { WorktreeLanes } from "../src/worktree-lanes.js";

function fixture(t, device = "kmj-codebridge-elite") {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cb-elite-dev-"));
  t.after(() =>
    fs.rmSync(base, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  const root = path.join(base, "repo");
  const state = path.join(base, "state");
  fs.mkdirSync(root);
  fs.mkdirSync(state);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-q");
  git("config", "user.name", "CodeBridge Test");
  git("config", "user.email", "codebridge@example.invalid");
  fs.writeFileSync(path.join(root, "README.md"), "fixture\n");
  git("add", "README.md");
  git("commit", "-qm", "fixture");
  const head = git("rev-parse", "HEAD");
  const project = "kmj-codebridge";
  const lane = new WorktreeLanes(state).prepare(project, root, "qa", head);
  const calls = [];
  const dispatch = createDispatcher(
    {
      id: device,
      stateDir: state,
      projects: [
        {
          id: project,
          root,
          writable: true,
          gates: {},
          commands: expandCommandPresets(["codebridge-isolated-dev"]),
        },
      ],
    },
    {
      maxConcurrent: 1,
      run: (args) => {
        calls.push(args);
        return { id: "dev-fixture-job", state: "queued", gate: args.gate };
      },
    },
    () => ({
      features: ["read", "write", "execute"],
      limits: { concurrent_jobs: 1 },
    }),
  );
  return {
    dispatch,
    calls,
    root,
    state,
    lane,
    head,
    request: {
      device,
      project,
      command: "codebridge_dev_deps",
      variant: "locked",
      requestKey: "elite-dev-deps-fixture",
      laneId: lane.laneId,
      expectedHead: head,
    },
  };
}

test("ELITE dependency and verification commands use a private pinned npm cache", async (t) => {
  const x = fixture(t);
  const ownerFile = path.join(x.root, "owner-notes.txt");
  fs.writeFileSync(ownerFile, "preserve");
  const queued = await x.dispatch("run_project_command", x.request, [
    "execute",
  ]);
  assert.equal(queued.state, "queued");
  const job = x.calls[0];
  const cache = path.join(
    x.state,
    "npm-cache",
    createHash("sha256")
      .update("kmj-codebridge:" + x.head)
      .digest("hex"),
  );
  assert.equal(job.command, "npm");
  assert.equal(job.cwd, x.lane.path);
  assert.deepEqual(job.args, [
    "--cache",
    cache,
    "ci",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefer-offline",
  ]);
  assert.doesNotThrow(() => job.beforeStart());
  assert.equal(fs.readFileSync(ownerFile, "utf8"), "preserve");
  await x.dispatch(
    "run_project_command",
    {
      ...x.request,
      command: "codebridge_dev_verify",
      variant: "fast_test",
      requestKey: "elite-dev-test-fixture",
    },
    ["execute"],
  );
  assert.deepEqual(x.calls[1].args, [
    "--cache",
    cache,
    "run",
    "test:fast-local",
  ]);
  fs.writeFileSync(path.join(x.lane.path, "README.md"), "changed\n");
  assert.throws(() => job.beforeStart(), /WORKTREE_HAS_UNSAVED_WORK/);
});

test("ELITE profiles refuse missing lane, wrong SHA and wrong device", async (t) => {
  const x = fixture(t);
  const { laneId, expectedHead, ...unpinned } = x.request;
  await assert.rejects(
    x.dispatch("run_project_command", unpinned, ["execute"]),
    /WORKTREE_LANE_REQUIRED/,
  );
  await assert.rejects(
    x.dispatch(
      "run_project_command",
      { ...x.request, expectedHead: "0".repeat(40) },
      ["execute"],
    ),
    /WORKTREE_HEAD_MISMATCH/,
  );
  assert.equal(x.calls.length, 0);
  const other = fixture(t, "another-device");
  await assert.rejects(
    other.dispatch("run_project_command", other.request, ["execute"]),
    /CODEBRIDGE_DEV_PROFILE_NOT_ALLOWLISTED/,
  );
  assert.equal(other.calls.length, 0);
});
