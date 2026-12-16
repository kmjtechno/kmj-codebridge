import { createHash } from "node:crypto";

const SHA = /^[a-f0-9]{40}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PATH = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
const MODES = new Set(["100644", "100755"]);
// Windows normalizes trailing dots and reserves DOS device names even with
// extensions. Reject these before building a cross-platform candidate tree.
const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const validPath = (value) =>
  typeof value === "string" &&
  value.length <= 240 &&
  PATH.test(value) &&
  value
    .split("/")
    .every(
      (part) =>
        !part.endsWith(".") &&
        part.toLowerCase() !== ".git" &&
        !RESERVED_WINDOWS_NAME.test(part),
    );

function need(condition, reason) {
  if (!condition) throw new Error(reason);
}

function identity(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Pure planning contract: caller must independently read Git blobs, policy,
// and mission scope. This never grants write, merge, signing or deploy rights.
export function planMissionIntegration({
  mission,
  repository,
  base,
  policyDigest,
  allowedPaths,
  patches,
}) {
  need(
    ID.test(mission ?? "") &&
      repository === "kmjtechno/kmj-codebridge" &&
      SHA.test(base ?? "") &&
      /^[a-f0-9]{64}$/.test(policyDigest ?? ""),
    "MISSION_INTEGRATION_SCOPE_INVALID",
  );
  need(
    Array.isArray(allowedPaths) &&
      allowedPaths.length > 0 &&
      allowedPaths.length <= 100 &&
      allowedPaths.every(validPath) &&
      new Set(allowedPaths).size === allowedPaths.length &&
      Array.isArray(patches) &&
      patches.length > 0 &&
      patches.length <= 100,
    "MISSION_INTEGRATION_INPUT_INVALID",
  );
  const scope = new Set(allowedPaths);
  const seen = new Set();
  const portablePaths = new Map();
  const files = [];
  for (const patch of patches) {
    need(
      patch &&
        ID.test(patch.task ?? "") &&
        SHA.test(patch.head ?? "") &&
        validPath(patch.path) &&
        scope.has(patch.path) &&
        MODES.has(patch.mode) &&
        SHA.test(patch.after ?? "") &&
        (patch.before === null || SHA.test(patch.before ?? "")) &&
        patch.before === patch.current &&
        patch.before !== patch.after &&
        (patch.before === null
          ? patch.currentMode === null
          : patch.currentMode === patch.mode),
      "MISSION_INTEGRATION_PATCH_UNVERIFIED",
    );
    // No last-writer-wins, even when duplicate changes look identical.
    need(!seen.has(patch.path), "MISSION_INTEGRATION_CONFLICT");
    seen.add(patch.path);
    // A candidate must form one portable tree. Distinct tasks may each be
    // valid against the base yet collide as a file/directory pair or through
    // a case-insensitive Windows directory alias.
    const segments = patch.path.split("/");
    for (let index = 0; index < segments.length; index++) {
      const prefix = segments.slice(0, index + 1).join("/");
      const folded = prefix.toLowerCase();
      const kind = index === segments.length - 1 ? "file" : "directory";
      const previous = portablePaths.get(folded);
      need(
        !previous || (previous.prefix === prefix && previous.kind === kind),
        "MISSION_INTEGRATION_PATH_COLLISION",
      );
      portablePaths.set(folded, { prefix, kind });
    }
    files.push({
      path: patch.path,
      mode: patch.mode,
      before: patch.before,
      after: patch.after,
      task: patch.task,
      head: patch.head,
    });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const binding = { mission, repository, base, policyDigest, files };
  return {
    ...binding,
    branch:
      "integration/mission-" + identity([repository, mission]).slice(0, 24),
    candidateDigest: identity(binding),
    requiredFullCi: true,
    writeAuthorized: false,
    mergeAuthorized: false,
  };
}

// An observation is not an authorization. No external side effect is
// performed here; durable owner-scoped adapters must verify every input.
export function missionCandidateNext({
  candidate,
  observed,
  now = Date.now(),
}) {
  const result = (state, independentWorkAllowed = true) => ({
    state,
    independentWorkAllowed,
    writeAuthorized: false,
    mergeAuthorized: false,
    deploymentAuthorized: false,
  });
  if (
    !candidate ||
    !observed ||
    !SHA.test(candidate.head ?? "") ||
    !SHA.test(candidate.base ?? "") ||
    !Number.isSafeInteger(candidate.number) ||
    candidate.number < 1 ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(observed.at) ||
    observed.at > now ||
    now - observed.at > 120000 ||
    observed.repository !== candidate.repository ||
    observed.number !== candidate.number ||
    observed.head !== candidate.head ||
    observed.base !== candidate.base ||
    observed.policyDigest !== candidate.policyDigest ||
    observed.complete !== true
  )
    return result("REFRESH_EXACT_EVIDENCE");
  if (observed.closed === true) return result("RECONCILE_CLOSED_PR");
  if (observed.ci === "failed") return result("REPAIR_SAME_BRANCH");
  if (observed.ci !== "green" || observed.requiredChecksVerified !== true)
    return result("WAIT_CI_CONTINUE_INDEPENDENT_WORK");
  if (observed.exactIndependentReview !== true)
    return result("WAIT_REVIEW_CONTINUE_INDEPENDENT_WORK");
  if (observed.mergeable !== "clean" || observed.currentMain !== candidate.base)
    return result("REFRESH_BASE_AND_REVERIFY");
  return result("READY_FOR_PROTECTED_MERGE_RECHECK");
}

// A changed test can be checked immediately before full QA. Without a
// verified dependency graph, source/config/dependency changes require the
// full suite; no guessed import closure or cached PASS is accepted.
export function missionLocalPreflight(files) {
  need(
    Array.isArray(files) &&
      files.length > 0 &&
      files.length <= 100 &&
      files.every(validPath) &&
      new Set(files).size === files.length,
    "MISSION_PREFLIGHT_PATHS_INVALID",
  );
  const tests = [...files].sort();
  const testOnly = tests.every((file) =>
    /^tests\/[A-Za-z0-9_-]+\.test\.js$/.test(file),
  );
  return {
    mode: testOnly ? "TARGETED_ADVISORY" : "FULL_LOCAL_REQUIRED",
    args: ["--test", ...(testOnly ? tests : ["tests/*.test.js"])],
    requiredFullCi: true,
    reusablePassReceipt: false,
  };
}
