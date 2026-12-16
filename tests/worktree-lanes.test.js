import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { WorktreeLanes } from "../src/worktree-lanes.js";
import { definitions, reviewedPinnedMainUrl } from "../src/tools.js";

function git(root, ...args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    timeout: 10000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cb-worktree-"));
  t.after(() =>
    fs.rmSync(base, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  const repo = path.join(base, "repo");
  const state = path.join(base, "state");
  fs.mkdirSync(repo);
  fs.mkdirSync(state);
  git(repo, "init", "-q");
  git(repo, "config", "user.name", "KMJ Test");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(repo, "README.md"), "original\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-qm", "initial");
  return { repo, state, head: git(repo, "rev-parse", "HEAD") };
}
test("parallel worktrees are isolated, detached, pinned and reusable", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const one = lanes.prepare("project1", x.repo, "chatA", x.head);
  const two = lanes.prepare("project1", x.repo, "chatB", x.head);
  assert.equal(one.head, x.head);
  assert.equal(one.reused, false);
  assert.notEqual(one.path, two.path);
  assert.equal(lanes.prepare("project1", x.repo, "chatA", x.head).reused, true);
  assert.equal(
    fs.readFileSync(path.join(one.path, "README.md"), "utf8"),
    "original\n",
  );
  assert.equal(
    fs.readFileSync(path.join(x.repo, "README.md"), "utf8"),
    "original\n",
  );
  assert.deepEqual(
    lanes.status("project1", x.repo).lanes.map((l) => l.laneId),
    ["chatA", "chatB"],
  );
  assert.deepEqual(
    lanes
      .status("project1", x.repo)
      .lanes.map((l) => l.path)
      .sort(),
    [one.path, two.path].sort(),
  );
  assert.equal(
    lanes.cleanup("project1", x.repo, "chatB", x.head).released,
    true,
  );
  assert.equal(
    lanes.cleanup("project1", x.repo, "chatA", x.head).released,
    true,
  );
  assert.equal(lanes.status("project1", x.repo).lanes.length, 0);
});
test("auto CI lane follows immutable source HEAD without reusing a stale lane", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const first = lanes.prepareCurrentHead("project1", x.repo, "mainplatform_ci");
  assert.equal(first.head, x.head);
  assert.equal(first.laneId, `mainplatform_ci_${x.head.slice(0, 12)}`);
  assert.equal(
    lanes.prepareCurrentHead("project1", x.repo, "mainplatform_ci").reused,
    true,
  );

  fs.writeFileSync(path.join(x.repo, "README.md"), "new tracked commit\n");
  git(x.repo, "add", "README.md");
  git(x.repo, "commit", "-qm", "new head");
  const head2 = git(x.repo, "rev-parse", "HEAD");
  const next = lanes.prepareCurrentHead("project1", x.repo, "mainplatform_ci");
  assert.equal(next.head, head2);
  assert.notEqual(next.path, first.path);
  assert.equal(git(first.path, "rev-parse", "HEAD"), x.head);
  assert.equal(git(next.path, "rev-parse", "HEAD"), head2);
  assert.equal(
    fs.readFileSync(path.join(first.path, "README.md"), "utf8"),
    "original\n",
  );
  assert.equal(
    fs.readFileSync(path.join(next.path, "README.md"), "utf8"),
    "new tracked commit\n",
  );
  assert.equal(
    lanes.cleanup("project1", x.repo, next.laneId, head2).released,
    true,
  );
  assert.equal(
    lanes.cleanup("project1", x.repo, first.laneId, x.head).released,
    true,
  );
});

test("dirty or committed worktree changes are never force-deleted", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const worktree = lanes.prepare("project1", x.repo, "task01", x.head);
  fs.writeFileSync(path.join(worktree.path, "do-not-delete.txt"), "KEEP");
  assert.throws(
    () => lanes.cleanup("project1", x.repo, "task01", x.head),
    /WORKTREE_HAS_UNSAVED_WORK/,
  );
  assert.ok(fs.existsSync(path.join(worktree.path, "do-not-delete.txt")));
  assert.throws(
    () => lanes.prepare("project1", x.repo, "../outside", x.head),
    /WORKTREE_INPUT_INVALID/,
  );
  assert.throws(
    () => lanes.prepare("project1", x.repo, "newTask", "0".repeat(40)),
    /WORKTREE_HEAD_MISMATCH/,
  );
});
test("rejects starting from a nested subdirectory instead of repo root", (t) => {
  const x = fixture(t);
  const nested = path.join(x.repo, "nested");
  fs.mkdirSync(nested);
  const lanes = new WorktreeLanes(x.state);
  assert.throws(
    () => lanes.prepare("project1", nested, "nope", x.head),
    /WORKTREE_SOURCE_INVALID/,
  );
});
test("tool grants remain separate from customer project permissions", () => {
  assert.equal(definitions.worktree_lane_status.access, "read");
  assert.equal(definitions.worktree_lane_prepare.access, "execute");
  assert.equal(definitions.worktree_lane_cleanup.access, "execute");
  assert.equal(
    definitions.worktree_lane_prepare.input.approveLocalGitCheckout.safeParse(
      undefined,
    ).success,
    false,
  );
});

