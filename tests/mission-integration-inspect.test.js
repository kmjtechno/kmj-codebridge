import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectMissionGit } from "../scripts/mission-integration-inspect.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mission-git-"));
  t.after(() =>
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Mission Test");
  git("config", "user.email", "mission@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  git(
    "remote",
    "add",
    "origin",
    "https://github.com/kmjtechno/kmj-codebridge.git",
  );
  fs.writeFileSync(path.join(root, "a.js"), "original\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  fs.writeFileSync(path.join(root, "a.js"), "changed\n");
  git("commit", "-qam", "first");
  const first = git("rev-parse", "HEAD");
  git("checkout", "--detach", base);
  fs.writeFileSync(path.join(root, "b.js"), "new\n");
  git("add", "b.js");
  git("commit", "-qm", "second");
  const second = git("rev-parse", "HEAD");
  const input = {
    mission: "one-pass",
    repository: "kmjtechno/kmj-codebridge",
    base,
    policyDigest: "c".repeat(64),
    allowedPaths: ["a.js", "b.js"],
    tasks: [
      { task: "first", head: first },
      { task: "second", head: second },
    ],
  };
  return { root, git, input, first, second };
}

test("real disjoint Git commits yield deterministic advisory integration", (t) => {
  const f = fixture(t);
  const before = f.git("status", "--porcelain");
  const head = f.git("rev-parse", "HEAD");
  const plan = inspectMissionGit(f.root, f.input);
  assert.equal(plan.files.length, 2);
  assert.equal(
    plan.files[0].before,
    f.git("rev-parse", f.input.base + ":a.js"),
  );
  assert.equal(plan.files[0].after, f.git("rev-parse", f.first + ":a.js"));
  assert.equal(plan.files[1].before, null);
  assert.equal(plan.mergeAuthorized, false);
  assert.equal(plan.separateRiskReviewRequired, true);
  assert.deepEqual(
    inspectMissionGit(f.root, {
      ...f.input,
      tasks: [...f.input.tasks].reverse(),
    }),
    plan,
  );
  assert.equal(f.git("rev-parse", "HEAD"), head);
  assert.equal(f.git("status", "--porcelain"), before);
});

test("actual Git path conflicts, scope violations and deletion fail closed", (t) => {
  const f = fixture(t);
  assert.throws(
    () =>
      inspectMissionGit(f.root, {
        ...f.input,
        tasks: [
          { task: "first", head: f.first },
          { task: "duplicate", head: f.first },
        ],
      }),
    /MISSION_INTEGRATION_CONFLICT/,
  );
  assert.throws(() =>
    inspectMissionGit(f.root, { ...f.input, allowedPaths: ["b.js"] }),
  );
  f.git("rm", "a.js");
  f.git("commit", "-qm", "deletion");
  assert.throws(
    () =>
      inspectMissionGit(f.root, {
        ...f.input,
        tasks: [{ task: "deleted", head: f.git("rev-parse", "HEAD") }],
      }),
    /MISSION_GIT_CHANGE_UNSUPPORTED/,
  );
});
