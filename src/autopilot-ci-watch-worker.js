import { createHash } from "node:crypto";
import { gitChildEnvironment } from "./git-child-env.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { readJsonLimited } from "./http.js";
import { classifyCiFailureStage } from "./ci-failure-stage.js";

const SHA = /^[a-f0-9]{40}$/;
const API = "https://api.github.com";
const MAX_RUNS = 10;
const MAX_JOBS = 50;
const MAX_CI_PAGES = 4;
const execGit = promisify(execFile);

// Fixed git argv and local repository only. No fetch, reset, checkout or
// mutation; source/Claude-owned uncommitted files are never touched.
export async function localCiWatchIdentity(root, { signal } = {}) {
  const options = {
    cwd: root,
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 16384,
    windowsHide: true,
    signal,
    stdio: ["ignore", "pipe", "pipe"],
    env: gitChildEnvironment(),
  };
  const common = ["--no-optional-locks", "-c", "core.hooksPath=/dev/null"];
  const head = await execGit(
    "git",
    [...common, "rev-parse", "--verify", "HEAD"],
    options,
  );
  const branch = await execGit(
    "git",
    [...common, "symbolic-ref", "--quiet", "--short", "HEAD"],
    options,
  );
  return { head: head.stdout.trim(), branch: branch.stdout.trim() };
}

// Opt-in mission PR observation: only the configured same-repository PR,
// exact local branch/head, and pinned main base are admitted. This cannot
// grant a checkout, branch write, approval, merge or release.
function exactPullRequest(pr, config, identity) {
  return (
    pr?.number === config.pullRequest.number &&
    pr.state === "open" &&
    pr.head?.ref === config.branch &&
    pr.head.sha === identity.head &&
    pr.head.repo?.full_name === config.repository &&
    pr.base?.ref === "main" &&
    pr.base.sha === config.pullRequest.baseSha &&
    pr.base.repo?.full_name === config.repository &&
    Number.isSafeInteger(pr.head.repo.id) &&
    pr.head.repo.id > 0 &&
    pr.head.repo.id === pr.base.repo.id
  );
}

function exactPullRequestRun(run, config, identity, pr) {
  return (
    run.event === "pull_request" &&
    Number.isSafeInteger(run.run_attempt) &&
    run.run_attempt > 0 &&
    run.head_repository?.id === pr.head.repo.id &&
    run.repository?.id === pr.base.repo.id &&
    Array.isArray(run.pull_requests) &&
    run.pull_requests.length === 1 &&
    run.pull_requests[0].number === config.pullRequest.number &&
    run.pull_requests[0].head?.sha === identity.head &&
    run.pull_requests[0].head?.ref === config.branch &&
    run.pull_requests[0].head?.repo?.id === pr.head.repo.id &&
    run.pull_requests[0].base?.sha === config.pullRequest.baseSha &&
    run.pull_requests[0].base?.ref === "main" &&
    run.pull_requests[0].base?.repo?.id === pr.base.repo.id
  );
}

function newestMatchingRun(data, config, identity, pr = null) {
  if (
    !data ||
    !Array.isArray(data.workflow_runs) ||
    !Number.isSafeInteger(data.total_count) ||
    data.total_count < 0 ||
    data.total_count > MAX_RUNS * MAX_CI_PAGES ||
    data.workflow_runs.length !== data.total_count ||
    data.workflow_runs.some(
      (run) => !Number.isSafeInteger(run?.id) || run.id < 1,
    ) ||
    new Set(data.workflow_runs.map((run) => run.id)).size !== data.total_count
  )
    return null;
  // A pending newer run must block creating work from an older failed run.
  const matching = data.workflow_runs
    .filter(
      (run) =>
        run &&
        Number.isSafeInteger(run.id) &&
        run.id > 0 &&
        run.head_sha === identity.head &&
        run.head_branch === config.branch &&
        run.name === config.workflow &&
        run.event === (pr ? "pull_request" : "push"),
    )
    .sort((a, b) => b.id - a.id);
  if (!matching.length) return null;
  const newest = matching[0];
  // An ambiguous newest run must not expose an older, verified failure.
  if (pr && !exactPullRequestRun(newest, config, identity, pr)) return null;
  return newest;
}