test("cached origin/main can be verified in a detached lane while local main is dirty and behind", (t) => {
  const x = fixture(t);
  fs.writeFileSync(path.join(x.repo, "README.md"), "remote source\\n");
  git(x.repo, "add", "README.md");
  git(x.repo, "commit", "-qm", "new remote main");
  const remote = git(x.repo, "rev-parse", "HEAD");
  git(x.repo, "update-ref", "refs/remotes/origin/main", remote);
  git(x.repo, "reset", "--hard", x.head);
  fs.writeFileSync(path.join(x.repo, "README.md"), "LOCAL USER EDIT\\n");
  fs.writeFileSync(path.join(x.repo, "do-not-delete.txt"), "PRESERVE\\n");

  const lanes = new WorktreeLanes(x.state);
  assert.throws(
    () => lanes.prepareCachedRemoteMain("project1", x.repo, "stale", x.head),
    /WORKTREE_REMOTE_HEAD_MISMATCH/,
  );
  const lane = lanes.prepareCachedRemoteMain(
    "project1",
    x.repo,
    "current",
    remote,
  );
  assert.equal(lane.head, remote);
  assert.equal(lane.dirty, false);
  assert.equal(lane.reused, false);
  assert.equal(git(lane.path, "rev-parse", "HEAD"), remote);
  assert.equal(
    fs.readFileSync(path.join(lane.path, "README.md"), "utf8"),
    "remote source\\n",
  );
  assert.equal(
    fs.readFileSync(path.join(x.repo, "README.md"), "utf8"),
    "LOCAL USER EDIT\\n",
  );
  assert.equal(
    fs.readFileSync(path.join(x.repo, "do-not-delete.txt"), "utf8"),
    "PRESERVE\\n",
  );
  assert.equal(
    lanes.prepareCachedRemoteMain("project1", x.repo, "current", remote).reused,
    true,
  );
  assert.equal(
    lanes.cleanup("project1", x.repo, "current", remote).released,
    true,
  );
});

test("cached origin/main is strict, opt-in, and refuses missing tracking ref", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  assert.throws(
    () => lanes.prepareCachedRemoteMain("project1", x.repo, "fresh", x.head),
    /WORKTREE_GIT_FAILED/,
  );
  assert.throws(
    () =>
      lanes.prepareCachedRemoteMain("project1", x.repo, "../escape", x.head),
    /WORKTREE_INPUT_INVALID/,
  );
  assert.equal(definitions.worktree_lane_prepare_cached_main.access, "execute");
  assert.equal(
    definitions.worktree_lane_prepare_cached_main.input.approveLocalGitCheckout.safeParse(
      undefined,
    ).success,
    false,
  );
});

test("owner-set short lane base hosts lanes outside stateDir and rejects unsafe values", (t) => {
  const x = fixture(t);
  const short = path.join(path.dirname(x.state), "short");
  fs.mkdirSync(short);
  const lanes = new WorktreeLanes(x.state, short);
  const lane = lanes.prepare("project1", x.repo, "chatA", x.head);
  assert.equal(lane.head, x.head);
  assert.ok(lane.path.startsWith(fs.realpathSync(short) + path.sep));
  assert.ok(!lane.path.startsWith(fs.realpathSync(x.state) + path.sep));
  assert.equal(lanes.prepare("project1", x.repo, "chatA", x.head).reused, true);
  assert.equal(
    lanes.cleanup("project1", x.repo, "chatA", x.head).released,
    true,
  );
  for (const bad of [
    "relative/path",
    `${short}${path.sep}..${path.sep}short`,
    path.join(short, "missing"),
    `${short}\u0001`,
    42,
  ]) {
    assert.throws(() => new WorktreeLanes(x.state, bad), /WORKTREE_/);
  }
  // No base keeps the legacy location under stateDir.
  const legacy = new WorktreeLanes(x.state).prepare(
    "project1",
    x.repo,
    "chatB",
    x.head,
  );
  assert.ok(legacy.path.startsWith(fs.realpathSync(x.state) + path.sep));
});

