import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import os from "node:os";
import { fail } from "./errors.js";
import { hash } from "./policy.js";
import { DurableJobArchive } from "./job-archive.js";
import { localResourceAdmission } from "./local-resource-admission.js";
import { resolveWindowsNpm } from "./windows-command.js";
import { performance } from "node:perf_hooks";
import {
  createWindowsCpuSampler,
  startWindowsCpuBackgroundSampler,
  windowsCpuConstrained,
} from "./windows-cpu-capacity.js";
import {
  buildArtifactReceipt,
  ArtifactReceiptError,
} from "./artifact-receipt.js";
export function redact(text) {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+/gi, "$1[REDACTED]")
    .replace(/kmjm[fd]_[A-Za-z0-9]{48,}/g, "[REDACTED]")
    .replace(
      /((?:password|secret|token|api[_-]?key)\s*[=:]\s*)[^\s,;]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      "[REDACTED PRIVATE KEY]",
    );
}
export function jobEnvironment(
  source = process.env,
  platform = process.platform,
  { allowReaProviderPaths = false, allowCmakePrefixPath = false } = {},
) {
  // Only standard OS paths needed for native build tools may be inherited.
  const env = {
    PATH: source.PATH ?? "",
    SystemRoot: source.SystemRoot ?? "",
    LANG: "C.UTF-8",
    CI: "true",
  };
  if (platform === "win32") {
    // Windows PowerShell 5.1 expects its system module and command processor
    // locations during startup. Construct them from SystemRoot instead of
    // inheriting arbitrary user-controlled module/search directories.
    const windowsRoot = source.SystemRoot ?? "";
    if (path.win32.isAbsolute(windowsRoot)) {
      env.windir = windowsRoot;
      env.ComSpec = path.win32.join(windowsRoot, "System32", "cmd.exe");
      env.PSModulePath = path.win32.join(
        path.win32.parse(windowsRoot).root,
        "Program Files",
        "PowerShell",
        "7",
        "Modules",
      );
    }
    for (const key of [
      "TEMP",
      "TMP",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "HOMEDRIVE",
      "HOMEPATH",
      "ALLUSERSPROFILE",
      "CommonProgramFiles",
      "CommonProgramFiles(x86)",
      "COMPUTERNAME",
      "NUMBER_OF_PROCESSORS",
      "OS",
      "PATHEXT",
      "PROCESSOR_ARCHITECTURE",
      "PROCESSOR_IDENTIFIER",
      "ProgramData",
      "ProgramFiles",
      "ProgramFiles(x86)",
      "ProgramW6432",
      "PUBLIC",
      "SESSIONNAME",
      "USERDOMAIN",
      "USERNAME",
      "SystemDrive",
    ]) {
      const value = source[key];
      if (
        typeof value === "string" &&
        value.length > 0 &&
        value.length <= 4096 &&
        !/[\x00-\x1f]/.test(value)
      )
        env[key] = value;
    }
    // Provider paths are safe, non-secret directories, but should only be
    // inherited by the explicitly approved REA doctor command, never arbitrary
    // project build jobs. Reject relative paths and malicious control bytes.
    if (allowReaProviderPaths) {
      for (const key of ["JAVA_HOME", "GHIDRA_INSTALL_DIR"]) {
        const value = source[key];
        if (
          typeof value === "string" &&
          value.length > 0 &&
          value.length <= 4096 &&
          !Array.from(value).some((ch) => ch.charCodeAt(0) < 32) &&
          path.win32.isAbsolute(value)
        )
          env[key] = value;
      }
    }
    // Qt and other CMake packages are found through CMAKE_PREFIX_PATH. Only the
    // approved cmake-standard commands inherit it, and only when every entry is
    // an absolute Windows directory without control characters or ".." parts.
    if (allowCmakePrefixPath) {
      const value = source.CMAKE_PREFIX_PATH;
      const parts =
        typeof value === "string" && value.length <= 4096
          ? value.split(";")
          : [];
      if (
        parts.length > 0 &&
        parts.length <= 16 &&
        parts.every(
          (part) =>
            path.win32.isAbsolute(part) &&
            !Array.from(part).some((ch) => ch.charCodeAt(0) < 32) &&
            !part.split(/[\\/]/).includes(".."),
        )
      )
        env.CMAKE_PREFIX_PATH = parts.join(";");
    }
  }
  return env;
}

const MIN_FREE_MEMORY_BYTES = 128 * 1024 * 1024;
const MIN_FREE_DISK_BYTES = 512 * 1024 * 1024;
const CONSTRAINED_MEMORY_RATIO = 0.1;
const CONSTRAINED_LOAD_PER_CPU = 1.5;
const JOURNAL_LIMIT = 1000;
const QUEUE_LIMIT = 64;

