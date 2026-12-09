import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { fail } from "./errors.js";
import { ReleaseStore } from "./release-store.js";
import {
  downloadPinnedHttpsBytes,
  releaseDirectoryName,
  verifyReleaseManifest,
} from "./update.js";
import {
  activateReleaseWithHealthCheck,
  prepareVerifiedRelease,
} from "./update-orchestrator.js";
import { acquireUpdateMaintenance } from "./update-maintenance.js";
import { SUPERVISOR_SOCKET, supervisorRequest } from "./supervisor-client.js";

const version = z
  .string()
  .regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/);
const revision = z.string().regex(/^[a-f0-9]{40}$/);
const absolutePath = z.string().refine((value) => path.isAbsolute(value));
const releaseUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  }, "Requires canonical HTTPS");

export const stableUpdateConfigSchema = z
  .object({
    schema: z.literal(1),
    channel: z.enum(["stable", "beta"]).default("stable"),
    manifestUrl: releaseUrl,
    signatureUrl: releaseUrl,
    trustedKeys: z
      .record(z.string().min(32))
      .refine(
        (keys) =>
          Object.keys(keys).length > 0 &&
          Object.keys(keys).length <= 10 &&
          Object.values(keys).every(
            (key) => !key.includes("PRIVATE KEY") && key.length <= 8192,
          ),
        "Public release keys only",
      ),
    installRoot: absolutePath,
    stateDir: absolutePath,
    agentStateDir: absolutePath,
    workDir: absolutePath,
    supervisorSocket: z.literal(SUPERVISOR_SOCKET).default(SUPERVISOR_SOCKET),
    health: z
      .object({
        attempts: z.number().int().min(1).max(20).default(10),
        delayMs: z.number().int().min(100).max(60000).default(1000),
      })
      .default({}),
  })
  .strict()
  .superRefine((config, ctx) => {
    if (
      new URL(config.manifestUrl).origin !== new URL(config.signatureUrl).origin
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Manifest and signature must share one origin",
      });
    if (path.resolve(config.stateDir) === path.resolve(config.agentStateDir))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Updater state must be isolated from agent state",
      });
  });

const acceptedStateSchema = z
  .object({
    schema: z.literal(1),
    sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    version,
    revision,
    acceptedAt: z.string().datetime({ offset: true }),
  })
  .strict();

// A private leaf directory is not sufficient if an ancestor redirects it.
// This rejects existing path redirects before either reading or creating
// security-critical updater state; it is not a substitute for a protected
// owner-controlled parent directory against concurrent pathname swaps.
function assertNoRedirectedStateAncestors(target) {
  const absolute = path.resolve(target);
  const root = path.parse(absolute).root;
  let current = root;
  for (const component of absolute.slice(root.length).split(path.sep)) {
    if (!component) continue;
    current = path.join(current, component);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      fail("UPDATE_STATE_ROOT_INVALID");
    }
    if (stat.isSymbolicLink() || !stat.isDirectory())
      fail("UPDATE_STATE_ROOT_INVALID");
    if (process.platform !== "win32") {
      // Even mode 0700 is not trustworthy when a different unprivileged
      // identity owns an ancestor: that owner can rename the entire subtree.
      // Trust only the updater identity or root for every existing component.
      if (stat.uid !== 0 && stat.uid !== process.getuid())
        fail("UPDATE_STATE_ROOT_INVALID");
      if ((stat.mode & 0o022) !== 0) {
        // A group/world-writable ancestor permits path substitution.
        // Root-owned sticky public directories (e.g. /tmp) protect entries
        // owned by this process or root; child ownership is checked above.
        const rootOwnedSticky = stat.uid === 0 && (stat.mode & 0o1000) !== 0;
        if (!rootOwnedSticky) fail("UPDATE_STATE_ROOT_INVALID");
      }
    }
  }
}

