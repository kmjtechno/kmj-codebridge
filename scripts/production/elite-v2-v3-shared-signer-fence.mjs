// Reviewed V3-only transaction fence. Shares the exact V2 nonroot signer lock.
// This cannot authorize signing, publish bytes or install an account service.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const V2_V3_SIGNER_ACCOUNT = "kmjsigner";
export const V2_V3_SIGNER_HOME = "/var/lib/kmj-codebridge-signer";
export const V2_V3_SIGNER_DIR =
  V2_V3_SIGNER_HOME + "/.local/state/kmj-codebridge/auto-sign";
export const V2_V3_SIGNER_LOCK = path.posix.join(
  V2_V3_SIGNER_DIR,
  "single-flight.lock",
);
const blocked = () => {
  throw Error("V3_SHARED_SIGNER_FENCE_REQUIRED");
};
const heldFences = new WeakMap();

// Only live tokens issued by this module can be used by the ledger or spool.
// Filesystem test tokens cannot enter the fixed-path production adapters.
export function assertHeldSignerFence(fence, { ownerOnly = false } = {}) {
  const held = heldFences.get(fence);
  if (!held?.active || (ownerOnly && !held.production)) blocked();
  held.check();
  return {
    directory: held.directory,
    ownerUid: held.ownerUid,
    recovery: held.recovery === true,
  };
}

export function requireOwnerSignerIdentity({
  platform = process.platform,
  uid = process.getuid?.(),
  user = os.userInfo(),
  home = os.homedir(),
} = {}) {
  if (
    platform !== "linux" ||
    !Number.isSafeInteger(uid) ||
    uid <= 0 ||
    user?.uid !== uid ||
    user?.username !== V2_V3_SIGNER_ACCOUNT ||
    user?.homedir !== V2_V3_SIGNER_HOME ||
    home !== V2_V3_SIGNER_HOME
  )
    blocked();
  return uid;
}

