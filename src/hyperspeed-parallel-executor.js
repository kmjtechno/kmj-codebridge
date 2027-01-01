// Resource-aware HyperSpeed parallel execution engine and signed entitlement
// evaluator. Resolves PARALLEL_ENTITLEMENT_LIMIT fail-closed: requires a valid
// non-expired signed entitlement before raising concurrency to >= 4 slots, and
// applies adaptive CPU/RAM/disk backpressure plus DAG/lock/orphan protection.
import crypto from "node:crypto";

const SHA64_RE = /^[a-f0-9]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export const DEFAULT_MIN_FREE_MEMORY_BYTES = 134217728;
export const DEFAULT_MIN_FREE_DISK_BYTES = 536870912;
export const DEFAULT_CONSTRAINED_MEM_RATIO = 0.1;
export const DEFAULT_CONSTRAINED_LOAD_PER_CPU = 1.5;
export const DEFAULT_LOW_LOAD_PER_CPU = 0.5;
export const DEFAULT_HIGH_FREE_MEM_RATIO = 0.5;
export const MAX_HYPERSPEED_TASKS = 64;
export const TARGET_HYPERSPEED_SLOTS = 4;
export const MAX_HYPERSPEED_SLOTS = 16;

function normalizePath(p) {
  if (typeof p !== "string") {
    return "";
  }
  return p
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function pathsConflict(aList, bList) {
  for (const rawA of aList) {
    const a = normalizePath(rawA);
    if (!a) {
      continue;
    }
    for (const rawB of bList) {
      const b = normalizePath(rawB);
      if (!b) {
        continue;
      }
      if (a === "*" || b === "*" || a === b) {
        return true;
      }
      if (a.startsWith(`${b}/`) || b.startsWith(`${a}/`)) {
        return true;
      }
    }
  }
  return false;
}

export function buildEntitlementPayload(entitlement) {
  const canonical = {
    agentId: String(entitlement.agentId ?? ""),
    expiresAt: String(entitlement.expiresAt ?? ""),
    maxConcurrentSlots: Number(entitlement.maxConcurrentSlots ?? 0),
    planTier: String(entitlement.planTier ?? ""),
    project: String(entitlement.project ?? ""),
  };
  return JSON.stringify(canonical);
}

export function evaluateHyperSpeedConcurrency(options = {}) {
  const {
    entitlement = null,
    verifySignature = null,
    hardware = {},
    thresholds = {},
    nowMs = Date.now(),
  } = options;

  const minFreeMemoryBytes =
    thresholds.minFreeMemoryBytes ?? DEFAULT_MIN_FREE_MEMORY_BYTES;
  const minFreeDiskBytes =
    thresholds.minFreeDiskBytes ?? DEFAULT_MIN_FREE_DISK_BYTES;
  const constrainedMemoryFreeRatio =
    thresholds.constrainedMemoryFreeRatio ?? DEFAULT_CONSTRAINED_MEM_RATIO;
  const constrainedLoadPerCpu =
    thresholds.constrainedLoadPerCpu ?? DEFAULT_CONSTRAINED_LOAD_PER_CPU;
  const lowLoadPerCpu = thresholds.lowLoadPerCpu ?? DEFAULT_LOW_LOAD_PER_CPU;
  const highFreeMemRatio =
    thresholds.highFreeMemRatio ?? DEFAULT_HIGH_FREE_MEM_RATIO;

  const cpuCount = Math.max(1, Number(hardware.cpuCount ?? 1));
  const totalMemoryBytes = Math.max(1, Number(hardware.totalMemoryBytes ?? 0));
  const freeMemoryBytes = Math.max(0, Number(hardware.freeMemoryBytes ?? 0));
  const freeDiskBytes = Math.max(0, Number(hardware.freeDiskBytes ?? 0));
  const loadOne = Math.max(0, Number(hardware.loadOne ?? 0));

  const freeMemRatio = freeMemoryBytes / totalMemoryBytes;
  const loadPerCpu = loadOne / cpuCount;

  const reasons = [];
  let entitledSlots = 1;
  let entitlementVerified = false;

  if (!entitlement || typeof entitlement !== "object") {
    reasons.push("PARALLEL_ENTITLEMENT_LIMIT");
  } else {
    const requestedSlots = Number(entitlement.maxConcurrentSlots ?? 0);
    const expiresOk =
      typeof entitlement.expiresAt === "string" &&
      ISO_RE.test(entitlement.expiresAt) &&
      Date.parse(entitlement.expiresAt) > nowMs;
    const digestOk =
      typeof entitlement.payloadSha256 === "string" &&
      SHA64_RE.test(entitlement.payloadSha256);
    const payload = buildEntitlementPayload(entitlement);
    const computedSha = crypto
      .createHash("sha256")
      .update(payload)
      .digest("hex");
    const hashMatches = digestOk && computedSha === entitlement.payloadSha256;
    const sigOk =
      typeof verifySignature === "function"
        ? Boolean(verifySignature(payload, entitlement.signature, entitlement))
        : false;

    if (
      !Number.isInteger(requestedSlots) ||
      requestedSlots < TARGET_HYPERSPEED_SLOTS ||
      requestedSlots > MAX_HYPERSPEED_SLOTS ||
      !expiresOk ||
      !hashMatches ||
      !sigOk
    ) {
      reasons.push("PARALLEL_ENTITLEMENT_LIMIT");
    } else {
      entitlementVerified = true;
      entitledSlots = requestedSlots;
    }
  }

  let blocked = false;
  let constrained = false;
  if (
    freeMemoryBytes < minFreeMemoryBytes ||
    freeDiskBytes < minFreeDiskBytes
  ) {
    blocked = true;
    reasons.push("RESOURCE_EXHAUSTED");
  } else if (
    freeMemRatio < constrainedMemoryFreeRatio ||
    loadPerCpu > constrainedLoadPerCpu
  ) {
    constrained = true;
    reasons.push("RESOURCE_CONSTRAINED");
  }

  const hasHeadroom =
    !blocked &&
    !constrained &&
    loadPerCpu <= lowLoadPerCpu &&
    freeMemRatio >= highFreeMemRatio;
  const hardwareCap = hasHeadroom
    ? Math.min(MAX_HYPERSPEED_SLOTS, cpuCount)
    : Math.min(MAX_HYPERSPEED_SLOTS, Math.max(1, Math.floor(cpuCount / 2)));

  let effectiveMaxConcurrent = Math.min(entitledSlots, hardwareCap);
  if (blocked) {
    effectiveMaxConcurrent = 0;
  } else if (constrained) {
    effectiveMaxConcurrent = Math.max(
      1,
      Math.floor(effectiveMaxConcurrent / 2),
    );
  }

  return {
    entitlementVerified,
    entitledSlots,
    hardwareCap,
    effectiveMaxConcurrent,
    blocked,
    constrained,
    reasons,
    metrics: {
      cpuCount,
      loadPerCpu: Number(loadPerCpu.toFixed(4)),
      freeMemRatio: Number(freeMemRatio.toFixed(4)),
      freeDiskBytes,
    },
  };
}

function computeCriticalPathDepths(byId) {
  const dependents = new Map();
  for (const id of byId.keys()) {
    dependents.set(id, []);
  }
  for (const task of byId.values()) {
    for (const dep of task.dependsOn) {
      dependents.get(dep).push(task.id);
    }
  }

  const memo = new Map();
  const visiting = new Set();

  function depthOf(id) {
    if (memo.has(id)) {
      return memo.get(id);
    }
    if (visiting.has(id)) {
      const err = new Error("HYPERSPEED_DAG_CYCLE_DETECTED");
      err.code = "HYPERSPEED_DAG_CYCLE_DETECTED";
      throw err;
    }
    visiting.add(id);
    let maxChild = 0;
    for (const childId of dependents.get(id)) {
      const childDepth = 1 + depthOf(childId);
      if (childDepth > maxChild) {
        maxChild = childDepth;
      }
    }
    visiting.delete(id);
    memo.set(id, maxChild);
    return maxChild;
  }

  for (const id of byId.keys()) {
    depthOf(id);
  }
  return memo;
}

export function scheduleHyperSpeedDagWaves(tasks, maxConcurrent) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return { waves: [], totalTasks: 0, maxConcurrent };
  }
  if (tasks.length > MAX_HYPERSPEED_TASKS) {
    const err = new Error("HYPERSPEED_TASK_LIMIT_EXCEEDED");
    err.code = "HYPERSPEED_TASK_LIMIT_EXCEEDED";
    throw err;
  }
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    const err = new Error("HYPERSPEED_NO_AVAILABLE_SLOTS");
    err.code = "HYPERSPEED_NO_AVAILABLE_SLOTS";
    throw err;
  }

  const byId = new Map();
  for (const task of tasks) {
    if (!task || typeof task.id !== "string" || !task.id.trim()) {
      const err = new Error("HYPERSPEED_INVALID_TASK");
      err.code = "HYPERSPEED_INVALID_TASK";
      throw err;
    }
    if (byId.has(task.id)) {
      const err = new Error("HYPERSPEED_DUPLICATE_TASK_ID");
      err.code = "HYPERSPEED_DUPLICATE_TASK_ID";
      throw err;
    }
    byId.set(task.id, {
      id: task.id,
      priority: Number(task.priority ?? 50),
      dependsOn: Array.isArray(task.dependsOn) ? [...task.dependsOn] : [],
      paths:
        Array.isArray(task.paths) && task.paths.length > 0 ? task.paths : ["*"],
    });
  }

  for (const task of byId.values()) {
    for (const dep of task.dependsOn) {
      if (!byId.has(dep)) {
        const err = new Error(`HYPERSPEED_MISSING_DEPENDENCY:${dep}`);
        err.code = "HYPERSPEED_MISSING_DEPENDENCY";
        throw err;
      }
    }
  }

  const criticalDepth = computeCriticalPathDepths(byId);
  const completed = new Set();
  const remaining = new Set(byId.keys());
  const waves = [];

  while (remaining.size > 0) {
    const ready = [];
    for (const id of remaining) {
      const task = byId.get(id);
      if (task.dependsOn.every((dep) => completed.has(dep))) {
        ready.push(task);
      }
    }
    if (ready.length === 0) {
      const err = new Error("HYPERSPEED_DAG_CYCLE_DETECTED");
      err.code = "HYPERSPEED_DAG_CYCLE_DETECTED";
      throw err;
    }

    ready.sort((a, b) => {
      if (b.priority !== a.priority) {
        return b.priority - a.priority;
      }
      const depthDiff =
        (criticalDepth.get(b.id) ?? 0) - (criticalDepth.get(a.id) ?? 0);
      if (depthDiff !== 0) {
        return depthDiff;
      }
      return a.id.localeCompare(b.id);
    });

    const selected = [];
    for (const candidate of ready) {
      if (selected.length >= maxConcurrent) {
        break;
      }
      const hasConflict = selected.some((picked) =>
        pathsConflict(picked.paths, candidate.paths),
      );
      if (!hasConflict) {
        selected.push(candidate);
      }
    }

    waves.push(selected.map((t) => t.id));
    for (const picked of selected) {
      remaining.delete(picked.id);
      completed.add(picked.id);
    }
  }

  return {
    waves,
    totalTasks: tasks.length,
    maxConcurrent,
  };
}

