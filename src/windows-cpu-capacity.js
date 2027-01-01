// Windows os.loadavg() is always zero. Use deltas of OS CPU time counters
// instead; never treat a missing, reset or stale sample as idle hardware.
const SAMPLE_MS = 500;
const MAX_GAP_MS = 10000;
const DEFAULT_BACKGROUND_INTERVAL_MS = 2500;
const CPU_FIELDS = ["user", "nice", "sys", "idle", "irq"];

function totals(cpus) {
  if (!Array.isArray(cpus) || cpus.length < 1 || cpus.length > 4096)
    return null;
  let total = 0;
  let idle = 0;
  for (const cpu of cpus) {
    for (const field of CPU_FIELDS) {
      const value = cpu?.times?.[field];
      if (!Number.isSafeInteger(value) || value < 0) return null;
      total += value;
    }
    idle += cpu.times.idle;
  }
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(idle)) return null;
  return { total, idle, count: cpus.length };
}

export function createWindowsCpuSampler() {
  let baseline = null;
  let cached = { state: "WARMUP", busyRatio: null };
  return (cpus, monotonicMs) => {
    const current = totals(cpus);
    if (!current || !Number.isFinite(monotonicMs) || monotonicMs < 0) {
      baseline = null;
      cached = { state: "UNAVAILABLE", busyRatio: null };
      return { ...cached };
    }
    const next = { ...current, at: monotonicMs };
    if (
      !baseline ||
      next.count !== baseline.count ||
      next.at < baseline.at ||
      next.at - baseline.at > MAX_GAP_MS ||
      next.total < baseline.total ||
      next.idle < baseline.idle
    ) {
      baseline = next;
      cached = { state: "WARMUP", busyRatio: null };
      return { ...cached };
    }
    if (next.at - baseline.at < SAMPLE_MS) return { ...cached };
    const delta = next.total - baseline.total;
    const idle = next.idle - baseline.idle;
    baseline = next;
    cached =
      delta > 0 && idle <= delta
        ? { state: "MEASURED", busyRatio: (delta - idle) / delta }
        : { state: "UNAVAILABLE", busyRatio: null };
    return { ...cached };
  };
}

// Keep the Windows CPU sampler warm across idle gaps > MAX_GAP_MS so
// on-demand capacity checks observe live MEASURED utilization instead of
// resetting to WARMUP and throttling multi-core hosts to 1 slot.
export function startWindowsCpuBackgroundSampler(
  sample,
  {
    intervalMs = DEFAULT_BACKGROUND_INTERVAL_MS,
    getCpus,
    now,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
  } = {},
) {
  if (
    typeof sample !== "function" ||
    typeof getCpus !== "function" ||
    typeof now !== "function"
  ) {
    throw new TypeError("WINDOWS_CPU_BACKGROUND_SAMPLER_INVALID");
  }
  const maxSafeInterval = Math.floor(MAX_GAP_MS / 2);
  const boundedInterval = Number.isFinite(intervalMs)
    ? Math.max(SAMPLE_MS, Math.min(Math.floor(intervalMs), maxSafeInterval))
    : DEFAULT_BACKGROUND_INTERVAL_MS;
  const tick = () => {
    try {
      sample(getCpus(), now());
    } catch {
      // Fail-closed: sampler itself reports UNAVAILABLE/WARMUP on bad probes.
    }
  };
  tick();
  const timer = setIntervalFn(tick, boundedInterval);
  timer?.unref?.();
  return {
    intervalMs: boundedInterval,
    stop: () => clearIntervalFn(timer),
  };
}

// Hardware pressure cannot increase signed license capacity. Unknown Windows
// load allows one worker at most while the next valid sample is collected.
export function windowsCpuConstrained(sample) {
  return (
    sample?.state !== "MEASURED" ||
    typeof sample.busyRatio !== "number" ||
    !Number.isFinite(sample.busyRatio) ||
    sample.busyRatio < 0 ||
    sample.busyRatio >= 0.9
  );
}