test("cleanup preserves ignored owner files outside the reserved build folder", (t) => {
  const x = fixture(t);
  fs.writeFileSync(path.join(x.repo, ".gitignore"), "owner-private/\n");
  git(x.repo, "add", ".gitignore");
  git(x.repo, "commit", "-qm", "ignore fixture");
  const head = git(x.repo, "rev-parse", "HEAD");
  const lanes = new WorktreeLanes(x.state);
  const lane = lanes.prepare("project1", x.repo, "ignoredOwner", head);
  const owner = path.join(lane.path, "owner-private");
  const build = path.join(lane.path, ".kmj-codebridge-build");
  fs.mkdirSync(owner);
  fs.mkdirSync(build);
  fs.writeFileSync(path.join(owner, "notes.txt"), "KEEP OWNER WORK\n");
  fs.writeFileSync(path.join(build, "CMakeCache.txt"), "generated\n");
  assert.equal(lanes.status("project1", x.repo).lanes[0].dirty, false);
  assert.throws(
    () => lanes.cleanup("project1", x.repo, "ignoredOwner", head),
    /WORKTREE_HAS_UNSAVED_WORK/,
  );
  assert.equal(
    fs.readFileSync(path.join(owner, "notes.txt"), "utf8"),
    "KEEP OWNER WORK\n",
  );
  assert.equal(fs.existsSync(path.join(build, "CMakeCache.txt")), true);
});

test("cleanup refuses tracked content in the reserved build directory", (t) => {
  const x = fixture(t);
  const build = path.join(x.repo, ".kmj-codebridge-build");
  fs.mkdirSync(build);
  fs.writeFileSync(path.join(build, "tracked.txt"), "tracked owner work\n");
  git(x.repo, "add", ".kmj-codebridge-build");
  git(x.repo, "commit", "-qm", "tracked build fixture");
  const head = git(x.repo, "rev-parse", "HEAD");
  const lanes = new WorktreeLanes(x.state);
  const lane = lanes.prepare("project1", x.repo, "trackedBuild", head);
  const tracked = path.join(lane.path, ".kmj-codebridge-build", "tracked.txt");
  fs.writeFileSync(tracked, "unsaved owner work\n");
  assert.equal(lanes.status("project1", x.repo).lanes[0].dirty, true);
  assert.equal(lanes.diagnose("project1", x.repo).lanes[0].dirty, true);
  git(lane.path, "add", ".kmj-codebridge-build/tracked.txt");
  assert.equal(lanes.status("project1", x.repo).lanes[0].dirty, true);
  assert.equal(lanes.diagnose("project1", x.repo).lanes[0].dirty, true);
  assert.throws(
    () => lanes.cleanup("project1", x.repo, "trackedBuild", head),
    /WORKTREE_HAS_UNSAVED_WORK/,
  );
  assert.equal(fs.readFileSync(tracked, "utf8"), "unsaved owner work\n");
  assert.equal(git(lane.path, "rev-parse", "HEAD"), head);
});

test("generated cmake build directory does not make a lane dirty and is removed on cleanup", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const lane = lanes.prepare("project1", x.repo, "cmakeLane", x.head);
  const build = path.join(lane.path, ".kmj-codebridge-build");
  fs.mkdirSync(path.join(build, "CMakeFiles"), { recursive: true });
  fs.writeFileSync(path.join(build, "CMakeCache.txt"), "generated\n");
  assert.equal(lanes.status("project1", x.repo).lanes[0].dirty, false);
  // The same lane can be reused for the next command in the profile.
  assert.equal(
    lanes.prepare("project1", x.repo, "cmakeLane", x.head).reused,
    true,
  );
  // Any other untracked file still counts as unsaved work.
  fs.writeFileSync(path.join(lane.path, "notes.txt"), "mine\n");
  assert.equal(lanes.status("project1", x.repo).lanes[0].dirty, true);
  assert.throws(
    () => lanes.cleanup("project1", x.repo, "cmakeLane", x.head),
    /WORKTREE_HAS_UNSAVED_WORK/,
  );
  // A modified tracked file inside is dirty too; remove the extra file and cleanup works.
  fs.rmSync(path.join(lane.path, "notes.txt"));
  assert.equal(lanes.status("project1", x.repo).lanes[0].dirty, false);
  assert.equal(
    lanes.cleanup("project1", x.repo, "cmakeLane", x.head).released,
    true,
  );
  assert.equal(fs.existsSync(lane.path), false);
});

test("read-only worktree doctor reports empty state without creating a lane folder", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const privateRoot = path.join(x.state, "isolated-worktrees");
  assert.equal(fs.existsSync(privateRoot), false);
  const result = lanes.diagnose("project1", x.repo);
  assert.equal(result.status, "NO_PRIVATE_LANES");
  assert.deepEqual(result.lanes, []);
  assert.equal(result.cleanupPerformed, false);
  assert.equal(result.mayPrepare, false);
  assert.equal(fs.existsSync(privateRoot), false);
  assert.equal(definitions.worktree_lane_diagnose.access, "read");
});

