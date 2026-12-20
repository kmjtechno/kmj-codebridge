import { gitChildEnvironment } from "./git-child-env.js";
import { execFileSync } from "node:child_process";
import { waitForTaskChange } from "./autopilot-continuation.js";

const GATE_TASK =
  /^auto-gate:([A-Za-z0-9_-]{1,64}):([a-f0-9]{40})(?::([A-Za-z0-9][A-Za-z0-9_-]{0,47}))?$/;
const TERMINAL = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);
const ACTIVE = new Set(["queued", "running"]);

// Queueing an auto-gate task is an execution request, not just a write.
// The caller must hold both the ordinary enqueue (write) permission and
// the execute permission before this opt-in worker can run their task.
export function canQueueAutopilotGate(key, permissions) {
  return (
    typeof key === "string" &&
    Array.isArray(permissions) &&
    ((!key.startsWith("auto-gate:") &&
      !key.startsWith("auto-draft:") &&
      !key.startsWith("auto-repair:") &&
      !key.startsWith("auto-code:") &&
      !/^mission:[a-f0-9]{12}:code\./.test(key)) ||
      permissions.includes("execute"))
  );
}

// Reserve the executable mission namespace even when no recipe is currently
// configured. Future recipe enrollment must not activate write-only requests.
export function canQueueMissionTasks(tasks, permissions) {
  return (
    Array.isArray(tasks) &&
    Array.isArray(permissions) &&
    (permissions.includes("execute") ||
      tasks.every((task) => !task.key.startsWith("code.")))
  );
}

// Only explicit, administrator-allowlisted gate tasks may be executed.
// An unstructured README/roadmap task is NEVER converted into shell commands.
export function parseAutopilotGateTask(key, allowedGates) {
  const match = typeof key === "string" ? GATE_TASK.exec(key) : null;
  return match && allowedGates.includes(match[1])
    ? {
        gate: match[1],
        expectedHead: match[2],
        ...(match[3] ? { existingLaneId: match[3] } : {}),
      }
    : null;
}

export function verifyCleanGateCheckout(root, expectedHead) {
  // No shell interpolation, hooks, prompts or optional Git locks.
  const options = {
    cwd: root,
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 65536,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: gitChildEnvironment(),
  };
  const args = ["--no-optional-locks", "-c", "core.hooksPath=/dev/null"];
  const head = execFileSync(
    "git",
    [...args, "rev-parse", "--verify", "HEAD"],
    options,
  ).trim();
  if (head !== expectedHead) return false;
  const status = execFileSync(
    "git",
    // Every untracked directory still marks checkout dirty, but a bounded
    // scan must not enumerate thousands of nested generated files.
    [...args, "status", "--porcelain", "--untracked-files=normal"],
    options,
  ).trim();
  return status === "";
}

export class AutopilotGateWorker {
  constructor({
    projects,
    canStart = () => true,
    journal,
    runner,
    licenseProvider,
    checkoutClean = verifyCleanGateCheckout,
    lanes = null,
    now = Date.now,
  }) {
    this.projects = projects.filter(
      (p) => p.writable && p.autopilotGateWorker?.enabled,
    );
    this.canStart = canStart;
    this.journal = journal;
    this.runner = runner;
    this.licenseProvider = licenseProvider;
    this.checkoutClean = checkoutClean;
    this.lanes = lanes;
    this.now = now;
    this.active = new Map();
  }

