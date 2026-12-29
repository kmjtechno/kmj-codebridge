// Advisory host-wide resource planner. Only a future authenticated broker
// may construct the snapshot and reserve a lease atomically. This pure function
// does not authorize jobs, issue leases, or modify host or license settings.
const GiB = 1024 ** 3;

const weights = Object.freeze({
  light: Object.freeze({ cpu: 1, memoryBytes: GiB / 2 }),
  standard: Object.freeze({ cpu: 2, memoryBytes: 2 * GiB }),
  heavy: Object.freeze({ cpu: 4, memoryBytes: 4 * GiB }),
});

function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function planHostAdmission(snapshot, jobClass) {
  const reject = (reason) => ({
    admissible: false,
    reason,
    advisoryOnly: true,
  });
  if (typeof jobClass !== "string" || !Object.hasOwn(weights, jobClass))
    return reject("UNKNOWN_JOB_CLASS");
  if (!snapshot || typeof snapshot !== "object")
    return reject("RESOURCE_SAMPLE_INVALID");
  const {
    cpuCount,
    loadOne,
    totalMemoryBytes,
    availableMemoryBytes,
    availableDiskBytes,
    reservedCpu,
    reservedMemoryBytes,
    activeForAgent,
    licensedCapacity,
    pilotCpuBudget,
    pressureHealthy,
    aggregateVerified,
  } = snapshot;
  if (
    ![
      cpuCount,
      totalMemoryBytes,
      availableMemoryBytes,
      availableDiskBytes,
      reservedCpu,
      reservedMemoryBytes,
      activeForAgent,
      licensedCapacity,
      pilotCpuBudget,
    ].every(count) ||
    cpuCount < 1 ||
    totalMemoryBytes < 1 ||
    availableMemoryBytes > totalMemoryBytes ||
    !Number.isFinite(loadOne) ||
    loadOne < 0
  )
    return reject("RESOURCE_SAMPLE_INVALID");
  if (aggregateVerified !== true) return reject("HOST_AGGREGATE_UNVERIFIED");
  if (pressureHealthy !== true || loadOne / cpuCount >= 0.75)
    return reject("HOST_PRESSURE");
  if (activeForAgent >= licensedCapacity) return reject("AGENT_LIMIT");
  if (availableDiskBytes < 20 * GiB) return reject("DISK_RESERVE");

  const cpuReserve = Math.max(1, Math.ceil(cpuCount * 0.25));
  const memoryReserve = Math.max(8 * GiB, totalMemoryBytes * 0.25);
  const cpuBudget = Math.min(pilotCpuBudget, cpuCount - cpuReserve);
  const weight = weights[jobClass];
  if (reservedCpu + weight.cpu > cpuBudget)
    return reject("HOST_CPU_BUDGET");
  // Conservative accounting: live available memory AND committed reservations
  // must leave headroom. Reconciliation must happen in the trusted broker.
  if (
    availableMemoryBytes - reservedMemoryBytes - weight.memoryBytes <
    memoryReserve
  )
    return reject("HOST_MEMORY_BUDGET");
  return {
    admissible: true,
    reason: "WITHIN_HOST_BUDGET",
    weight: { ...weight },
    advisoryOnly: true,
  };
}
