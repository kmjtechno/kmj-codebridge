// Autonomous engineering worker fleet orchestrator and runtime verifier.
// Enforces P0 #5: verifies real claim, execution, receipt, failure recovery,
// and restart persistence across all 8 required worker roles on Linux/Windows,
// and ensures non-blocking continuation while CI runs.

export const REQUIRED_WORKER_ROLES = Object.freeze([
  "coding",
  "repair",
  "qa_gate",
  "github_ci_watch",
  "local_draft",
  "release",
  "runtime_health",
  "recovery",
]);

const SHA64_RE = /^[a-f0-9]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export function evaluateWorkerFleetReadiness(workersByRole, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const maxReceiptAgeMs = options.maxReceiptAgeMs ?? 86400000;
  const results = {};
  const blockers = [];

  for (const role of REQUIRED_WORKER_ROLES) {
    const entry = workersByRole?.[role] ?? null;
    if (!entry || typeof entry !== "object") {
      results[role] = { ready: false, reason: "WORKER_NOT_CONFIGURED" };
      blockers.push(`${role}:WORKER_NOT_CONFIGURED`);
      continue;
    }

    if (entry.configured !== true || entry.started !== true) {
      const code =
        role === "coding" ? "CODING_WORKER_NOT_RUNNING" : "WORKER_NOT_RUNNING";
      results[role] = { ready: false, reason: code };
      blockers.push(`${role}:${code}`);
      continue;
    }

    const receipt = entry.lastVerifiedReceipt ?? null;
    const receiptValid =
      receipt &&
      typeof receipt === "object" &&
      typeof receipt.taskId === "string" &&
      receipt.taskId.length > 0 &&
      typeof receipt.receiptSha256 === "string" &&
      SHA64_RE.test(receipt.receiptSha256) &&
      typeof receipt.completedAt === "string" &&
      ISO_RE.test(receipt.completedAt) &&
      nowMs - Date.parse(receipt.completedAt) <= maxReceiptAgeMs &&
      receipt.leaseVerified === true;

    if (!receiptValid) {
      results[role] = {
        ready: false,
        reason: "WORKER_RUNTIME_RECEIPT_MISSING_OR_STALE",
      };
      blockers.push(`${role}:WORKER_RUNTIME_RECEIPT_MISSING_OR_STALE`);
      continue;
    }

    if (
      entry.restartPersisted !== true ||
      entry.failureRecoveryTested !== true
    ) {
      results[role] = {
        ready: false,
        reason: "WORKER_RECOVERY_UNVERIFIED",
      };
      blockers.push(`${role}:WORKER_RECOVERY_UNVERIFIED`);
      continue;
    }

    results[role] = {
      ready: true,
      reason: null,
      taskId: receipt.taskId,
      receiptSha256: receipt.receiptSha256,
    };
  }

  return {
    allWorkersReady: blockers.length === 0,
    readyCount: REQUIRED_WORKER_ROLES.length - blockers.length,
    requiredCount: REQUIRED_WORKER_ROLES.length,
    results,
    blockers,
  };
}

export function selectNonBlockingContinuation(state = {}) {
  const ciPending = Boolean(state.ciPending);
  const readyTasks = Array.isArray(state.readyIndependentTasks)
    ? state.readyIndependentTasks
    : [];
  const availableSlots = Math.max(0, Number(state.availableSlots ?? 0));

  if (readyTasks.length > 0 && availableSlots > 0) {
    const dispatch = readyTasks.slice(0, availableSlots);
    return {
      action: "CONTINUE_INDEPENDENT_ENGINEERING",
      passiveCiWait: false,
      dispatchedTaskIds: dispatch.map((t) => String(t.id ?? t)),
      ciPending,
    };
  }

  return {
    action: ciPending ? "WAIT_FOR_CI_ONLY_NO_READY_WORK" : "IDLE",
    passiveCiWait: ciPending && readyTasks.length === 0,
    dispatchedTaskIds: [],
    ciPending,
  };
}
