import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { spawn } from "node:child_process";
import { z } from "zod";
import { enrolledAgentSchema } from "./config.js";
import { CodeBridgeError, fail, publicError } from "./errors.js";
import { redact } from "./jobs.js";
import {
  boundedDeviceStatus,
  classifySupervisorConfigError,
  defaultDeviceStatus,
} from "./supervisor.js";
import { runtimeRevision } from "./runtime-revision.js";
import {
  boundedWindowsIdentityObservation,
  windowsNativeUpdateReadiness,
} from "./windows-update-readiness.js";
import {
  windowsPipeRequestMac,
  windowsPipeResponseMac,
} from "./windows-pipe-auth.js";

// Windows-native local supervisor.
//
// Differences from the Linux supervisor are deliberate and explicit:
//  - transport is a named pipe, never a Unix socket, and every connection must
//    pass an HMAC challenge-response using a secret from an ACL-restricted file;
//  - there is no systemd, journalctl, update timer or gateway control here. Any
//    operation that has no truthful Windows implementation is refused with a
//    fixed code instead of being routed anywhere;
//  - the caller never supplies an executable, argv, cwd, environment, service
//    name, task name or path. Those come only from the operator's config file.
//
// This module never starts itself. Activation is an operator step (see
// docs/WINDOWS-SUPERVISOR.md).

const SHA = /^[a-f0-9]{40}$/;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TASK_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PIPE_NAME = /^kmj-codebridge-supervisor-[a-z0-9-]{1,40}$/;
const MAX_REQUEST_BYTES = 8192;
const MAX_CONNECTIONS = 4;
const CHILD_TERMINATION_GRACE_MS = 2000;
const STAGES = ["configure", "build", "ctest"];
const RUST_STAGES = ["fmt", "clippy", "test"];
const WIN32_SYSTEM_DIR = "C:\\Windows\\System32";

export const WINDOWS_SUPERVISOR_OPS = Object.freeze([
  "status",
  "config_validate",
  "restart",
  "device_status",
  "disk_space",
  "project_status",
  "project_verify_prepare",
  "project_verify_stage",
  "project_verify_release",
]);

