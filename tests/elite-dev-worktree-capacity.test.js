import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { enrolledAgentSchema } from "../src/config.js";
import {
  configuredWorktreeLaneLimit,
  WorktreeLanes,
} from "../src/worktree-lanes.js";

const owner = {
  gateway: "https://gateway.example.invalid",
  token: "x".repeat(32),
  tenant: "fixture",
  id: "kmj-codebridge-elite",
  stateDir: "/tmp/fixture-state",
  projects: [
    {
      id: "kmj-codebridge",
      root: "/tmp/fixture-project",
      writable: true,
      gates: {},
      commands: {},
    },
  ],
  license: { mode: "free" },
};

test("extra lane capacity is owner opt-in and restricted to one ELITE dev project", () => {
  assert.equal(
    configuredWorktreeLaneLimit(enrolledAgentSchema.parse(owner)),
    4,
  );
  const optedIn = { ...owner, eliteDevExtraWorktrees: true };
  assert.equal(
    configuredWorktreeLaneLimit(enrolledAgentSchema.parse(optedIn)),
    8,
  );
  for (const denied of [
    { ...optedIn, id: "another-device" },
    {
      ...optedIn,
      projects: [{ ...owner.projects[0], id: "other-project" }],
    },
    {
      ...optedIn,
      projects: [{ ...owner.projects[0], writable: false }],
    },
    {
      ...optedIn,
      projects: [
        owner.projects[0],
        { ...owner.projects[0], id: "another-project" },
      ],
    },
  ]) {
    assert.equal(enrolledAgentSchema.safeParse(denied).success, false);
    assert.throws(
      () => configuredWorktreeLaneLimit(denied),
      /ELITE_DEV_LANE_SCOPE_INVALID/,
    );
  }
});

test("owner-approved extra lanes preserve existing ignored content and retain a hard cap", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cb-elite-lanes-"));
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
      timeout: 10000,
    }).trim();
  git("init", "-q");
  git("config", "user.name", "CodeBridge Test");
  git("config", "user.email", "fixture@example.invalid");
  fs.writeFileSync(path.join(root, ".gitignore"), "owner-cache/\n");
  git("add", ".gitignore");
  git("commit", "-qm", "fixture");
  const head = git("rev-parse", "HEAD");
  const project = "kmj-codebridge";
  const original = new WorktreeLanes(state);
  const first = original.prepare(project, root, "lane1", head);
  const ignored = path.join(first.path, "owner-cache");
  fs.mkdirSync(ignored);
  const preserved = path.join(ignored, "owner-notes.txt");
  fs.writeFileSync(preserved, "PRESERVE");
  for (let i = 2; i <= 4; i++)
    original.prepare(project, root, "lane" + i, head);
  assert.throws(
    () => original.prepare(project, root, "lane5", head),
    /WORKTREE_LIMIT_EXCEEDED/,
  );

  const expanded = new WorktreeLanes(
    state,
    undefined,
    configuredWorktreeLaneLimit({
      ...owner,
      eliteDevExtraWorktrees: true,
    }),
  );
  for (let i = 5; i <= 8; i++)
    expanded.prepare(project, root, "lane" + i, head);
  const status = expanded.status(project, root);
  assert.equal(status.limit, 8);
  assert.equal(status.lanes.length, 8);
  assert.equal(status.noAdditionalExecutionSlots, true);
  assert.equal(expanded.diagnose(project, root).limit, 8);
  assert.throws(
    () => expanded.prepare(project, root, "lane9", head),
    /WORKTREE_LIMIT_EXCEEDED/,
  );
  assert.throws(
    () => expanded.cleanup(project, root, "lane1", head),
    /WORKTREE_HAS_UNSAVED_WORK/,
  );
  assert.equal(fs.readFileSync(preserved, "utf8"), "PRESERVE");
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.throws(
    () => original.status(project, root),
    /WORKTREE_LIMIT_EXCEEDED/,
  );
  assert.equal(fs.readFileSync(preserved, "utf8"), "PRESERVE");
  assert.throws(
    () => new WorktreeLanes(state, undefined, 100),
    /WORKTREE_LIMIT_INVALID/,
  );
});

test("Main Platform extra lanes require exact dedicated identity and owner opt-in", () => {
  const main = {
    ...owner,
    id: "kmj-elite-main-platform",
    projects: [{ ...owner.projects[0], id: "kmj-main-platform" }],
  };
  assert.equal(configuredWorktreeLaneLimit(enrolledAgentSchema.parse(main)), 4);
  const optedIn = { ...main, eliteMainPlatformExtraWorktrees: true };
  assert.equal(
    configuredWorktreeLaneLimit(enrolledAgentSchema.parse(optedIn)),
    8,
  );
  for (const denied of [
    { ...optedIn, id: "another-device" },
    { ...optedIn, id: "kmj-codebridge-elite" },
    { ...optedIn, eliteDevExtraWorktrees: true },
    { ...optedIn, projects: owner.projects },
    {
      ...optedIn,
      projects: [{ ...main.projects[0], writable: false }],
    },
    {
      ...optedIn,
      projects: [...main.projects, owner.projects[0]],
    },
  ]) {
    assert.equal(enrolledAgentSchema.safeParse(denied).success, false);
    assert.throws(
      () => configuredWorktreeLaneLimit(denied),
      /ELITE_MAIN_PLATFORM_LANE_SCOPE_INVALID/,
    );
  }
});