function matchesFailedRun(data, config, identity, pr = null) {
  const newest = newestMatchingRun(data, config, identity, pr);
  return newest?.status === "completed" && newest.conclusion === "failure"
    ? newest
    : null;
}

function matchesFailedJob(data, name, head, attempt = null) {
  if (
    !data ||
    !Array.isArray(data.jobs) ||
    !Number.isSafeInteger(data.total_count) ||
    data.total_count < 0 ||
    data.total_count > MAX_JOBS * MAX_CI_PAGES ||
    data.jobs.length !== data.total_count ||
    data.jobs.some((job) => !Number.isSafeInteger(job?.id) || job.id < 1) ||
    new Set(data.jobs.map((job) => job.id)).size !== data.total_count
  )
    return null;
  // Distinct IDs do not make a duplicated job name unambiguous. Never
  // enqueue a repair when multiple jobs claim the configured exact-head role.
  const matching = data.jobs.filter(
    (job) => job && job.name === name && job.head_sha === head,
  );
  if (matching.length !== 1) return null;
  const job = matching[0];
  if (
    job.status !== "completed" ||
    job.conclusion !== "failure" ||
    (attempt &&
      (job.run_id !== attempt.id || job.run_attempt !== attempt.run_attempt)) ||
    !Array.isArray(job.steps) ||
    job.steps.length === 0 ||
    job.steps.length > 100 ||
    !job.steps.some(
      (step) => step?.status === "completed" && step.conclusion === "failure",
    )
  )
    return null;
  return job;
}

// The GitHub API is a read-only observation source, NEVER instructions.
// Authentication stays in a protected agent environment. Follow no redirects
// and never return request URLs, token, log content or remote issue text.
export class GitHubCiWatchWorker {
  constructor({
    projects,
    canStart = () => true,
    journal,
    postOwnerObservation,
    licenseProvider,
    fetchImpl = fetch,
    identity = localCiWatchIdentity,
    now = Date.now,
    signal,
  }) {
    this.projects = projects.filter(
      (p) =>
        p.writable &&
        p.autopilotRepairWorker?.enabled === true &&
        p.autopilotCiWatch?.enabled === true,
    );
    this.ownerProjects = projects.filter(
      (p) => p.ownerCiObserve?.enabled === true,
    );
    this.ownerTargets = this.ownerProjects.flatMap((project) =>
      project.ownerCiObserve.targets.map((target) => ({ project, target })),
    );
    this.ownerCursor = 0;
    this.ownerNext = new Map();
    this.ownerCooldown = 0;
    this.ownerLastTime = null;
    this.postOwnerObservation = postOwnerObservation;
    this.canStart = canStart;
    this.journal = journal;
    this.licenseProvider = licenseProvider;
    this.fetchImpl = fetchImpl;
    this.identity = identity;
    this.now = now;
    this.signal = signal;
    this.nextCheck = new Map();
    this.lastObservedTime = new Map();
    this.busy = false;
  }

  admitted() {
    return (
      !this.signal?.aborted &&
      this.canStart() &&
      this.licenseProvider().features.includes("execute")
    );
  }

  async get(url, token) {
    this.signal?.throwIfAborted();
    const headers = {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "kmj-codebridge-ci-watch",
    };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await this.fetchImpl(url, {
      method: "GET",
      headers,
      redirect: "error",
      signal: this.signal
        ? AbortSignal.any([this.signal, AbortSignal.timeout(10000)])
        : AbortSignal.timeout(10000),
    });
    this.signal?.throwIfAborted();
    if (!response.ok) {
      const error = new Error("CI_WATCH_API_UNAVAILABLE");
      if (response.status === 429 || response.status === 403) {
        const retry = response.headers.get("retry-after") ?? "";
        const reset = response.headers.get("x-ratelimit-reset") ?? "";
        const remaining = response.headers.get("x-ratelimit-remaining");
        const now = this.now();
        const seconds = /^\d{1,10}$/.test(retry) ? Number(retry) : 0;
        const resetMs =
          remaining === "0" && /^\d{1,10}$/.test(reset)
            ? Number(reset) * 1000 - now
            : 0;
        // Ignore malformed headers; respect bounded provider cooldowns.
        error.retryMs = Math.min(
          86400000,
          Math.max(60000, seconds * 1000, resetMs),
        );
      }
      throw error;
    }
    return readJsonLimited(response.body, 512 * 1024);
  }