// Strict absolute-path check. For Windows it requires a drive letter
// (C:\ or C:/) or a UNC share (\\server\share); drive-relative (C:foo),
// rooted-without-drive (\foo), device/extended namespaces (\\.\ and \\?\),
// alternate data streams, wildcard/reserved characters, control characters
// and any ".." segment are refused. POSIX only needs an absolute path
// without traversal (used by tests on non-Windows hosts).
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_PATH =
  /^\\\\[^\\/?.<>:"|*\s][^\\/?<>:"|*]*[\\/][^\\/?<>:"|*]+/;
export function isSafeAbsolutePath(value, pathLib = path.win32) {
  if (typeof value !== "string" || value.length < 3 || value.length > 260)
    return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(value)) return false;
  if (value.split(/[\\/]/).includes("..")) return false;
  if (pathLib === path.win32) {
    const unc = WINDOWS_UNC_PATH.test(value);
    if (!WINDOWS_DRIVE_PATH.test(value) && !unc) return false;
    // After the drive prefix a colon would be an alternate data stream.
    const rest = unc ? value : value.slice(2);
    if (/[<>:"|?*]/.test(rest.slice(unc ? 2 : 0))) return false;
    return pathLib.isAbsolute(value);
  }
  return pathLib.isAbsolute(value);
}

function absolutePath(pathLib) {
  return z
    .string()
    .refine(
      (value) => isSafeAbsolutePath(value, pathLib),
      "absolute path without traversal required",
    );
}

export function createWindowsSupervisorConfigSchema(pathLib = path.win32) {
  const abs = absolutePath(pathLib);
  return z
    .object({
      pipeName: z.string().regex(PIPE_NAME),
      tokenFile: abs,
      agent: z
        .object({
          installDir: abs,
          configPath: abs,
          restartTask: z.string().regex(TASK_NAME).optional(),
        })
        .strict(),
      projects: z
        .array(
          z
            .object({
              id: z.string().regex(PROJECT_ID),
              repoRoot: abs,
              worktreeRoot: abs,
              gitExe: abs,
              cmakeExe: abs,
              ctestExe: abs,
              qtPrefix: abs.optional(),
              generator: z.enum(["Ninja", "Visual Studio 17 2022"]),
              buildType: z.enum(["Release", "Debug"]).default("Release"),
              allowFetch: z.boolean().default(false),
              pathDirs: z.array(abs).max(8).default([]),
              stageTimeoutSeconds: z
                .number()
                .int()
                .min(30)
                .max(7200)
                .default(1800),
              maxLogBytes: z
                .number()
                .int()
                .min(65536)
                .max(4194304)
                .default(1048576),
            })
            .strict(),
        )
        .max(4)
        .default([]),
      // Dedicated Rust/Cargo verification, with no arbitrary argv or shell.
      // Exact-SHA isolated worktrees use the same fail-closed prepare/release.
      rustProjects: z
        .array(
          z
            .object({
              id: z.string().regex(PROJECT_ID),
              repoRoot: abs,
              worktreeRoot: abs,
              gitExe: abs,
              cargoExe: abs,
              cargoHome: abs,
              rustupHome: abs,
              allowFetch: z.boolean().default(false),
              pathDirs: z.array(abs).max(8).default([]),
              stageTimeoutSeconds: z
                .number()
                .int()
                .min(30)
                .max(7200)
                .default(1800),
              maxLogBytes: z
                .number()
                .int()
                .min(65536)
                .max(4194304)
                .default(1048576),
            })
            .strict(),
        )
        .max(4)
        .default([]),
      // Operator-owned read-only roots, with no executable/argv allowance.
      // Allows truthful status for Node projects without inventing CMake
      // build profiles. These IDs cannot be used for verification jobs.
      readOnlyProjects: z
        .array(
          z
            .object({
              id: z.string().regex(PROJECT_ID),
              repoRoot: abs,
            })
            .strict(),
        )
        .max(4)
        .default([]),
    })
    .strict()
    .superRefine((value, ctx) => {
      const ids = [
        ...value.projects.map((project) => project.id),
        ...value.rustProjects.map((project) => project.id),
        ...value.readOnlyProjects.map((project) => project.id),
      ];
      if (new Set(ids).size !== ids.length)
        ctx.addIssue({
          code: "custom",
          message: "Duplicate supervisor project ID",
          path: ["readOnlyProjects"],
        });
    });
}

function exactKeys(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("INVALID_SUPERVISOR_REQUEST");
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    fail("INVALID_SUPERVISOR_REQUEST");
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

// Bounded child execution: fixed argv, no shell, hard timeout with process-tree
// kill, capped captured output. Returns a receipt-shaped object.
export function runBounded(
  exe,
  args,
  { cwd, env, timeoutMs, maxBytes, spawnImpl = spawn, killTree = () => {} },
) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try {
      child = spawnImpl(exe, args, {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve({
        exitCode: null,
        spawnFailed: true,
        timedOut: false,
        truncated: false,
        output: "",
        logSha256: sha256(""),
        durationMs: 0,
      });
      return;
    }
    const chunks = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    let terminationTimer;
    const collect = (chunk) => {
      if (size >= maxBytes) {
        truncated = true;
        return;
      }
      const room = maxBytes - size;
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      if (part.length < chunk.length) truncated = true;
      chunks.push(part);
      size += part.length;
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    const timer = setTimeout(() => {
      timedOut = true;
      // A child can fail to deliver close after kill (for example an inherited
      // pipe held open by a descendant). Never leave the request pending.
      terminationTimer = setTimeout(() => {
        finish(null, false, true);
        child.stdout?.destroy?.();
        child.stderr?.destroy?.();
        child.unref?.();
      }, CHILD_TERMINATION_GRACE_MS);
      try {
        killTree(child.pid);
      } catch {}
      try {
        child.kill();
      } catch {}
    }, timeoutMs);
    let settled = false;
    const finish = (
      exitCode,
      spawnFailed = false,
      terminationUnverified = false,
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(terminationTimer);
      const raw = Buffer.concat(chunks).toString("utf8");
      resolve({
        exitCode,
        spawnFailed,
        timedOut,
        truncated,
        terminationUnverified,
        output: redact(raw),
        logSha256: sha256(raw),
        durationMs: Date.now() - started,
      });
    };
    child.once("error", () => finish(null, true));
    child.once("close", (code) => finish(code));
  });
}

export function createWindowsSupervisorHandler({
  config,
  pathLib = path.win32,
  runner = runBounded,
  readFile = (file) => fs.readFileSync(file, "utf8"),
  exists = (target) => fs.existsSync(target),
  mkdir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  writeFile = (file, data) => fs.writeFileSync(file, data, { mode: 0o600 }),
  statfs = (target) => fs.statfsSync(target),
  deviceStatus = defaultDeviceStatus,
  revision = runtimeRevision,
  schtasksExe = `${WIN32_SYSTEM_DIR}\\schtasks.exe`,
  taskkillExe = `${WIN32_SYSTEM_DIR}\\taskkill.exe`,
  spawnImpl = spawn,
  env = process.env,
  now = () => new Date(),
  observeP520Identity = null,
  observeWindowsIdentity = null,
} = {}) {
  let busy = false;
  let terminationUnverified = false;

  const project = (id) => {
    if (typeof id !== "string" || !PROJECT_ID.test(id))
      fail("INVALID_SUPERVISOR_REQUEST");
    const found =
      config.projects.find((entry) => entry.id === id) ??
      (config.rustProjects ?? []).find((entry) => entry.id === id);
    if (!found) fail("SUPERVISOR_PROJECT_NOT_AUTHORIZED");
    return found;
  };

  const baseEnv = (p) => ({
    SystemRoot: env.SystemRoot ?? "C:\\Windows",
    windir: env.windir ?? env.SystemRoot ?? "C:\\Windows",
    TEMP: pathLib.join(p.worktreeRoot, "tmp"),
    TMP: pathLib.join(p.worktreeRoot, "tmp"),
    PATH: [...p.pathDirs, WIN32_SYSTEM_DIR].join(";"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    ...(p.cargoExe
      ? {
          CARGO_HOME: p.cargoHome,
          RUSTUP_HOME: p.rustupHome,
        }
      : {}),
  });

  const exec = async (p, exe, args, cwd, { timeoutMs, maxBytes } = {}) => {
    const result = await runner(exe, args, {
      cwd,
      env: baseEnv(p),
      timeoutMs: timeoutMs ?? 60000,
      maxBytes: maxBytes ?? 262144,
      spawnImpl,
      killTree: (pid) => {
        if (Number.isInteger(pid) && pid > 0)
          spawnImpl(taskkillExe, ["/PID", String(pid), "/T", "/F"], {
            shell: false,
            windowsHide: true,
            stdio: "ignore",
          });
      },
    });
    if (result.terminationUnverified) {
      terminationUnverified = true;
      fail("SUPERVISOR_PROCESS_TERMINATION_UNVERIFIED");
    }
    return result;
  };

  const git = (p, cwd, args, opts) =>
    exec(
      p,
      p.gitExe,
      ["--no-optional-locks", "-c", "core.hooksPath=NUL", ...args],
      cwd,
      opts,
    );

  const worktreeDir = (p, sha) =>
    pathLib.join(p.worktreeRoot, "wt", sha.slice(0, 12));

  const checkoutDigest = async (p) => {
    const r = await git(p, p.repoRoot, [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
    ]);
    if (r.exitCode !== 0 || r.truncated) return null;
    return { digest: sha256(r.output), dirty: r.output.length > 0 };
  };

  const withLock = async (fn) => {
    if (terminationUnverified)
      fail("SUPERVISOR_PROCESS_TERMINATION_UNVERIFIED");
    if (busy) fail("SUPERVISOR_BUSY");
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  };

  // Windows Scheduled Task metadata does NOT attest the currently running
  // agent executable, argv, SID or pinned release. Until a separate trusted
  // live-process proof exists, never permit task-based restart.
  const agentProcessIdentity = () => ({
    verified: false,
    reason: "PROCESS_IDENTITY_NOT_CORRELATED",
  });

  const agentTaskState = async () => {
    const task = config.agent.restartTask;
    if (!task) return { exists: false, state: "unknown", enabled: false };
    const r = await runner(
      schtasksExe,
      ["/Query", "/TN", task, "/FO", "CSV", "/NH"],
      {
        env: { SystemRoot: env.SystemRoot ?? "C:\\Windows" },
        timeoutMs: 10000,
        maxBytes: 8192,
        spawnImpl,
      },
    );
    if (r.exitCode !== 0 || r.timedOut || r.spawnFailed || r.truncated)
      return { exists: false, state: "unknown", enabled: false };
    const columns = r.output.trim().split(/","/);
    const state = (columns[columns.length - 1] ?? "").replace(/"/g, "").trim();
    const enabled = state === "Ready" || state === "Running";
    return {
      exists: true,
      state: state ? state.slice(0, 32) : "unknown",
      enabled,
    };
  };

  return async function handle(request) {
    exactKeys(request, ["op", "service", "projectId", "sha", "stage"]);
    if (typeof request.op !== "string") fail("INVALID_SUPERVISOR_REQUEST");

    if (request.op === "device_status") {
      exactKeys(request, ["op"]);
      return { response: boundedDeviceStatus(deviceStatus()) };
    }

    if (request.op === "status") {
      exactKeys(request, ["op", "service"]);
      if (request.service !== "agent") fail("SUPERVISOR_SERVICE_NOT_ALLOWED");
      const task = await agentTaskState();
      const identity = agentProcessIdentity();
      const rev = revision(config.agent.installDir);
      let observation = null;
      // Legacy P520 observer is preserved. The generic callback supports
      // scoped, read-only process correlation on any enrolled Windows PC.
      const identityObserver =
        typeof observeWindowsIdentity === "function"
          ? observeWindowsIdentity
          : observeP520Identity;
      if (typeof identityObserver === "function") {
        try {
          observation = boundedWindowsIdentityObservation(identityObserver());
        } catch {
          // A failed optional readback must not hide authenticated health.
          // Never return raw observer errors, paths or process arguments.
          observation = {
            state: "OBSERVATION_FAILED",
            processIdentityCorrelated: false,
          };
        }
      }
      return {
        response: {
          service: "agent",
          platform: "win32",
          supervisor: "windows-native",
          installed: exists(config.agent.installDir),
          // Configured installation revision; NOT an attestation of the live
          // agent process after an independently run Windows updater.
          runtime: rev ? { commit: rev.commit, source: rev.source } : null,
          runtimeScope: "configured-install-dir",
          activeProcessRuntime: identity,
          ...(observation !== null
            ? { processIdentityObservation: observation }
            : {}),
          state: task.state,
          restart: {
            supported:
              Boolean(config.agent.restartTask) &&
              task.exists &&
              task.enabled &&
              identity.verified,
            mechanism:
              config.agent.restartTask && task.enabled && identity.verified
                ? "scheduled-task"
                : null,
          },
          // Truthful: no Windows updater exists yet; do not imply one.
          update: {
            supported: false,
            scope: "supervisor-command",
            reason: "WINDOWS_UPDATE_NOT_IMPLEMENTED",
            readiness: windowsNativeUpdateReadiness(
              config,
              rev,
              identity,
              observation,
            ),
          },
        },
      };
    }

    if (request.op === "config_validate") {
      exactKeys(request, ["op", "service"]);
      if (request.service !== "agent") fail("SUPERVISOR_SERVICE_NOT_ALLOWED");
      try {
        enrolledAgentSchema.parse(
          JSON.parse(readFile(config.agent.configPath)),
        );
        return { response: { service: "agent", valid: true } };
      } catch (error) {
        return {
          response: {
            service: "agent",
            valid: false,
            reason: classifySupervisorConfigError(error),
          },
        };
      }
    }

    if (request.op === "restart") {
      exactKeys(request, ["op", "service"]);
      if (request.service !== "agent") fail("SUPERVISOR_SERVICE_NOT_ALLOWED");
      const task = await agentTaskState();
      if (!task.exists || !task.enabled) fail("SUPERVISOR_RESTART_UNAVAILABLE");
      if (!config.agent.restartTask || !agentProcessIdentity().verified)
        fail("SUPERVISOR_RESTART_UNAVAILABLE");
      const taskName = config.agent.restartTask;
      return {
        response: { service: "agent", accepted: true },
        afterSend: async () => {
          const opts = {
            env: { SystemRoot: env.SystemRoot ?? "C:\\Windows" },
            timeoutMs: 15000,
            maxBytes: 8192,
            spawnImpl,
          };
          await runner(schtasksExe, ["/End", "/TN", taskName], opts);
          await runner(schtasksExe, ["/Run", "/TN", taskName], opts);
        },
      };
    }

    if (request.op === "disk_space") {
      exactKeys(request, ["op"]);
      const target =
        config.projects[0]?.worktreeRoot ?? config.agent.installDir;
      if (!exists(target)) fail("SUPERVISOR_UNAVAILABLE");
      const stats = statfs(target);
      const blockSize = Number(stats.bsize);
      return {
        response: {
          target: pathLib.parse(target).root,
          totalBytes: Number(stats.blocks) * blockSize,
          freeBytes: Number(stats.bavail) * blockSize,
        },
      };
    }

    if (request.op === "project_status") {
      exactKeys(request, ["op", "projectId"]);
      if (
        typeof request.projectId !== "string" ||
        !PROJECT_ID.test(request.projectId)
      )
        fail("INVALID_SUPERVISOR_REQUEST");
      // The full project() allowlist below remains the ONLY path to
      // project_verify_* operations; these roots are read-only.
      const cmake = config.projects.find((p) => p.id === request.projectId);
      const rust = (config.rustProjects ?? []).find(
        (p) => p.id === request.projectId,
      );
      const full = cmake ?? rust;
      const p =
        full ??
        config.readOnlyProjects?.find(
          (entry) => entry.id === request.projectId,
        );
      if (!p) fail("SUPERVISOR_PROJECT_NOT_AUTHORIZED");
      const present = exists(p.repoRoot);
      return {
        response: {
          projectId: p.id,
          present,
          directory: present,
          gitCheckout: present && exists(pathLib.join(p.repoRoot, ".git")),
          verification: {
            supported: Boolean(full),
            stages: rust ? RUST_STAGES : cmake ? STAGES : [],
            allowFetch: full?.allowFetch ?? false,
          },
        },
      };
    }

    if (request.op === "project_verify_prepare") {
      exactKeys(request, ["op", "projectId", "sha"]);
      const p = project(request.projectId);
      if (typeof request.sha !== "string" || !SHA.test(request.sha))
        fail("INVALID_SUPERVISOR_REQUEST");
      return await withLock(async () => {
        const before = await checkoutDigest(p);
        if (!before) fail("SUPERVISOR_GIT_FAILED");
        let have = await git(p, p.repoRoot, [
          "cat-file",
          "-e",
          `${request.sha}^{commit}`,
        ]);
        let fetched = false;
        if (have.exitCode !== 0 && p.allowFetch) {
          // Object database only; never touches the working tree or index.
          const f = await git(
            p,
            p.repoRoot,
            ["fetch", "--no-tags", "origin", request.sha],
            { timeoutMs: 300000 },
          );
          fetched = f.exitCode === 0;
          have = await git(p, p.repoRoot, [
            "cat-file",
            "-e",
            `${request.sha}^{commit}`,
          ]);
        }
        if (have.exitCode !== 0) fail("SUPERVISOR_SHA_NOT_AVAILABLE");
        const dir = worktreeDir(p, request.sha);
        mkdir(pathLib.join(p.worktreeRoot, "wt"));
        mkdir(pathLib.join(p.worktreeRoot, "tmp"));
        let reused = exists(dir);
        if (!reused) {
          const add = await git(p, p.repoRoot, [
            "worktree",
            "add",
            "--detach",
            dir,
            request.sha,
          ]);
          if (add.exitCode !== 0) fail("SUPERVISOR_WORKTREE_FAILED");
        }
        const head = await git(p, dir, ["rev-parse", "HEAD"]);
        if (
          head.exitCode !== 0 ||
          head.spawnFailed ||
          head.timedOut ||
          head.truncated ||
          head.output.trim() !== request.sha
        )
          fail("SUPERVISOR_WORKTREE_UNVERIFIED");
        const after = await checkoutDigest(p);
        return {
          response: {
            projectId: p.id,
            sha: request.sha,
            worktree: dir,
            reused,
            fetched,
            originalCheckout: {
              dirtyBefore: before.dirty,
              unchanged: Boolean(after && after.digest === before.digest),
            },
          },
        };
      });
    }

    if (request.op === "project_verify_stage") {
      exactKeys(request, ["op", "projectId", "sha", "stage"]);
      const p = project(request.projectId);
      const isRust = (config.rustProjects ?? []).some(
        (entry) => entry.id === request.projectId,
      );
      const allowedStages = isRust ? RUST_STAGES : STAGES;
      if (
        typeof request.sha !== "string" ||
        !SHA.test(request.sha) ||
        !allowedStages.includes(request.stage)
      )
        fail("INVALID_SUPERVISOR_REQUEST");
      return await withLock(async () => {
        const dir = worktreeDir(p, request.sha);
        if (!exists(dir)) fail("SUPERVISOR_WORKTREE_MISSING");
        const head = await git(p, dir, ["rev-parse", "HEAD"]);
        if (
          head.exitCode !== 0 ||
          head.spawnFailed ||
          head.timedOut ||
          head.truncated ||
          head.output.trim() !== request.sha
        )
          fail("SUPERVISOR_WORKTREE_UNVERIFIED");
        const buildDir = pathLib.join(dir, "build");
        let exe;
        let args;
        if (isRust) {
          exe = p.cargoExe;
          args =
            request.stage === "fmt"
              ? ["fmt", "--all", "--", "--check"]
              : request.stage === "clippy"
                ? [
                    "clippy",
                    "--workspace",
                    "--all-targets",
                    "--all-features",
                    "--",
                    "-D",
                    "warnings",
                  ]
                : ["test", "--workspace", "--all-targets", "--all-features"];
        } else if (request.stage === "configure") {
          exe = p.cmakeExe;
          args = [
            "-S",
            dir,
            "-B",
            buildDir,
            "-G",
            p.generator,
            `-DCMAKE_BUILD_TYPE=${p.buildType}`,
          ];
          if (p.qtPrefix) args.push(`-DCMAKE_PREFIX_PATH=${p.qtPrefix}`);
        } else if (request.stage === "build") {
          exe = p.cmakeExe;
          args = ["--build", buildDir, "--config", p.buildType];
        } else {
          exe = p.ctestExe;
          args = [
            "--test-dir",
            buildDir,
            "-C",
            p.buildType,
            "--output-on-failure",
            "--timeout",
            "120",
          ];
        }
        const result = await exec(p, exe, args, dir, {
          timeoutMs: p.stageTimeoutSeconds * 1000,
          maxBytes: p.maxLogBytes,
        });
        const receipt = {
          schema: 1,
          projectId: p.id,
          sha: request.sha,
          stage: request.stage,
          exitCode: result.exitCode,
          passed:
            result.exitCode === 0 && !result.timedOut && !result.spawnFailed,
          timedOut: result.timedOut,
          spawnFailed: result.spawnFailed,
          logTruncated: result.truncated,
          durationMs: result.durationMs,
          logSha256: result.logSha256,
          at: now().toISOString(),
        };
        try {
          const dirReceipts = pathLib.join(p.worktreeRoot, "receipts");
          mkdir(dirReceipts);
          const body = JSON.stringify(receipt, null, 2);
          writeFile(
            pathLib.join(
              dirReceipts,
              `${request.sha.slice(0, 12)}-${request.stage}.json`,
            ),
            body,
          );
          receipt.receiptSha256 = sha256(body);
        } catch {
          receipt.receiptSha256 = null;
        }
        return {
          response: { ...receipt, logTail: result.output.slice(-4096) },
        };
      });
    }

    if (request.op === "project_verify_release") {
      exactKeys(request, ["op", "projectId", "sha"]);
      const p = project(request.projectId);
      if (typeof request.sha !== "string" || !SHA.test(request.sha))
        fail("INVALID_SUPERVISOR_REQUEST");
      return await withLock(async () => {
        const dir = worktreeDir(p, request.sha);
        if (!exists(dir)) fail("SUPERVISOR_WORKTREE_MISSING");
        // Directory names use only a SHA prefix; verify the full commit
        // before removing an existing lane, even when Git considers it clean.
        const head = await git(p, dir, ["rev-parse", "HEAD"]);
        if (
          head.exitCode !== 0 ||
          head.spawnFailed ||
          head.timedOut ||
          head.truncated ||
          head.output.trim() !== request.sha
        )
          fail("SUPERVISOR_WORKTREE_UNVERIFIED");
        const before = await checkoutDigest(p);
        // No --force: a worktree with unsaved changes is refused, not destroyed.
        const rm = await git(p, p.repoRoot, ["worktree", "remove", dir]);
        const after = await checkoutDigest(p);
        return {
          response: {
            released: rm.exitCode === 0 && !exists(dir),
            originalCheckout: {
              unchanged: Boolean(
                before && after && before.digest === after.digest,
              ),
            },
          },
        };
      });
    }

    fail("SUPERVISOR_OPERATION_NOT_ALLOWED");
  };
}

export function macFor(token, nonce, requestJson) {
  return createHmac("sha256", token)
    .update(`${nonce}\n${requestJson}`)
    .digest("hex");
}

// Token files must be private. On Windows this inspects the ACL through
// icacls (fixed executable, fixed argv) and refuses broad principals.
const BROAD_PRINCIPALS =
  /(^|\s|\\)(Everyone|Users|Guests|Authenticated Users|ANONYMOUS LOGON|INTERACTIVE|NETWORK|ALL APPLICATION PACKAGES|ALL RESTRICTED APPLICATION PACKAGES)(:|\s)/i;
export async function verifyTokenFileAcl(
  tokenFile,
  {
    runner = runBounded,
    spawnImpl = spawn,
    env = process.env,
    platform = process.platform,
  } = {},
) {
  if (platform !== "win32") return { ok: false, reason: "NOT_WINDOWS" };
  const r = await runner(`${WIN32_SYSTEM_DIR}\\icacls.exe`, [tokenFile], {
    env: { SystemRoot: env.SystemRoot ?? "C:\\Windows" },
    timeoutMs: 10000,
    maxBytes: 16384,
    spawnImpl,
  });
  // A partial, timed-out or fabricated success response must never authorize
  // a named-pipe listener. In particular, slicing to the first 40 lines could
  // hide a broad principal later in an otherwise successful icacls response.
  if (
    r.exitCode !== 0 ||
    r.spawnFailed ||
    r.timedOut ||
    r.truncated ||
    typeof r.output !== "string" ||
    /\0/.test(r.output)
  )
    return { ok: false, reason: "ICACLS_FAILED" };
  const lines = r.output.split(/\r?\n/);
  // A successful command must describe the exact operator-pinned token file,
  // not a different ACL or only a generic "processed files" summary.
  const firstLine = (lines[0] ?? "").toLowerCase();
  const expectedFile = tokenFile.toLowerCase();
  const boundToFile =
    firstLine === expectedFile || firstLine.startsWith(`${expectedFile} `);
  if (
    lines.length > 40 ||
    !boundToFile ||
    !lines.some((line) => /:\([A-Za-z,]+\)/.test(line))
  )
    return { ok: false, reason: "ICACLS_INCOMPLETE" };
  if (BROAD_PRINCIPALS.test(lines.join("\n")))
    return { ok: false, reason: "TOKEN_ACL_TOO_BROAD" };
  return { ok: true };
}

export async function startWindowsSupervisor({
  pipePath,
  token,
  handler,
  idleMs = 5000,
}) {
  if (typeof token !== "string" || Buffer.byteLength(token) < 32)
    fail("SUPERVISOR_TOKEN_INVALID");
  if (typeof handler !== "function" || !pipePath)
    fail("SUPERVISOR_LISTENER_REQUIRED");
  let active = 0;
  const runningHandlers = new Set();
  const server = net.createServer((socket) => {
    if (active >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    active += 1;
    const nonce = randomBytes(16).toString("hex");
    let received = Buffer.alloc(0);
    let handled = false;
    // Inactivity alone can be reset forever by unauthenticated partial frames.
    // Keep the existing idle limit and bound total authentication time too.
    const authenticationDeadline = setTimeout(
      () => socket.destroy(),
      Math.max(500, idleMs),
    );
    socket.setTimeout(Math.max(500, idleMs), () => socket.destroy());
    socket.write(JSON.stringify({ nonce }) + "\n");
    socket.on("data", async (chunk) => {
      if (handled) return;
      received = Buffer.concat([received, chunk]);
      if (received.length > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      const newline = received.indexOf(10);
      if (newline < 0) return;
      handled = true;
      socket.pause();
      let responseAuth = null;
      const encodeResponse = (value) => {
        const payload = JSON.stringify(value);
        if (!responseAuth) return payload + "\n";
        return (
          JSON.stringify({
            payload,
            mac: windowsPipeResponseMac(
              token,
              nonce,
              responseAuth.clientNonce,
              responseAuth.requestMac,
              payload,
            ),
          }) + "\n"
        );
      };
      try {
        if (newline !== received.length - 1) fail("SUPERVISOR_UNAUTHENTICATED");
        const envelope = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            received.subarray(0, newline),
          ),
        );
        if (
          !envelope ||
          typeof envelope.request !== "object" ||
          envelope.request === null ||
          Array.isArray(envelope.request) ||
          typeof envelope.mac !== "string" ||
          !/^[a-f0-9]{64}$/.test(envelope.mac)
        )
          fail("SUPERVISOR_UNAUTHENTICATED");
        const v2 = Object.hasOwn(envelope, "clientNonce");
        if (
          v2 &&
          (typeof envelope.clientNonce !== "string" ||
            !/^[a-f0-9]{32}$/.test(envelope.clientNonce))
        )
          fail("SUPERVISOR_UNAUTHENTICATED");
        const expected = Buffer.from(
          v2
            ? windowsPipeRequestMac(
                token,
                nonce,
                envelope.clientNonce,
                envelope.request,
              )
            : macFor(token, nonce, JSON.stringify(envelope.request)),
          "hex",
        );
        const given = Buffer.from(envelope.mac, "hex");
        if (
          expected.length !== given.length ||
          !timingSafeEqual(expected, given)
        )
          fail("SUPERVISOR_UNAUTHENTICATED");
        clearTimeout(authenticationDeadline);
        // Old clients may still use the old protocol during migration.
        // New clients require mutual authentication with no downgrade.
        if (v2)
          responseAuth = {
            clientNonce: envelope.clientNonce,
            requestMac: envelope.mac,
          };
        let finish;
        const completion = new Promise((resolve) => {
          finish = resolve;
        });
        runningHandlers.add(completion);
        let result;
        try {
          result = await handler(envelope.request);
        } finally {
          runningHandlers.delete(completion);
          finish();
        }
        const { response, afterSend } = result;
        socket.end(encodeResponse({ ok: true, result: response }), () => {
          if (afterSend)
            setTimeout(
              () => Promise.resolve(afterSend()).catch(() => {}),
              750,
            ).unref?.();
        });
      } catch (error) {
        const code =
          error instanceof CodeBridgeError
            ? publicError(error).error
            : "SUPERVISOR_REQUEST_FAILED";
        socket.end(encodeResponse({ ok: false, error: code }));
      }
    });
    socket.once("close", () => {
      clearTimeout(authenticationDeadline);
      active = Math.max(0, active - 1);
    });
    socket.once("error", () => {});
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ path: pipePath }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      // Socket closure does not mean an already admitted operation has ended.
      // No new connections can be admitted after server.close completes.
      await Promise.all([...runningHandlers]);
    },
  };
}
