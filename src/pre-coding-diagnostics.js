import path from "node:path";

const STRICT_MANIFESTS = new Set([
  "package.json",
  "package-lock.json",
  "composer.json",
  "composer.lock",
  "deno.json",
]);
const MAX_FILES = 8;
const MAX_ISSUES = 4;

// A bounded advisory over explicitly requested, policy-checked files.
// No shell, repository execution, inference, source excerpts or cache reuse.
export function preCodingDiagnostics(files, paths) {
  if (
    !Array.isArray(paths) ||
    paths.length < 1 ||
    paths.length > MAX_FILES ||
    paths.some((item) => typeof item !== "string" || !item || item.length > 240)
  )
    throw Error("INVALID_PRECODING_PATHS");
  const observations = [];
  let checked = 0;
  let issueCount = 0;
  let incomplete = false;
  for (const [index, relative] of paths.entries()) {
    let file;
    try {
      file = files.read(relative);
    } catch {
      // Do not echo denied paths, raw errors, or filesystem metadata.
      observations.push({ index, status: "NOT_INSPECTED" });
      incomplete = true;
      continue;
    }
    checked++;
    const issues = [];
    let omitted = 0;
    const record = (issue) => {
      issueCount++;
      if (issues.length < MAX_ISSUES) issues.push(issue);
      else omitted++;
    };
    const basename = path.posix.basename(relative.replaceAll("\\", "/"));
    if (STRICT_MANIFESTS.has(basename)) {
      try {
        const manifest = JSON.parse(file.content);
        if (
          !manifest ||
          typeof manifest !== "object" ||
          Array.isArray(manifest)
        )
          record({ code: "MANIFEST_OBJECT_REQUIRED" });
      } catch {
        record({ code: "STRICT_MANIFEST_JSON_INVALID" });
      }
    }
    let line = 0;
    for (const text of file.content.split("\n")) {
      line++;
      if (/^(?:<{7}|>{7})(?: |\r?$)/.test(text))
        record({ code: "POSSIBLE_MERGE_MARKER", line });
    }
    if (omitted) incomplete = true;
    observations.push({
      index,
      status: issues.length ? "REVIEW" : "NO_LISTED_ISSUE",
      sha256: file.sha256,
      issues,
      omitted,
    });
  }
  return {
    requested: paths.length,
    checked,
    issueCount,
    incomplete,
    observations,
    scope: "SELECTED_FILES_MANIFEST_AND_MARKER_CHECKS",
    syntaxVerified: false,
    testsExecuted: false,
    releaseAuthorized: false,
    nextAction:
      issueCount > 0 || incomplete
        ? "REVIEW_FINDINGS"
        : "RUN_APPROVED_LOCAL_GATES",
  };
}