test("broken registered QA sibling is quarantined without deleting it or blocking a fresh lane", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const damaged = lanes.prepare("project1", x.repo, "broken", x.head);
  const note = path.join(damaged.path, "owner-note.txt");
  fs.writeFileSync(note, "PRESERVE OWNER WORK\\n");
  const originalLink = path.join(damaged.path, ".git");
  const disabledLink = path.join(damaged.path, ".git.disabled");
  fs.renameSync(originalLink, disabledLink);

  // The known broken lane can neither be reused nor silently cleaned.
  assert.throws(
    () => lanes.prepare("project1", x.repo, "broken", x.head),
    /WORKTREE_HEAD_MISMATCH/,
  );
  assert.throws(
    () => lanes.cleanup("project1", x.repo, "broken", x.head),
    /WORKTREE_HAS_UNSAVED_WORK/,
  );
  const quarantined = lanes
    .entries("project1", x.repo)
    .find((row) => row.laneId === "broken");
  assert.equal(quarantined.broken, true);
  assert.equal(quarantined.head, null);
  assert.equal(quarantined.dirty, true);
  const fresh = lanes.prepare("project1", x.repo, "freshQa", x.head);
  assert.equal(fresh.head, x.head);
  assert.equal(fresh.dirty, false);
  assert.equal(git(fresh.path, "rev-parse", "HEAD"), x.head);
  assert.equal(fs.readFileSync(note, "utf8"), "PRESERVE OWNER WORK\\n");
  assert.equal(fs.existsSync(disabledLink), true);
  assert.equal(fs.existsSync(originalLink), false);
  assert.throws(() => lanes.status("project1", x.repo), /WORKTREE_GIT_FAILED/);
  const doctor = lanes.diagnose("project1", x.repo);
  assert.deepEqual(
    doctor.lanes.map(({ laneId, status }) => [laneId, status]),
    [
      ["broken", "LANE_GIT_LINK_INVALID_REVIEW_REQUIRED"],
      ["freshQa", "INSPECTED"],
    ],
  );
});

test("auto QA selects one deterministic alternate pinned lane if preferred is damaged", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const old = lanes.prepareCurrentHead("project1", x.repo, "studio_qa");
  const owner = path.join(old.path, "preserve-owner.txt");
  fs.writeFileSync(owner, "KEEP\\n");
  fs.renameSync(
    path.join(old.path, ".git"),
    path.join(old.path, ".git.disabled"),
  );
  const fresh = lanes.prepareCurrentHead("project1", x.repo, "studio_qa");
  assert.equal(fresh.laneId, `studio_qa_alt_${x.head.slice(0, 12)}`);
  assert.equal(fresh.head, x.head);
  assert.equal(fresh.dirty, false);
  assert.equal(git(fresh.path, "rev-parse", "HEAD"), x.head);
  assert.equal(
    lanes.prepareCurrentHead("project1", x.repo, "studio_qa").reused,
    true,
  );
  assert.equal(fs.readFileSync(owner, "utf8"), "KEEP\\n");
  assert.equal(fs.existsSync(path.join(old.path, ".git.disabled")), true);
  assert.equal(fs.existsSync(path.join(old.path, ".git")), false);
  assert.throws(() => lanes.status("project1", x.repo), /WORKTREE_GIT_FAILED/);
});

test("unregistered private directory must never be quarantined", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const parent = path.join(x.state, "isolated-worktrees", "project1");
  fs.mkdirSync(path.join(parent, "notRegistered"), { recursive: true });
  assert.throws(
    () => lanes.prepare("project1", x.repo, "freshQa", x.head),
    /WORKTREE_GIT_FAILED/,
  );
  assert.equal(fs.existsSync(path.join(parent, "freshQa")), false);
});

test("missing registered sibling blocks quarantined-lane recovery", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const broken = lanes.prepare("project1", x.repo, "broken", x.head);
  const missing = lanes.prepare("project1", x.repo, "missing", x.head);
  const ownerPreserved = path.join(x.state, "owner-missing-lane-preserved");
  fs.renameSync(missing.path, ownerPreserved);
  fs.renameSync(
    path.join(broken.path, ".git"),
    path.join(broken.path, ".git.disabled"),
  );
  assert.throws(
    () => lanes.prepare("project1", x.repo, "freshQa", x.head),
    /WORKTREE_GIT_FAILED/,
  );
  assert.equal(fs.existsSync(ownerPreserved), true);
  assert.equal(fs.existsSync(path.join(broken.path, ".git.disabled")), true);
});

test("damaged lane still counts toward four-lane quota", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const damaged = lanes.prepare("project1", x.repo, "broken", x.head);
  for (const name of ["one", "two", "three"])
    lanes.prepare("project1", x.repo, name, x.head);
  fs.renameSync(
    path.join(damaged.path, ".git"),
    path.join(damaged.path, ".git.disabled"),
  );
  assert.throws(
    () => lanes.prepare("project1", x.repo, "fifth", x.head),
    /WORKTREE_LIMIT_EXCEEDED/,
  );
  assert.equal(fs.existsSync(path.join(damaged.path, ".git.disabled")), true);
});

