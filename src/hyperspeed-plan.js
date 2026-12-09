import { fail } from "./errors.js";

const MAX_TASKS = 64;
const MAX_POOLS = 12;
const KINDS = new Set(["research", "code", "test", "review", "docs"]);
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function requireValid(value) {
  if (!value) fail("INVALID_HYPERSPEED_PLAN");
}

function validate(tasks, pools) {
  requireValid(
    Array.isArray(tasks) && tasks.length > 0 && tasks.length <= MAX_TASKS,
  );
  requireValid(Array.isArray(pools) && pools.length <= MAX_POOLS);
  const ids = new Set();
  for (const task of tasks) {
    requireValid(
      task &&
        typeof task.id === "string" &&
        IDENTIFIER.test(task.id) &&
        !ids.has(task.id),
    );
    ids.add(task.id);
    requireValid(KINDS.has(task.kind));
    requireValid(task.dataClass === "public" || task.dataClass === "private");
    requireValid(
      Number.isInteger(task.estimateMinutes) &&
        task.estimateMinutes >= 1 &&
        task.estimateMinutes <= 240,
    );
    requireValid(
      Number.isInteger(task.priority) &&
        task.priority >= 0 &&
        task.priority <= 100,
    );
    requireValid(
      Array.isArray(task.dependsOn) && task.dependsOn.length <= MAX_TASKS,
    );
    requireValid(new Set(task.dependsOn).size === task.dependsOn.length);
    requireValid(Array.isArray(task.paths) && task.paths.length <= 32);
    for (const scope of task.paths) {
      requireValid(
        typeof scope === "string" &&
          scope.length <= 200 &&
          (scope === "*" ||
            (/^[A-Za-z0-9_.\/-]+$/.test(scope) &&
              !scope.startsWith("/") &&
              !scope.endsWith("/") &&
              !scope.includes("//") &&
              !scope.split("/").some((part) => part.endsWith(".")))),
      );
    }
  }
  for (const task of tasks) {
    for (const id of task.dependsOn)
      requireValid(ids.has(id) && id !== task.id);
  }
  const visited = new Set();
  const visiting = new Set();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const walk = (id) => {
    if (visiting.has(id)) fail("HYPERSPEED_DEPENDENCY_CYCLE");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of byId.get(id).dependsOn) walk(dep);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of ids) walk(id);
  const poolIds = new Set();
  for (const pool of pools) {
    requireValid(
      pool &&
        typeof pool.id === "string" &&
        IDENTIFIER.test(pool.id) &&
        !poolIds.has(pool.id),
    );
    poolIds.add(pool.id);
    requireValid(
      Array.isArray(pool.kinds) && pool.kinds.every((kind) => KINDS.has(kind)),
    );
    requireValid(
      Number.isInteger(pool.remainingRequests) &&
        pool.remainingRequests >= 0 &&
        pool.remainingRequests <= 1000000,
    );
    requireValid(
      Number.isInteger(pool.requestsPerMinute) &&
        pool.requestsPerMinute >= 1 &&
        pool.requestsPerMinute <= 100000,
    );
    requireValid(
      Number.isFinite(pool.unitCostUsd) &&
        pool.unitCostUsd >= 0 &&
        pool.unitCostUsd <= 100 &&
        typeof pool.enabled === "boolean" &&
        (!pool.enabled || pool.unitCostUsd === 0),
    );
    requireValid(typeof pool.canProcessPrivateCode === "boolean");
    requireValid(typeof pool.quotaVerified === "boolean");
    requireValid(pool.mode === "cloud" || pool.mode === "local");
  }
  return byId;
}

function overlaps(a, b) {
  if (a.length === 0 || b.length === 0) return true;
  // Conservatively handle case-insensitive worktrees on every platform.
  for (const left of a) {
    const one = left.toLowerCase();
    for (const right of b) {
      const two = right.toLowerCase();
      if (
        one === "*" ||
        two === "*" ||
        one === two ||
        one.startsWith(two + "/") ||
        two.startsWith(one + "/")
      )
        return true;
    }
  }
  return false;
}

// Memoized longest remaining dependency chain; owner priorities stay first.
function criticalPaths(tasks) {
  const children = new Map(tasks.map((task) => [task.id, []]));
  for (const task of tasks)
    for (const parent of task.dependsOn) children.get(parent).push(task);
  const scores = new Map();
  function score(task) {
    if (!scores.has(task.id))
      scores.set(
        task.id,
        task.estimateMinutes + Math.max(0, ...children.get(task.id).map(score)),
      );
    return scores.get(task.id);
  }
  for (const task of tasks) score(task);
  return scores;
}

// A bounded augmenting-path assignment preserves admitted tasks while moving
// a flexible task to another eligible pool to free a scarce slot. This is
// only a simulation: it does not reserve quota or launch a provider request.
function matchWavePool(task, options, assignments, owners, seen = new Set()) {
  for (const pool of options.get(task.id)) {
    if (seen.has(pool.id)) continue;
    seen.add(pool.id);
    const slots = owners.get(pool.id);
    if (slots.tasks.length < slots.limit) {
      slots.tasks.push(task);
      assignments.set(task.id, pool.id);
      return true;
    }
    for (let i = 0; i < slots.tasks.length; i += 1) {
      if (matchWavePool(slots.tasks[i], options, assignments, owners, seen)) {
        slots.tasks[i] = task;
        assignments.set(task.id, pool.id);
        return true;
      }
    }
  }
  return false;
}

