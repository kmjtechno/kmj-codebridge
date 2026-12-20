import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { redact } from "./jobs.js";
import { normalizeModelReceipt } from "./model-attribution.js";
import {
  compileMissionSpec,
  missionSpecConvergence,
  missionSpecHandoff,
} from "./mission-spec.js";

const PROJECT = /^[A-Za-z0-9_-]{1,64}$/;
const KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
const STATES = new Set(["queued", "running", "waiting", ...TERMINAL]);
const MISSION_TASK_KEY = /^[A-Za-z0-9._-]{1,64}$/;
const AI_BUDGETS = new Set(["economical", "balanced", "maximum_assurance"]);
// Human-readable worker/session labels may include a bounded slash or #
// (e.g. Claude Code/P720 #1); they are metadata, never file paths or keys.
const HOLDER = /^[A-Za-z0-9._:@\/# -]{1,96}$/;
export const DEFAULT_LEASE_MS = 30 * 60 * 1000;
const MIN_LEASE_MS = 60 * 1000;
const MAX_LEASE_MS = 24 * 60 * 60 * 1000;
const MAX_MISSION_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const CI_REPAIR_KEY = /^auto-repair:[A-Za-z0-9_-]{1,40}:[a-f0-9]{40}$/;
const MAX_CI_REPAIR_ADMISSIONS = 4096;

// Independent of bounded task retention. A completed repair that has been
// pruned must never authorize automatic replay of the same source/recipe.
function validCiRepairAdmissions(admissions, tasks) {
  if (admissions === undefined) return true;
  if (
    !Array.isArray(admissions) ||
    admissions.length > MAX_CI_REPAIR_ADMISSIONS
  )
    return false;
  const keys = new Set();
  const ids = new Set();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const entry of admissions) {
    if (
      !entry ||
      Object.keys(entry).length !== 3 ||
      typeof entry.project !== "string" ||
      !PROJECT.test(entry.project) ||
      typeof entry.key !== "string" ||
      !CI_REPAIR_KEY.test(entry.key) ||
      typeof entry.taskId !== "string" ||
      !/^[a-f0-9-]{36}$/.test(entry.taskId) ||
      keys.has(entry.project + ":" + entry.key) ||
      ids.has(entry.taskId)
    )
      return false;
    const task = byId.get(entry.taskId);
    if (task && (task.project !== entry.project || task.key !== entry.key))
      return false;
    keys.add(entry.project + ":" + entry.key);
    ids.add(entry.taskId);
  }
  return true;
}

const CI_PENDING = new Set([
  "queued",
  "in_progress",
  "requested",
  "waiting",
  "pending",
]);
const CI_CONCLUSIONS = new Set([
  "success",
  "failure",
  "neutral",
  "cancelled",
  "skipped",
  "timed_out",
  "action_required",
  "stale",
  "startup_failure",
]);

function validMissionCiObservation(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const fields = [
    "repository",
    "branch",
    "number",
    "base",
    "head",
    "policyDigest",
    "runId",
    "runAttempt",
    "status",
    "conclusion",
    "observedAt",
  ];
  return (
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key)) &&
    value.repository === "kmjtechno/kmj-codebridge" &&
    typeof value.branch === "string" &&
    /^integration\/mission-[A-Za-z0-9_-]{1,80}$/.test(value.branch) &&
    Number.isSafeInteger(value.number) &&
    value.number > 0 &&
    typeof value.base === "string" &&
    /^[a-f0-9]{40}$/.test(value.base) &&
    typeof value.head === "string" &&
    /^[a-f0-9]{40}$/.test(value.head) &&
    typeof value.policyDigest === "string" &&
    /^[a-f0-9]{64}$/.test(value.policyDigest) &&
    Number.isSafeInteger(value.runId) &&
    value.runId > 0 &&
    Number.isSafeInteger(value.runAttempt) &&
    value.runAttempt > 0 &&
    Number.isSafeInteger(value.observedAt) &&
    value.observedAt >= 0 &&
    (value.status === "completed"
      ? CI_CONCLUSIONS.has(value.conclusion)
      : CI_PENDING.has(value.status) && value.conclusion === null)
  );
}

function cleanText(value, max) {
  if (typeof value !== "string") fail("INVALID_AUTOPILOT_TEXT");
  return redact(value).slice(0, max);
}

function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function missionTaskId(mission, key) {
  return Object.hasOwn(mission.taskIds, key) ? mission.taskIds[key] : null;
}

function validTerminalTaskSnapshot(snapshot, mission) {
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot) ||
    Object.keys(snapshot).length !== 4 ||
    !Object.keys(snapshot).every((key) =>
      ["id", "state", "result", "checkpoint"].includes(key),
    ) ||
    typeof snapshot.id !== "string" ||
    snapshot.id.length < 1 ||
    snapshot.id.length > 128 ||
    !mission.taskSpecs.some(
      (spec) =>
        typeof spec?.key === "string" &&
        missionTaskId(mission, spec.key) === snapshot.id,
    ) ||
    !TERMINAL.has(snapshot.state) ||
    typeof snapshot.result !== "string" ||
    snapshot.result.length > 8192
  )
    return false;
  const checkpoint = snapshot.checkpoint;
  if (checkpoint === null) return true;
  if (
    !checkpoint ||
    typeof checkpoint !== "object" ||
    Array.isArray(checkpoint) ||
    !Object.keys(checkpoint).every((key) =>
      ["summary", "next", "at", "modelUsage"].includes(key),
    ) ||
    typeof checkpoint.summary !== "string" ||
    checkpoint.summary.length > 8192 ||
    typeof checkpoint.next !== "string" ||
    checkpoint.next.length > 8192 ||
    typeof checkpoint.at !== "string" ||
    checkpoint.at.length > 64 ||
    !Number.isFinite(Date.parse(checkpoint.at))
  )
    return false;
  try {
    normalizeModelReceipt(checkpoint.modelUsage);
    return true;
  } catch {
    return false;
  }
}

