// Read-only planning, never a CI receipt, workflow dispatcher or release grant.
import { UNIVERSAL_RELEASE_PROJECTS } from "./universal-release-plan.js";

const SHA = /^[a-f0-9]{40}$/;
const PYTHON = /^kmj\/[A-Za-z0-9_-]+\.py$/;
const MAX_FILES = 500;
const inventory = new Map(UNIVERSAL_RELEASE_PROJECTS.map((p) => [p.id, p]));

function exact(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function sha(value) {
  return typeof value === "string" && SHA.test(value);
}

// A caller-reported comparison is not trusted evidence. Owning workflow
// independently computes its own exact Git diff before choosing any profile.
export function planUniversalCi(request) {
  if (
    !exact(request, [
      "projectId",
      "repository",
      "branch",
      "event",
      "base",
      "head",
      "complete",
      "files",
    ])
  )
    throw Error("RELEASE_CI_REPORT_INVALID");
  const spec = inventory.get(request.projectId);
  if (
    !spec ||
    request.repository !== spec.repository ||
    request.branch !== spec.branch ||
    !sha(request.head) ||
    (request.base !== null && !sha(request.base)) ||
    typeof request.complete !== "boolean" ||
    !Array.isArray(request.files) ||
    request.files.length > MAX_FILES ||
    !["pull_request", "push", "workflow_dispatch", "merge_group"].includes(
      request.event,
    )
  )
    throw Error("RELEASE_CI_REPORT_INVALID");
  const paths = new Set();
  for (const file of request.files) {
    if (
      !exact(file, ["path", "status", "oldMode", "newMode"]) ||
      typeof file.path !== "string" ||
      !file.path ||
      file.path.length > 1024 ||
      /[\x00-\x1f\x7f\\]/.test(file.path) ||
      file.path
        .split("/")
        .some((part) => !part || part === "." || part === "..") ||
      paths.has(file.path) ||
      !["M", "A", "D", "R", "C", "T", "U"].includes(file.status) ||
      !/^[0-7]{6}$/.test(file.oldMode) ||
      !/^[0-7]{6}$/.test(file.newMode)
    )
      throw Error("RELEASE_CI_FILE_INVALID");
    paths.add(file.path);
  }

  const fast =
    spec.id === "mail-engine" &&
    request.event === "pull_request" &&
    request.complete &&
    request.base !== null &&
    request.base !== request.head &&
    request.files.length > 0 &&
    request.files.every(
      (file) =>
        file.status === "M" &&
        file.oldMode === "100644" &&
        file.newMode === "100644" &&
        PYTHON.test(file.path),
    );
  return {
    schemaVersion: 1,
    projectId: spec.id,
    repository: spec.repository,
    branch: spec.branch,
    base: request.base,
    head: request.head,
    profile: fast ? "fast-pr" : "full",
    state: "ADVISORY_ONLY",
    requiredChecks: "UNCHANGED",
    securityChecks: "UNCHANGED",
    releaseBuild: "FULL_REQUIRED",
    authorization: "NONE",
    execution: "NOT_PERFORMED",
  };
}