export function planHyperSpeed({ tasks, pools, capacity, allowLocal = false }) {
  validate(tasks, pools);
  requireValid(
    capacity &&
      typeof capacity === "object" &&
      typeof capacity.blocked === "boolean" &&
      Number.isSafeInteger(capacity.effectiveMaxConcurrent) &&
      capacity.effectiveMaxConcurrent >= 0 &&
      typeof allowLocal === "boolean",
  );
  const activeJobsObserved = capacity.activeJobs !== undefined;
  requireValid(
    !activeJobsObserved ||
      (Number.isSafeInteger(capacity.activeJobs) && capacity.activeJobs >= 0),
  );
  const authorizedSlots = capacity.blocked
    ? 0
    : Math.min(16, capacity.effectiveMaxConcurrent);
  // Existing jobs may consume the entire signed capacity. A simulation must
  // not describe those slots as available for an additional wave.
  const slots = Math.min(
    authorizedSlots,
    Math.max(0, capacity.effectiveMaxConcurrent - (capacity.activeJobs ?? 0)),
  );
  const remaining = new Map(
    pools.map((pool) => [pool.id, pool.remainingRequests]),
  );
  const critical = criticalPaths(tasks);
  const done = new Set();
  const waves = [];
  const reasons = {};
  if (slots === 0) {
    for (const task of tasks)
      reasons[task.id] =
        authorizedSlots === 0
          ? "LICENSE_OR_RESOURCE_BLOCKED"
          : "ACTIVE_JOBS_OCCUPY_CAPACITY";
    return {
      modeledOnly: true,
      quotaEntitlementsVerified: false,
      authorizedSlots,
      availableSlots: slots,
      activeJobsObserved,
      scheduledCount: 0,
      logicalAgentCount: tasks.length,
      waves,
      blocked: reasons,
      note: "No agent executed; signed entitlement and resource-pressure gates remain authoritative.",
    };
  }
  // Ranking is independent of wave state. Filter the pre-ranked list instead
  // of sorting the same ready tasks again for every limited-capacity wave.
  const ranked = [...tasks].sort(
    (a, b) =>
      b.priority - a.priority ||
      critical.get(b.id) - critical.get(a.id) ||
      b.estimateMinutes - a.estimateMinutes ||
      a.id.localeCompare(b.id),
  );
  for (
    let turn = 0;
    turn < tasks.length && done.size < tasks.length;
    turn += 1
  ) {
    const ready = ranked.filter(
      (task) =>
        !done.has(task.id) && task.dependsOn.every((id) => done.has(id)),
    );
    const admitted = [];
    const assignments = new Map();
    const owners = new Map(
      pools.map((pool) => [
        pool.id,
        {
          limit: Math.min(
            slots,
            remaining.get(pool.id),
            pool.requestsPerMinute,
          ),
          tasks: [],
        },
      ]),
    );
    // Compute options only for candidates actually considered in this wave.
    // Previously admitted tasks retain their options for augmenting-path
    // reassignment. Remaining quota changes only after the wave is complete.
    const options = new Map();
    for (const task of ready) {
      if (admitted.length >= slots) break;
      if (admitted.some((other) => overlaps(task.paths, other.paths))) continue;
      options.set(
        task.id,
        pools
          .filter(
            (pool) =>
              pool.enabled &&
              pool.unitCostUsd === 0 &&
              (pool.mode !== "local" || allowLocal) &&
              pool.kinds.includes(task.kind) &&
              (task.dataClass === "public" || pool.canProcessPrivateCode) &&
              owners.get(pool.id).limit > 0,
          )
          .sort(
            (a, b) =>
              Number(b.quotaVerified) - Number(a.quotaVerified) ||
              remaining.get(b.id) - remaining.get(a.id) ||
              a.id.localeCompare(b.id),
          ),
      );
      if (!matchWavePool(task, options, assignments, owners)) {
        reasons[task.id] = "NO_ELIGIBLE_FREE_MODEL";
        continue;
      }
      admitted.push(task);
      delete reasons[task.id];
    }
    const wave = admitted.map((task) => {
      const modelPool = assignments.get(task.id);
      remaining.set(modelPool, remaining.get(modelPool) - 1);
      return {
        taskId: task.id,
        modelPool,
        quotaConfirmedByPlatform: false,
        estimateMinutes: task.estimateMinutes,
      };
    });
    if (!wave.length) break;
    waves.push(wave);
    for (const item of wave) done.add(item.taskId);
  }
  for (const task of tasks) {
    if (!done.has(task.id) && !Object.hasOwn(reasons, task.id)) {
      reasons[task.id] = task.dependsOn.some((id) => !done.has(id))
        ? "DEPENDENCY_WAIT"
        : "FREE_QUOTA_OR_FILE_LOCK";
    }
  }
  return {
    modeledOnly: true,
    quotaEntitlementsVerified: false,
    authorizedSlots,
    availableSlots: slots,
    activeJobsObserved,
    scheduledCount: done.size,
    logicalAgentCount: tasks.length,
    waves,
    blocked: reasons,
    note: "Simulation only: no model called, no jobs launched, no provider quotas verified and no signed concurrency changed.",
  };
}