function terminalSnapshotBytes(missions) {
  let bytes = 0;
  for (const mission of missions) {
    if (mission.terminalTaskSnapshots === undefined) continue;
    bytes += Buffer.byteLength(JSON.stringify(mission.terminalTaskSnapshots));
    if (bytes > MAX_MISSION_SNAPSHOT_BYTES) fail("CORRUPT_AUTOPILOT_STATE");
  }
  return bytes;
}

export class AutopilotJournal {
  constructor(
    dir,
    {
      maxTasks = 500,
      maxAttempts = 10,
      leaseMs = DEFAULT_LEASE_MS,
      now = Date.now,
    } = {},
  ) {
    this.dir = dir;
    this.maxTasks = maxTasks;
    this.maxAttempts = maxAttempts;
    // A claim is a time-bounded lease, so a chat or worker that disconnects
    // cannot hold a task in `running` forever. Checkpoints renew it.
    this.leaseMs = Math.min(MAX_LEASE_MS, Math.max(MIN_LEASE_MS, leaseMs));
    this.now = now;
    this.file = path.join(dir, "state.json");
    this.needsMigration = false;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.state = this.load();
    this.changeListeners = new Set();

    let recovered = false;
    const exhausted = [];
    for (const task of this.state.tasks) {
      if (task.state !== "running") continue;
      delete task.lease;
      task.recoveries = (task.recoveries ?? 0) + 1;
      task.updatedAt = new Date().toISOString();
      if (task.attempts >= this.maxAttempts) {
        task.state = "failed";
        task.result = `gave up after ${task.attempts} attempts`;
        task.lastReason = "max_attempts_exceeded";
        exhausted.push(task);
      } else {
        task.state = "queued";
        task.lastReason = "agent_restart";
      }
      recovered = true;
    }
    for (const task of exhausted) this.failDependents(task, "failed");
    if (recovered || this.needsMigration) this.persist();
    // A crash between persisting the mission, its task, and its task-ID
    // mapping must not require a second mission_compile request. The same
    // deterministic task key reconciles an already-persisted orphan task.
    for (const mission of this.state.missions) {
      if (mission.taskSpecs.every((spec) => missionTaskId(mission, spec.key)))
        continue;
      try {
        this.materializeMission(mission);
      } catch (error) {
        // Capacity and missing live prerequisites leave the mission
        // incomplete, without authorizing new tasks from historical snapshots.
        // Preserve startup for independent work; explicit compile still
        // rejects missing dependencies. Other errors remain fail closed.
        if (
          error?.code !== "AUTOPILOT_JOURNAL_FULL" &&
          error?.code !== "AUTOPILOT_DEPENDENCY_NOT_FOUND"
        )
          throw error;
      }
    }
  }

  #stateFile() {
    try {
      const stat = fs.lstatSync(this.file, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n) fail("CORRUPT_AUTOPILOT_STATE");
      return stat;
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
  }

