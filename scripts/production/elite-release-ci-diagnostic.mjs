// Read-only diagnostic companion to the existing strict V3 CI gate.
// Consumes the same exact-SHA GitHub check-run response; never signs or deploys.
import { pathToFileURL } from "node:url";
import {
  assessReleaseChecks,
  REQUIRED_RELEASE_CHECKS,
} from "../release-ci-gate.mjs";

const MAX_BYTES = 1024 * 1024;
const VALID_STATUS = new Set([
  "queued",
  "in_progress",
  "completed",
  "waiting",
  "requested",
  "pending",
]);
const VALID_CONCLUSION = new Set([
  "success",
  "failure",
  "neutral",
  "cancelled",
  "skipped",
  "timed_out",
  "action_required",
  "stale",
  "startup_failure",
]);

export function diagnoseReleaseChecks(response, revision) {
  const verdict = assessReleaseChecks(response, revision);
  const result = { ...verdict, blockers: [], missing: [] };
  if (
    !response ||
    !Array.isArray(response.check_runs) ||
    response.check_runs.length > 100 ||
    response.total_count !== response.check_runs.length ||
    !/^[a-f0-9]{40}$/.test(revision ?? "")
  )
    return result;
  const runs = response.check_runs.filter(
    (run) => run?.name !== "signed_release",
  );
  result.missing = REQUIRED_RELEASE_CHECKS.filter(
    (name) => !runs.some((run) => run?.name === name),
  );
  for (const run of runs) {
    const trusted =
      run?.head_sha === revision && run?.app?.slug === "github-actions";
    if (trusted && run.status === "completed" && run.conclusion === "success")
      continue;
    result.blockers.push({
      id: Number.isSafeInteger(run?.id) && run.id > 0 ? run.id : null,
      name: REQUIRED_RELEASE_CHECKS.includes(run?.name) ? run.name : "other",
      trusted,
      status: VALID_STATUS.has(run?.status) ? run.status : "unknown",
      conclusion: VALID_CONCLUSION.has(run?.conclusion) ? run.conclusion : null,
    });
  }
  return result;
}

async function main() {
  const revision = process.argv[2];
  if (process.argv.length !== 3 || !/^[a-f0-9]{40}$/.test(revision ?? ""))
    throw Error("SOURCE_SHA_INVALID");
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Error("CI_RESULT_OVERSIZED");
    chunks.push(chunk);
  }
  const result = diagnoseReleaseChecks(
    JSON.parse(Buffer.concat(chunks, size).toString("utf8")),
    revision,
  );
  console.log(JSON.stringify(result));
  if (!result.ready) process.exitCode = 2;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main();
  } catch {
    console.log(
      JSON.stringify({ ready: false, reason: "CI_DIAGNOSTIC_INPUT_INVALID" }),
    );
    process.exitCode = 2;
  }
}