test("read-only worktree doctor isolates a broken git link without hiding other dirty lanes", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const good = lanes.prepare("project1", x.repo, "dirtyOwner", x.head);
  const broken = lanes.prepare("project1", x.repo, "receipt", x.head);
  const ownerFile = path.join(good.path, "owner-untracked.txt");
  fs.writeFileSync(ownerFile, "KEEP OWNER WORK\n");
  const marker = path.join(broken.path, ".git");
  const disabled = path.join(broken.path, ".git.disabled");
  // Corruption is deliberately confined to a disposable test worktree.
  fs.renameSync(marker, disabled);
  assert.throws(() => lanes.status("project1", x.repo), /WORKTREE_GIT_FAILED/);
  const result = lanes.diagnose("project1", x.repo);
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.deepEqual(
    result.lanes.map(({ laneId, status }) => [laneId, status]),
    [
      ["dirtyOwner", "INSPECTED"],
      ["receipt", "LANE_GIT_LINK_INVALID_REVIEW_REQUIRED"],
    ],
  );
  assert.equal(result.lanes[0].dirty, true);
  assert.equal(result.lanes[0].head, x.head);
  assert.equal(fs.readFileSync(ownerFile, "utf8"), "KEEP OWNER WORK\n");
  assert.equal(fs.existsSync(disabled), true);
  assert.equal(result.cleanupPerformed, false);
  assert.equal(result.mayPrepare, false);
  assert.equal(JSON.stringify(result).includes(x.repo), false);
  assert.equal(JSON.stringify(result).includes(x.state), false);
});

test("read-only worktree doctor hides invalid private lane names and refuses cleanup", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  lanes.prepare("project1", x.repo, "safe", x.head);
  const invalid = path.join(
    x.state,
    "isolated-worktrees",
    "project1",
    "bad+name",
  );
  fs.mkdirSync(invalid);
  const result = lanes.diagnose("project1", x.repo);
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.equal(result.lanes.length, 2);
  assert.equal(result.lanes[0].laneId, null);
  assert.equal(result.lanes[0].status, "INVALID_LANE_NAME_REVIEW_REQUIRED");
  assert.equal(result.lanes[1].laneId, "safe");
  assert.equal(result.lanes[1].status, "INSPECTED");
  assert.equal(JSON.stringify(result).includes("bad+name"), false);
  assert.equal(result.mayPrepare, false);
  assert.throws(() => lanes.status("project1", x.repo), /WORKTREE_PATH_UNSAFE/);
  assert.equal(fs.existsSync(invalid), true);
});

test("read-only worktree doctor does not mask over-limit private lane state", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  lanes.prepare("project1", x.repo, "one", x.head);
  const home = path.join(x.state, "isolated-worktrees", "project1");
  for (const name of ["two", "three", "four", "five"])
    fs.mkdirSync(path.join(home, name));
  const result = lanes.diagnose("project1", x.repo);
  assert.equal(result.status, "LANE_LIMIT_EXCEEDED_REVIEW_REQUIRED");
  assert.deepEqual(result.lanes, []);
  assert.equal(result.mayPrepare, false);
  assert.throws(
    () => lanes.status("project1", x.repo),
    /WORKTREE_LIMIT_EXCEEDED/,
  );
});

test("read-only worktree doctor detects registered lane whose private directory vanished", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const missing = lanes.prepare("project1", x.repo, "vanished", x.head);
  const relocated = path.join(x.state, "relocated-owned-worktree");
  // Only disposable fixture data is moved. The Git registry deliberately
  // continues referencing the old path after an interrupted removal.
  fs.renameSync(missing.path, relocated);
  const observed = lanes.diagnose("project1", x.repo);
  assert.equal(observed.status, "REVIEW_REQUIRED");
  assert.deepEqual(observed.lanes, [
    {
      laneId: "vanished",
      status: "REGISTERED_LANE_PATH_MISSING_REVIEW_REQUIRED",
    },
  ]);
  assert.equal(observed.cleanupPerformed, false);
  assert.equal(observed.mayPrepare, false);
  assert.equal(fs.existsSync(relocated), true);
  assert.equal(
    fs.readFileSync(path.join(relocated, "README.md"), "utf8"),
    "original\n",
  );
});

test("deep untracked owner work stays dirty without overflowing lane scans", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const lane = lanes.prepare("project1", x.repo, "ownerDirty", x.head);
  const dir = path.join(lane.path, "owner-untracked", "deep");
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 320; i += 1) {
    fs.writeFileSync(
      path.join(dir, `${String(i).padStart(4, "0")}.txt`),
      "PRESERVE OWNER WORK\n",
    );
  }

  // --all enumerates every deep file; --normal retains the dirty signal
  // with a single untracked directory entry. Neither command changes files.
  const detailed = git(
    lane.path,
    "status",
    "--porcelain",
    "--untracked-files=all",
  );
  const condensed = git(
    lane.path,
    "status",
    "--porcelain",
    "--untracked-files=normal",
  );
  assert.ok(detailed.length > 8192);
  assert.ok(condensed.length < 256);
  assert.equal(lanes.status("project1", x.repo).lanes[0].dirty, true);
  const diagnosed = lanes.diagnose("project1", x.repo);
  assert.equal(diagnosed.status, "READ_ONLY_INVENTORY");
  assert.equal(diagnosed.lanes[0].dirty, true);
  assert.equal(
    diagnosed.lanes[0].cleanupEligibility,
    "TRACKED_OR_UNTRACKED_WORK_PRESERVED",
  );
  assert.throws(
    () => lanes.cleanup("project1", x.repo, "ownerDirty", x.head),
    /WORKTREE_HAS_UNSAVED_WORK/,
  );
  assert.equal(
    fs.readFileSync(path.join(dir, "0000.txt"), "utf8"),
    "PRESERVE OWNER WORK\n",
  );
});