const sampleWindowsCpu = createWindowsCpuSampler();
if (process.platform === "win32") {
  startWindowsCpuBackgroundSampler(sampleWindowsCpu, {
    getCpus: () => os.cpus(),
    now: () => performance.now(),
  });
}

function defaultResourceProbe(cwd) {
  const stats = fs.statfsSync(cwd);
  const blockSize = Number(stats.bsize);
  const [loadOne] = os.loadavg();
  return {
    cpuCount: Math.max(1, os.availableParallelism()),
    loadOne,
    ...(process.platform === "win32"
      ? { windowsCpu: sampleWindowsCpu(os.cpus(), performance.now()) }
      : {}),
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    freeDiskBytes: Number(stats.bavail) * blockSize,
  };
}

function boundedNonNegative(value, fallback = 0) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function durationMs(job) {
  if (!job.startedAt) return null;
  const start = Date.parse(job.startedAt);
  const end = job.endedAt ? Date.parse(job.endedAt) : Date.now();
  return Number.isFinite(start) && Number.isFinite(end)
    ? Math.max(0, end - start)
    : null;
}

export class JobRunner {
  // Derived from durable records; never a replacement for archive validation.
  // Separate project/key maps avoid ambiguous concatenated request identities.
  #requestJobs = new Map();

  #lookupRequest(project, key) {
    const job = this.#requestJobs.get(project)?.get(key);
    if (
      job &&
      (this.jobs.get(job.id) !== job ||
        job.project !== project ||
        job.key !== key)
    )
      fail("CORRUPT_JOURNAL");
    return job;
  }

  #rememberJob(job) {
    this.jobs.set(job.id, job);
    if (typeof job.key !== "string") return;
    let requests = this.#requestJobs.get(job.project);
    if (!requests) {
      requests = new Map();
      this.#requestJobs.set(job.project, requests);
    }
    requests.set(job.key, job);
  }

  #forgetJob(job) {
    this.jobs.delete(job.id);
    const requests = this.#requestJobs.get(job.project);
    if (requests?.get(job.key) !== job) return;
    requests.delete(job.key);
    if (requests.size === 0) this.#requestJobs.delete(job.project);
  }

  constructor(
    dir,
    {
      maxConcurrent = 1,
      resourceProbe = defaultResourceProbe,
      recheckIntervalMs = 1000,
      journalLimit = JOURNAL_LIMIT,
      archiveMaxEntries = 100000,
      localResourceMode,
      admissionRefresh = null,
    } = {},
  ) {
    if (
      !Number.isInteger(recheckIntervalMs) ||
      recheckIntervalMs < 10 ||
      recheckIntervalMs > 60000
    )
      fail("INVALID_JOB_RECHECK_INTERVAL");
    if (
      !Number.isInteger(journalLimit) ||
      journalLimit < 1 ||
      journalLimit > JOURNAL_LIMIT
    )
      fail("INVALID_JOB_JOURNAL_LIMIT");
    this.journalLimit = journalLimit;
    this.dir = dir;
    this.maxConcurrent = maxConcurrent;
    if (
      localResourceMode !== undefined &&
      !["eco", "balanced", "dedicated"].includes(localResourceMode)
    )
      fail("LOCAL_RESOURCE_MODE_INVALID");
    this.localResourceMode = localResourceMode;
    if (admissionRefresh !== null && typeof admissionRefresh !== "function")
      fail("INVALID_JOB_ADMISSION_REFRESH");
    this.admissionRefresh = admissionRefresh;
    this.resourceProbe = resourceProbe;
    this.recheckIntervalMs = recheckIntervalMs;
    this.recheckTimer = null;
    this.closed = false;
    this.jobs = new Map();
    this.active = new Map();
    this.pending = new Map();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.archive = new DurableJobArchive(dir, {
      maxEntries: archiveMaxEntries,
    });
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      const journalPath = path.join(dir, file);
      const metadata = fs.lstatSync(journalPath);
      if (!metadata.isFile() || metadata.nlink !== 1 || metadata.size > 131072)
        fail("CORRUPT_JOURNAL");
      const fd = fs.openSync(
        journalPath,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
      );
      let j;
      try {
        const current = fs.fstatSync(fd);
        if (!current.isFile() || current.nlink !== 1 || current.size > 131072)
          fail("CORRUPT_JOURNAL");
        try {
          j = JSON.parse(fs.readFileSync(fd, "utf8"));
        } catch {
          fail("CORRUPT_JOURNAL");
        }
      } finally {
        fs.closeSync(fd);
      }
      if (
        !j ||
        typeof j !== "object" ||
        !/^[a-zA-Z0-9-]+$/.test(j.id ?? "") ||
        file !== j.id + ".json" ||
        typeof j.project !== "string" ||
        !j.project ||
        typeof j.state !== "string" ||
        !j.state
      )
        fail("CORRUPT_JOURNAL");
      const archived = this.archive.get(j.id);
      if (
        archived &&
        (archived.project !== j.project ||
          archived.key !== j.key ||
          archived.fingerprint !== j.fingerprint ||
          archived.state !== j.state)
      )
        fail("CORRUPT_JOB_ARCHIVE");
      // Older journals may lack idempotency metadata. Preserve recovery
      // without making their unavailable keys up. If a key exists, reject
      // malformed values and ambiguous replays across file/archive entries.
      if (
        (j.key !== undefined &&
          (typeof j.key !== "string" ||
            j.key.length < 1 ||
            j.key.length > 128)) ||
        (j.fingerprint !== undefined &&
          (typeof j.fingerprint !== "string" || j.fingerprint.length < 1)) ||
        (typeof j.key === "string" &&
          (this.#lookupRequest(j.project, j.key) ||
            (this.archive.lookup(j.project, j.key)?.id ?? j.id) !== j.id))
      )
        fail("CORRUPT_JOURNAL");
      if (["running", "queued"].includes(j.state)) {
        j.state = "interrupted";
        j.endedAt = new Date().toISOString();
        this.persist(j);
      }
      this.#rememberJob(j);
    }
  }
  persist(j) {
    // Prevent a pre-existing journal symlink/hardlink or a fixed-name
    // temporary-file symlink from redirecting durable job metadata writes.
    if (!/^[a-zA-Z0-9-]+$/.test(j.id ?? "")) fail("CORRUPT_JOURNAL");
    const target = path.join(this.dir, j.id + ".json");
    const tmp = path.join(this.dir, "." + j.id + "." + randomUUID() + ".tmp");
    const checkTarget = () => {
      let stat;
      try {
        stat = fs.lstatSync(target);
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 131072)
        fail("CORRUPT_JOURNAL");
      return stat;
    };
    const previous = checkTarget();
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
        const bytes = JSON.stringify(j);
        if (Buffer.byteLength(bytes) > 131072) fail("CORRUPT_JOURNAL");
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      const current = checkTarget();
      if (
        (previous === null) !== (current === null) ||
        (previous &&
          (current.ino !== previous.ino || current.dev !== previous.dev))
      )
        fail("CORRUPT_JOURNAL");
      fs.renameSync(tmp, target);
      created = false;
      // Renamed journal records must survive a host power loss; on Windows
      // Node cannot fsync directory handles, so only file fsync is available.
      if (process.platform !== "win32") {
        const dirfd = fs.openSync(
          this.dir,
          fs.constants.O_RDONLY |
            (fs.constants.O_DIRECTORY || 0) |
            (fs.constants.O_NOFOLLOW || 0),
        );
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
  }
  compactJournal() {
    const capacity = this.capacity();
    if (capacity.blocked) fail("RESOURCE_PRESSURE");
    const target = Math.max(0, Math.floor(this.journalLimit * 0.7));
    const terminal = [...this.jobs.values()]
      .filter((job) =>
        [
          "succeeded",
          "failed",
          "cancelled",
          "timed_out",
          "interrupted",
        ].includes(job.state),
      )
      .sort(
        (a, b) =>
          (a.endedAt ?? "").localeCompare(b.endedAt ?? "") ||
          a.id.localeCompare(b.id),
      );
    for (const job of terminal) {
      if (this.jobs.size <= target) break;
      const file = path.join(this.dir, job.id + ".json");
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 131072)
        fail("CORRUPT_JOURNAL");
      const fd = fs.openSync(
        file,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
      );
      try {
        const current = fs.fstatSync(fd);
        if (
          !current.isFile() ||
          current.nlink !== 1 ||
          current.ino !== stat.ino ||
          current.dev !== stat.dev ||
          current.size > 131072
        )
          fail("CORRUPT_JOURNAL");
        if (fs.readFileSync(fd, "utf8") !== JSON.stringify(job))
          fail("CORRUPT_JOURNAL");
      } finally {
        fs.closeSync(fd);
      }
      // Journal is removed only after an authenticated tombstone reaches disk.
      // After a crash both files may remain; add() verifies idempotent replay.
      this.archive.add(job);
      fs.unlinkSync(file);
      if (process.platform !== "win32") {
        const dirfd = fs.openSync(this.dir, "r");
        try {
          fs.fsyncSync(dirfd);
        } finally {
          fs.closeSync(dirfd);
        }
      }
      this.#forgetJob(job);
    }
  }

  // Recheck local signed lease immediately before any capacity-based
  // admission. Timers and queued work can run between gateway polls.
  setAdmissionRefresh(refresh) {
    if (typeof refresh !== "function") fail("INVALID_JOB_ADMISSION_REFRESH");
    this.admissionRefresh = refresh;
  }

  capacity(cwd = this.dir) {
    // The installed agent supplies a fail-closed, per-device signed-lease
    // verifier. An unverified or expired lease must never retain prior slots.
    if (this.admissionRefresh) {
      try {
        this.admissionRefresh();
      } catch {
        this.maxConcurrent = 0;
      }
    }
    let raw;
    try {
      raw = this.resourceProbe(cwd);
    } catch {
      fail("RESOURCE_PROBE_FAILED");
    }
    const cpuCount = Math.max(
      1,
      Math.floor(boundedNonNegative(raw?.cpuCount, 1)),
    );
    const loadOne = boundedNonNegative(raw?.loadOne);
    const totalMemoryBytes = Math.floor(
      boundedNonNegative(raw?.totalMemoryBytes),
    );
    const freeMemoryBytes = Math.floor(
      boundedNonNegative(raw?.freeMemoryBytes),
    );
    const freeDiskBytes = Math.floor(boundedNonNegative(raw?.freeDiskBytes));
    const loadPerCpu = loadOne / cpuCount;
    const memoryFreeRatio =
      totalMemoryBytes > 0 ? freeMemoryBytes / totalMemoryBytes : 0;

    let blockReason = null;
    if (!Number.isSafeInteger(this.maxConcurrent) || this.maxConcurrent < 1)
      blockReason = "NO_LICENSED_SLOTS";
    else if (freeDiskBytes < MIN_FREE_DISK_BYTES) blockReason = "LOW_DISK";
    else if (freeMemoryBytes < MIN_FREE_MEMORY_BYTES)
      blockReason = "LOW_MEMORY";

    const constrained =
      blockReason === null &&
      (memoryFreeRatio < CONSTRAINED_MEMORY_RATIO ||
        loadPerCpu >= CONSTRAINED_LOAD_PER_CPU ||
        (raw?.windowsCpu !== undefined &&
          windowsCpuConstrained(raw.windowsCpu)));
    const resourceOnly = this.maxConcurrent === Number.MAX_SAFE_INTEGER;
    // A commercial unlimited grant is not permission to exhaust the machine.
    // Count existing workers plus conservative headroom for new workers.
    const memorySlots = Math.max(
      1,
      this.active.size +
        Math.floor(
          Math.max(0, freeMemoryBytes - 2 * 1024 ** 3) / (512 * 1024 ** 2),
        ),
    );
    const configuredMaxConcurrent = resourceOnly
      ? Math.max(1, Math.min(cpuCount, memorySlots))
      : Math.max(0, Math.floor(boundedNonNegative(this.maxConcurrent, 0)));
    // A finite licensed limit is also a ceiling, not a promise that the
    // current machine can sustain that many simultaneous jobs.
    const baseCapacity = blockReason
      ? 0
      : constrained
        ? 1
        : Math.min(configuredMaxConcurrent, cpuCount, memorySlots);
    const admission = this.localResourceMode
      ? localResourceAdmission(this.localResourceMode, {
          // Keep the legacy display normalization separate from admission.
          // Missing/invalid raw measurements must not look like idle CPUs.
          cpuCount: raw?.cpuCount,
          loadPerCpu: Number.isFinite(raw?.loadOne)
            ? raw.loadOne / cpuCount
            : NaN,
          totalMemoryBytes: raw?.totalMemoryBytes,
          freeMemoryBytes: raw?.freeMemoryBytes,
          freeDiskBytes: raw?.freeDiskBytes,
          activeJobs: this.active.size,
          licensedCapacity: baseCapacity,
          windowsCpu: raw?.windowsCpu,
        })
      : null;
    const effectiveMaxConcurrent = admission?.effectiveSlots ?? baseCapacity;

    return {
      blocked: blockReason !== null,
      blockReason,
      constrained:
        constrained || (admission !== null && effectiveMaxConcurrent === 0),
      ...(admission ? { localResourceAdmission: admission } : {}),
      configuredMaxConcurrent,
      ...(resourceOnly ? { commercialConcurrencyUnlimited: true } : {}),
      effectiveMaxConcurrent,
      activeJobs: this.active.size,
      queuedJobs: this.pending.size,
      queueLimit: QUEUE_LIMIT,
      journalUsed: this.jobs.size,
      journalLimit: this.journalLimit,
      journalRemaining: Math.max(0, this.journalLimit - this.jobs.size),
      archiveUsed: this.archive.count(),
      archiveLimit: this.archive.maxEntries,
      archiveRemaining: this.archive.maxEntries - this.archive.count(),
      cpuCount,
      loadOne,
      loadPerCpu,
      totalMemoryBytes,
      freeMemoryBytes,
      memoryFreeRatio,
      ...(raw?.windowsCpu !== undefined
        ? {
            windowsCpuSampleState: raw.windowsCpu?.state ?? "UNAVAILABLE",
            windowsCpuBusyRatio: raw.windowsCpu?.busyRatio ?? null,
          }
        : {}),
      freeDiskBytes,
      thresholds: {
        minFreeMemoryBytes: MIN_FREE_MEMORY_BYTES,
        minFreeDiskBytes: MIN_FREE_DISK_BYTES,
        constrainedMemoryFreeRatio: CONSTRAINED_MEMORY_RATIO,
        constrainedLoadPerCpu: CONSTRAINED_LOAD_PER_CPU,
      },
    };
  }

  run({
    project,
    gate,
    key,
    cwd,
    command,
    args = [],
    timeoutMs = 30000,
    beforeStart,
    artifacts = null,
  }) {
    if (this.closed) fail("JOB_RUNNER_CLOSED");
    // Optional, opt-in: after a successful run, record a SHA-256 receipt of the
    // listed output paths under cwd. Validated here; hashed in the close handler.
    if (
      artifacts !== null &&
      !(
        artifacts &&
        typeof artifacts === "object" &&
        Array.isArray(artifacts.include) &&
        artifacts.include.length >= 1 &&
        artifacts.include.length <= 64 &&
        artifacts.include.every((e) => typeof e === "string")
      )
    )
      fail("INVALID_ARTIFACT_SPEC");
    if (typeof key !== "string" || key.length < 1 || key.length > 128)
      fail("INVALID_IDEMPOTENCY_KEY");
    const fingerprint = hash(
      JSON.stringify(
        artifacts === null
          ? { project, gate, cwd, command, args, timeoutMs }
          : {
              project,
              gate,
              cwd,
              command,
              args,
              timeoutMs,
              artifacts: artifacts.include,
            },
      ),
    );
    const existing = this.#lookupRequest(project, key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT");
      return this.public(existing);
    }
    const archived = this.archive.lookup(project, key);
    if (archived) {
      if (archived.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT");
      return this.public(archived);
    }
    const capacity = this.capacity(cwd);
    if (capacity.blocked) fail("RESOURCE_PRESSURE");
    if (this.jobs.size >= this.journalLimit) this.compactJournal();
    if (this.jobs.size >= this.journalLimit) fail("JOURNAL_FULL");
    if (this.pending.size >= QUEUE_LIMIT) fail("JOB_QUEUE_FULL");
    const j = {
      id: randomUUID(),
      project,
      gate,
      key,
      fingerprint,
      state: "queued",
      queuedAt: new Date().toISOString(),
      startedAt: null,
      endedAt: null,
      exitCode: null,
      output: "",
      truncated: false,
    };
    // A rejected journal write must not leave a runnable in-memory job.
    this.persist(j);
    this.#rememberJob(j);
    this.pending.set(j.id, {
      cwd,
      command,
      args,
      timeoutMs,
      beforeStart,
      artifacts,
    });
    this.drain();
    return this.public(j);
  }

  scheduleRecheck() {
    if (this.closed || this.pending.size === 0 || this.recheckTimer) return;
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      this.drain();
    }, this.recheckIntervalMs);
    this.recheckTimer.unref?.();
  }
  clearRecheck() {
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
  }
  drain() {
    if (this.closed) return;
    let waitingForResources = false;
    for (const [id, spec] of this.pending) {
      let capacity;
      try {
        capacity = this.capacity(spec.cwd);
      } catch {
        waitingForResources = true;
        continue;
      }
      if (capacity.blocked || capacity.constrained) waitingForResources = true;
      if (
        capacity.blocked ||
        this.active.size >= capacity.effectiveMaxConcurrent
      )
        continue;
      const j = this.jobs.get(id);
      this.pending.delete(id);
      if (!j || j.state !== "queued") continue;
      this.start(j, spec);
    }
    // A queued job must resume after pressure clears without requiring MCP polling.
    // When all licensed slots are busy, process completion already wakes the queue.
    if (this.pending.size && (waitingForResources || this.active.size === 0))
      this.scheduleRecheck();
    else this.clearRecheck();
  }

  start(j, { cwd, command, args, timeoutMs, beforeStart, artifacts = null }) {
    try {
      // The last clean-worktree/identity check must be fully synchronous.
      // A Promise would otherwise be interpreted as success and spawn the
      // child before its validation resolved or rejected. Explicit false
      // also means denial, not an advisory result.
      const precondition = beforeStart?.();
      if (
        precondition !== null &&
        (typeof precondition === "object" ||
          typeof precondition === "function") &&
        typeof precondition.then === "function"
      ) {
        // Observe a late rejection without making this job runnable.
        Promise.resolve(precondition).catch(() => {});
        throw new Error("ASYNC_JOB_PRECONDITION_UNSUPPORTED");
      }
      if (precondition === false) throw new Error("JOB_PRECONDITION_DENIED");
    } catch {
      j.state = "failed";
      j.endedAt = new Date().toISOString();
      j.output = "JOB_PRECONDITION_FAILED";
      this.persist(j);
      return;
    }
    // A pre-start inspection can outlive an earlier admission. The signed
    // per-device token must still be valid immediately before process spawn.
    if (this.admissionRefresh) {
      let admitted = false;
      try {
        const capacity = this.capacity(cwd);
        admitted =
          !capacity.blocked &&
          this.active.size < capacity.effectiveMaxConcurrent;
      } catch {
        // Never interpret a failed signer/resource readback as permission.
      }
      if (!admitted) {
        j.state = "failed";
        j.endedAt = new Date().toISOString();
        j.output = "JOB_FINAL_ADMISSION_DENIED";
        this.persist(j);
        return;
      }
    }
    j.state = "running";
    j.startedAt = new Date().toISOString();
    this.persist(j);
    // The local REA doctor is an administrator-approved read-only command.
    // Only that job needs the owner's explicit, absolute provider paths.
    const isReaDoctor =
      j.gate === "command:rea_doctor:check:inspect" ||
      j.gate.startsWith("command:rea_doctor:check:inspect@");
    const env = jobEnvironment(process.env, process.platform, {
      allowReaProviderPaths: isReaDoctor,
      allowCmakePrefixPath: j.gate.startsWith("command:cmake_"),
    });
    // Composer requires HOME even when the job runner deliberately strips
    // inherited user environment. Use a private, deterministic directory in
    // the agent job state, not the shared checkout or an inherited home.
    if (j.gate.startsWith("command:main_platform_php_deps:ci:build@")) {
      const composerRoot = path.join(this.dir, "composer-homes");
      const composerHome = path.join(composerRoot, hash(cwd));
      try {
        fs.mkdirSync(composerRoot, { recursive: true, mode: 0o700 });
        const rootStat = fs.lstatSync(composerRoot);
        if (
          !rootStat.isDirectory() ||
          rootStat.isSymbolicLink() ||
          (process.platform !== "win32" &&
            (rootStat.uid !== process.getuid() ||
              (rootStat.mode & 0o077) !== 0))
        )
          throw new Error("UNSAFE_COMPOSER_ROOT");
        fs.mkdirSync(composerHome, { recursive: true, mode: 0o700 });
        const stat = fs.lstatSync(composerHome);
        if (
          !stat.isDirectory() ||
          stat.isSymbolicLink() ||
          (process.platform !== "win32" &&
            (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
        )
          throw new Error("UNSAFE_COMPOSER_HOME");
      } catch {
        j.state = "failed";
        j.endedAt = new Date().toISOString();
        j.output = "JOB_COMPOSER_HOME_UNSAFE";
        this.persist(j);
        return;
      }
      env.HOME = composerHome;
      env.COMPOSER_HOME = composerHome;
    }
    // The Laravel test suite runs against a FIXED, non-secret testing
    // environment: in-memory SQLite and array drivers only. The isolated lane
    // has no .env, and no production credential or database is ever passed.
    if (j.gate.startsWith("command:main_platform_php_deps:test:build@")) {
      Object.assign(env, {
        APP_ENV: "testing",
        APP_KEY: "base64:a21qLWNvZGVicmlkZ2UtdGVzdC1rZXktbm90LXNlYyE=",
        APP_DEBUG: "false",
        DB_CONNECTION: "sqlite",
        DB_DATABASE: ":memory:",
        DB_URL: "",
        CACHE_STORE: "array",
        SESSION_DRIVER: "array",
        QUEUE_CONNECTION: "sync",
        MAIL_MAILER: "array",
        BROADCAST_CONNECTION: "null",
      });
    }
    // Give the approved PowerShell 7 process a closed stdin pipe rather
    // than allowing terminal input or an interactive session.
    // This is not an interactive terminal: the pipe is immediately closed.
    const powershellStdin =
      process.platform === "win32" &&
      path.win32.basename(command).toLowerCase() === "pwsh.exe";
    let spawnCommand = command;
    let spawnArgs = args;
    try {
      ({ command: spawnCommand, args: spawnArgs } = resolveWindowsNpm(
        command,
        args,
      ));
    } catch {
      j.state = "failed";
      j.endedAt = new Date().toISOString();
      j.output = "JOB_COMMAND_UNRESOLVED";
      this.persist(j);
      return;
    }
    let child;
    try {
      child = spawn(spawnCommand, spawnArgs, {
        cwd,
        env,
        shell: false,
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: [powershellStdin ? "pipe" : "ignore", "pipe", "pipe"],
      });
    } catch {
      // Synchronous spawn errors have no child close event. Publish a
      // terminal failure so the job cannot remain permanently running.
      j.state = "failed";
      j.endedAt = new Date().toISOString();
      j.output = "JOB_SPAWN_FAILED";
      this.persist(j);
      return;
    }
    if (powershellStdin) child.stdin.end();
    const active = {
      child,
      reason: null,
      timer: null,
      killTimer: null,
      done: null,
      raw: "",
      tail: Buffer.alloc(0),
      seenBytes: 0,
    };
    this.active.set(j.id, active);
    const append = (chunk) => {
      // Keep a short beginning for context AND the final failure diagnostics.
      // A head-only capture hides the actual error after verbose PHPUnit runs.
      // Both buffers are bounded regardless of child output volume.
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const room = Math.max(0, 32768 - Buffer.byteLength(active.raw));
      if (room > 0) active.raw += bytes.subarray(0, room).toString("utf8");
      active.seenBytes += bytes.length;
      active.tail =
        bytes.length >= 20000
          ? bytes.subarray(-20000)
          : Buffer.concat([active.tail, bytes]).subarray(-20000);
      if (active.seenBytes > 32768) j.truncated = true;
      const bounded = j.truncated
        ? active.raw.slice(0, 8192) +
          "\n[...output truncated; final diagnostic lines follow...]\n" +
          active.tail.toString("utf8")
        : active.raw;
      j.output = redact(bounded);
      if (Buffer.byteLength(j.output) > 32768)
        j.output = Buffer.from(j.output).subarray(0, 32764).toString("utf8");
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    active.done = new Promise((resolve) => {
      let error = false;
      child.on("error", () => {
        error = true;
      });
      child.on("close", async (code) => {
        clearTimeout(active.timer);
        // Leader close does not imply descendants exited. Complete escalation first.
        if (active.reason && active.killTimer)
          await new Promise((done) => setTimeout(done, 600));
        clearTimeout(active.killTimer);
        j.exitCode = code;
        const finalState =
          active.reason ?? (!error && code === 0 ? "succeeded" : "failed");
        if (artifacts !== null && finalState === "succeeded") {
          // Bounded, deny-by-default hashing. Done BEFORE the terminal state is
          // published so a poller never sees "succeeded" without its receipt.
          // A failure is recorded as a code and never changes state or exit code.
          try {
            const r = await buildArtifactReceipt({
              root: path.resolve(cwd),
              include: artifacts.include,
            });
            j.artifactReceipt = {
              version: r.version,
              include: r.include,
              totalFiles: r.totalFiles,
              totalBytes: r.totalBytes,
              receiptSha256: r.receiptSha256,
            };
          } catch (error) {
            j.artifactReceiptError =
              error instanceof ArtifactReceiptError
                ? error.code
                : "ARTIFACT_RECEIPT_FAILED";
          }
        }
        j.state = finalState;
        j.endedAt = new Date().toISOString();
        this.persist(j);
        this.active.delete(j.id);
        this.drain();
        resolve();
      });
    });
    active.timer = setTimeout(
      () => this.stop(j.id, "timed_out"),
      Math.max(10, Math.min(timeoutMs, 300000)),
    );
  }
  stop(id, reason) {
    const a = this.active.get(id);
    // The first stop request determines the terminal outcome. A later
    // deadline, cancellation or shutdown must not overwrite that evidence
    // or issue a duplicate process-tree termination.
    if (!a || a.reason) return;
    a.reason = reason;
    clearTimeout(a.timer);
    const kill = (signal) => {
      try {
        if (process.platform === "win32") {
          spawn("taskkill", ["/pid", String(a.child.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          }).on("error", () => a.child.kill());
        } else process.kill(-a.child.pid, signal);
      } catch (e) {
        if (e.code !== "ESRCH") a.child.kill(signal);
      }
    };
    kill("SIGTERM");
    if (!a.killTimer) a.killTimer = setTimeout(() => kill("SIGKILL"), 500);
  }
  queuePosition(id, project) {
    let position = 0;
    for (const pendingId of this.pending.keys()) {
      if (this.jobs.get(pendingId)?.project !== project) continue;
      position++;
      if (pendingId === id) return position;
    }
    return null;
  }
  public(j) {
    const { key, fingerprint, ...visible } = j;
    return structuredClone({
      ...visible,
      queuePosition:
        j.state === "queued" ? this.queuePosition(j.id, j.project) : null,
      durationMs: durationMs(j),
    });
  }
  list(project, limit = 20, { state = "all", cursor = null } = {}) {
    this.drain();
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      fail("INVALID_JOB_LIMIT");
    const allowedStates = [
      "all",
      "running",
      "queued",
      "succeeded",
      "failed",
      "cancelled",
      "timed_out",
      "interrupted",
    ];
    if (!allowedStates.includes(state)) fail("INVALID_JOB_STATE");
    if (
      cursor !== null &&
      (typeof cursor !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(cursor))
    )
      fail("INVALID_JOB_CURSOR");
    const projectJobs = [...this.jobs.values()].filter(
      (job) => job.project === project,
    );
    const summary = {
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      timed_out: 0,
      interrupted: 0,
    };
    for (const job of projectJobs) {
      if (Object.hasOwn(summary, job.state)) summary[job.state]++;
    }
    const scoped = projectJobs
      .filter((job) => state === "all" || job.state === state)
      .sort((a, b) => {
        const aTime = a.startedAt ?? a.queuedAt ?? "";
        const bTime = b.startedAt ?? b.queuedAt ?? "";
        return bTime.localeCompare(aTime) || b.id.localeCompare(a.id);
      });
    const offset =
      cursor === null ? 0 : scoped.findIndex((job) => job.id === cursor) + 1;
    if (cursor !== null && offset === 0) fail("JOB_CURSOR_NOT_FOUND");
    const page = scoped.slice(offset, offset + limit);
    return {
      project,
      state,
      total: scoped.length,
      summary,
      archivedJobs: this.archive.count(project),
      nextCursor: offset + limit < scoped.length ? page.at(-1).id : null,
      jobs: page.map((job) => ({
        id: job.id,
        gate: job.gate,
        state: job.state,
        queuedAt: job.queuedAt ?? null,
        startedAt: job.startedAt ?? null,
        endedAt: job.endedAt,
        exitCode: job.exitCode,
        truncated: job.truncated,
        queuePosition:
          job.state === "queued" ? this.queuePosition(job.id, project) : null,
        durationMs: durationMs(job),
      })),
    };
  }
  // Cheap state probe for waiters: same scoping as get(), but no deep copy of the job record.
  peekState(id, project) {
    this.drain();
    const j = this.jobs.get(id) ?? this.archive.get(id);
    if (!j || j.project !== project) fail("JOB_NOT_FOUND");
    return j.state;
  }
  get(id, project) {
    this.drain();
    const j = this.jobs.get(id) ?? this.archive.get(id);
    if (!j || j.project !== project) fail("JOB_NOT_FOUND");
    return this.public(j);
  }
  cancel(id, project) {
    const j = this.jobs.get(id) ?? this.archive.get(id);
    if (!j || j.project !== project) fail("JOB_NOT_FOUND");
    if (j.archived) return this.public(j);
    if (this.pending.delete(id)) {
      if (this.pending.size === 0) this.clearRecheck();
      j.state = "cancelled";
      j.endedAt = new Date().toISOString();
      this.persist(j);
      return this.public(j);
    }
    this.stop(id, "cancelled");
    return this.public(j);
  }
  async close() {
    this.closed = true;
    this.clearRecheck();
    for (const id of this.pending.keys()) {
      const j = this.jobs.get(id);
      if (!j) continue;
      j.state = "interrupted";
      j.endedAt = new Date().toISOString();
      this.persist(j);
    }
    this.pending.clear();
    const running = [...this.active.values()];
    for (const id of this.active.keys()) this.stop(id, "interrupted");
    await Promise.all(running.map((a) => a.done));
  }
}
