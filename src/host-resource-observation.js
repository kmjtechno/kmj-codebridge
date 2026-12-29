import fs from "node:fs";
import os from "node:os";

function percent(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

export function parsePsiAvg10(text, type) {
  if (typeof text !== "string" || !["some", "full"].includes(type))
    return null;
  const lines = text.split("\n").filter((line) => line.startsWith(type + " "));
  if (lines.length !== 1) return null;
  const match = /(?:^| )avg10=(\d+(?:\.\d+)?)(?: |$)/.exec(lines[0]);
  return match ? percent(match[1]) : null;
}

// Host-only fixed read path. The receipt callbacks must be installed by the
// trusted owner; caller-supplied assertions and absent/old SLO samples do not
// authorize a larger capacity. No privileged commands or network requests.
export function createLinuxHostProbe({
  stateDirectory,
  enrollmentReceipt,
  productionReceipt,
  now = Date.now,
}) {
  if (
    typeof enrollmentReceipt !== "function" ||
    typeof productionReceipt !== "function" ||
    typeof stateDirectory !== "string"
  )
    throw Error("HOST_PROBE_POLICY_INVALID");
  return () => {
    const unavailable = { pressureHealthy: false, aggregateVerified: false };
    if (process.platform !== "linux") return unavailable;
    try {
      const cpu = parsePsiAvg10(
        fs.readFileSync("/proc/pressure/cpu", "utf8"),
        "some",
      );
      const memory = parsePsiAvg10(
        fs.readFileSync("/proc/pressure/memory", "utf8"),
        "some",
      );
      const io = parsePsiAvg10(
        fs.readFileSync("/proc/pressure/io", "utf8"),
        "some",
      );
      const mem = /^MemAvailable:\s+(\d+) kB$/m.exec(
        fs.readFileSync("/proc/meminfo", "utf8"),
      );
      const stat = fs.statfsSync(stateDirectory);
      const health = productionReceipt();
      const age = now() - health?.observedAt;
      const baseline = health?.baselineP95Ms;
      const current = health?.currentP95Ms;
      // Use a fresh, verified production receipt and a conservative threshold.
      // The receipt implementation must establish a representative baseline.
      const productionHealthy =
        health?.verified === true &&
        Number.isFinite(age) &&
        age >= 0 &&
        age <= 60000 &&
        Number.isFinite(baseline) &&
        baseline > 0 &&
        Number.isFinite(current) &&
        current > 0 &&
        current <= baseline * 1.2;
      return {
        cpuCount: os.availableParallelism(),
        loadOne: os.loadavg()[0],
        totalMemoryBytes: os.totalmem(),
        availableMemoryBytes: mem ? Number(mem[1]) * 1024 : null,
        availableDiskBytes: Number(stat.bsize) * Number(stat.bavail),
        pressureHealthy:
          cpu !== null &&
          memory !== null &&
          io !== null &&
          cpu < 10 &&
          memory < 1 &&
          io < 5 &&
          productionHealthy,
        aggregateVerified: enrollmentReceipt() === true,
      };
    } catch {
      return unavailable;
    }
  };
}