test("worktree doctor ignores registrations with an identical private directory suffix elsewhere", (t) => {
  const x = fixture(t);
  const lanes = new WorktreeLanes(x.state);
  const outside = path.join(
    path.dirname(x.state),
    "outside",
    "isolated-worktrees",
    "project1",
    "foreignLane",
  );
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  git(x.repo, "worktree", "add", "--detach", outside, x.head);
  fs.writeFileSync(path.join(outside, "owner.txt"), "preserve\n");

  const empty = lanes.diagnose("project1", x.repo);
  assert.equal(empty.status, "NO_PRIVATE_LANES");
  assert.deepEqual(empty.lanes, []);
  const local = lanes.prepare("project1", x.repo, "ownedLane", x.head);
  const report = lanes.diagnose("project1", x.repo);
  assert.equal(report.status, "READ_ONLY_INVENTORY");
  assert.deepEqual(report.lanes, [
    {
      laneId: "ownedLane",
      status: "INSPECTED",
      head: x.head,
      dirty: false,
      cleanupEligibility: "PRISTINE_SNAPSHOT",
    },
  ]);
  assert.equal(fs.existsSync(local.path), true);
  assert.equal(
    fs.readFileSync(path.join(outside, "owner.txt"), "utf8"),
    "preserve\n",
  );
  assert.equal(report.cleanupPerformed, false);
});

test("worktree doctor handles spaces in owner-configured registry paths", (t) => {
  const x = fixture(t);
  const base = path.join(path.dirname(x.state), "owner lane storage");
  fs.mkdirSync(base);
  const lanes = new WorktreeLanes(x.state, base);
  const lane = lanes.prepare("project1", x.repo, "lane1", x.head);
  const report = lanes.diagnose("project1", x.repo);
  assert.equal(report.status, "READ_ONLY_INVENTORY");
  assert.equal(report.lanes[0].laneId, "lane1");
  assert.equal(report.lanes[0].head, x.head);
  assert.equal(fs.existsSync(lane.path), true);
});

test("cleanup doctor reports ignored owner data without exposing or removing it", (t) => {
  const x = fixture(t);
  fs.writeFileSync(path.join(x.repo, ".gitignore"), "private-output/\n");
  git(x.repo, "add", ".gitignore");
  git(x.repo, "commit", "-qm", "ignored output fixture");
  const head = git(x.repo, "rev-parse", "HEAD");
  const lanes = new WorktreeLanes(x.state);
  const lane = lanes.prepare("project1", x.repo, "ownerOutput", head);
  const output = path.join(lane.path, "private-output");
  fs.mkdirSync(output);
  const file = path.join(output, "keep.txt");
  fs.writeFileSync(file, "preserve\n");
  const report = lanes.diagnose("project1", x.repo);
  assert.equal(report.lanes[0].dirty, false);
  assert.equal(
    report.lanes[0].cleanupEligibility,
    "IGNORED_OR_UNTRACKED_CONTENT_PRESERVED",
  );
  assert.equal(report.cleanupPerformed, false);
  assert.equal(report.mayPrepare, false);
  assert.equal(JSON.stringify(report).includes("private-output"), false);
  assert.throws(
    () => lanes.cleanup("project1", x.repo, "ownerOutput", head),
    /WORKTREE_HAS_UNSAVED_WORK/,
  );
  assert.equal(fs.readFileSync(file, "utf8"), "preserve\n");
});

