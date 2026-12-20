import { gitChildEnvironment } from "./git-child-env.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fail } from "./errors.js";

const LANE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,64}$/;
const SHA = /^[a-f0-9]{40}$/;
const DEFAULT_LANE_LIMIT = 4;
const ELITE_DEV_LANE_LIMIT = 8;

// Protected agent configuration only, not a tool argument or license grant.
export function configuredWorktreeLaneLimit(config) {
  if (config.eliteMainPlatformExtraWorktrees === true) {
    if (
      config.eliteDevExtraWorktrees === true ||
      config.id !== "kmj-elite-main-platform" ||
      config.projects?.length !== 1 ||
      config.projects[0].id !== "kmj-main-platform" ||
      config.projects[0].writable !== true
    )
      fail("ELITE_MAIN_PLATFORM_LANE_SCOPE_INVALID");
    return ELITE_DEV_LANE_LIMIT;
  }
  if (config.eliteDevExtraWorktrees !== true) return DEFAULT_LANE_LIMIT;
  if (
    config.id !== "kmj-codebridge-elite" ||
    config.projects?.length !== 1 ||
    config.projects[0].id !== "kmj-codebridge" ||
    config.projects[0].writable !== true
  )
    fail("ELITE_DEV_LANE_SCOPE_INVALID");
  return ELITE_DEV_LANE_LIMIT;
}
// Fixed, generated out-of-source build directory used by the cmake-standard
// command profile. It is output of an approved command, not unsaved work, so it
// must not make a lane look dirty (otherwise a lane could never run configure
// and then build). Any other untracked or modified path still counts.
const BUILD_DIR = ".kmj-codebridge-build";

function git(root, args, { raw = false } = {}) {
  try {
    const output = execFileSync(
      "git",
      ["--no-optional-locks", "-c", "core.hooksPath=/dev/null", ...args],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 20000,
        // Large untracked trees (build output) overflowed the old 64 KB cap
        // and made lane scans fail with WORKTREE_GIT_FAILED.
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: gitChildEnvironment(),
      },
    );
    return raw ? output : output.trim();
  } catch {
    fail("WORKTREE_GIT_FAILED");
  }
}
function exists(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    fail("WORKTREE_PATH_UNSAFE");
  }
}
function directory(target) {
  const stat = fs.lstatSync(target);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    fail("WORKTREE_PATH_UNSAFE");
  return fs.realpathSync(target);
}
function canonical(target) {
  const real = fs.realpathSync(target);
  return process.platform === "win32" ? real.toLowerCase() : real;
}
// Windows Git may use an 8.3 alias, while Node returns the long path.
// Resolve the nearest existing ancestor using the native filesystem API;
// append missing components without following a missing or unsafe leaf.
function registryParentIdentity(target) {
  if (process.platform !== "win32") return target;
  const missing = [];
  let current = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...missing);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}
// Remote *identity* may use the approved owner's canonical GitHub SSH
// spelling. Network fetch still uses only the separately pinned HTTPS URL;
// an origin never supplies fetch arguments, credentials or another host.
// This intentionally does not normalize or trust arbitrary Git URLs.
function samePinnedRepositoryOrigin(remote, reviewedUrl) {
  const withoutGitSuffix = reviewedUrl.endsWith(".git")
    ? reviewedUrl.slice(0, -4)
    : reviewedUrl;
  if (remote === reviewedUrl || remote === withoutGitSuffix) return true;
  const approvedName =
    reviewedUrl === "https://github.com/kmjtechno/kmj-codebridge.git"
      ? "kmj-codebridge"
      : reviewedUrl === "https://github.com/kmjtechno/kmj-main-platform.git"
        ? "kmj-main-platform"
        : null;
  if (approvedName === null) return false;
  return (
    remote === `git@github.com:kmjtechno/${approvedName}.git` ||
    remote === `ssh://git@github.com/kmjtechno/${approvedName}.git`
  );
}

