import process from "node:process";

// On-demand counters for the current Node agent only. Never inspect another
// process, start a sampling loop, attach a profiler, or return PID, argv,
// environment or filesystem data. Shared-project agents are not eligible.
const SCOPE = "DEDICATED_AGENT_PROCESS";
const FIELDS = [
  "uptimeSeconds",
  "cpuUserMs",
  "cpuSystemMs",
  "rssBytes",
  "heapUsedBytes",
  "heapTotalBytes",
];

export function normalizeAgentProcessMetrics(value) {
  if (
    value?.scope !== SCOPE ||
    !FIELDS.every(
      (key) => Number.isSafeInteger(value[key]) && value[key] >= 0,
    ) ||
    value.heapUsedBytes > value.heapTotalBytes
  )
    return null;
  return {
    scope: SCOPE,
    ...Object.fromEntries(FIELDS.map((key) => [key, value[key]])),
  };
}

export function sampleAgentProcessMetrics({ projects, project, running }) {
  if (
    running !== true ||
    !Array.isArray(projects) ||
    projects.length !== 1 ||
    projects[0]?.id !== project
  )
    return null;
  try {
    const cpu = process.cpuUsage();
    const memory = process.memoryUsage();
    return normalizeAgentProcessMetrics({
      scope: SCOPE,
      uptimeSeconds: Math.floor(process.uptime()),
      cpuUserMs: Math.floor(cpu.user / 1000),
      cpuSystemMs: Math.floor(cpu.system / 1000),
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      heapTotalBytes: memory.heapTotal,
    });
  } catch {
    return null;
  }
}