function assertSecureStateRoot(target) {
  assertNoRedirectedStateAncestors(target);
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    fail("UPDATE_STATE_ROOT_INVALID");
  }
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (process.platform !== "win32" &&
      (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
  )
    fail("UPDATE_STATE_ROOT_INVALID");
  return path.resolve(target);
}

export function canCreateEntries(directory) {
  if (process.platform === "win32") return true;
  try {
    fs.accessSync(directory, fs.constants.W_OK | fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function secureDirectory(target) {
  // Refuse a static symlinked ancestor before mkdir can create a state root
  // outside the intended path, then recheck the resulting path.
  assertNoRedirectedStateAncestors(target);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  // A directory fsync does not persist its own entry in the parent. Persist
  // every ancestor's child entry (including recursively created parents)
  // before a signed sequence can be written. Always sync, even for existing
  // paths: an earlier interrupted mkdir may not have been durable.
  assertSecureStateRoot(target);
  const absolute = path.resolve(target);
  const root = path.parse(absolute).root;
  let parent = root;
  for (const component of absolute.slice(root.length).split(path.sep)) {
    if (!component) continue;
    // Only a directory this identity can write could have received a newly
    // created child entry from us. Ancestors we cannot write (/, /home with
    // 0755 root ownership, x-only 0711 directories) predate this updater and
    // are not ours to sync; opening them for read would fail with EACCES and
    // permanently block updates. Every directory we CAN write must sync.
    if (canCreateEntries(parent)) fsyncUpdaterStateDirectory(parent);
    parent = path.join(parent, component);
  }
  return assertSecureStateRoot(target);
}

function existingDirectory(target, code) {
  try {
    const stat = fs.lstatSync(target);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail(code);
    return path.resolve(target);
  } catch (error) {
    if (error?.code === code) throw error;
    fail(code);
  }
}

function acceptedStateFile(stateDir) {
  return path.join(stateDir, "stable-update-state.json");
}

// The anti-rollback watermark is security state, not an optional cache.
// A dangling symlink must never be mistaken for an absent state file.
export function readAcceptedUpdateState(stateDir) {
  // Absence of a watermark is meaningful only inside a verified private
  // state root. A missing or redirected root must never look like first boot.
  assertSecureStateRoot(stateDir);
  const file = acceptedStateFile(stateDir);
  let before;
  try {
    before = fs.lstatSync(file);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    fail("UPDATE_STATE_INVALID");
  }
  const trusted = (stat) =>
    stat.isFile() &&
    !stat.isSymbolicLink() &&
    stat.nlink === 1 &&
    stat.size > 0 &&
    stat.size <= 4096 &&
    (process.platform === "win32" ||
      (stat.uid === process.getuid() && (stat.mode & 0o077) === 0));
  if (!trusted(before)) fail("UPDATE_STATE_INVALID");
  let fd;
  try {
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
    );
    const after = fs.fstatSync(fd);
    if (
      !trusted(after) ||
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size
    )
      fail("UPDATE_STATE_INVALID");
    return acceptedStateSchema.parse(JSON.parse(fs.readFileSync(fd, "utf8")));
  } catch {
    fail("UPDATE_STATE_INVALID");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function fsyncUpdaterStateDirectory(stateDir) {
  // A failed directory open, fsync, or close leaves durability unproven.
  // Normalize all three to the same fail-closed operator diagnostic, including
  // the post-rename watermark sync. Windows activation is unsupported.
  if (process.platform === "win32") return;
  let dirFd;
  try {
    dirFd = fs.openSync(
      stateDir,
      fs.constants.O_RDONLY |
        (fs.constants.O_DIRECTORY ?? 0) |
        (fs.constants.O_NOFOLLOW ?? 0),
    );
    fs.fsyncSync(dirFd);
  } catch {
    fail("UPDATE_STATE_DURABILITY_UNPROVEN");
  } finally {
    if (dirFd !== undefined) {
      try {
        fs.closeSync(dirFd);
      } catch {
        fail("UPDATE_STATE_DURABILITY_UNPROVEN");
      }
    }
  }
}

export function writeAcceptedUpdateState(stateDir, manifest, now = Date.now()) {
  const state = acceptedStateSchema.parse({
    schema: 1,
    sequence: manifest.sequence,
    version: manifest.version,
    revision: manifest.revision,
    acceptedAt: new Date(now).toISOString(),
  });
  // The exported writer must enforce its own state-root policy, even when
  // called without runStableUpdate's outer maintenance lease.
  secureDirectory(stateDir);
  // Atomic mkdir serializes writers across processes. Never remove an
  // existing/abandoned lock automatically: it requires owner reconciliation.
  const lock = path.join(stateDir, ".stable-update-state.lock");
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch {
    fail("UPDATE_STATE_LOCKED");
  }
  // Persist the lock before any watermark replacement. If this fails, the
  // lock remains for owner reconciliation rather than permitting a retry.
  fsyncUpdaterStateDirectory(stateDir);
  let temp = null;
  let renamed = false;
  let durable = false;
  let primary = null;
  try {
    // Read and compare while holding the lock, not before acquiring it.
    const accepted = readAcceptedUpdateState(stateDir);
    // A previously accepted sequence is immutable, even for an identical
    // manifest. Rewriting it would erase the original acceptance witness.
    if (accepted && state.sequence <= accepted.sequence)
      fail("UPDATE_STATE_ROLLBACK_REJECTED");
    const file = acceptedStateFile(stateDir);
    temp = `${file}.tmp-${process.pid}-${randomUUID()}`;
    const fd = fs.openSync(temp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(state) + "\n");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
    temp = null;
    renamed = true;
    // The rename is not durable until the parent directory is synced.
    fsyncUpdaterStateDirectory(stateDir);
    durable = true;
    return state;
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    if (temp !== null) {
      try {
        fs.unlinkSync(temp);
      } catch {
        // The original failure still rejects the update; do not remove an
        // unverified pathname by following a symlink or retrying elsewhere.
      }
    }
    // A failed post-rename directory fsync is an ambiguous durability state.
    // Keep the lock so no automatic retry can silently lower the watermark.
    if (!renamed || durable) {
      try {
        // The watermark (if changed) was already fsynced before unlock.
        // Do not fsync the parent AFTER rmdir: if that sync fails, the
        // guard is already gone and the error would falsely claim it remains.
        // An unsynced lock deletion may be replayed after a crash, leaving
        // a stale lock that safely requires owner reconciliation.
        fs.rmdirSync(lock);
      } catch {
        // A cleanup failure must never replace the original rejection. The
        // retained lock keeps the next writer failing closed until the owner
        // reconciles it. With no primary error, report the retained lock.
        if (primary === null) fail("UPDATE_STATE_LOCK_RELEASE_FAILED");
      }
    }
  }
}

function markerFor(store, releaseName) {
  const target = path.join(store.releases, releaseName);
  if (!fs.existsSync(target)) return null;
  const stat = fs.lstatSync(target);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    fail("UPDATE_RELEASE_NOT_FOUND");
  try {
    const marker = JSON.parse(
      fs.readFileSync(path.join(target, ".codebridge-release.json"), "utf8"),
    );
    if (
      marker?.schema !== 1 ||
      !Number.isSafeInteger(marker.sequence) ||
      marker.sequence < 0 ||
      !version.safeParse(marker.version).success ||
      !revision.safeParse(marker.revision).success ||
      !/^[a-f0-9]{64}$/.test(marker.sha256 ?? "")
    )
      fail("UPDATE_RELEASE_MARKER_INVALID");
    return { ...marker, target };
  } catch (error) {
    if (error?.code === "UPDATE_RELEASE_MARKER_INVALID") throw error;
    fail("UPDATE_RELEASE_MARKER_INVALID");
  }
}

function releaseMatchesManifest(marker, manifest) {
  return Boolean(
    marker &&
    marker.sequence === manifest.sequence &&
    marker.version === manifest.version &&
    marker.revision === manifest.revision &&
    marker.sha256 === manifest.sha256,
  );
}

function assertMaintenanceRuntime(store, releaseName) {
  try {
    const file = path.join(store.releases, releaseName, "package.json");
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536)
      fail("UPDATE_RUNTIME_MAINTENANCE_UNSUPPORTED");
    const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    if (pkg.codebridgeAgentUpdateProtocol !== 1)
      fail("UPDATE_RUNTIME_MAINTENANCE_UNSUPPORTED");
  } catch {
    fail("UPDATE_RUNTIME_MAINTENANCE_UNSUPPORTED");
  }
}

function currentReleaseMarker(store) {
  const current = store.status().current;
  return current ? markerFor(store, current) : null;
}

function reusableRelease(store, manifest) {
  const name = releaseDirectoryName(manifest);
  const marker = markerFor(store, name);
  if (!marker) return null;
  if (!releaseMatchesManifest(marker, manifest))
    fail("UPDATE_RELEASE_MARKER_INVALID");
  return { name, target: marker.target, reused: true };
}

function connectionEvidence(stateDir) {
  const file = path.join(stateDir, "connection.json");
  if (!fs.existsSync(file)) return null;
  try {
    const body = JSON.parse(fs.readFileSync(file, "utf8"));
    const time = Date.parse(body?.connectedAt ?? "");
    if (!Number.isFinite(time)) return null;
    return { ...body, time };
  } catch {
    return null;
  }
}

export function freshAuthenticatedConnection(
  stateDir,
  notBefore,
  expectedManifest = null,
) {
  const evidence = connectionEvidence(stateDir);
  if (!evidence || evidence.time < notBefore) return false;
  if (!expectedManifest) return true;
  return Boolean(
    evidence.version === expectedManifest.version &&
    evidence.release?.sequence === expectedManifest.sequence &&
    evidence.release?.version === expectedManifest.version &&
    evidence.release?.revision === expectedManifest.revision &&
    evidence.release?.sha256 === expectedManifest.sha256,
  );
}

export function defaultStableUpdatePreflight(
  { stagingDir },
  {
    run = execFileSync,
    npmPath = path.join(
      path.dirname(process.execPath),
      process.platform === "win32" ? "npm.cmd" : "npm",
    ),
  } = {},
) {
  for (const relative of [
    "package.json",
    "package-lock.json",
    "src/cli.js",
    "src/agent.js",
    "src/supervisor.js",
    "src/supervisor-client.js",
  ]) {
    const file = path.join(stagingDir, relative);
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile())
      fail("UPDATE_PREFLIGHT_FAILED");
  }

  try {
    run(
      npmPath,
      ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
      {
        cwd: stagingDir,
        encoding: "utf8",
        timeout: 120000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: {
          PATH: [
            path.dirname(process.execPath),
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
          ].join(path.delimiter),
          HOME: stagingDir,
          npm_config_cache: path.join(stagingDir, ".npm-cache"),
          LANG: "C.UTF-8",
        },
      },
    );

    for (const relative of [
      "src/cli.js",
      "src/agent.js",
      "src/supervisor.js",
      "src/supervisor-client.js",
    ])
      run(process.execPath, ["--check", path.join(stagingDir, relative)], {
        cwd: stagingDir,
        encoding: "utf8",
        timeout: 10000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      });
  } catch {
    fail("UPDATE_PREFLIGHT_FAILED");
  }

  const modules = path.join(stagingDir, "node_modules");
  if (
    !fs.existsSync(modules) ||
    !fs.lstatSync(modules).isDirectory() ||
    fs.lstatSync(modules).isSymbolicLink()
  )
    fail("UPDATE_PREFLIGHT_FAILED");
  return true;
}

// The signed manifest's `nodeMajor` is the only compatibility contract the
// runtime verifies before activation: it is not advisory metadata. A release
// staged and activated on a host whose actual interpreter is a different
// major version would not merely warn (npm's own engines check is a
// non-fatal warning, and nothing else in this pipeline inspects the running
// Node version) — it would replace the known-good `current` symlink with a
// release this exact host cannot run, bricking the service until someone
// manually intervenes. This check is deliberately cheap and runs immediately
// after signature/channel verification, before any archive download, so an
// incompatible host fails closed without spending bandwidth or touching the
// release store.
export function currentNodeMajor(rawVersion = process.versions.node) {
  const major = Number(String(rawVersion).split(".")[0]);
  if (!Number.isInteger(major) || major < 1)
    fail("UPDATE_NODE_VERSION_INVALID");
  return major;
}

function assertNodeCompatible(manifest, nodeMajor) {
  if (manifest.nodeMajor !== nodeMajor) fail("UPDATE_NODE_INCOMPATIBLE");
}

async function fixedAgentRestart(socketPath, request = supervisorRequest) {
  const result = await request(
    socketPath,
    { op: "restart", service: "agent" },
    { timeoutMs: 5000 },
  );
  if (!result?.accepted || result.service !== "agent")
    fail("UPDATE_ACTIVATION_RESTART_FAILED");
}

export async function runStableUpdate(
  rawConfig,
  {
    fetchBytes = downloadPinnedHttpsBytes,
    verifyManifest = verifyReleaseManifest,
    createStore = (config) =>
      new ReleaseStore({
        installRoot: config.installRoot,
        stateDir: config.stateDir,
      }),
    prepare = prepareVerifiedRelease,
    activate = activateReleaseWithHealthCheck,
    restartRequest = supervisorRequest,
    acquireMaintenance = (config) =>
      acquireUpdateMaintenance(config, {
        status: () =>
          restartRequest(config.supervisorSocket, {
            op: "status",
            service: "agent",
          }),
      }),
    preflight = defaultStableUpdatePreflight,
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    nodeMajor = currentNodeMajor(),
  } = {},
) {
  const config = stableUpdateConfigSchema.parse(rawConfig);
  secureDirectory(config.stateDir);
  secureDirectory(config.workDir);
  const agentStateDir = existingDirectory(
    config.agentStateDir,
    "UPDATE_AGENT_STATE_INVALID",
  );

  const maintenance = acquireMaintenance(config);
  try {
    const store = createStore(config);
    const accepted = readAcceptedUpdateState(config.stateDir);
    const currentMarker = currentReleaseMarker(store);
    const minimumSequence = Math.max(
      accepted?.sequence ?? -1,
      currentMarker?.sequence ?? -1,
    );

    const [rawManifest, rawSignature] = await Promise.all([
      fetchBytes(config.manifestUrl, { maxBytes: 65536 }),
      fetchBytes(config.signatureUrl, { maxBytes: 1024 }),
    ]);
    let signature;
    try {
      signature = new TextDecoder("utf-8", { fatal: true })
        .decode(rawSignature)
        .trim();
    } catch {
      fail("UPDATE_SIGNATURE_INVALID");
    }

    const manifest = verifyManifest(
      rawManifest,
      signature,
      config.trustedKeys,
      {
        minimumSequence: -1,
      },
    );
    if (manifest.channel !== config.channel) fail("UPDATE_CHANNEL_MISMATCH");
    assertNodeCompatible(manifest, nodeMajor);

    if (manifest.sequence < minimumSequence) fail("UPDATE_ROLLBACK_REJECTED");
    if (manifest.sequence === minimumSequence) {
      maintenance.assertHeld?.();
      if (releaseMatchesManifest(currentMarker, manifest))
        return {
          updated: false,
          current: releaseDirectoryName(manifest),
          sequence: manifest.sequence,
          version: manifest.version,
        };
      fail("UPDATE_ROLLBACK_REJECTED");
    }

    let release = reusableRelease(store, manifest);
    if (!release) {
      const prepared = await prepare({
        rawManifest,
        signature,
        trustedKeys: config.trustedKeys,
        minimumSequence: -1,
        store,
        workDir: config.workDir,
        verifyManifest: () => manifest,
        preflight,
      });
      release = prepared.release;
    }

    assertMaintenanceRuntime(store, release.name);
    await maintenance.drain();
    const activationStart = now();
    // Reserve the verified signed sequence durably BEFORE changing the active
    // release. A crash after activation must never allow replay of an older
    // signed manifest. Failure or rollback leaves this high-water mark intact;
    // further automatic attempts require protected owner reconciliation: the
    // same signed manifest cannot be retried; the owner signs a higher sequence.
    maintenance.assertHeld?.();
    writeAcceptedUpdateState(config.stateDir, manifest, activationStart);
    let rollbackStart = null;
    const activation = await activate({
      store,
      releaseName: release.name,
      assertMaintenance: () => maintenance.assertHeld?.(),
      beforeMutation: (phase) => {
        maintenance.assertHeld?.();
        if (phase === "rollback") rollbackStart = now();
      },
      restart: () => {
        maintenance.assertHeld?.();
        return fixedAgentRestart(config.supervisorSocket, restartRequest);
      },
      healthCheck: async () =>
        freshAuthenticatedConnection(agentStateDir, activationStart, manifest),
      rollbackHealthCheck: async () =>
        Boolean(currentMarker) &&
        rollbackStart !== null &&
        freshAuthenticatedConnection(
          agentStateDir,
          rollbackStart,
          currentMarker,
        ),
      attempts: config.health.attempts,
      delayMs: config.health.delayMs,
      sleep,
    });

    maintenance.assertHeld?.();
    return {
      updated: activation.changed,
      current: activation.current,
      previous: activation.previous,
      healthy: activation.healthy,
      sequence: manifest.sequence,
      version: manifest.version,
      reused: Boolean(release.reused),
    };
  } finally {
    maintenance.close();
  }
}

export async function runStableRollback(
  rawConfig,
  {
    createStore = (config) =>
      new ReleaseStore({
        installRoot: config.installRoot,
        stateDir: config.stateDir,
      }),
    restartRequest = supervisorRequest,
    acquireMaintenance = (config) =>
      acquireUpdateMaintenance(config, {
        status: () =>
          restartRequest(config.supervisorSocket, {
            op: "status",
            service: "agent",
          }),
      }),
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  const config = stableUpdateConfigSchema.parse(rawConfig);
  secureDirectory(config.stateDir);
  const agentStateDir = existingDirectory(
    config.agentStateDir,
    "UPDATE_AGENT_STATE_INVALID",
  );
  const maintenance = acquireMaintenance(config);
  try {
    const store = createStore(config);
    const before = store.status();
    if (!before.previous) fail("UPDATE_ROLLBACK_UNAVAILABLE");

    const previousMarker = markerFor(store, before.previous);
    if (!previousMarker) fail("UPDATE_ROLLBACK_UNAVAILABLE");
    assertMaintenanceRuntime(store, before.previous);
    await maintenance.drain();
    const rollbackStart = now();
    const restart = () => {
      maintenance.assertHeld?.();
      return fixedAgentRestart(config.supervisorSocket, restartRequest);
    };
    maintenance.assertHeld?.();
    const result = store.rollback();
    try {
      await restart();
    } catch {
      maintenance.assertHeld?.();
      store.rollback();
      await restart();
      fail("UPDATE_ROLLBACK_RESTART_FAILED");
    }

    for (let attempt = 0; attempt < config.health.attempts; attempt += 1) {
      maintenance.assertHeld?.();
      if (
        freshAuthenticatedConnection(
          agentStateDir,
          rollbackStart,
          previousMarker,
        )
      ) {
        maintenance.assertHeld?.();
        return { rolledBack: true, ...result };
      }
      if (attempt + 1 < config.health.attempts)
        await sleep(config.health.delayMs);
    }

    maintenance.assertHeld?.();
    store.rollback();
    await restart();
    fail("UPDATE_ROLLBACK_HEALTH_FAILED");
  } finally {
    maintenance.close();
  }
}
