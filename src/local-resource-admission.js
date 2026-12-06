// Admission policy for jobs already authorized on this device. No routing,
// external execution, model selection, or license changes are performed.
const GiB = 1024 ** 3;
const modes = Object.freeze({
  eco: Object.freeze({
    cpuShare: 0.25,
    busyLimit: 0.65,
    memoryReserveRatio: 0.3,
    memoryReserveBytes: GiB,
    jobMemoryBytes: GiB,
  }),
  balanced: Object.freeze({
    cpuShare: 0.5,
    busyLimit: 0.8,
    memoryReserveRatio: 0.25,
    memoryReserveBytes: GiB,
    jobMemoryBytes: GiB,
  }),
  dedicated: Object.freeze({
    cpuShare: 0.8,
    busyLimit: 0.9,
    memoryReserveRatio: 0.15,
    memoryReserveBytes: 2 * GiB,
    jobMemoryBytes: GiB,
  }),
});

export function localResourceAdmission(mode, snapshot) {
  if (!Object.hasOwn(modes, mode)) throw Error("LOCAL_RESOURCE_MODE_INVALID");
  const policy = modes[mode];
  const {
    cpuCount,
    loadPerCpu,
    totalMemoryBytes,
    freeMemoryBytes,
    freeDiskBytes,
    activeJobs,
    licensedCapacity,
    windowsCpu,
  } = snapshot;
  const numbers = [
    cpuCount,
    loadPerCpu,
    totalMemoryBytes,
    freeMemoryBytes,
    freeDiskBytes,
    activeJobs,
    licensedCapacity,
  ];
  const result = (reason, effectiveSlots = 0) => ({
    mode,
    reason,
    effectiveSlots,
    admissionOnly: true,
  });
  if (
    numbers.some((value) => !Number.isFinite(value) || value < 0) ||
    !Number.isSafeInteger(cpuCount) ||
    cpuCount < 1 ||
    !Number.isSafeInteger(activeJobs) ||
    !Number.isSafeInteger(licensedCapacity) ||
    totalMemoryBytes <= 0 ||
    freeMemoryBytes > totalMemoryBytes
  )
    return result("RESOURCE_SAMPLE_INVALID");
  if (licensedCapacity === 0) return result("NO_AVAILABLE_CAPACITY");
  if (freeDiskBytes < GiB) return result("DISK_RESERVE");
  const reserve = Math.max(
    policy.memoryReserveBytes,
    totalMemoryBytes * policy.memoryReserveRatio,
  );
  const extraMemorySlots = Math.floor(
    Math.max(0, freeMemoryBytes - reserve) / policy.jobMemoryBytes,
  );
  if (extraMemorySlots === 0) return result("MEMORY_RESERVE");
  if (
    windowsCpu !== undefined &&
    (windowsCpu?.state !== "MEASURED" ||
      !Number.isFinite(windowsCpu.busyRatio) ||
      windowsCpu.busyRatio < 0 ||
      windowsCpu.busyRatio > 1)
  )
    return result("CPU_SAMPLE_PENDING");
  const busy = windowsCpu?.busyRatio ?? loadPerCpu;
  if (busy >= policy.busyLimit) return result("CPU_PRESSURE");
  const cpuSlots = Math.max(1, Math.floor(cpuCount * policy.cpuShare));
  return result(
    "WITHIN_RESOURCE_BUDGET",
    Math.min(licensedCapacity, cpuSlots, activeJobs + extraMemorySlots),
  );
}