// Filesystem seam for deterministic Linux tests, NOT the production entrypoint.
// Caller-selected paths are never accepted by withOwnerSignerFence.
function acquireFence(
  { filesystem, directory, parentDirs, ownerUid, operation, recoverAbandoned },
  production = false,
) {
  if (
    typeof directory !== "string" ||
    !path.posix.isAbsolute(directory) ||
    path.posix.normalize(directory) !== directory ||
    !Array.isArray(parentDirs) ||
    !Number.isSafeInteger(ownerUid) ||
    ownerUid <= 0 ||
    typeof operation !== "function" ||
    !filesystem
  )
    blocked();
  const statDir = (file, uid, privateOnly) => {
    try {
      const info = filesystem.lstatSync(file);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        info.uid !== uid ||
        (info.mode & 0o022) !== 0 ||
        (privateOnly && (info.mode & 0o077) !== 0) ||
        filesystem.realpathSync(file) !== file
      )
        blocked();
      return info;
    } catch {
      // Never disclose a private signer path or account name in an OS error.
      blocked();
    }
  };
  for (const parent of parentDirs) {
    if (
      !parent ||
      typeof parent.path !== "string" ||
      typeof parent.privateOnly !== "boolean" ||
      !Number.isSafeInteger(parent.uid) ||
      parent.uid < 0
    )
      blocked();
    statDir(parent.path, parent.uid, parent.privateOnly);
  }
  const before = statDir(directory, ownerUid, true);
  let dirFd;
  let lockFd;
  let recoveryFd;
  let recoveryPath;
  let recoveryInode;
  let acquired;
  let handedOff = false;
  const lockPath = path.posix.join(directory, "single-flight.lock");
  const verifyHeld = (expected) => {
    const held = filesystem.lstatSync(lockPath);
    const still = filesystem.fstatSync(dirFd);
    const namedDirectory = filesystem.lstatSync(directory);
    if (
      !held.isFile() ||
      held.isSymbolicLink() ||
      held.uid !== ownerUid ||
      held.nlink !== 1 ||
      held.dev !== expected.dev ||
      held.ino !== expected.ino ||
      (held.mode & 0o077) !== 0 ||
      still.uid !== ownerUid ||
      still.dev !== before.dev ||
      still.ino !== before.ino ||
      !namedDirectory.isDirectory() ||
      namedDirectory.isSymbolicLink() ||
      namedDirectory.dev !== before.dev ||
      namedDirectory.ino !== before.ino ||
      namedDirectory.uid !== ownerUid ||
      (namedDirectory.mode & 0o077) !== 0 ||
      filesystem.realpathSync(directory) !== directory
    )
      blocked();
  };
  const metadata = () => {
    const text = fs.readFileSync("/proc/self/stat", "utf8");
    const start = text.slice(text.lastIndexOf(")") + 2).split(" ")[19];
    const bootId = fs
      .readFileSync("/proc/sys/kernel/random/boot_id", "utf8")
      .trim();
    if (!/^[0-9]+$/.test(start) || !/^[a-f0-9-]{36}$/.test(bootId)) blocked();
    return (
      JSON.stringify({
        schemaVersion: 1,
        protocol: "elite-v3-signer-fence",
        pid: process.pid,
        processStart: start,
        bootId,
      }) + "\n"
    );
  };
  const openLock = () =>
    filesystem.openSync(
      lockPath,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        fs.constants.O_NOFOLLOW,
      0o600,
    );
  try {
    dirFd = filesystem.openSync(
      directory,
      fs.constants.O_RDONLY |
        fs.constants.O_DIRECTORY |
        fs.constants.O_NOFOLLOW,
    );
    const current = filesystem.fstatSync(dirFd);
    if (
      !current.isDirectory() ||
      current.uid !== ownerUid ||
      (current.mode & 0o077) !== 0 ||
      current.dev !== before.dev ||
      current.ino !== before.ino
    )
      blocked();
    try {
      lockFd = openLock();
    } catch (error) {
      if (error.code !== "EEXIST" || typeof recoverAbandoned !== "function")
        blocked();
      const previous = filesystem.lstatSync(lockPath);
      verifyHeld(previous);
      const oldFd = filesystem.openSync(
        lockPath,
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
      );
      let old;
      try {
        const st = filesystem.fstatSync(oldFd);
        if (st.dev !== previous.dev || st.ino !== previous.ino || st.size > 512)
          blocked();
        old = JSON.parse(filesystem.readFileSync(oldFd, "utf8"));
      } finally {
        filesystem.closeSync(oldFd);
      }
      if (!managedSignerProcessGone(old)) blocked();
      // Recovery itself is exclusive. A failed reconciliation remains sticky;
      // neither an active nor an unknown legacy V2 lock is ever removed.
      recoveryPath = path.posix.join(directory, "single-flight-recovery.lock");
      recoveryFd = filesystem.openSync(
        recoveryPath,
        fs.constants.O_WRONLY |
          fs.constants.O_CREAT |
          fs.constants.O_EXCL |
          fs.constants.O_NOFOLLOW,
        0o600,
      );
      recoveryInode = filesystem.fstatSync(recoveryFd);
      if (
        !recoveryInode.isFile() ||
        recoveryInode.uid !== ownerUid ||
        recoveryInode.nlink !== 1 ||
        (recoveryInode.mode & 0o077) !== 0
      )
        blocked();
      filesystem.writeSync(recoveryFd, metadata());
      filesystem.fsyncSync(recoveryFd);
      filesystem.fsyncSync(dirFd);
      const recoveryToken = Object.freeze({});
      heldFences.set(recoveryToken, {
        active: true,
        production,
        recovery: true,
        directory,
        ownerUid,
        check: () => verifyHeld(previous),
      });
      try {
        verifyHeld(previous);
        if (
          !managedSignerProcessGone(old) ||
          recoverAbandoned(recoveryToken) !== true
        )
          blocked();
      } finally {
        heldFences.get(recoveryToken).active = false;
      }
      verifyHeld(previous);
      filesystem.unlinkSync(lockPath);
      filesystem.fsyncSync(dirFd);
      lockFd = openLock();
    }
    acquired = filesystem.fstatSync(lockFd);
    if (
      !acquired.isFile() ||
      acquired.uid !== ownerUid ||
      acquired.nlink !== 1 ||
      (acquired.mode & 0o077) !== 0
    )
      blocked();
    filesystem.writeSync(lockFd, metadata());
    filesystem.fsyncSync(lockFd);
    filesystem.closeSync(lockFd);
    lockFd = undefined;
    // Fence is durable BEFORE the first V3 use of source/signature bytes.
    filesystem.fsyncSync(dirFd);
    if (recoveryFd !== undefined) {
      const held = filesystem.lstatSync(recoveryPath);
      if (held.dev !== recoveryInode.dev || held.ino !== recoveryInode.ino)
        blocked();
      filesystem.unlinkSync(recoveryPath);
      filesystem.fsyncSync(dirFd);
      filesystem.closeSync(recoveryFd);
      recoveryFd = undefined;
    }
    const token = Object.freeze({});
    heldFences.set(token, {
      active: true,
      production,
      directory,
      ownerUid,
      check: () => verifyHeld(acquired),
    });
    handedOff = true;
    return {
      token,
      complete: () => {
        assertHeldSignerFence(token);
        filesystem.unlinkSync(lockPath);
        filesystem.fsyncSync(dirFd);
      },
      close: () => {
        heldFences.get(token).active = false;
        filesystem.closeSync(dirFd);
      },
    };
  } catch {
    // A failed or interrupted V3 operation retains its lock. Never unlink an
    // existing V2 lock or auto-clear an uncertain failed signing transaction.
    blocked();
  } finally {
    if (lockFd !== undefined) filesystem.closeSync(lockFd);
    if (recoveryFd !== undefined) filesystem.closeSync(recoveryFd);
    // The successful handle owns dirFd until its complete/close pair.
    if (dirFd !== undefined && !handedOff) filesystem.closeSync(dirFd);
  }
}