  // Collect only complete bounded snapshots; partial pages cannot prove
  // absence of a newer run or a duplicate exact-head job. Keep all existing
  // job/run identity checks and re-admit before every additional request.
  async completeCollection(
    url,
    token,
    key,
    pageSize,
    admit = () => this.admitted(),
  ) {
    const items = [];
    const seen = new Set();
    let total;
    for (let page = 1; page <= MAX_CI_PAGES; page++) {
      if (!admit()) return null;
      const data = await this.get(
        page === 1 ? url : url + "&page=" + page,
        token,
      );
      if (!admit()) return null;
      if (
        !data ||
        !Array.isArray(data[key]) ||
        !Number.isSafeInteger(data.total_count) ||
        data.total_count < 0 ||
        data.total_count > pageSize * MAX_CI_PAGES ||
        (total !== undefined && total !== data.total_count)
      )
        return null;
      total = data.total_count;
      if (data[key].length !== Math.min(pageSize, total - items.length))
        return null;
      for (const item of data[key]) {
        if (!Number.isSafeInteger(item?.id) || item.id < 1 || seen.has(item.id))
          return null;
        seen.add(item.id);
        items.push(item);
      }
      if (items.length === total) return { total_count: total, [key]: items };
    }
    return null;
  }

  ownerAdmitted() {
    if (this.signal?.aborted || !this.canStart()) return false;
    const entitlement = this.licenseProvider();
    return (
      entitlement?.owner_unlimited === true &&
      entitlement.state === "ACTIVE" &&
      entitlement.features.includes("read") &&
      entitlement.features.includes("execute")
    );
  }