function source(root) {
  const safe = directory(root);
  if (
    git(safe, ["rev-parse", "--is-bare-repository"]) !== "false" ||
    git(safe, ["rev-parse", "--show-prefix"]) !== ""
  )
    fail("WORKTREE_SOURCE_INVALID");
  return safe;
}
function common(root) {
  return canonical(
    git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  );
}
function verifyLane(root, candidate) {
  if (
    common(root) !== common(candidate) ||
    git(candidate, ["rev-parse", "--show-prefix"]) !== ""
  )
    fail("WORKTREE_SOURCE_MISMATCH");
}
// This observation is shared by diagnosis and the actual cleanup guard.
// No path names or contents are returned. A clean git status alone is
// insufficient because ordinary worktree removal also deletes ignored files.
// Generated untracked build outputs may be ignored, but tracked or staged
// changes beneath that path must still block exact-head execution.
function laneDirty(target) {
  return (
    git(target, [
      "status",
      "--porcelain",
      "--untracked-files=normal",
      "--",
      ".",
      `:(exclude)${BUILD_DIR}`,
    ]) !== "" ||
    git(target, [
      "status",
      "--porcelain",
      "--untracked-files=no",
      "--",
      BUILD_DIR,
    ]) !== ""
  );
}

function cleanupEligibility(target, dirty) {
  if (dirty) return "TRACKED_OR_UNTRACKED_WORK_PRESERVED";
  if (
    git(target, ["ls-tree", "HEAD", "--", BUILD_DIR]) !== "" ||
    git(target, ["ls-files", "--", BUILD_DIR]) !== ""
  )
    return "TRACKED_BUILD_CONTENT_PRESERVED";
  if (
    git(target, [
      "status",
      "--porcelain",
      "--untracked-files=normal",
      "--ignored=matching",
      "--",
      ".",
      `:(exclude)${BUILD_DIR}`,
    ]) !== ""
  )
    return "IGNORED_OR_UNTRACKED_CONTENT_PRESERVED";
  const build = path.join(target, BUILD_DIR);
  if (exists(build)) {
    const stat = fs.lstatSync(build);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      return "BUILD_PATH_UNSAFE";
  }
  return "PRISTINE_SNAPSHOT";
}