  #sameFile(before, after) {
    if (before === null || after === null) return before === after;
    return (
      before.dev === after.dev &&
      before.ino === after.ino &&
      before.size === after.size &&
      before.mode === after.mode &&
      before.nlink === after.nlink &&
      before.mtimeNs === after.mtimeNs &&
      before.ctimeNs === after.ctimeNs
    );
  }

  load() {
    const before = this.#stateFile();
    if (before === null) return { version: 2, tasks: [], missions: [] };
    let state;
    let fd;
    try {
      fd = fs.openSync(
        this.file,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
      );
      if (!this.#sameFile(before, fs.fstatSync(fd, { bigint: true })))
        fail("CORRUPT_AUTOPILOT_STATE");
      state = JSON.parse(fs.readFileSync(fd, "utf8"));
      if (
        !this.#sameFile(before, fs.fstatSync(fd, { bigint: true })) ||
        !this.#sameFile(before, this.#stateFile())
      )
        fail("CORRUPT_AUTOPILOT_STATE");
    } catch {
      fail("CORRUPT_AUTOPILOT_STATE");
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    const validTasks =
      Array.isArray(state?.tasks) &&
      state.tasks.length <= this.maxTasks &&
      state.tasks.every(
        (task) =>
          task &&
          typeof task.id === "string" &&
          PROJECT.test(task.project ?? "") &&
          KEY.test(task.key ?? "") &&
          STATES.has(task.state) &&
          Array.isArray(task.dependsOn),
      );
    if (!validTasks) fail("CORRUPT_AUTOPILOT_STATE");

    if (state.version === 1) {
      this.needsMigration = true;
      return { version: 2, tasks: state.tasks, missions: [] };
    }

    if (
      state.version !== 2 ||
      !Array.isArray(state.missions) ||
      state.missions.length > 200 ||
      state.missions.some(
        (mission) =>
          !mission ||
          typeof mission.id !== "string" ||
          !PROJECT.test(mission.project ?? "") ||
          !KEY.test(mission.key ?? "") ||
          typeof mission.fingerprint !== "string" ||
          !Array.isArray(mission.acceptanceCriteria) ||
          !Array.isArray(mission.taskSpecs) ||
          typeof mission.taskIds !== "object" ||
          mission.taskIds === null ||
          !Array.isArray(mission.evidence),
      )
    )
      fail("CORRUPT_AUTOPILOT_STATE");
    for (const mission of state.missions) {
      if (mission.specification !== undefined) {
        try {
          const spec = compileMissionSpec(mission.specification);
          if (
            spec.revision !== mission.specification.revision ||
            spec.project !== mission.project ||
            spec.goal !== mission.objective ||
            JSON.stringify(spec.criteria) !==
              JSON.stringify(mission.acceptanceCriteria) ||
            spec.tasks.length !== mission.taskSpecs.length ||
            spec.tasks.some((task) => {
              const stored = mission.taskSpecs.find(
                (entry) => entry.key === task.key,
              );
              return (
                !stored ||
                stored.objective !== task.objective ||
                JSON.stringify([...stored.dependsOn].sort()) !==
                  JSON.stringify(task.dependsOn)
              );
            })
          )
            fail("CORRUPT_AUTOPILOT_STATE");
        } catch {
          fail("CORRUPT_AUTOPILOT_STATE");
        }
      }
      if (
        mission.ciObservation !== undefined &&
        !validMissionCiObservation(mission.ciObservation)
      )
        fail("CORRUPT_AUTOPILOT_STATE");
      if (mission.terminalTaskSnapshots === undefined) continue;
      const snapshots = mission.terminalTaskSnapshots;
      if (
        !Array.isArray(snapshots) ||
        snapshots.length > Math.min(50, mission.taskSpecs.length) ||
        new Set(snapshots.map((snapshot) => snapshot?.id)).size !==
          snapshots.length ||
        snapshots.some(
          (snapshot) => !validTerminalTaskSnapshot(snapshot, mission),
        ) ||
        snapshots.some((snapshot) =>
          state.tasks.some(
            (task) =>
              task.project === mission.project && task.id === snapshot.id,
          ),
        )
      )
        fail("CORRUPT_AUTOPILOT_STATE");
    }
    terminalSnapshotBytes(state.missions);
    if (!validCiRepairAdmissions(state.ciRepairAdmissions, state.tasks))
      fail("CORRUPT_AUTOPILOT_STATE");
    return state;
  }

  persist() {
    // The agent owns the state writer lock. Never use a predictable temp
    // path or replace a linked journal; preserve the old bytes on rejection.
    const before = this.#stateFile();
    const tmp = path.join(this.dir, ".state." + randomUUID() + ".tmp");
    let created = false;
    try {
      const fd = fs.openSync(
        tmp,
        fs.constants.O_WRONLY |
          fs.constants.O_CREAT |
          fs.constants.O_EXCL |
          (fs.constants.O_NOFOLLOW || 0),
        0o600,
      );
      created = true;
      try {
        fs.writeFileSync(fd, JSON.stringify(this.state));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      if (!this.#sameFile(before, this.#stateFile()))
        fail("CORRUPT_AUTOPILOT_STATE");
      fs.renameSync(tmp, this.file);
      created = false;
      if (process.platform !== "win32") {
        const dirfd = fs.openSync(this.dir, "r");
        try {
          fs.fsyncSync(dirfd);
        } finally {
          fs.closeSync(dirfd);
        }
      }
    } finally {
      if (created) {
        try {
          fs.unlinkSync(tmp);
        } catch (error) {
          if (error?.code !== "ENOENT") throw error;
        }
      }
    }
    // Notify local approved workers only after durable journal commit.
    // Microtasks prevent reentrant task claims during a state transition.
    for (const listener of this.changeListeners)
      queueMicrotask(() => {
        if (this.changeListeners.has(listener)) listener();
      });
  }

  subscribe(listener) {
    if (typeof listener !== "function") fail("INVALID_AUTOPILOT_LISTENER");
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  // The lease token is a fencing token returned only to the claimant; other
  // readers see who holds a task and until when, never the token itself.
  public(task) {
    const { lease, leasedEver: _leasedEver, ...rest } = structuredClone(task);
    if (lease)
      rest.lease = { holder: lease.holder, expiresAt: lease.expiresAt };
    return rest;
  }

  leaseExpired(task, current = this.now()) {
    return (
      task.state === "running" &&
      task.lease !== undefined &&
      Date.parse(task.lease.expiresAt) <= current
    );
  }

  // Return running tasks whose lease expired to the queue (or fail them once
  // attempts are exhausted). Tasks claimed before leases existed have no lease
  // and keep the previous restart-only recovery.
  expireLeases(project) {
    const current = this.now();
    const exhausted = [];
    let changed = false;
    for (const task of this.state.tasks) {
      if (task.project !== project || !this.leaseExpired(task, current))
        continue;
      delete task.lease;
      task.recoveries = (task.recoveries ?? 0) + 1;
      task.updatedAt = new Date(current).toISOString();
      if (task.attempts >= this.maxAttempts) {
        task.state = "failed";
        task.result = `gave up after ${task.attempts} attempts`;
        task.lastReason = "max_attempts_exceeded";
        exhausted.push(task);
      } else {
        task.state = "queued";
        task.lastReason = "lease_expired";
      }
      changed = true;
    }
    for (const task of exhausted) this.failDependents(task, "failed");
    return changed;
  }

  // A task that has ever been claimed under lease-aware code must present a
  // matching token on every running-state operation: a missing token is
  // exactly as unsafe as a stale one, because it would let a second holder
  // (or the original holder after its lease expired and was re-claimed)
  // silently overwrite another holder's checkpoint or result.
  //
  // Compatibility is preserved only for a genuinely legacy task: one still
  // `running` from before this feature existed, whose claim() therefore
  // never set `leasedEver`. Such a task has no lease and no fencing to
  // enforce; it keeps the previous (pre-lease) behavior until it next
  // transitions through claim(), after which it is fenced like any other.
  assertLease(task, leaseToken) {
    if (!task.leasedEver) return;
    if (
      typeof leaseToken !== "string" ||
      task.lease?.token !== leaseToken ||
      !Number.isFinite(Date.parse(task.lease.expiresAt)) ||
      Date.parse(task.lease.expiresAt) <= this.now()
    )
      fail("AUTOPILOT_LEASE_LOST");
  }

  get(id, project) {
    const task = this.state.tasks.find(
      (candidate) => candidate.id === id && candidate.project === project,
    );
    if (!task) fail("AUTOPILOT_TASK_NOT_FOUND");
    return task;
  }

  pruneTerminalForSpace(incomingDependencies = []) {
    if (this.state.tasks.length < this.maxTasks) return;
    // Account for retained history only when pruning is needed, not on
    // ordinary claims/checkpoints. Candidate append costs are incremental.
    const snapshotBudget = {
      bytes: terminalSnapshotBytes(this.state.missions),
    };
    const protectedIds = new Set([
      ...incomingDependencies,
      ...this.state.tasks
        .filter((task) => !TERMINAL.has(task.state))
        .flatMap((task) => task.dependsOn),
    ]);
    // A mission can run out of space partway through materialization. Its
    // existing prerequisites must survive until the remaining child tasks
    // are admitted; terminal snapshots are status evidence, not runnable DAG
    // entries. Fully materialized missions do not pin journal capacity.
    for (const mission of this.state.missions) {
      for (const spec of mission.taskSpecs) {
        if (missionTaskId(mission, spec.key)) continue;
        for (const dependency of spec.dependsOn) {
          const id = missionTaskId(mission, dependency);
          if (id) protectedIds.add(id);
        }
      }
    }
    const removable = this.state.tasks
      .filter((task) => TERMINAL.has(task.state) && !protectedIds.has(task.id))
      .sort(
        (a, b) =>
          a.updatedAt.localeCompare(b.updatedAt) ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.id.localeCompare(b.id),
      );
    for (const task of removable) {
      if (this.state.tasks.length < this.maxTasks) break;
      const index = this.state.tasks.findIndex(
        (candidate) => candidate.id === task.id,
      );
      if (index >= 0) {
        if (!this.preserveMissionTaskSnapshot(task, snapshotBudget)) continue;
        this.state.tasks.splice(index, 1);
      }
    }
  }

  preserveMissionTaskSnapshot(task, budget) {
    const pending = [];
    let additionalBytes = 0;
    for (const mission of this.state.missions) {
      if (
        mission.project !== task.project ||
        !mission.taskSpecs.some(
          (spec) => missionTaskId(mission, spec.key) === task.id,
        )
      )
        continue;
      const snapshot = structuredClone({
        id: task.id,
        state: task.state,
        result: task.result,
        checkpoint: task.checkpoint ?? null,
      });
      if (!validTerminalTaskSnapshot(snapshot, mission))
        fail("CORRUPT_AUTOPILOT_STATE");
      const snapshots = mission.terminalTaskSnapshots;
      if (
        (snapshots?.length ?? 0) >= Math.min(50, mission.taskSpecs.length) ||
        snapshots?.some((entry) => entry.id === task.id)
      )
        fail("CORRUPT_AUTOPILOT_STATE");
      // Include array brackets for a new snapshot list, or the separator
      // for an existing nonempty list. Never truncate terminal evidence.
      additionalBytes +=
        Buffer.byteLength(JSON.stringify(snapshot)) +
        (snapshots === undefined ? 2 : snapshots.length > 0 ? 1 : 0);
      if (budget.bytes + additionalBytes > MAX_MISSION_SNAPSHOT_BYTES)
        return false;
      pending.push({ mission, snapshot });
    }
    // Commit all linked mission snapshots together only after the entire
    // append fits. A skipped candidate leaves memory and disk unchanged.
    for (const { mission, snapshot } of pending) {
      mission.terminalTaskSnapshots ??= [];
      mission.terminalTaskSnapshots.push(snapshot);
    }
    budget.bytes += additionalBytes;
    return true;
  }

  enqueue(
    { project, key, objective, priority = 0, dependsOn = [] },
    { retainCiRepair = false } = {},
  ) {
    if (!PROJECT.test(project) || !KEY.test(key))
      fail("INVALID_AUTOPILOT_TASK");
    if (
      !Number.isInteger(priority) ||
      priority < -100 ||
      priority > 100 ||
      !Array.isArray(dependsOn) ||
      dependsOn.length > 20 ||
      dependsOn.some((id) => typeof id !== "string")
    )
      fail("INVALID_AUTOPILOT_TASK");

    const normalized = {
      project,
      key,
      objective: cleanText(objective, 8192),
      priority,
      dependsOn: [...new Set(dependsOn)],
    };
    const fp = fingerprint(normalized);
    // Internal worker-only option, never a gateway argument. Store the
    // admission in the same atomic journal write as the task, not after it.
    if (retainCiRepair && (!CI_REPAIR_KEY.test(key) || dependsOn.length))
      fail("INVALID_CI_REPAIR_ADMISSION");
    const retained = retainCiRepair
      ? this.state.ciRepairAdmissions?.find(
          (entry) => entry.project === project && entry.key === key,
        )
      : null;
    if (retained) return null;
    if (
      retainCiRepair &&
      (this.state.ciRepairAdmissions?.length ?? 0) >= MAX_CI_REPAIR_ADMISSIONS
    )
      fail("CI_REPAIR_ADMISSION_JOURNAL_FULL");
    const remember = (task) => {
      if (!retainCiRepair) return;
      this.state.ciRepairAdmissions ??= [];
      this.state.ciRepairAdmissions.push({ project, key, taskId: task.id });
    };
    const existing = this.state.tasks.find(
      (task) => task.project === project && task.key === key,
    );
    if (existing) {
      if (existing.fingerprint !== fp) fail("AUTOPILOT_IDEMPOTENCY_CONFLICT");
      if (retainCiRepair) {
        remember(existing);
        this.persist();
      }
      return this.public(existing);
    }
    let failedDependency = null;
    for (const dependency of normalized.dependsOn) {
      const found = this.state.tasks.find(
        (task) => task.id === dependency && task.project === project,
      );
      if (!found) fail("AUTOPILOT_DEPENDENCY_NOT_FOUND");
      if (found.state === "failed" || found.state === "cancelled")
        failedDependency ??= found;
    }
    // Pruning happens before admission. Preserve prerequisites of the new
    // task too, otherwise a completed parent can disappear at capacity.
    this.pruneTerminalForSpace(normalized.dependsOn);
    if (this.state.tasks.length >= this.maxTasks)
      fail("AUTOPILOT_JOURNAL_FULL");

    const now = new Date().toISOString();
    const task = {
      id: randomUUID(),
      ...normalized,
      fingerprint: fp,
      state: "queued",
      attempts: 0,
      recoveries: 0,
      checkpoint: null,
      lastReason: null,
      result: null,
      createdAt: now,
      updatedAt: now,
    };
    this.state.tasks.push(task);
    remember(task);
    // A dependency may have ended before this task was created, after the
    // original failure cascade ran. Apply that same terminal outcome now.
    if (failedDependency)
      this.failDependents(failedDependency, failedDependency.state);
    this.persist();
    return this.public(task);
  }

  projectTaskIndex(project) {
    const byId = new Map();
    for (const task of this.state.tasks) {
      if (task.project === project && !byId.has(task.id))
        byId.set(task.id, task);
    }
    return byId;
  }

  isReady(task, byId = this.projectTaskIndex(task.project)) {
    return (
      task.state === "queued" &&
      task.dependsOn.every((id) => byId.get(id)?.state === "succeeded")
    );
  }

  nextReady(project, eligible = null) {
    const byId = this.projectTaskIndex(project);
    let best = null;
    for (const task of this.state.tasks) {
      if (
        task.project !== project ||
        !this.isReady(task, byId) ||
        (eligible !== null && !eligible(this.public(task)))
      )
        continue;
      if (
        !best ||
        (best.priority - task.priority ||
          task.createdAt.localeCompare(best.createdAt) ||
          task.id.localeCompare(best.id)) < 0
      )
        best = task;
    }
    return best;
  }

  hasReady(project, eligible) {
    if (typeof eligible !== "function") fail("INVALID_AUTOPILOT_FILTER");
    // A worker first calls hasReady() and only calls claim() if it is true.
    // Recover expired leases here too: otherwise a lone expired running task
    // never becomes ready and the unattended worker can remain idle forever.
    // Existing checkpoint/fencing safeguards still prevent mutation replay.
    if (this.expireLeases(project)) this.persist();
    const byId = this.projectTaskIndex(project);
    for (const task of this.state.tasks)
      if (
        task.project === project &&
        this.isReady(task, byId) &&
        eligible(this.public(task))
      )
        return true;
    return false;
  }

  claim(project, { holder, eligible = null } = {}) {
    if (eligible !== null && typeof eligible !== "function")
      fail("INVALID_AUTOPILOT_FILTER");
    if (
      holder !== undefined &&
      (typeof holder !== "string" || !HOLDER.test(holder))
    )
      fail("INVALID_AUTOPILOT_HOLDER");
    const expired = this.expireLeases(project);
    const task = this.nextReady(project, eligible);
    if (!task) {
      if (expired) this.persist();
      return null;
    }
    const current = this.now();
    task.state = "running";
    task.attempts += 1;
    task.updatedAt = new Date(current).toISOString();
    task.lastReason = null;
    // Persists for the life of the task (never cleared by wait/complete),
    // so assertLease can always tell a lease-aware task from a genuinely
    // legacy one, even after the lease itself is released.
    task.leasedEver = true;
    task.lease = {
      token: randomUUID(),
      holder: holder ?? null,
      expiresAt: new Date(current + this.leaseMs).toISOString(),
    };
    this.persist();
    return { ...this.public(task), leaseToken: task.lease.token };
  }

  checkpoint(id, project, { summary, next, leaseToken, modelUsage }) {
    const task = this.get(id, project);
    if (task.state !== "running") fail("AUTOPILOT_TASK_NOT_RUNNING");
    this.assertLease(task, leaseToken);
    // Optional trusted CodeBridge inference provenance. Legacy/manual
    // checkpoints remain valid but cannot retroactively prove a model.
    const receipt = normalizeModelReceipt(modelUsage);
    const checkpoint = {
      summary: cleanText(summary, 8192),
      next: cleanText(next, 8192),
      at: new Date().toISOString(),
      ...(receipt ? { modelUsage: receipt } : {}),
    };
    if (task.lease)
      task.lease.expiresAt = new Date(this.now() + this.leaseMs).toISOString();
    task.checkpoint = checkpoint;
    task.updatedAt = task.checkpoint.at;
    this.persist();
    return this.public(task);
  }

  wait(id, project, reason, leaseToken) {
    const task = this.get(id, project);
    if (task.state !== "running") fail("AUTOPILOT_TASK_NOT_RUNNING");
    this.assertLease(task, leaseToken);
    const lastReason = cleanText(reason, 4096);
    delete task.lease;
    task.state = "waiting";
    task.lastReason = lastReason;
    task.updatedAt = new Date().toISOString();
    this.persist();
    return this.public(task);
  }

  resume(id, project) {
    const task = this.get(id, project);
    if (task.state !== "waiting") fail("AUTOPILOT_TASK_NOT_WAITING");
    task.state = "queued";
    task.lastReason = null;
    task.updatedAt = new Date().toISOString();
    this.persist();
    return this.public(task);
  }

  complete(id, project, { state, result, leaseToken }) {
    if (!TERMINAL.has(state)) fail("INVALID_AUTOPILOT_FINAL_STATE");
    const task = this.get(id, project);
    if (!["running", "waiting"].includes(task.state))
      fail("AUTOPILOT_TASK_NOT_ACTIVE");
    if (task.state === "running") this.assertLease(task, leaseToken);
    // Once a lease-aware worker pauses, its token is released. Finishing a
    // waiting task without resuming and claiming it would bypass fencing.
    if (task.state === "waiting" && task.leasedEver)
      fail("AUTOPILOT_TASK_NOT_RUNNING");
    const normalizedResult = cleanText(result, 8192);
    delete task.lease;
    task.state = state;
    task.result = normalizedResult;
    task.updatedAt = new Date().toISOString();
    if (state !== "succeeded") this.failDependents(task, state);
    this.persist();
    return this.public(task);
  }

  failDependents(failedTask, state) {
    const now = new Date().toISOString();
    const queue = [failedTask.id];
    const seen = new Set(queue);
    while (queue.length) {
      const id = queue.shift();
      for (const candidate of this.state.tasks) {
        if (
          candidate.project !== failedTask.project ||
          seen.has(candidate.id) ||
          TERMINAL.has(candidate.state) ||
          !candidate.dependsOn.includes(id)
        )
          continue;
        seen.add(candidate.id);
        candidate.state = "failed";
        candidate.result = `dependency ${id} ended as ${state}`;
        candidate.lastReason = "dependency_failed";
        candidate.updatedAt = now;
        queue.push(candidate.id);
      }
    }
  }

  compileMission({
    project,
    key,
    objective,
    acceptanceCriteria = [],
    requirements = {},
    tasks = [],
    ownerGates = [],
    definitionOfDone,
    aiBudget = "balanced",
    specification,
  }) {
    if (!PROJECT.test(project) || !KEY.test(key)) fail("INVALID_MISSION");
    if (
      !AI_BUDGETS.has(aiBudget) ||
      !Array.isArray(acceptanceCriteria) ||
      acceptanceCriteria.length > 30 ||
      !Array.isArray(ownerGates) ||
      ownerGates.length > 20 ||
      !Array.isArray(tasks) ||
      tasks.length < 1 ||
      tasks.length > 50
    )
      fail("INVALID_MISSION");

    const cleanList = (values, maxItems, maxChars) => {
      if (!Array.isArray(values) || values.length > maxItems)
        fail("INVALID_MISSION");
      return values.map((value) => cleanText(value, maxChars));
    };
    const normalizedRequirements = {};
    for (const name of [
      "security",
      "reliability",
      "performance",
      "documentation",
    ])
      normalizedRequirements[name] = cleanList(
        requirements?.[name] ?? [],
        20,
        512,
      );

    const normalizedTasks = tasks.map((task) => {
      if (
        !task ||
        !MISSION_TASK_KEY.test(task.key ?? "") ||
        !Array.isArray(task.dependsOn) ||
        task.dependsOn.length > 20 ||
        task.dependsOn.some(
          (dependency) => !MISSION_TASK_KEY.test(dependency),
        ) ||
        !Number.isInteger(task.priority ?? 0) ||
        (task.priority ?? 0) < -100 ||
        (task.priority ?? 0) > 100
      )
        fail("INVALID_MISSION_TASK");
      return {
        key: task.key,
        objective: cleanText(task.objective, 8192),
        priority: task.priority ?? 0,
        dependsOn: [...new Set(task.dependsOn)],
      };
    });
    const taskKeys = new Set(normalizedTasks.map((task) => task.key));
    if (taskKeys.size !== normalizedTasks.length)
      fail("DUPLICATE_MISSION_TASK");
    for (const task of normalizedTasks)
      if (
        task.dependsOn.includes(task.key) ||
        task.dependsOn.some((dependency) => !taskKeys.has(dependency))
      )
        fail("INVALID_MISSION_DEPENDENCY");

    const remaining = new Map(
      normalizedTasks.map((task) => [task.key, new Set(task.dependsOn)]),
    );
    const topological = [];
    while (remaining.size) {
      const ready = [...remaining.entries()]
        .filter(([, dependencies]) => dependencies.size === 0)
        .map(([taskKey]) => taskKey)
        .sort();
      if (!ready.length) fail("MISSION_DEPENDENCY_CYCLE");
      for (const taskKey of ready) {
        topological.push(taskKey);
        remaining.delete(taskKey);
        for (const dependencies of remaining.values())
          dependencies.delete(taskKey);
      }
    }

    const normalized = {
      project,
      key,
      objective: cleanText(objective, 8192),
      acceptanceCriteria: cleanList(acceptanceCriteria, 30, 1024),
      requirements: normalizedRequirements,
      taskSpecs: normalizedTasks,
      ownerGates: cleanList(ownerGates, 20, 1024),
      definitionOfDone: cleanText(definitionOfDone, 4096),
      aiBudget,
    };
    if (specification !== undefined) {
      const mapping = specification.taskCriteria;
      if (
        !Array.isArray(mapping) ||
        mapping.length !== normalizedTasks.length ||
        new Set(mapping.map((entry) => entry?.key)).size !== mapping.length
      )
        fail("INVALID_MISSION_SPEC");
      normalized.specification = compileMissionSpec({
        project,
        sourceSha: specification.sourceSha,
        policyDigest: specification.policyDigest,
        mode: specification.mode,
        goal: normalized.objective,
        constitution: cleanList(specification.constitution, 20, 512),
        criteria: normalized.acceptanceCriteria,
        tasks: topological.map((taskKey) => {
          const task = normalizedTasks.find((entry) => entry.key === taskKey);
          return {
            key: task.key,
            objective: task.objective,
            dependsOn: task.dependsOn,
            criteria: mapping.find((entry) => entry?.key === taskKey)?.criteria,
          };
        }),
      });
    }
    const fp = fingerprint(normalized);
    let mission = this.state.missions.find(
      (candidate) => candidate.project === project && candidate.key === key,
    );
    if (mission) {
      if (mission.fingerprint !== fp) fail("MISSION_IDEMPOTENCY_CONFLICT");
      this.materializeMission(mission, topological);
      return this.missionStatus(mission.id, project);
    }

    if (this.state.missions.length >= 200) fail("MISSION_JOURNAL_FULL");
    const now = new Date().toISOString();
    mission = {
      id: randomUUID(),
      ...normalized,
      fingerprint: fp,
      taskIds: {},
      evidence: normalized.acceptanceCriteria.map(() => null),
      createdAt: now,
      updatedAt: now,
    };
    this.state.missions.push(mission);
    this.persist();
    this.materializeMission(mission, topological);
    return this.missionStatus(mission.id, project);
  }

  materializeMission(mission, topological = null) {
    const order =
      topological ??
      (() => {
        const remaining = new Map(
          mission.taskSpecs.map((task) => [task.key, new Set(task.dependsOn)]),
        );
        const result = [];
        while (remaining.size) {
          const ready = [...remaining.entries()]
            .filter(([, dependencies]) => dependencies.size === 0)
            .map(([taskKey]) => taskKey)
            .sort();
          if (!ready.length) fail("CORRUPT_MISSION_DAG");
          for (const taskKey of ready) {
            result.push(taskKey);
            remaining.delete(taskKey);
            for (const dependencies of remaining.values())
              dependencies.delete(taskKey);
          }
        }
        return result;
      })();

    const byKey = new Map(mission.taskSpecs.map((task) => [task.key, task]));
    for (const taskKey of order) {
      if (missionTaskId(mission, taskKey)) continue;
      const spec = byKey.get(taskKey);
      const dependencyIds = spec.dependsOn.map((dependency) =>
        missionTaskId(mission, dependency),
      );
      if (dependencyIds.some((id) => !id)) fail("CORRUPT_MISSION_DAG");
      const journalKey =
        "mission:" + mission.fingerprint.slice(0, 12) + ":" + spec.key;
      const task = this.enqueue({
        project: mission.project,
        key: journalKey,
        objective: spec.objective,
        priority: spec.priority,
        dependsOn: dependencyIds,
      });
      Object.defineProperty(mission.taskIds, taskKey, {
        value: task.id,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      mission.updatedAt = new Date().toISOString();
      this.persist();
    }
  }

  getMission(id, project) {
    const mission = this.state.missions.find(
      (candidate) => candidate.id === id && candidate.project === project,
    );
    if (!mission) fail("MISSION_NOT_FOUND");
    return mission;
  }

  // A task whose key only resembles a mission is not a materialized mission
  // task. Reject spoofed keys, changed objectives and dependencies before
  // any autonomous coding model is asked to process project source.
  isCompiledMissionTask(project, task) {
    if (
      !task ||
      task.project !== project ||
      typeof task.id !== "string" ||
      typeof task.key !== "string" ||
      typeof task.objective !== "string" ||
      !Array.isArray(task.dependsOn)
    )
      return false;
    const stored = this.projectTaskIndex(project).get(task.id);
    if (
      !stored ||
      stored.key !== task.key ||
      stored.objective !== task.objective ||
      JSON.stringify(stored.dependsOn) !== JSON.stringify(task.dependsOn)
    )
      return false;
    return this.state.missions.some(
      (mission) =>
        mission.project === project &&
        task.key.startsWith(
          "mission:" + mission.fingerprint.slice(0, 12) + ":",
        ) &&
        mission.taskSpecs.some((spec) => {
          if (
            missionTaskId(mission, spec.key) !== task.id ||
            task.key !==
              "mission:" + mission.fingerprint.slice(0, 12) + ":" + spec.key ||
            task.objective !== spec.objective
          )
            return false;
          const expectedDeps = spec.dependsOn.map((key) =>
            missionTaskId(mission, key),
          );
          return (
            expectedDeps.every((id) => typeof id === "string") &&
            JSON.stringify(expectedDeps) === JSON.stringify(task.dependsOn)
          );
        }),
    );
  }

  // Read the canonical task mapping, not caller-supplied prompt metadata.
  missionTaskSpecHandoff(project, task) {
    if (!this.isCompiledMissionTask(project, task))
      fail("MISSION_SPEC_TASK_MISMATCH");
    const mission = this.state.missions.find(
      (entry) =>
        entry.project === project &&
        entry.taskSpecs.some(
          (spec) => missionTaskId(entry, spec.key) === task.id,
        ),
    );
    if (!mission) fail("MISSION_SPEC_TASK_MISMATCH");
    if (!mission.specification) return null;
    const key = mission.taskSpecs.find(
      (spec) => missionTaskId(mission, spec.key) === task.id,
    ).key;
    return missionSpecHandoff(
      mission.specification,
      key,
      mission.specification.revision,
    );
  }

  // Internal authenticated worker observation only. Persist one PR identity
  // per mission; head/base/policy changes replace rather than carry forward
  // the previous run result. No stored observation is merge/sign authority.
  recordMissionCiObservation(id, project, value) {
    const mission = this.getMission(id, project);
    if (!validMissionCiObservation(value))
      fail("INVALID_MISSION_CI_OBSERVATION");
    const previous = mission.ciObservation;
    if (previous) {
      if (
        previous.repository !== value.repository ||
        previous.branch !== value.branch ||
        previous.number !== value.number
      )
        fail("MISSION_CI_CANDIDATE_CONFLICT");
      const sameCandidate =
        previous.base === value.base &&
        previous.head === value.head &&
        previous.policyDigest === value.policyDigest;
      // GitHub run IDs form a high-water mark for this fixed PR/workflow.
      // A new head, base or policy needs a newer run, not a relabelled
      // observation from an earlier candidate. Terminal results cannot
      // regress within the same attempt. A genuine rerun has a new attempt.
      if (
        value.observedAt < previous.observedAt ||
        value.runId < previous.runId ||
        (value.runId === previous.runId &&
          (!sameCandidate ||
            value.runAttempt < previous.runAttempt ||
            (value.runAttempt === previous.runAttempt &&
              previous.status === "completed" &&
              (value.status !== "completed" ||
                value.conclusion !== previous.conclusion))))
      )
        fail("MISSION_CI_OBSERVATION_STALE");
      if (sameCandidate && fingerprint(previous) === fingerprint(value))
        return structuredClone(previous);
    }
    mission.ciObservation = structuredClone(value);
    mission.updatedAt = new Date().toISOString();
    this.persist();
    return structuredClone(mission.ciObservation);
  }

  missionStatus(id, project) {
    const mission = this.getMission(id, project);
    const byId = this.projectTaskIndex(project);
    // Terminal mission outcomes outlive the bounded runnable-task journal.
    // Missing legacy records without a snapshot remain unverified.
    const terminalById = new Map(
      (mission.terminalTaskSnapshots ?? []).map((task) => [task.id, task]),
    );
    const tasks = mission.taskSpecs.map((spec) => {
      const taskId = missionTaskId(mission, spec.key);
      const task = taskId ? byId.get(taskId) : null;
      const outcome = task ?? terminalById.get(taskId);
      return {
        key: spec.key,
        taskId,
        objective: spec.objective,
        priority: spec.priority,
        dependsOn: [...spec.dependsOn],
        state: outcome?.state ?? "pending_materialization",
        ready: task ? this.isReady(task, byId) : false,
        blockingDependencies: spec.dependsOn.filter(
          (key) =>
            (
              byId.get(missionTaskId(mission, key)) ??
              terminalById.get(missionTaskId(mission, key))
            )?.state !== "succeeded",
        ),
        result: outcome?.result ?? null,
        checkpoint: outcome?.checkpoint ?? null,
        ...(mission.specification
          ? {
              specHandoff: missionSpecHandoff(
                mission.specification,
                spec.key,
                mission.specification.revision,
              ),
            }
          : {}),
      };
    });
    const allMaterialized = tasks.every((task) => task.taskId !== null);
    const allSucceeded =
      allMaterialized && tasks.every((task) => task.state === "succeeded");
    const anyFailed = tasks.some((task) =>
      ["failed", "cancelled"].includes(task.state),
    );
    const anyWaiting = tasks.some((task) => task.state === "waiting");
    const evidenceComplete = mission.evidence.every(
      (entry) => typeof entry === "string" && entry.length > 0,
    );
    const state = anyFailed
      ? "failed"
      : allSucceeded && evidenceComplete
        ? "succeeded"
        : allSucceeded
          ? "evidence_pending"
          : anyWaiting
            ? "waiting"
            : "active";
    return structuredClone({
      id: mission.id,
      project: mission.project,
      key: mission.key,
      objective: mission.objective,
      acceptanceCriteria: mission.acceptanceCriteria,
      requirements: mission.requirements,
      ownerGates: mission.ownerGates,
      definitionOfDone: mission.definitionOfDone,
      aiBudget: mission.aiBudget,
      ...(mission.specification
        ? {
            specificationRevision: mission.specification.revision,
            specificationConvergence: missionSpecConvergence(
              mission.specification,
              tasks,
              mission.evidence,
              mission.ciObservation,
            ),
          }
        : {}),
      evidence: mission.evidence,
      ...(mission.ciObservation
        ? {
            ciObservation: {
              ...mission.ciObservation,
              historicalOnly: true,
              requiredChecksVerified: false,
              independentReviewVerified: false,
              mergeAuthorized: false,
              deploymentAuthorized: false,
            },
          }
        : {}),
      evidenceComplete,
      state,
      tasks,
      createdAt: mission.createdAt,
      updatedAt: mission.updatedAt,
    });
  }

  missionEvidence(id, project, criterionIndex, evidence) {
    const mission = this.getMission(id, project);
    if (
      !Number.isInteger(criterionIndex) ||
      criterionIndex < 0 ||
      criterionIndex >= mission.acceptanceCriteria.length
    )
      fail("MISSION_CRITERION_NOT_FOUND");
    mission.evidence[criterionIndex] = cleanText(evidence, 4096);
    mission.updatedAt = new Date().toISOString();
    this.persist();
    return this.missionStatus(id, project);
  }

  status(project, limit = 50) {
    const tasks = this.state.tasks
      .filter((task) => task.project === project)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const counts = Object.fromEntries([...STATES].map((state) => [state, 0]));
    for (const task of tasks) counts[task.state]++;
    const next = this.nextReady(project);
    return {
      counts,
      expiredRunningLeases: tasks.filter((task) => this.leaseExpired(task))
        .length,
      next: next ? this.public(next) : null,
      tasks: tasks
        .slice(0, Math.max(1, Math.min(limit, 100)))
        .map((task) => this.public(task)),
    };
  }
}