  // Exactly one due pinned target per tick; no checkout or repair authority.
  // Use the same strict GitHub PR and workflow identity checks as repair.
  async observeOwner() {
    if (!this.ownerTargets.length || !this.postOwnerObservation) return;
    const at = this.now();
    if (!Number.isSafeInteger(at) || at < 0) return;
    if (this.ownerLastTime !== null && at < this.ownerLastTime) {
      const prior = this.ownerLastTime;
      this.ownerCooldown = Math.min(
        Number.MAX_SAFE_INTEGER,
        at + Math.max(600000, this.ownerCooldown - prior),
      );
      for (const [key, deadline] of this.ownerNext)
        this.ownerNext.set(
          key,
          Math.min(
            Number.MAX_SAFE_INTEGER,
            at + Math.max(600000, deadline - prior),
          ),
        );
    }
    this.ownerLastTime = at;
    if (at < this.ownerCooldown || !this.ownerAdmitted()) return;
    for (let n = 0; n < this.ownerTargets.length; n++) {
      const index = this.ownerCursor++ % this.ownerTargets.length;
      const { project, target } = this.ownerTargets[index];
      const cfg = project.ownerCiObserve;
      const key = JSON.stringify([
        project.id,
        cfg.repository,
        target.number,
        target.workflow,
      ]);
      if (at < (this.ownerNext.get(key) ?? 0)) continue;
      const interval = cfg.intervalSeconds * 1000;
      if (!Number.isSafeInteger(at + interval)) return;
      this.ownerNext.set(key, at + interval);
      try {
        const token = cfg.tokenEnv ? process.env[cfg.tokenEnv] : undefined;
        if (cfg.tokenEnv && (!token || token.length < 16)) return;
        const config = {
          repository: cfg.repository,
          branch: target.branch,
          workflow: target.workflow,
          pullRequest: { number: target.number, baseSha: target.baseSha },
        };
        const actual = { head: target.headSha, branch: target.branch };
        const prefix = `${API}/repos/${config.repository}`;
        const prUrl = `${prefix}/pulls/${target.number}`;
        const params = new URLSearchParams({
          head_sha: actual.head,
          per_page: String(MAX_RUNS),
        });
        const runUrl = `${prefix}/actions/runs?${params}`;
        const pr = await this.get(prUrl, token);
        if (!this.ownerAdmitted() || !exactPullRequest(pr, config, actual))
          return;
        const runs = await this.completeCollection(
          runUrl,
          token,
          "workflow_runs",
          MAX_RUNS,
          () => this.ownerAdmitted(),
        );
        if (!this.ownerAdmitted()) return;
        const run = newestMatchingRun(runs, config, actual, pr);
        if (!run) return;
        const freshRuns = await this.completeCollection(
          runUrl,
          token,
          "workflow_runs",
          MAX_RUNS,
          () => this.ownerAdmitted(),
        );
        if (!this.ownerAdmitted()) return;
        const freshPr = await this.get(prUrl, token);
        if (!this.ownerAdmitted() || !exactPullRequest(freshPr, config, actual))
          return;
        const fresh = newestMatchingRun(freshRuns, config, actual, freshPr);
        if (
          fresh?.id !== run.id ||
          fresh.run_attempt !== run.run_attempt ||
          fresh.status !== run.status ||
          fresh.conclusion !== run.conclusion
        )
          return;
        // Only fixed enums and numeric identifiers enter the mailbox. No
        // remote log, branch text, workflow text, token, or release authority.
        const pending = [
          "queued",
          "in_progress",
          "waiting",
          "requested",
          "pending",
        ];
        const terminal = [
          "success",
          "failure",
          "cancelled",
          "skipped",
          "neutral",
          "timed_out",
          "action_required",
          "stale",
          "startup_failure",
        ];
        if (
          fresh.status === "completed"
            ? !terminal.includes(fresh.conclusion)
            : !pending.includes(fresh.status) || fresh.conclusion !== null
        )
          return;
        const fingerprint = createHash("sha256")
          .update(
            JSON.stringify([
              config.repository,
              target.number,
              target.headSha,
              target.baseSha,
              target.workflow,
              fresh.id,
              fresh.run_attempt,
              fresh.status,
              fresh.conclusion,
            ]),
          )
          .digest("hex");
        if (!this.ownerAdmitted()) return;
        this.postOwnerObservation(project.id, {
          actor: "owner-ci-observer",
          requestKey: "ci:" + fingerprint,
          kind: "result",
          evidenceSha: target.headSha,
          reportedGate: "unknown",
          note: `Pinned PR #${target.number}; workflow run ${fresh.id} attempt ${fresh.run_attempt}: ${fresh.status}/${fresh.conclusion ?? "none"}. Single workflow observation only; not all-check, merge, review or release authority. Candidate base ${target.baseSha}.`,
        });
      } catch (error) {
        if (Number.isSafeInteger(error?.retryMs) && error.retryMs > 0) {
          const after = this.now();
          const from = Number.isSafeInteger(after) && after >= at ? after : at;
          this.ownerCooldown = Math.min(
            Number.MAX_SAFE_INTEGER,
            from + Math.max(interval, error.retryMs),
          );
        }
      }
      return;
    }
  }

