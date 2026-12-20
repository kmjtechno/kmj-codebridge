import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { acquireAgentLock, releaseAgentLock } from "../src/agent-lock.js";

function tempState(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-agent-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("agent lock replaces a proven-stale legacy PID lock", (t) => {
  const dir = tempState(t);
  const lockPath = path.join(dir, "agent.lock");
  const stalePid = 42424242;
  const originalKill = process.kill.bind(process);
  t.mock.method(process, "kill", (pid, signal) => {
    if (pid === stalePid) {
      const error = new Error("missing process");
      error.code = "ESRCH";
      throw error;
    }
    return originalKill(pid, signal);
  });
  fs.writeFileSync(lockPath, String(stalePid), { mode: 0o600 });

  const lock = acquireAgentLock(dir);
  const stored = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  assert.equal(stored.pid, process.pid);
  assert.equal(stored.owner, lock.owner);

  releaseAgentLock(lock);
  assert.equal(fs.existsSync(lockPath), false);
});

test("old legacy mtime cannot authorize replacing a live or reused PID", (t) => {
  const dir = tempState(t);
  const lockPath = path.join(dir, "agent.lock");
  fs.writeFileSync(lockPath, String(process.pid), { mode: 0o600 });
  const old = new Date("2000-01-01T00:00:00Z");
  fs.utimesSync(lockPath, old, old);

  assert.throws(
    () => acquireAgentLock(dir),
    /AGENT_ALREADY_RUNNING_OR_STALE_LOCK/,
  );
  assert.equal(fs.readFileSync(lockPath, "utf8"), String(process.pid));
});

test("agent lock refuses to replace a lock owned by a live process", (t) => {
  const dir = tempState(t);
  fs.writeFileSync(path.join(dir, "agent.lock"), String(process.pid), {
    mode: 0o600,
  });

  assert.throws(
    () => acquireAgentLock(dir),
    /AGENT_ALREADY_RUNNING_OR_STALE_LOCK/,
  );
});

test("agent lock release does not remove a replacement owner", (t) => {
  const dir = tempState(t);
  const lock = acquireAgentLock(dir);
  fs.writeFileSync(
    lock.path,
    JSON.stringify({ pid: process.pid, bootId: null, owner: "replacement" }),
    { mode: 0o600 },
  );

  releaseAgentLock(lock);
  assert.equal(fs.existsSync(lock.path), true);
});

const moduleUrl = new URL("../src/agent-lock.js", import.meta.url).href;

function compete(dir) {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { acquireAgentLock } from ${JSON.stringify(moduleUrl)};
      try {
        acquireAgentLock(process.argv[1]);
        console.log("ACQUIRED");
      } catch (error) {
        console.log(error.code ?? "ERROR");
      }`,
      dir,
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  return child.stdout.trim();
}

test("competing process cannot acquire during stale proof and replacement", (t) => {
  const dir = tempState(t);
  const file = path.join(dir, "agent.lock");
  const stalePid = 42424242;
  const originalKill = process.kill.bind(process);
  fs.writeFileSync(file, String(stalePid), { mode: 0o600 });
  let checked = false;
  t.mock.method(process, "kill", (pid, signal) => {
    if (pid !== stalePid) return originalKill(pid, signal);
    assert.equal(compete(dir), "AGENT_LOCK_MUTATION_GUARD_HELD");
    assert.equal(fs.readFileSync(file, "utf8"), String(stalePid));
    checked = true;
    throw Object.assign(new Error("missing process"), { code: "ESRCH" });
  });

  const lock = acquireAgentLock(dir);
  assert.equal(checked, true);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).owner, lock.owner);
  assert.equal(compete(dir), "AGENT_ALREADY_RUNNING_OR_STALE_LOCK");
  releaseAgentLock(lock);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(file + ".mutation"), false);
});

test("competing process cannot acquire between release proof and unlink", (t) => {
  const dir = tempState(t);
  const lock = acquireAgentLock(dir);
  const original = fs.readFileSync;
  let checked = false;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    const result = original(file, ...args);
    if (file === lock.path && !checked) {
      checked = true;
      assert.equal(compete(dir), "AGENT_LOCK_MUTATION_GUARD_HELD");
    }
    return result;
  });
  releaseAgentLock(lock);
  assert.equal(checked, true);
  assert.equal(fs.existsSync(lock.path), false);
  assert.equal(fs.existsSync(lock.path + ".mutation"), false);
});

test("a crashed lock mutation leaves a fail-closed guard and retained lock", (t) => {
  const dir = tempState(t);
  const file = path.join(dir, "agent.lock");
  fs.writeFileSync(file, "42424242", { mode: 0o600 });
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import fs from "node:fs";
      import { acquireAgentLock } from ${JSON.stringify(moduleUrl)};
      const original = fs.openSync;
      fs.openSync = (...args) => {
        if (args[1] === "wx") process.exit(73);
        return original(...args);
      };
      acquireAgentLock(process.argv[1]);`,
      dir,
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.ifError(child.error);
  assert.equal(child.status, 73, child.stderr);
  assert.equal(fs.statSync(file + ".mutation").isDirectory(), true);
  assert.throws(() => acquireAgentLock(dir), /AGENT_LOCK_MUTATION_GUARD_HELD/);
  assert.equal(fs.readFileSync(file, "utf8"), "42424242");
  assert.equal(fs.statSync(file + ".mutation").isDirectory(), true);
});

test("a different recorded Linux boot ID permits stale recovery", (t) => {
  if (process.platform !== "linux") {
    t.skip("Linux kernel boot ID contract");
    return;
  }
  const bootId = fs
    .readFileSync("/proc/sys/kernel/random/boot_id", "utf8")
    .trim();
  const dir = tempState(t);
  const file = path.join(dir, "agent.lock");
  fs.writeFileSync(
    file,
    JSON.stringify({ pid: process.pid, bootId: "different-boot", owner: null }),
    { mode: 0o600 },
  );
  const lock = acquireAgentLock(dir);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).bootId, bootId);
  releaseAgentLock(lock);
});