  tick() {
    for (const project of this.projects) {
      const current = this.active.get(project.id);
      if (current) {
        const ownsLease = () => {
          try {
            const task = this.journal.get(current.taskId, project.id);
            if (task.state !== "running" || !task.lease) return false;
            this.journal.assertLease(task, current.leaseToken);
            return true;
          } catch (error) {
            if (
              error?.code === "AUTOPILOT_LEASE_LOST" ||
              error?.code === "AUTOPILOT_TASK_NOT_FOUND"
            )
              return false;
            throw error;
          }
        };
        let result;
        try {
          result = this.runner.get(current.jobId, project.id);
        } catch {
          result = null;
        }
        if (
          !result ||
          (!TERMINAL.has(result.state) && !ACTIVE.has(result.state))
        ) {
          // A lost/corrupt archived job receipt cannot remain an in-memory
          // active gate forever. Fence the leased task for human review and
          // NEVER retry its command automatically; an earlier job may still
          // have executed. A stale lease must not clobber a new task owner.
          try {
            if (ownsLease())
              this.journal.wait(
                current.taskId,
                project.id,
                "APPROVED_GATE_JOB_RESULT_UNAVAILABLE_REVIEW_REQUIRED",
                current.leaseToken,
              );
          } catch {
            // The journal owns durable lease recovery and fencing.
          }
          this.active.delete(project.id);
          continue;
        }
        if (TERMINAL.has(result.state)) {
          // The runner's terminal outcome releases execution tracking even
          // if journal persistence fails. It cannot authorize modifying a
          // task whose lease changed while the command was running.
          this.active.delete(project.id);
          try {
            if (!ownsLease()) continue;
            if (result.state === "succeeded" && result.exitCode === 0) {
              let existingLaneStillVerified = true;
              if (current.existingLaneId) {
                // Exit 0 is not enough if a concurrently owned worktree was
                // changed while the check ran. Revalidate exact lane, path,
                // immutable SHA and cleanliness before claiming a PASS.
                try {
                  const row = this.lanes
                    .status(project.id, project.root)
                    .lanes.find(
                      (item) => item.laneId === current.existingLaneId,
                    );
                  existingLaneStillVerified =
                    Boolean(row) &&
                    row.path === current.checkout &&
                    row.head === current.expectedHead &&
                    !row.dirty &&
                    this.checkoutClean(row.path, current.expectedHead);
                } catch {
                  existingLaneStillVerified = false;
                }
              }
              if (existingLaneStillVerified) {
                this.journal.complete(current.taskId, project.id, {
                  state: "succeeded",
                  result: "ADMIN_APPROVED_GATE_SUCCEEDED",
                  leaseToken: current.leaseToken,
                });
              } else {
                this.journal.wait(
                  current.taskId,
                  project.id,
                  "ISOLATED_GATE_EXISTING_LANE_CHANGED_REVIEW_REQUIRED",
                  current.leaseToken,
                );
              }
            } else {
              // No false success or unbounded retry. An administrator may
              // explicitly map this failed gate to one deterministic isolated
              // repair recipe. The repair worker still enforces SHA and scope.
              this.journal.wait(
                current.taskId,
                project.id,
                "ADMIN_APPROVED_GATE_FAILED_REVIEW_REQUIRED",
                current.leaseToken,
              );
              const recipeConfig = project.autopilotRepairWorker;
              if (recipeConfig?.enabled) {
                const candidate = Object.entries(recipeConfig.recipes).find(
                  ([, recipe]) => recipe.triggerGate === current.gate,
                );
                if (candidate) {
                  try {
                    this.journal.enqueue({
                      project: project.id,
                      key: `auto-repair:${candidate[0]}:${current.expectedHead}`,
                      objective:
                        "Auto-repair after approved quality gate failure; isolated deterministic recipe only",
                      priority: 0,
                    });
                  } catch {
                    // Failed auto-enqueue never bypasses the review-required
                    // failed gate or invents a fix completion.
                  }
                }
              }
            }
          } catch {
            // The durable journal retains its own recovery/fencing state.
            // One failed transition must not pin every project's drain.
            continue;
          }
        } else {
          // Renew only near lease expiration; no constant journal writes.
          // Lease loss never cancels or forgets the actual running command.
          try {
            if (!ownsLease()) continue;
            const task = this.journal.get(current.taskId, project.id);
            if (Date.parse(task.lease.expiresAt) - this.now() < 120_000)
              this.journal.checkpoint(current.taskId, project.id, {
                summary: "APPROVED_GATE_RUNNING",
                next: "AWAIT_JOB_RESULT",
                leaseToken: current.leaseToken,
              });
          } catch {
            continue;
          }
        }
        // If a gate finished, its completed journal state can immediately
        // release a dependency-ready successor in this same tick. A running
        // gate remains exclusive and must not dispatch a second job.
        if (this.active.has(project.id)) continue;
      }

      if (!this.canStart()) continue;
      const allowed = project.autopilotGateWorker.gates;
      if (
        !this.journal.hasReady(project.id, (task) =>
          Boolean(parseAutopilotGateTask(task.key, allowed)),
        )
      )
        continue;
      let entitlement;
      try {
        entitlement = this.licenseProvider();
        if (!entitlement.features.includes("execute")) continue;
        this.runner.maxConcurrent = entitlement.limits.concurrent_jobs;
        if (this.runner.capacity(project.root).blocked) continue;
      } catch {
        continue; // fail closed on expired license or low resources
      }

      const claimed = this.journal.claim(project.id, {
        holder: "autopilot-gate-worker",
        eligible: (task) => Boolean(parseAutopilotGateTask(task.key, allowed)),
      });
      if (!claimed) continue;
      const spec = parseAutopilotGateTask(claimed.key, allowed);
      const gate = project.gates[spec.gate];
      const pause = (reason) =>
        this.journal.wait(claimed.id, project.id, reason, claimed.leaseToken);

      if (!gate) {
        pause("APPROVED_GATE_NOT_CONFIGURED");
        continue;
      }

      try {
        let checkout = project.root;
        if (spec.existingLaneId) {
          // Reuse is a distinct administrator-approved execution scope. The
          // task key never supplies a path, Git ref, gate command or grant.
          // A populated lane pool is not permission to select someone else's
          // worktree. No create, cleanup, checkout or force is attempted.
          const reuse = project.autopilotGateWorker.existingLaneReuse;
          if (
            project.autopilotGateWorker.isolatedWorktree !== true ||
            !this.lanes ||
            !reuse?.laneIds.includes(spec.existingLaneId) ||
            !reuse.gates.includes(spec.gate)
          ) {
            pause("ISOLATED_GATE_EXISTING_LANE_NOT_APPROVED");
            continue;
          }
          // Lane reuse deliberately has a separate owner attestation from
          // general gate execute rights and coding-verification rights.
          // The command is an administrator-controlled immutable profile;
          // no caller-provided shell, path or mutating recipe is accepted.
          if (gate.autopilotExistingLaneSafe !== true) {
            pause("ISOLATED_GATE_EXISTING_LANE_UNSAFE_COMMAND");
            continue;
          }
          // WorktreeLanes.status verifies each private lane's Git linkage,
          // project root, head and dirty status before returning a path.
          // Unlike prepare(), no source checkout HEAD match is demanded:
          // the verified approved detached lane is the explicit SHA witness.
          const rows = this.lanes.status(project.id, project.root).lanes;
          const lane = rows.find((row) => row.laneId === spec.existingLaneId);
          if (
            !lane ||
            lane.head !== spec.expectedHead ||
            lane.dirty ||
            !this.checkoutClean(lane.path, spec.expectedHead)
          ) {
            pause("ISOLATED_GATE_EXISTING_LANE_UNVERIFIED");
            continue;
          }
          checkout = lane.path;
        } else if (project.autopilotGateWorker.isolatedWorktree === true) {
          // Default isolated mode retains exact source HEAD and bounded new
          // lane creation with all existing worktree and quota protections.
          if (!this.lanes) {
            pause("ISOLATED_GATE_WORKTREE_UNAVAILABLE");
            continue;
          }
          const lane = this.lanes.prepare(
            project.id,
            project.root,
            `autogate_${spec.expectedHead.slice(0, 24)}`,
            spec.expectedHead,
          );
          if (lane.dirty || !this.checkoutClean(lane.path, spec.expectedHead)) {
            pause("ISOLATED_GATE_WORKTREE_DIRTY_REVIEW_REQUIRED");
            continue;
          }
          checkout = lane.path;
        } else if (!this.checkoutClean(project.root, spec.expectedHead)) {
          pause("GIT_HEAD_CHANGED_OR_WORKTREE_DIRTY");
          continue;
        }
        // Check the selected execution filesystem, not just the source root.
        // The approved project gate still has its original finite job limits.
        if (this.runner.capacity(checkout).blocked) {
          pause("ISOLATED_GATE_CAPACITY_BLOCKED");
          continue;
        }
        const job = this.runner.run({
          project: project.id,
          gate: spec.gate,
          key: `auto-gate:${claimed.id}`,
          cwd: checkout,
          command: gate.command,
          args: gate.args,
          timeoutMs: gate.timeoutMs,
        });
        // Once the runner accepts work, a failing checkpoint must not make
        // the worker report idle, pause an executing task or dispatch again.
        this.active.set(project.id, {
          taskId: claimed.id,
          jobId: job.id,
          gate: spec.gate,
          expectedHead: spec.expectedHead,
          leaseToken: claimed.leaseToken,
          checkout,
          existingLaneId: spec.existingLaneId ?? null,
        });
        this.journal.checkpoint(claimed.id, project.id, {
          summary: "APPROVED_GATE_DISPATCHED",
          next: "AWAIT_JOB_RESULT",
          leaseToken: claimed.leaseToken,
        });
      } catch {
        if (this.active.has(project.id)) continue;
        // No retry storm; an owner can inspect and explicitly resume.
        pause("APPROVED_GATE_START_FAILED_REVIEW_REQUIRED");
      }
    }
  }
}

// A real on-device bounded worker loop. Disabled by default unless explicitly
// enabled by the administrator for an approved project's known gate ids.
export function startAutopilotGateWorker(
  options,
  { intervalMs = 10_000 } = {},
) {
  if (
    !Number.isInteger(intervalMs) ||
    intervalMs < 1_000 ||
    intervalMs > 60_000
  )
    throw new Error("AUTOPILOT_GATE_INTERVAL_INVALID");
  const worker = new AutopilotGateWorker(options);
  // Default installations create no worker timer or extra background activity.
  if (worker.projects.length === 0)
    return { enabledProjects: [], isIdle: () => true, close: async () => {} };
  const controller = new AbortController();
  const loop = (async () => {
    while (!controller.signal.aborted) {
      try {
        if (options.activity) await options.activity.track(() => worker.tick());
        else worker.tick();
      } catch {
        // Stay alive without leaking task details or making unsafe guesses.
      }
      try {
        await waitForTaskChange(options.journal, intervalMs, controller.signal);
      } catch {
        break;
      }
    }
  })();
  return {
    isIdle: () => worker.active.size === 0,
    enabledProjects: worker.projects.map((p) => p.id),
    close: async () => {
      controller.abort();
      await loop;
    },
  };
}