export class WorktreeLanes {
  // Optional owner-configured short base (agent.json laneBaseDir) keeps lane
  // paths under the Windows MAX_PATH limit for generators such as Visual
  // Studio. It is never taken from tool input, must already exist as a real
  // directory, and must be absolute and not nested in the project's own tree
  // (callers verify the latter against the project roots).
  constructor(stateDir, laneBaseDir, limit = DEFAULT_LANE_LIMIT) {
    if (![DEFAULT_LANE_LIMIT, ELITE_DEV_LANE_LIMIT].includes(limit))
      fail("WORKTREE_LIMIT_INVALID");
    this.limit = limit;
    this.stateDir = directory(stateDir);
    if (laneBaseDir === undefined || laneBaseDir === null) {
      this.base = path.join(this.stateDir, "isolated-worktrees");
    } else {
      if (
        typeof laneBaseDir !== "string" ||
        !path.isAbsolute(laneBaseDir) ||
        /[\u0000-\u001f]/.test(laneBaseDir) ||
        laneBaseDir.split(/[\\/]+/).includes("..")
      )
        fail("WORKTREE_LANE_BASE_INVALID");
      try {
        this.base = directory(laneBaseDir);
      } catch {
        fail("WORKTREE_LANE_BASE_INVALID");
      }
    }
  }
  folder(project) {
    if (!PROJECT.test(project)) fail("WORKTREE_PROJECT_INVALID");
    if (!exists(this.base)) fs.mkdirSync(this.base, { mode: 0o700 });
    directory(this.base);
    const home = path.join(this.base, project);
    if (!exists(home)) fs.mkdirSync(home, { mode: 0o700 });
    return directory(home);
  }
  entries(project, root) {
    const parent = this.folder(project);
    const names = fs.readdirSync(parent);
    if (names.length > this.limit) fail("WORKTREE_LIMIT_EXCEEDED");
    return names
      .map((name) => {
        if (!LANE.test(name)) fail("WORKTREE_PATH_UNSAFE");
        const target = directory(path.join(parent, name));
        try {
          verifyLane(root, target);
          const head = git(target, ["rev-parse", "--verify", "HEAD"]);
          // Keep untracked scans bounded to directory entries.
          const dirty = laneDirty(target);
          return { laneId: name, head, dirty, path: target };
        } catch (error) {
          // A previously registered, damaged sibling must count against the
          // lane quota but must not prevent a NEW independent pinned QA lane.
          // Do not repair, prune, reuse, execute, or clean the damaged path.
          // An unregistered or unsafe path is never eligible for quarantine.
          const report = this.diagnose(project, root);
          const observed = report.lanes.find((row) => row.laneId === name);
          // A missing registered sibling or an unregistered private folder
          // must never be hidden behind the one verified broken-link case.
          const unsafe = report.lanes.some(
            (row) =>
              row.status !== "INSPECTED" &&
              row.status !== "LANE_GIT_LINK_INVALID_REVIEW_REQUIRED",
          );
          if (
            observed?.status !== "LANE_GIT_LINK_INVALID_REVIEW_REQUIRED" ||
            unsafe
          )
            throw error;
          return {
            laneId: name,
            head: null,
            dirty: true,
            broken: true,
            path: target,
          };
        }
      })
      .sort((a, b) => a.laneId.localeCompare(b.laneId));
  }
  status(project, root) {
    const lanes = this.entries(project, source(root));
    // Public status remains blocked until every damaged link is reviewed.
    // Explicitly selecting a different pristine lane is a separate action.
    if (lanes.some((lane) => lane.broken)) fail("WORKTREE_GIT_FAILED");
    return {
      lanes,
      limit: this.limit,
      noAdditionalExecutionSlots: true,
    };
  }
  // Read-only recovery inventory for a broken individual lane. Unlike the
  // mutating prepare/cleanup admission path, this deliberately does NOT use
  // folder() (which creates directories) or entries() (which aborts on the
  // first broken worktree). Every error is categorical and path-free. A
  // diagnostic is NEVER authorization to force-prune or delete a lane.
  diagnose(project, root) {
    if (!PROJECT.test(project)) fail("WORKTREE_PROJECT_INVALID");
    const result = (status, lanes = []) => ({
      status,
      lanes,
      limit: this.limit,
      mayPrepare: false,
      cleanupPerformed: false,
      productionMutation: false,
    });
    let repo;
    try {
      repo = source(root);
    } catch {
      return result("SOURCE_UNAVAILABLE_REVIEW_REQUIRED");
    }
    let parent = path.join(this.base, project);
    let names = [];
    try {
      if (exists(this.base)) {
        parent = path.join(directory(this.base), project);
        if (exists(parent)) {
          parent = directory(parent);
          names = fs.readdirSync(parent);
        }
      }
    } catch {
      return result("PRIVATE_LANE_ROOT_UNSAFE_REVIEW_REQUIRED");
    }
    // Git's registry may retain a missing directory after an interrupted
    // removal. Read its NUL-delimited porcelain records without trimming:
    // newlines, spaces and other characters can be part of a pathname.
    // Match the full private parent, not a suffix that another checkout
    // could share. Resolve Windows aliases using existing ancestors,
    // never the lane leaf, so missing and broken lanes remain visible.
    const fold = (value) =>
      process.platform === "win32" ? value.toLowerCase() : value;
    const present = new Map(names.map((name) => [fold(name), name]));
    const registered = new Map();
    try {
      const inventory = git(repo, ["worktree", "list", "--porcelain", "-z"], {
        raw: true,
      });
      if (!inventory.endsWith("\0\0"))
        return result("WORKTREE_REGISTRY_UNAVAILABLE_REVIEW_REQUIRED");
      const privateParent = fold(registryParentIdentity(parent));
      for (const record of inventory.slice(0, -2).split("\0\0")) {
        const fields = record.split("\0");
        const first = fields[0];
        if (!first.startsWith("worktree "))
          return result("WORKTREE_REGISTRY_UNAVAILABLE_REVIEW_REQUIRED");
        const printed = first.slice("worktree ".length);
        if (!path.isAbsolute(printed))
          return result("WORKTREE_REGISTRY_UNAVAILABLE_REVIEW_REQUIRED");
        const name = path.basename(printed);
        const registeredParent = registryParentIdentity(path.dirname(printed));
        const relative = path.relative(
          privateParent,
          fold(path.join(registeredParent, name)),
        );
        if (
          relative === "" ||
          relative === ".." ||
          relative.startsWith(".." + path.sep) ||
          path.isAbsolute(relative)
        )
          continue;
        if (relative.includes(path.sep) || !LANE.test(name))
          return result("REGISTERED_LANE_NAME_UNSAFE_REVIEW_REQUIRED");
        const key = fold(name);
        if (registered.has(key))
          return result("WORKTREE_REGISTRY_UNAVAILABLE_REVIEW_REQUIRED");
        registered.set(key, name);
      }
    } catch {
      return result("WORKTREE_REGISTRY_UNAVAILABLE_REVIEW_REQUIRED");
    }
    const keys = [...new Set([...present.keys(), ...registered.keys()])].sort();
    if (keys.length > this.limit)
      return result("LANE_LIMIT_EXCEEDED_REVIEW_REQUIRED");
    if (keys.length === 0) return result("NO_PRIVATE_LANES");
    const lanes = keys.map((key) => {
      const name = present.get(key) ?? registered.get(key);
      if (!LANE.test(name))
        return { laneId: null, status: "INVALID_LANE_NAME_REVIEW_REQUIRED" };
      if (!present.has(key))
        return {
          laneId: name,
          status: "REGISTERED_LANE_PATH_MISSING_REVIEW_REQUIRED",
        };
      if (!registered.has(key))
        return { laneId: name, status: "LANE_NOT_REGISTERED_REVIEW_REQUIRED" };
      let target;
      try {
        target = directory(path.join(parent, name));
      } catch {
        return { laneId: name, status: "LANE_PATH_UNSAFE_REVIEW_REQUIRED" };
      }
      try {
        verifyLane(repo, target);
      } catch {
        return {
          laneId: name,
          status: "LANE_GIT_LINK_INVALID_REVIEW_REQUIRED",
        };
      }
      let head;
      try {
        head = git(target, ["rev-parse", "--verify", "HEAD"]);
      } catch {
        return {
          laneId: name,
          status: "LANE_HEAD_UNAVAILABLE_REVIEW_REQUIRED",
        };
      }
      if (!SHA.test(head))
        return { laneId: name, status: "LANE_HEAD_INVALID_REVIEW_REQUIRED" };
      let dirty;
      try {
        // Keep diagnosis read-only and truthful even with large untracked trees.
        dirty = laneDirty(target);
      } catch {
        return {
          laneId: name,
          status: "LANE_STATUS_UNAVAILABLE_REVIEW_REQUIRED",
          head,
        };
      }
      let cleanup;
      try {
        cleanup = cleanupEligibility(target, dirty);
      } catch {
        cleanup = "CLEANUP_ADMISSION_UNAVAILABLE";
      }
      return {
        laneId: name,
        status: "INSPECTED",
        head,
        dirty,
        cleanupEligibility: cleanup,
      };
    });
    return result(
      lanes.some((entry) => entry.status !== "INSPECTED")
        ? "REVIEW_REQUIRED"
        : "READ_ONLY_INVENTORY",
      lanes,
    );
  }
  // Single-call fixed CI commands may use the current checkout HEAD without
  // exposing a shell, a caller-controlled ref, or a path. The immutable SHA is
  // captured and rechecked by prepare(); the shared worktree is never checked out.
  prepareCurrentHead(project, root, laneId, expectedHead) {
    const repo = source(root);
    const head = git(repo, ["rev-parse", "--verify", "HEAD"]);
    if (!SHA.test(head)) fail("WORKTREE_HEAD_INVALID");
    // Optional SHA is only a matching assertion; it never selects a ref.
    if (expectedHead !== undefined && expectedHead !== head)
      fail("WORKTREE_HEAD_MISMATCH");
    // A reused fixed lane name would point at the previous checkout HEAD
    // after a new commit and fail every later CI command. Namespace only
    // these auto-created lanes by the immutable SHA; retain existing
    // fail-closed quota and dirty-worktree protections.
    const versionedLaneId = `${laneId}_${head.slice(0, 12)}`;
    if (!LANE.test(versionedLaneId)) fail("WORKTREE_INPUT_INVALID");
    // A previously registered QA lane may have a damaged Git link. Keep it
    // untouched and counted; auto-QA may choose ONE deterministic alternative
    // with the same exact HEAD. No force-prune, fallback loops or changed ref.
    const preferred = this.entries(project, repo).find(
      (row) => row.laneId === versionedLaneId,
    );
    if (preferred?.broken) {
      const alternative = `${laneId}_alt_${head.slice(0, 12)}`;
      if (!LANE.test(alternative)) fail("WORKTREE_INPUT_INVALID");
      return this.prepare(project, repo, alternative, head);
    }
    return this.prepare(project, repo, versionedLaneId, head);
  }
  prepare(project, root, laneId, expectedHead) {
    if (!LANE.test(laneId) || !SHA.test(expectedHead))
      fail("WORKTREE_INPUT_INVALID");
    const repo = source(root);
    if (git(repo, ["rev-parse", "HEAD"]) !== expectedHead)
      fail("WORKTREE_HEAD_MISMATCH");
    const rows = this.entries(project, repo);
    const target = path.join(this.folder(project), laneId);
    const reused = rows.find((row) => row.laneId === laneId);
    if (reused) {
      if (reused.head !== expectedHead) fail("WORKTREE_HEAD_MISMATCH");
      return { ...reused, path: target, reused: true };
    }
    if (rows.length >= this.limit || exists(target))
      fail("WORKTREE_LIMIT_EXCEEDED");
    // Fixed argv, no shell, no force and never touches source working files.
    git(repo, ["worktree", "add", "--detach", target, expectedHead]);
    const verified = this.entries(project, repo).find(
      (row) => row.laneId === laneId,
    );
    if (!verified || verified.head !== expectedHead)
      fail("WORKTREE_CREATE_UNVERIFIED");
    return { ...verified, path: target, reused: false };
  }
  // Prepare from a previously fetched, immutable origin/main commit without
  // resetting, cleaning, fetching or even reading the shared checkout's
  // uncommitted bytes. The caller MUST independently verify the remote SHA.
  // A stale or absent local remote-tracking ref fails closed.
  prepareCachedRemoteMain(project, root, laneId, expectedRemoteHead) {
    if (!LANE.test(laneId) || !SHA.test(expectedRemoteHead))
      fail("WORKTREE_INPUT_INVALID");
    const repo = source(root);
    const cached = git(repo, [
      "rev-parse",
      "--verify",
      "refs/remotes/origin/main^{commit}",
    ]);
    if (cached !== expectedRemoteHead) fail("WORKTREE_REMOTE_HEAD_MISMATCH");
    const rows = this.entries(project, repo);
    const target = path.join(this.folder(project), laneId);
    const reused = rows.find((row) => row.laneId === laneId);
    if (reused) {
      if (reused.head !== expectedRemoteHead) fail("WORKTREE_HEAD_MISMATCH");
      return { ...reused, path: target, reused: true };
    }
    if (rows.length >= this.limit || exists(target))
      fail("WORKTREE_LIMIT_EXCEEDED");
    git(repo, ["worktree", "add", "--detach", target, expectedRemoteHead]);
    const verified = this.entries(project, repo).find(
      (row) => row.laneId === laneId,
    );
    if (!verified || verified.head !== expectedRemoteHead)
      fail("WORKTREE_CREATE_UNVERIFIED");
    return { ...verified, reused: false };
  }
  // Explicit opt-in *Git metadata only* sync for a separately verified
  // public main HEAD. This does not touch the shared checkout's index or
  // working files and cannot run hooks or arbitrary caller-selected commands.
  // The dispatcher supplies a fixed reviewed HTTPS URL, never tool input.
  // A private unique ref is the fetch destination; only if its exact SHA
  // matches the independent witness and is a fast-forward may origin/main
  // advance by compare-and-swap. prepareCachedRemoteMain remains no-fetch.
  refreshPinnedRemoteMain(
    project,
    root,
    expectedRemoteHead,
    reviewedUrl,
    fetchForTest = null,
  ) {
    if (
      !PROJECT.test(project) ||
      !SHA.test(expectedRemoteHead) ||
      typeof reviewedUrl !== "string" ||
      reviewedUrl.length > 256
    )
      fail("WORKTREE_INPUT_INVALID");
    const repo = source(root);
    // Fail closed if this checkout is tracking a different repository.
    const remote = git(repo, ["config", "--get", "remote.origin.url"]);
    if (!samePinnedRepositoryOrigin(remote, reviewedUrl))
      fail("WORKTREE_REMOTE_IDENTITY_MISMATCH");
    // Git URL rewrites are applied AFTER an origin's configured URL is read.
    // An owner checkout with url.<other-host>.insteadOf=https://github.com/
    // must never silently reroute our reviewed fixed public fetch. Detect all
    // effective local/global/system rewrite rules and reject before network.
    let urlRewrites = "";
    try {
      urlRewrites = execFileSync(
        "git",
        [
          "--no-optional-locks",
          "-c",
          "core.hooksPath=/dev/null",
          "config",
          "--get-regexp",
          "^url\\..*\\.insteadof$",
        ],
        {
          cwd: repo,
          encoding: "utf8",
          timeout: 20000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: gitChildEnvironment(),
        },
      );
    } catch (error) {
      if (error?.status !== 1) fail("WORKTREE_REMOTE_CONFIG_UNAVAILABLE");
    }
    if (urlRewrites.trim()) fail("WORKTREE_REMOTE_REWRITE_UNSAFE");
    const checkoutHead = git(repo, ["rev-parse", "--verify", "HEAD"]);
    const old = git(repo, [
      "rev-parse",
      "--verify",
      "refs/remotes/origin/main^{commit}",
    ]);
    const temporary =
      "refs/kmj-codebridge/fetch-main-" + randomUUID().replace(/-/g, "");
    let fetched = "";
    try {
      try {
        if (fetchForTest) {
          // Dependency-injected only by synthetic fixture tests. The MCP
          // dispatcher never accepts or supplies arbitrary fetch functions.
          fetchForTest(repo, reviewedUrl, temporary);
        } else {
          execFileSync(
            "git",
            [
              "--no-optional-locks",
              "-c",
              "core.hooksPath=/dev/null",
              "-c",
              "protocol.ext.allow=never",
              "-c",
              "protocol.file.allow=never",
              "-c",
              "credential.helper=",
              "-c",
              "http.extraHeader=",
              "fetch",
              "--no-tags",
              "--no-recurse-submodules",
              "--no-auto-gc",
              "--no-write-fetch-head",
              reviewedUrl,
              "refs/heads/main:" + temporary,
            ],
            {
              cwd: repo,
              encoding: "utf8",
              timeout: 120000,
              maxBuffer: 1024 * 1024,
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
              env: gitChildEnvironment(),
            },
          );
        }
      } catch {
        fail("WORKTREE_PINNED_FETCH_FAILED");
      }
      fetched = git(repo, ["rev-parse", "--verify", temporary + "^{commit}"]);
      if (fetched !== expectedRemoteHead)
        fail("WORKTREE_FETCHED_HEAD_MISMATCH");
      // Reject force-pushes/rebases; no new main candidate can replace a
      // cached main with unrelated history, even if independently expected.
      try {
        execFileSync(
          "git",
          [
            "--no-optional-locks",
            "-c",
            "core.hooksPath=/dev/null",
            "merge-base",
            "--is-ancestor",
            old,
            fetched,
          ],
          {
            cwd: repo,
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 20000,
            env: gitChildEnvironment(),
          },
        );
      } catch {
        fail("WORKTREE_REMOTE_NON_FAST_FORWARD");
      }
      // Recheck that no other client moved the checkout HEAD while fetching.
      if (git(repo, ["rev-parse", "--verify", "HEAD"]) !== checkoutHead)
        fail("WORKTREE_CHECKOUT_HEAD_CHANGED");
      if (old !== fetched)
        // Atomic old-SHA compare-and-swap protects concurrent agent fetches.
        git(repo, ["update-ref", "refs/remotes/origin/main", fetched, old]);
      return {
        previousCachedHead: old,
        verifiedRemoteHead: fetched,
        checkoutPreserved: true,
        fetchedVerified: true,
      };
    } finally {
      // A failed/partial fetch may still have written its unique temporary
      // ref. Reinspect it, delete only that exact object by CAS, never other
      // refs or a caller-named path. No git prune, reset, clean or checkout.
      const temporarySha = git(repo, [
        "for-each-ref",
        "--format=%(objectname)",
        temporary,
      ]);
      if (temporarySha)
        git(repo, ["update-ref", "-d", temporary, temporarySha]);
    }
  }
  cleanup(project, root, laneId, expectedHead) {
    if (!LANE.test(laneId) || !SHA.test(expectedHead))
      fail("WORKTREE_INPUT_INVALID");
    const repo = source(root);
    const current = this.entries(project, repo).find(
      (row) => row.laneId === laneId,
    );
    if (!current) fail("WORKTREE_NOT_FOUND");
    if (current.head !== expectedHead || current.dirty)
      fail("WORKTREE_HAS_UNSAVED_WORK");
    const target = path.join(this.folder(project), laneId);
    // Git's ordinary worktree removal silently deletes ignored files.
    // They may contain owner work, so verify them before removing anything.
    // The dedicated build directory is the only existing exception, and
    // it must not contain tracked paths in either HEAD or the index.
    const eligibility = cleanupEligibility(target, current.dirty);
    if (eligibility === "BUILD_PATH_UNSAFE") fail("WORKTREE_PATH_UNSAFE");
    if (eligibility !== "PRISTINE_SNAPSHOT") fail("WORKTREE_HAS_UNSAVED_WORK");
    // Only the generated build directory may remain; remove it as a real
    // directory (never through a link) so plain `worktree remove` can succeed.
    const build = path.join(target, BUILD_DIR);
    if (exists(build)) {
      const stat = fs.lstatSync(build);
      if (!stat.isDirectory() || stat.isSymbolicLink())
        fail("WORKTREE_PATH_UNSAFE");
      fs.rmSync(build, { recursive: true, force: true, maxRetries: 5 });
    }
    git(repo, ["worktree", "remove", target]);
    if (exists(target)) fail("WORKTREE_REMOVE_UNVERIFIED");
    return { released: true, laneId, originalCheckoutPreserved: true };
  }
}
