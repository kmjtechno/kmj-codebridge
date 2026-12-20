// Native project-scoped progress snapshot. Never claim commercial release
// or whole-repository completion from a subset of CodeBridge job/task journals.
const TASK_STATES = [
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
];
const JOB_STATES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
];
function count(source, allowed, requireAll = false) {
  if (!source || typeof source !== "object" || Array.isArray(source))
    return null;
  const counts = {};
  let total = 0;
  let present = false;
  for (const name of allowed) {
    if (!Object.hasOwn(source, name)) {
      if (requireAll) return null;
      counts[name] = 0;
      continue;
    }
    present = true;
    const value = source[name];
    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      !Number.isSafeInteger(total + value)
    )
      return null;
    counts[name] = value;
    total += value;
  }
  return present ? { counts, total } : null;
}

function recentJobs(rows) {
  const recent = [];
  const seen = new Set();
  let incomplete = !Array.isArray(rows);
  for (const job of Array.isArray(rows) ? rows.slice(0, 20) : []) {
    if (
      !job ||
      typeof job.id !== "string" ||
      !job.id ||
      typeof job.gate !== "string" ||
      !JOB_STATES.includes(job.state) ||
      seen.has(job.id) ||
      (job.state === "succeeded" && job.exitCode !== 0) ||
      (job.exitCode != null && !Number.isSafeInteger(job.exitCode)) ||
      (job.endedAt != null && typeof job.endedAt !== "string")
    ) {
      incomplete = true;
      continue;
    }
    seen.add(job.id);
    recent.push({
      id: job.id,
      gate: job.gate,
      state: job.state,
      exitCode: job.exitCode ?? null,
      endedAt: job.endedAt ?? null,
    });
  }
  return { recent, incomplete };
}

export function buildProjectProgress({ sessions, autopilotState } = {}) {
  const jobSummary = count(sessions?.summary, JOB_STATES);
  const taskSummary = count(autopilotState?.counts, TASK_STATES, true);
  const taskTrackingAvailable = taskSummary !== null;
  const tasks = taskSummary?.counts ?? null;
  const total = taskSummary?.total ?? 0;
  const terminal = tasks ? tasks.succeeded + tasks.failed + tasks.cancelled : 0;
  const jobs = jobSummary?.counts ?? null;
  const jobFailures = jobs
    ? jobs.failed + jobs.timed_out + jobs.interrupted
    : 0;
  const receipts = recentJobs(sessions?.jobs);
  const archived = sessions?.archivedJobs ?? 0;
  const archivedCount =
    Number.isSafeInteger(archived) && archived >= 0 ? archived : null;
  const attention = [];
  if (!taskTrackingAvailable) attention.push("AUTOPILOT_JOURNAL_UNAVAILABLE");
  if (!taskTrackingAvailable && autopilotState != null)
    attention.push("AUTOPILOT_JOURNAL_INVALID");
  if (taskTrackingAvailable && total === 0) attention.push("NO_TRACKED_TASKS");
  if (tasks?.waiting) attention.push("TASKS_WAITING");
  if (tasks?.failed) attention.push("FAILED_TASKS");
  if (!jobSummary) attention.push("JOB_JOURNAL_UNAVAILABLE");
  if (receipts.incomplete) attention.push("JOB_RECEIPTS_INCOMPLETE");
  if (jobFailures) attention.push("RECENT_OR_HISTORIC_JOB_FAILURES");
  if (archivedCount === null) attention.push("ARCHIVED_JOB_COUNT_INVALID");
  if (archivedCount)
    attention.push("ARCHIVED_JOBS_NOT_INCLUDED_IN_LIVE_SUMMARY");
  return {
    measurement: "CODEBRIDGE_PROJECT_SCOPED_JOURNALS_ONLY",
    taskTrackingAvailable,
    tasks,
    trackedTasksTotal: taskTrackingAvailable ? total : null,
    trackedTasksTerminalPercent: total
      ? Math.round((terminal / total) * 10000) / 100
      : null,
    trackedTasksSucceededPercent: total
      ? Math.round((tasks.succeeded / total) * 10000) / 100
      : null,
    nextReadyTaskId:
      tasks?.queued > 0 && typeof autopilotState?.next?.id === "string"
        ? autopilotState.next.id
        : null,
    jobs: {
      evidenceAvailable: jobSummary !== null && !receipts.incomplete,
      counts: jobs,
      totalVisible: jobSummary?.total ?? null,
      archivedCount,
      recent: receipts.recent,
    },
    attention,
    wholeProjectCompletionPercent: null,
    commercialReleaseReadiness: "NOT_EVALUATED",
    evidenceNote:
      "Task percentages represent only persisted scoped journal tasks, not code coverage, release gates, delivery deadlines, or real project completion.",
  };
}