function remoteMainFixture(t) {
  const x = fixture(t);
  git(x.repo, "branch", "-M", "main");
  const bare = path.join(path.dirname(x.repo), "origin.git");
  const builder = path.join(path.dirname(x.repo), "builder");
  git(x.repo, "clone", "--bare", x.repo, bare);
  git(x.repo, "remote", "add", "origin", bare);
  git(x.repo, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main");
  git(x.repo, "clone", bare, builder);
  git(builder, "config", "user.name", "KMJ CI Fixture");
  git(builder, "config", "user.email", "test@example.invalid");
  git(builder, "config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(builder, "README.md"), "new main revision\n");
  git(builder, "add", "README.md");
  git(builder, "commit", "-qm", "new main");
  git(builder, "push", "origin", "HEAD:main");
  const expected = git(builder, "rev-parse", "HEAD");
  // Both tracked and untracked owner work must survive a refresh unchanged.
  fs.writeFileSync(path.join(x.repo, "README.md"), "OWNER UNSAVED EDIT\n");
  fs.writeFileSync(
    path.join(x.repo, "OWNER-NOTES.txt"),
    "PRESERVE OWNER DATA\n",
  );
  const fetchLocalOnly = (root, remote, ref) =>
    git(
      root,
      "-c",
      "protocol.file.allow=always",
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      remote,
      "refs/heads/main:" + ref,
    );
  return { ...x, bare, builder, expected, fetchLocalOnly };
}

test("pinned ref refresh preserves every owner file and enables exact detached QA", (t) => {
  const x = remoteMainFixture(t);
  const lanes = new WorktreeLanes(x.state);
  const oldRef = git(x.repo, "rev-parse", "refs/remotes/origin/main");
  assert.equal(oldRef, x.head);
  const result = lanes.refreshPinnedRemoteMain(
    "project1",
    x.repo,
    x.expected,
    x.bare,
    x.fetchLocalOnly,
  );
  assert.equal(result.previousCachedHead, x.head);
  assert.equal(result.verifiedRemoteHead, x.expected);
  assert.equal(result.checkoutPreserved, true);
  assert.equal(git(x.repo, "rev-parse", "HEAD"), x.head);
  assert.equal(
    git(x.repo, "rev-parse", "refs/remotes/origin/main"),
    x.expected,
  );
  assert.equal(
    fs.readFileSync(path.join(x.repo, "README.md"), "utf8"),
    "OWNER UNSAVED EDIT\n",
  );
  assert.equal(
    fs.readFileSync(path.join(x.repo, "OWNER-NOTES.txt"), "utf8"),
    "PRESERVE OWNER DATA\n",
  );
  assert.equal(
    git(x.repo, "for-each-ref", "--format=%(refname)", "refs/kmj-codebridge/"),
    "",
  );
  const lane = lanes.prepareCachedRemoteMain(
    "project1",
    x.repo,
    "qaNew",
    x.expected,
  );
  assert.equal(lane.head, x.expected);
  assert.equal(
    fs.readFileSync(path.join(lane.path, "README.md"), "utf8"),
    "new main revision\n",
  );
});

test("wrong exact expected head refuses ref mutation and clears unique temporary ref", (t) => {
  const x = remoteMainFixture(t);
  const lanes = new WorktreeLanes(x.state);
  assert.throws(
    () =>
      lanes.refreshPinnedRemoteMain(
        "project1",
        x.repo,
        x.head,
        x.bare,
        x.fetchLocalOnly,
      ),
    /WORKTREE_FETCHED_HEAD_MISMATCH/,
  );
  assert.equal(git(x.repo, "rev-parse", "refs/remotes/origin/main"), x.head);
  assert.equal(
    git(x.repo, "for-each-ref", "--format=%(refname)", "refs/kmj-codebridge/"),
    "",
  );
  assert.equal(
    fs.readFileSync(path.join(x.repo, "README.md"), "utf8"),
    "OWNER UNSAVED EDIT\n",
  );
});

test("remote rebased to unrelated history cannot advance cached origin/main", (t) => {
  const x = remoteMainFixture(t);
  const lanes = new WorktreeLanes(x.state);
  git(x.builder, "checkout", "--orphan", "independent");
  git(x.builder, "rm", "-rf", ".");
  fs.writeFileSync(
    path.join(x.builder, "README.md"),
    "new unrelated history\n",
  );
  git(x.builder, "add", "README.md");
  git(x.builder, "commit", "-qm", "unrelated");
  git(x.builder, "push", "--force", "origin", "HEAD:main");
  const unrelated = git(x.builder, "rev-parse", "HEAD");
  assert.throws(
    () =>
      lanes.refreshPinnedRemoteMain(
        "project1",
        x.repo,
        unrelated,
        x.bare,
        x.fetchLocalOnly,
      ),
    /WORKTREE_REMOTE_NON_FAST_FORWARD/,
  );
  assert.equal(git(x.repo, "rev-parse", "refs/remotes/origin/main"), x.head);
  assert.equal(
    fs.readFileSync(path.join(x.repo, "OWNER-NOTES.txt"), "utf8"),
    "PRESERVE OWNER DATA\n",
  );
});

test("configured Git URL rewrite is denied before any external fetch", (t) => {
  const x = remoteMainFixture(t);
  git(
    x.repo,
    "config",
    "url.https://untrusted.example.invalid/.insteadOf",
    "https://github.com/",
  );
  const lanes = new WorktreeLanes(x.state);
  let fetchAttempted = false;
  assert.throws(
    () =>
      lanes.refreshPinnedRemoteMain(
        "project1",
        x.repo,
        x.expected,
        x.bare,
        () => {
          fetchAttempted = true;
        },
      ),
    /WORKTREE_REMOTE_REWRITE_UNSAFE/,
  );
  assert.equal(fetchAttempted, false);
  assert.equal(git(x.repo, "rev-parse", "refs/remotes/origin/main"), x.head);
  assert.equal(
    fs.readFileSync(path.join(x.repo, "OWNER-NOTES.txt"), "utf8"),
    "PRESERVE OWNER DATA\n",
  );
});

test("pinned HTTPS fetch accepts exact first-party SSH clone identity without changing owner files", (t) => {
  const x = remoteMainFixture(t);
  const lanes = new WorktreeLanes(x.state);
  const reviewed = "https://github.com/kmjtechno/kmj-main-platform.git";
  let fetches = 0;
  for (const remote of [
    "git@github.com:kmjtechno/kmj-main-platform.git",
    "ssh://git@github.com/kmjtechno/kmj-main-platform.git",
  ]) {
    git(x.repo, "remote", "set-url", "origin", remote);
    const result = lanes.refreshPinnedRemoteMain(
      "project1",
      x.repo,
      x.expected,
      reviewed,
      (root, url, temporary) => {
        fetches += 1;
        assert.equal(url, reviewed, "fetch URL must stay canonical HTTPS");
        x.fetchLocalOnly(root, x.bare, temporary);
      },
    );
    assert.equal(result.verifiedRemoteHead, x.expected);
    assert.equal(git(x.repo, "rev-parse", "HEAD"), x.head);
    assert.equal(
      fs.readFileSync(path.join(x.repo, "README.md"), "utf8"),
      "OWNER UNSAVED EDIT\n",
    );
    assert.equal(
      fs.readFileSync(path.join(x.repo, "OWNER-NOTES.txt"), "utf8"),
      "PRESERVE OWNER DATA\n",
    );
  }
  assert.equal(fetches, 2);
});

test("SSH origin alias rejects other repositories and hosts before any fetch", (t) => {
  const x = remoteMainFixture(t);
  const lanes = new WorktreeLanes(x.state);
  const reviewed = "https://github.com/kmjtechno/kmj-main-platform.git";
  let fetchAttempted = false;
  for (const remote of [
    "git@github.com:kmjtechno/kmj-codebridge.git",
    "ssh://git@github.com/other/kmj-main-platform.git",
    "ssh://git@github.com.evil.invalid/kmjtechno/kmj-main-platform.git",
    "https://github.com/kmjtechno/kmj-main-platform.git/",
    "https://github.com/other/kmj-main-platform.git",
    "https://credential@github.com/kmjtechno/kmj-main-platform.git",
  ]) {
    git(x.repo, "remote", "set-url", "origin", remote);
    assert.throws(
      () =>
        lanes.refreshPinnedRemoteMain(
          "project1",
          x.repo,
          x.expected,
          reviewed,
          () => {
            fetchAttempted = true;
          },
        ),
      /WORKTREE_REMOTE_IDENTITY_MISMATCH/,
    );
    assert.equal(fetchAttempted, false);
    assert.equal(git(x.repo, "rev-parse", "refs/remotes/origin/main"), x.head);
  }
  assert.equal(
    fs.readFileSync(path.join(x.repo, "OWNER-NOTES.txt"), "utf8"),
    "PRESERVE OWNER DATA\n",
  );
});

test("pinned main fetch is separately opted in and rejects untrusted configured origin", (t) => {
  const x = remoteMainFixture(t);
  const lanes = new WorktreeLanes(x.state);
  assert.throws(
    () =>
      lanes.refreshPinnedRemoteMain(
        "project1",
        x.repo,
        x.expected,
        x.bare + ".other",
        x.fetchLocalOnly,
      ),
    /WORKTREE_REMOTE_IDENTITY_MISMATCH/,
  );
  assert.equal(git(x.repo, "rev-parse", "refs/remotes/origin/main"), x.head);
  assert.equal(definitions.worktree_lane_refresh_pinned_main.access, "execute");
  assert.equal(
    definitions.worktree_lane_refresh_pinned_main.input.approveNetworkFetch.safeParse(
      undefined,
    ).success,
    false,
  );
});

test("pinned refresh grants only the fixed CodeBridge ELITE device and project", () => {
  assert.equal(
    reviewedPinnedMainUrl("kmj-codebridge-elite", "kmj-codebridge"),
    "https://github.com/kmjtechno/kmj-codebridge.git",
  );
  assert.equal(
    reviewedPinnedMainUrl("kmj-elite-main-platform", "kmj-main-platform"),
    "https://github.com/kmjtechno/kmj-main-platform.git",
  );
  for (const [device, project] of [
    ["another-device", "kmj-codebridge"],
    ["kmj-codebridge-elite", "kmj-mail-engine"],
    ["kmj-codebridge-elite", "https://github.com/example/repo"],
  ]) {
    assert.throws(
      () => reviewedPinnedMainUrl(device, project),
      /WORKTREE_FETCH_PROJECT_NOT_ALLOWLISTED/,
    );
  }
});