// Positive Linux process identity evidence only. EPERM or any unrecognized
// state is unknown, never evidence that an old signer is dead.
export function managedSignerProcessGone(record) {
  try {
    if (
      process.platform !== "linux" ||
      record?.schemaVersion !== 1 ||
      record.protocol !== "elite-v3-signer-fence" ||
      !Number.isSafeInteger(record.pid) ||
      record.pid <= 0 ||
      record.pid > 2147483647 ||
      !/^[0-9]+$/.test(record.processStart ?? "") ||
      !/^[a-f0-9-]{36}$/.test(record.bootId ?? "")
    )
      return false;
    const bootId = fs
      .readFileSync("/proc/sys/kernel/random/boot_id", "utf8")
      .trim();
    if (record.bootId !== bootId) return true;
    let raw;
    try {
      raw = fs.readFileSync(`/proc/${record.pid}/stat`, "utf8");
    } catch (error) {
      return error.code === "ENOENT";
    }
    const current = raw.slice(raw.lastIndexOf(")") + 2).split(" ")[19];
    return /^[0-9]+$/.test(current) && current !== record.processStart;
  } catch {
    return false;
  }
}

function runSync(options, production) {
  const held = acquireFence(options, production);
  try {
    const result = options.operation(held.token);
    if (result && typeof result.then === "function") blocked();
    held.complete();
    return result;
  } catch {
    blocked();
  } finally {
    held.close();
  }
}

async function runAsync(options, production) {
  const held = acquireFence(options, production);
  try {
    const result = await options.operation(held.token);
    held.complete();
    return result;
  } catch {
    blocked();
  } finally {
    held.close();
  }
}

export function withPrivateSignerFence(options) {
  return runSync(options, false);
}
export function withPrivateSignerFenceAsync(options) {
  return runAsync(options, false);
}

function ownerOptions(operation, recoverAbandoned) {
  const uid = requireOwnerSignerIdentity();
  const parents = [
    { path: "/", uid: 0, privateOnly: false },
    { path: "/var", uid: 0, privateOnly: false },
    { path: "/var/lib", uid: 0, privateOnly: false },
    { path: V2_V3_SIGNER_HOME, uid, privateOnly: false },
    { path: V2_V3_SIGNER_HOME + "/.local", uid, privateOnly: true },
    { path: V2_V3_SIGNER_HOME + "/.local/state", uid, privateOnly: true },
    {
      path: V2_V3_SIGNER_HOME + "/.local/state/kmj-codebridge",
      uid,
      privateOnly: true,
    },
  ];
  return {
    filesystem: fs,
    directory: V2_V3_SIGNER_DIR,
    parentDirs: parents,
    ownerUid: uid,
    operation,
    recoverAbandoned,
  };
}

export function withOwnerSignerFence(operation) {
  return runSync(ownerOptions(operation), true);
}

export function withOwnerSignerFenceAsync(
  operation,
  { recoverAbandoned } = {},
) {
  return runAsync(ownerOptions(operation, recoverAbandoned), true);
}