export function detectOrphanAndDeadlockTasks(activeTasks, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const staleHeartbeatMs = options.staleHeartbeatMs ?? 300000;
  const orphans = [];
  const deadlocks = [];
  const reportedDeadlocks = new Set();
  const waitGraph = new Map();

  for (const item of activeTasks ?? []) {
    const leaseExpired =
      typeof item.leaseExpiresAt === "string" &&
      Date.parse(item.leaseExpiresAt) <= nowMs;
    const heartbeatStale =
      typeof item.lastHeartbeatAt === "string" &&
      nowMs - Date.parse(item.lastHeartbeatAt) >= staleHeartbeatMs;
    if (leaseExpired || heartbeatStale) {
      orphans.push({
        taskId: item.taskId,
        reason: leaseExpired ? "LEASE_EXPIRED" : "HEARTBEAT_STALE",
        action: "REQUEUE_SAFE",
      });
    }
    const waiting = Array.isArray(item.waitingOnTaskIds)
      ? item.waitingOnTaskIds.filter((id) => typeof id === "string")
      : [];
    if (typeof item.taskId === "string") {
      waitGraph.set(item.taskId, waiting);
    }
    if (typeof item.taskId === "string" && waiting.includes(item.taskId)) {
      reportedDeadlocks.add(item.taskId);
      deadlocks.push({
        taskId: item.taskId,
        reason: "SELF_DEADLOCK",
        action: "BREAK_AND_FAIL_SAFE",
      });
    }
  }

  const state = new Map();
  const stack = [];
  const stackIndex = new Map();

  function dfs(nodeId) {
    state.set(nodeId, 1);
    stackIndex.set(nodeId, stack.length);
    stack.push(nodeId);

    for (const nextId of waitGraph.get(nodeId) ?? []) {
      if (nextId === nodeId || !waitGraph.has(nextId)) {
        continue;
      }
      const nextState = state.get(nextId) ?? 0;
      if (nextState === 1) {
        const cycleStart = stackIndex.get(nextId);
        const cycle = stack.slice(cycleStart);
        for (const memberId of cycle) {
          if (!reportedDeadlocks.has(memberId)) {
            reportedDeadlocks.add(memberId);
            deadlocks.push({
              taskId: memberId,
              reason: "MUTUAL_DEADLOCK_CYCLE",
              cycle: [...cycle],
              action: "BREAK_AND_FAIL_SAFE",
            });
          }
        }
      } else if (nextState === 0) {
        dfs(nextId);
      }
    }

    stack.pop();
    stackIndex.delete(nodeId);
    state.set(nodeId, 2);
  }

  for (const taskId of waitGraph.keys()) {
    if ((state.get(taskId) ?? 0) === 0) {
      dfs(taskId);
    }
  }

  return {
    healthy: orphans.length === 0 && deadlocks.length === 0,
    orphans,
    deadlocks,
  };
}