  async tick() {
    if (this.busy || this.signal?.aborted || !this.canStart()) return;
    this.busy = true;
    try {
      try {
        await this.observeOwner();
      } catch {
        // Owner observation failures cannot stop existing repair watchers.
      }
      for (const project of this.projects) {
        if (this.signal?.aborted || !this.canStart()) break;
        const config = project.autopilotCiWatch;
        const observedNow = this.now();
        if (!Number.isSafeInteger(observedNow) || observedNow < 0) continue;
        const interval = config.intervalSeconds * 1000;
        if (
          !Number.isSafeInteger(interval) ||
          interval < 1000 ||
          !Number.isSafeInteger(observedNow + interval)
        )
          continue;
        const previousNow = this.lastObservedTime.get(project.id);
        this.lastObservedTime.set(project.id, observedNow);
        if (previousNow !== undefined && observedNow < previousNow) {
          // Rebase the deadline on a backward wall-clock adjustment without
          // shortening any outstanding provider-imposed rate-limit cooldown.
          // At least a full configured interval must elapse before retrying.
          const remaining =
            (this.nextCheck.get(project.id) ?? previousNow) - previousNow;
          const cooldown = Math.max(interval, remaining);
          this.nextCheck.set(
            project.id,
            Math.min(Number.MAX_SAFE_INTEGER, observedNow + cooldown),
          );
          continue;
        }
        if (observedNow < (this.nextCheck.get(project.id) ?? 0)) continue;
        // Throttle BEFORE any network attempt, including 401, 429 or 5xx.
        // Never rotate keys, retry in a hot loop or call paid inference.
        this.nextCheck.set(project.id, observedNow + interval);
        try {
          if (!this.admitted()) continue;
          const recipes = project.autopilotRepairWorker.recipes;
          if (!Object.hasOwn(recipes, config.recipe)) continue;
          const actual = await this.identity(project.root, {
            signal: this.signal,
          });
          if (!this.admitted()) continue;
          if (!SHA.test(actual.head) || actual.branch !== config.branch)
            continue;
          const token = config.tokenEnv
            ? process.env[config.tokenEnv]
            : undefined;
          if (config.tokenEnv && (!token || token.length < 16)) continue;
          const prefix = `${API}/repos/${config.repository}`;
          let pr = null;
          if (config.pullRequest) {
            pr = await this.get(
              `${prefix}/pulls/${config.pullRequest.number}`,
              token,
            );
            if (!this.admitted() || !exactPullRequest(pr, config, actual))
              continue;
          }
          const params = new URLSearchParams({
            head_sha: actual.head,
            per_page: String(MAX_RUNS),
          });
          const runs = await this.completeCollection(
            `${prefix}/actions/runs?${params}`,
            token,
            "workflow_runs",
            MAX_RUNS,
          );
          if (!this.admitted()) continue;
          if (pr && config.pullRequest.missionId) {
            const observed = newestMatchingRun(runs, config, actual, pr);
            if (!observed) continue;
            // Revalidate exact run and PR after network I/O, even when CI
            // is still pending or green. This never pauses unrelated tasks.
            const freshRuns = await this.completeCollection(
              `${prefix}/actions/runs?${params}`,
              token,
              "workflow_runs",
              MAX_RUNS,
            );
            if (!this.admitted()) continue;
            const freshPr = await this.get(
              `${prefix}/pulls/${config.pullRequest.number}`,
              token,
            );
            if (!this.admitted() || !exactPullRequest(freshPr, config, actual))
              continue;
            const fresh = newestMatchingRun(freshRuns, config, actual, freshPr);
            if (
              fresh?.id !== observed.id ||
              fresh.run_attempt !== observed.run_attempt ||
              fresh.status !== observed.status ||
              fresh.conclusion !== observed.conclusion
            )
              continue;
            const local = await this.identity(project.root, {
              signal: this.signal,
            });
            if (
              !this.admitted() ||
              local.head !== actual.head ||
              local.branch !== actual.branch
            )
              continue;
            this.journal.recordMissionCiObservation(
              config.pullRequest.missionId,
              project.id,
              {
                repository: config.repository,
                branch: config.branch,
                number: config.pullRequest.number,
                base: config.pullRequest.baseSha,
                head: actual.head,
                policyDigest: config.pullRequest.policyDigest,
                runId: fresh.id,
                runAttempt: fresh.run_attempt,
                status: fresh.status,
                conclusion: fresh.conclusion,
                observedAt: this.now(),
              },
            );
          }
          const run = matchesFailedRun(runs, config, actual, pr);
          if (!run) continue;
          const jobPath = pr
            ? `/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`
            : `/actions/runs/${run.id}/jobs`;
          const jobs = await this.completeCollection(
            `${prefix}${jobPath}?per_page=${MAX_JOBS}`,
            token,
            "jobs",
            MAX_JOBS,
          );
          const failedJob = matchesFailedJob(
            jobs,
            config.job,
            actual.head,
            pr ? run : null,
          );
          if (!failedJob) continue;
          // Network observation can outlive an update drain, revoked execute
          // grant or a changed checkout. Re-admit immediately before writing
          // the durable task; an old failure must not enqueue new work.
          if (!this.admitted()) continue;
          const current = await this.identity(project.root, {
            signal: this.signal,
          });
          if (!this.admitted()) continue;
          if (current.head !== actual.head || current.branch !== actual.branch)
            continue;
          if (pr) {
            // Re-observe the entire bounded run collection and PR: a rerun,
            // newer pending run, base movement or closed PR invalidates work.
            const freshRuns = await this.completeCollection(
              `${prefix}/actions/runs?${params}`,
              token,
              "workflow_runs",
              MAX_RUNS,
            );
            if (!this.admitted()) continue;
            const freshPr = await this.get(
              `${prefix}/pulls/${config.pullRequest.number}`,
              token,
            );
            if (!this.admitted() || !exactPullRequest(freshPr, config, actual))
              continue;
            const fresh = matchesFailedRun(freshRuns, config, actual, freshPr);
            if (fresh?.id !== run.id || fresh.run_attempt !== run.run_attempt)
              continue;
            const latest = await this.identity(project.root, {
              signal: this.signal,
            });
            if (
              !this.admitted() ||
              latest.head !== actual.head ||
              latest.branch !== actual.branch
            )
              continue;
          }
          const failedStage = classifyCiFailureStage(failedJob);
          // The journal is durable: task keys encode the exact SHA and
          // recipe so repeated polls and restarts cannot queue duplicates.
          this.journal.enqueue(
            {
              project: project.id,
              key: `auto-repair:${config.recipe}:${actual.head}`,
              objective:
                "Owner-approved deterministic repair of exact-SHA failed CI. " +
                "GitHub job-step evidence: " +
                failedStage +
                " (classification only, not verified root cause). " +
                "Review and test required before publication",
              priority: 0,
            },
            { retainCiRepair: true },
          );
        } catch (error) {
          // Failed requests never authorize repair work. Keep the normal
          // interval, but also honor a bounded provider rate-limit cooldown.
          const now = this.now();
          if (
            Number.isSafeInteger(error?.retryMs) &&
            error.retryMs > 0 &&
            Number.isSafeInteger(now) &&
            now >= observedNow &&
            Number.isSafeInteger(now + error.retryMs)
          )
            this.nextCheck.set(
              project.id,
              Math.max(this.nextCheck.get(project.id), now + error.retryMs),
            );
        }
      }
    } finally {
      this.busy = false;
    }
  }
}

export function startGitHubCiWatchWorker(options, { intervalMs = 30000 } = {}) {
  if (!Number.isInteger(intervalMs) || intervalMs < 1000 || intervalMs > 60000)
    throw new Error("CI_WATCH_INTERVAL_INVALID");
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  const worker = new GitHubCiWatchWorker({ ...options, signal });
  if (!worker.projects.length && !worker.ownerProjects.length)
    return { enabledProjects: [], isIdle: () => true, close: async () => {} };
  const loop = (async () => {
    while (!signal.aborted) {
      try {
        if (options.activity) await options.activity.track(() => worker.tick());
        else await worker.tick();
      } catch {
        // Never crash the long-lived device agent for an external CI outage.
      }
      try {
        await delay(intervalMs, undefined, { signal });
      } catch {
        break;
      }
    }
  })();
  return {
    isIdle: () => !worker.busy,
    enabledProjects: [
      ...new Set(
        [...worker.projects, ...worker.ownerProjects].map(
          (project) => project.id,
        ),
      ),
    ],
    close: async () => {
      controller.abort();
      await loop;
    },
  };
}
