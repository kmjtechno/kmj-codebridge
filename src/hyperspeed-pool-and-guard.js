import crypto from "node:crypto";

export const MAX_WORKTREE_POOL_SIZE = 10;
export const DEFAULT_TARGET_SPARES = 3;
export const MAX_CI_SELF_HEAL_ITERATIONS = 3;
export const DEFAULT_STALE_HOURS = 72;
export const DEFAULT_REAP_HOURS = 24;
export const DEFAULT_BASE_PORT = 3100;

const GIB = 1024 * 1024 * 1024;
const HOUR_MS = 60 * 60 * 1000;

const NON_ZDR_PROVIDERS = new Set(["gemini-free", "openrouter-free-unvetted"]);

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

function normalizeLeasePath(raw) {
  if (typeof raw !== "string") fail("HYPERSPEED_LEASE_PATH_INVALID");
  const clean = raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  if (!clean || clean.includes("..") || clean.includes("\0")) {
    fail("HYPERSPEED_LEASE_PATH_INVALID");
  }
  return clean;
}

function pathsOverlap(a, b) {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function computeSafeWorkerBudget({
  cpuCount,
  freeMemoryBytes,
  prodReserveMemoryGiB = 8,
  ciBurstRatio = 0.75,
  heavyWorkerGiB = 3.5,
  lightWorkerGiB = 1.75,
} = {}) {
  if (!Number.isInteger(cpuCount) || cpuCount < 2) {
    fail("HYPERSPEED_CPU_COUNT_INVALID");
  }
  if (!Number.isFinite(freeMemoryBytes) || freeMemoryBytes <= 0) {
    fail("HYPERSPEED_MEMORY_INVALID");
  }
  const freeGiB = freeMemoryBytes / GIB;
  const rawBurst = Math.floor(cpuCount * ciBurstRatio);
  const cpuBurstMax = Math.max(1, Math.min(rawBurst, 24));
  const sweCpuCeiling = Math.max(1, cpuBurstMax - 1);
  const usableCiGiB = Math.max(0, freeGiB - Math.max(0, prodReserveMemoryGiB));
  const maxHeavyWorkers = Math.max(
    1,
    Math.min(sweCpuCeiling, Math.floor(usableCiGiB / heavyWorkerGiB)),
  );
  const maxLightWorkers = Math.max(
    1,
    Math.min(sweCpuCeiling, Math.floor(usableCiGiB / lightWorkerGiB)),
  );
  const targetSpares = Math.min(
    DEFAULT_TARGET_SPARES,
    Math.max(1, Math.floor(maxHeavyWorkers / 2)),
  );
  const maxPoolSize = Math.min(
    MAX_WORKTREE_POOL_SIZE,
    maxHeavyWorkers + targetSpares,
  );
  return Object.freeze({
    cpuCount,
    prodSlackCpus: Math.max(1, cpuCount - cpuBurstMax),
    ciBurstCpus: cpuBurstMax,
    ciCpuQuotaPercent: cpuBurstMax * 100,
    freeGiB: Number(freeGiB.toFixed(2)),
    usableCiGiB: Number(usableCiGiB.toFixed(2)),
    maxHeavyWorkers,
    maxLightWorkers,
    targetSpares,
    maxPoolSize,
  });
}

export function renderSystemdSlices({
  cpuCount = 16,
  ciMemoryHighGiB = 12,
  ciMemoryMaxGiB = 16,
  prodMemoryLowGiB = 8,
  qaMemoryHighGiB = 5,
  qaMemoryMaxGiB = 6,
  tasksMax = 4096,
} = {}) {
  if (!Number.isInteger(cpuCount) || cpuCount < 2) {
    fail("HYPERSPEED_CPU_COUNT_INVALID");
  }
  if (ciMemoryHighGiB <= 0 || ciMemoryMaxGiB < ciMemoryHighGiB) {
    fail("HYPERSPEED_MEMORY_SLICE_INVALID");
  }
  if (qaMemoryHighGiB <= 0 || qaMemoryMaxGiB < qaMemoryHighGiB) {
    fail("HYPERSPEED_MEMORY_SLICE_INVALID");
  }
  const burstCpus = Math.min(Math.floor(cpuCount * 0.75), 24);
  const ciQuota = Math.max(100, burstCpus * 100);
  const qaQuota = Math.min(ciQuota, Math.max(200, Math.floor(ciQuota / 2)));
  return Object.freeze({
    "prod.slice": [
      "[Slice]",
      "CPUAccounting=yes",
      "MemoryAccounting=yes",
      "IOAccounting=yes",
      "CPUWeight=1000",
      "IOWeight=1000",
      `MemoryLow=${prodMemoryLowGiB}G`,
    ].join("\n"),
    "ci.slice": [
      "[Slice]",
      "CPUAccounting=yes",
      "MemoryAccounting=yes",
      "IOAccounting=yes",
      "CPUWeight=50",
      "IOWeight=50",
      `CPUQuota=${ciQuota}%`,
      "CPUQuotaPeriodSec=10ms",
      `MemoryHigh=${ciMemoryHighGiB}G`,
      `MemoryMax=${ciMemoryMaxGiB}G`,
      `TasksMax=${tasksMax}`,
    ].join("\n"),
    "qa-browser.slice": [
      "[Slice]",
      "Slice=ci.slice",
      `CPUQuota=${qaQuota}%`,
      `MemoryHigh=${qaMemoryHighGiB}G`,
      `MemoryMax=${qaMemoryMaxGiB}G`,
    ].join("\n"),
  });
}

export function routeHybridModelTask({
  taskKind = "edit",
  repoVisibility = "private",
  attempt = 1,
  maxIterations = MAX_CI_SELF_HEAL_ITERATIONS,
  preferredProvider = null,
  localCpuModel = null,
  localCpuTokPerSec = null,
} = {}) {
  if (!Number.isInteger(attempt) || attempt < 1) {
    fail("HYPERSPEED_ATTEMPT_INVALID");
  }
  if (attempt > maxIterations) {
    fail("HYPERSPEED_RETRY_BUDGET_EXCEEDED");
  }
  if (
    repoVisibility === "private" &&
    preferredProvider &&
    NON_ZDR_PROVIDERS.has(preferredProvider)
  ) {
    fail("HYPERSPEED_PRIVATE_CODE_ZDR_VIOLATION");
  }
  if (
    localCpuModel &&
    typeof localCpuTokPerSec === "number" &&
    localCpuTokPerSec < 12
  ) {
    fail("HYPERSPEED_CPU_DENSE_MODEL_TRAP");
  }
  if (["lint", "format", "ast", "test"].includes(taskKind)) {
    return Object.freeze({
      tier: "TIER_0_DETERMINISTIC",
      provider: "local-deterministic",
      zdrGuaranteed: true,
      escalated: false,
      remainingAttempts: maxIterations - attempt,
    });
  }
  const escalateToFrontier =
    attempt >= 2 || ["refactor", "architecture", "ci_fix"].includes(taskKind);
  if (!escalateToFrontier) {
    if (repoVisibility === "private") {
      return Object.freeze({
        tier: "TIER_1A_LOCAL_CPU",
        provider: localCpuModel || "qwen3-4b-q4",
        zdrGuaranteed: true,
        escalated: false,
        remainingAttempts: maxIterations - attempt,
      });
    }
    return Object.freeze({
      tier: "TIER_1B_FREE_CLOUD",
      provider: preferredProvider || "groq-free",
      zdrGuaranteed: preferredProvider === "groq-free",
      escalated: false,
      remainingAttempts: maxIterations - attempt,
    });
  }
  if (repoVisibility === "private") {
    return Object.freeze({
      tier: "TIER_2A_PRIVATE_ZDR_FRONTIER",
      provider: preferredProvider || "openrouter-zdr",
      zdrGuaranteed: true,
      escalated: attempt >= 2,
      remainingAttempts: maxIterations - attempt,
    });
  }
  return Object.freeze({
    tier: "TIER_2B_PUBLIC_CACHED_FRONTIER",
    provider: preferredProvider || "deepseek-v4.1-flash-cached",
    zdrGuaranteed: false,
    escalated: attempt >= 2,
    remainingAttempts: maxIterations - attempt,
  });
}

export function planBrowserQaSplit({
  qaMemoryBudgetGiB = 6,
  domSmokeJobs = 20,
  visualE2eJobs = 4,
} = {}) {
  if (!Number.isFinite(qaMemoryBudgetGiB) || qaMemoryBudgetGiB < 1) {
    fail("HYPERSPEED_QA_MEMORY_INVALID");
  }
  const rawChromium = Math.floor((qaMemoryBudgetGiB * 0.75) / 0.75);
  const maxChromium = Math.max(1, Math.min(6, rawChromium));
  const rawLightpanda = Math.floor((qaMemoryBudgetGiB * 0.25) / 0.05);
  const maxLightpanda = Math.max(4, Math.min(40, rawLightpanda));
  return Object.freeze({
    qaMemoryBudgetGiB,
    chromiumPipeWorkers: Math.min(Math.max(0, visualE2eJobs), maxChromium),
    maxChromiumPipeWorkers: maxChromium,
    lightpandaDomWorkers: Math.min(Math.max(0, domSmokeJobs), maxLightpanda),
    maxLightpandaDomWorkers: maxLightpanda,
    openTcpDebugPorts: 0,
  });
}

export class HyperspeedWorktreePool {
  constructor({
    maxPoolSize = MAX_WORKTREE_POOL_SIZE,
    basePort = DEFAULT_BASE_PORT,
    now = () => Date.now(),
    idFactory = () => crypto.randomUUID(),
  } = {}) {
    const validSize =
      Number.isInteger(maxPoolSize) &&
      maxPoolSize >= 1 &&
      maxPoolSize <= MAX_WORKTREE_POOL_SIZE;
    if (!validSize) {
      fail("HYPERSPEED_POOL_SIZE_INVALID");
    }
    this._maxPoolSize = maxPoolSize;
    this._basePort = basePort;
    this._now = now;
    this._idFactory = idFactory;
    this._slots = new Map();
  }

  prewarm(count = DEFAULT_TARGET_SPARES) {
    const added = [];
    for (let i = 0; i < count; i++) {
      if (this._slots.size >= this._maxPoolSize) break;
      const idx = this._slots.size + 1;
      const suffix = String(this._idFactory()).slice(0, 8);
      const slotId = `wt-${idx}-${suffix}`;
      const port = this._basePort + idx;
      const slot = {
        slotId,
        state: "warm",
        port,
        testDb: `kmj_test_${idx}`,
        ownerTaskId: null,
        leasedPaths: [],
        assignedAt: null,
        createdAt: this._now(),
      };
      this._slots.set(slotId, slot);
      added.push(Object.freeze({ ...slot }));
    }
    return added;
  }

  claim({ taskId, paths = [] } = {}) {
    if (typeof taskId !== "string" || !taskId.trim()) {
      fail("HYPERSPEED_TASK_ID_REQUIRED");
    }
    const normalized = Array.isArray(paths)
      ? paths.map((p) => normalizeLeasePath(p))
      : [];
    if (normalized.length === 0) fail("HYPERSPEED_LEASE_PATHS_REQUIRED");
    for (const slot of this._slots.values()) {
      if (slot.state !== "assigned") continue;
      for (const existing of slot.leasedPaths) {
        for (const wanted of normalized) {
          if (pathsOverlap(existing, wanted)) {
            fail("HYPERSPEED_LEASE_CONFLICT");
          }
        }
      }
    }
    let warm = null;
    for (const slot of this._slots.values()) {
      if (slot.state === "warm") {
        warm = slot;
        break;
      }
    }
    if (!warm) {
      if (this._slots.size >= this._maxPoolSize) {
        fail("HYPERSPEED_POOL_EXHAUSTED");
      }
      const [created] = this.prewarm(1);
      warm = this._slots.get(created.slotId);
    }
    warm.state = "assigned";
    warm.ownerTaskId = taskId.trim();
    warm.leasedPaths = normalized;
    warm.assignedAt = this._now();
    return Object.freeze({
      slotId: warm.slotId,
      state: warm.state,
      port: warm.port,
      testDb: warm.testDb,
      ownerTaskId: warm.ownerTaskId,
      leasedPaths: Object.freeze([...warm.leasedPaths]),
      assignedAt: warm.assignedAt,
    });
  }

  release(slotId, { healthy = true } = {}) {
    const slot = this._slots.get(slotId);
    if (!slot) fail("HYPERSPEED_SLOT_NOT_FOUND");
    slot.ownerTaskId = null;
    slot.leasedPaths = [];
    slot.assignedAt = null;
    slot.state = healthy ? "warm" : "broken";
    return Object.freeze({
      slotId: slot.slotId,
      state: slot.state,
      teardownOrder: Object.freeze(["SIGINT", "WAIT_5S", "SIGKILL"]),
    });
  }

  reapStale({ olderThanHours = DEFAULT_REAP_HOURS } = {}) {
    const cutoff = this._now() - olderThanHours * HOUR_MS;
    const reaped = [];
    for (const slot of this._slots.values()) {
      if (slot.state === "assigned" && slot.assignedAt <= cutoff) {
        this.release(slot.slotId, { healthy: true });
        reaped.push(slot.slotId);
      }
    }
    return Object.freeze({ reapedCount: reaped.length, reaped });
  }

  snapshot() {
    const counts = { warm: 0, assigned: 0, broken: 0 };
    for (const s of this._slots.values()) counts[s.state] += 1;
    return Object.freeze({
      total: this._slots.size,
      maxPoolSize: this._maxPoolSize,
      ...counts,
    });
  }
}
