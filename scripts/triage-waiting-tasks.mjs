// Offline waiting-task triage classifier for Mission Control exports (P1-05).
// Separates waiting/queued tasks into Audit Roadmap buckets: dependency, owner,
// duplicate, stale-base, missing-grant, free-quota, or other. Zero network.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const BUCKETS = [
  "dependency",
  "owner",
  "duplicate",
  "stale-base",
  "missing-grant",
  "free-quota",
  "other",
];

const RULES = [
  {
    bucket: "duplicate",
    re: /\b(?:duplicate|already merged|already covered|superseded)\b/i,
  },
  {
    bucket: "stale-base",
    re: /\b(?:stale[- ]base|behind main|out of date|rebase required|head moved)\b/i,
  },
  {
    bucket: "missing-grant",
    re: /\b(?:missing[- ]grant|not granted|unauthorized|permission denied|grant required)\b/i,
  },
  {
    bucket: "free-quota",
    re: /\b(?:free[- ]quota|quota|owner_registry|configured=0|no free model|rate limit)\b/i,
  },
  {
    bucket: "owner",
    re: /\b(?:owner|offline key|signing key|approval|disposable test pc|physical device|manual)\b/i,
  },
];

function classifyTask(task) {
  if (
    Array.isArray(task.blockingDependencies) &&
    task.blockingDependencies.length > 0
  ) {
    return {
      bucket: "dependency",
      reason: `blocked by ${task.blockingDependencies.join(", ")}`,
    };
  }
  const haystack = [
    task.key,
    task.objective,
    task.reason,
    task.blockerCode,
    task.checkpoint?.summary,
  ]
    .filter((v) => typeof v === "string" && v.trim())
    .join(" ");
  for (const rule of RULES) {
    if (rule.re.test(haystack)) {
      return { bucket: rule.bucket, reason: `matched ${rule.bucket} rule` };
    }
  }
  return { bucket: "other", reason: "no matching blocker rule" };
}

function readInput(inputPath) {
  if (inputPath) {
    return readFileSync(resolve(process.cwd(), inputPath), "utf8");
  }
  return readFileSync(0, "utf8");
}

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const inputArg = args.find((arg) => arg.startsWith("--input="));
const inputPath = inputArg ? inputArg.slice("--input=".length) : null;

const raw = readInput(inputPath);
const payload = JSON.parse(raw);
const tasks = Array.isArray(payload)
  ? payload
  : Array.isArray(payload.tasks)
    ? payload.tasks
    : [];

const grouped = Object.fromEntries(BUCKETS.map((bucket) => [bucket, []]));
let activeCount = 0;

for (const task of tasks) {
  if (task.state !== "waiting" && task.state !== "queued") continue;
  activeCount += 1;
  const { bucket, reason } = classifyTask(task);
  grouped[bucket].push({
    key: task.key ?? task.taskId ?? "unknown",
    state: task.state,
    reason,
  });
}

const counts = Object.fromEntries(
  BUCKETS.map((bucket) => [bucket, grouped[bucket].length]),
);
const result = {
  mission: payload.key ?? null,
  totalTasks: tasks.length,
  waitingOrQueued: activeCount,
  counts,
  grouped,
};

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const label = result.mission ? ` (${result.mission})` : "";
  console.log(
    `P1-05 waiting-task triage${label}: ${activeCount}/${tasks.length} waiting or queued`,
  );
  for (const bucket of BUCKETS) {
    const items = grouped[bucket];
    if (items.length === 0) continue;
    console.log(`  ${bucket} (${items.length}):`);
    for (const item of items) {
      console.log(`    - ${item.key} [${item.state}]: ${item.reason}`);
    }
  }
}