export async function executeHyperSpeedWaves(tasks, executor, options = {}) {
  if (typeof executor !== "function") {
    const err = new Error("HYPERSPEED_INVALID_EXECUTOR");
    err.code = "HYPERSPEED_INVALID_EXECUTOR";
    throw err;
  }

  const maxConcurrent = options.maxConcurrent ?? TARGET_HYPERSPEED_SLOTS;
  const signal = options.signal ?? null;
  const startedAt = Date.now();
  const plan = scheduleHyperSpeedDagWaves(tasks, maxConcurrent);
  const taskById = new Map((tasks ?? []).map((task) => [task.id, task]));

  const succeeded = [];
  const failed = [];
  const skipped = [];
  const results = [];
  const failedOrSkipped = new Set();

  for (let waveIndex = 0; waveIndex < plan.waves.length; waveIndex += 1) {
    const wave = plan.waves[waveIndex];
    if (signal?.aborted) {
      for (const taskId of wave) {
        failedOrSkipped.add(taskId);
        skipped.push(taskId);
        results.push({
          taskId,
          waveIndex,
          status: "skipped",
          reason: "ABORTED",
          durationMs: 0,
        });
      }
      continue;
    }

    const runnable = [];
    for (const taskId of wave) {
      const task = taskById.get(taskId);
      const deps = Array.isArray(task?.dependsOn) ? task.dependsOn : [];
      const failedDeps = deps.filter((dep) => failedOrSkipped.has(dep));
      if (failedDeps.length > 0) {
        failedOrSkipped.add(taskId);
        skipped.push(taskId);
        results.push({
          taskId,
          waveIndex,
          status: "skipped",
          reason: "UPSTREAM_DEPENDENCY_FAILED",
          failedDependencies: failedDeps,
          durationMs: 0,
        });
      } else {
        runnable.push(task);
      }
    }

    const settled = await Promise.allSettled(
      runnable.map(async (task) => {
        const taskStart = Date.now();
        try {
          const value = await executor(task, { waveIndex, signal });
          return {
            taskId: task.id,
            waveIndex,
            status: "succeeded",
            value,
            durationMs: Date.now() - taskStart,
          };
        } catch (error) {
          return {
            taskId: task.id,
            waveIndex,
            status: "failed",
            error: error instanceof Error ? error.message : String(error),
            durationMs: Date.now() - taskStart,
          };
        }
      }),
    );

    for (const entry of settled) {
      const outcome = entry.value;
      results.push(outcome);
      if (outcome.status === "succeeded") {
        succeeded.push(outcome.taskId);
      } else {
        failedOrSkipped.add(outcome.taskId);
        failed.push(outcome.taskId);
      }
    }
  }

  return {
    waves: plan.waves,
    totalTasks: plan.totalTasks,
    maxConcurrent,
    succeeded,
    failed,
    skipped,
    aborted: Boolean(signal?.aborted),
    results,
    durationMs: Date.now() - startedAt,
  };
}
