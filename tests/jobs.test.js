import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JobRunner } from "../src/jobs.js";
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-jobs-"));
  const runner = new JobRunner(root, { maxConcurrent: 1 });
  t.after(async () => {
    await runner.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, runner };
}
async function finished(r, id) {
  for (let i = 0; i < 100; i++) {
    const j = r.get(id, "p1");
    if (!["running", "queued"].includes(j.state)) return j;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw Error("job timed out");
}
const opts = (root, key, script) => ({
  project: "p1",
  gate: "unit",
  key,
  cwd: root,
  command: process.execPath,
  args: ["-e", script],
  timeoutMs: 2000,
});
test("runs command without a shell and persists result", async (t) => {
  const { root, runner } = fixture(t);
  const j = runner.run(opts(root, "a", 'console.log("hello")'));
  const done = await finished(runner, j.id);
  assert.equal(done.state, "succeeded");
  assert.equal(done.exitCode, 0);
  assert.match(done.output, /hello/);
});
test("synchronous spawn failure is terminal and does not stall the queue", async (t) => {
  const { root, runner } = fixture(t);
  const failed = runner.run({
    ...opts(root, "sync-spawn-error", ""),
    args: ["-e", "invalid\0argument"],
  });
  assert.equal(failed.state, "failed");
  assert.equal(failed.output, "JOB_SPAWN_FAILED");
  assert.equal(failed.exitCode, null);
  assert.equal(runner.capacity(root).activeJobs, 0);
  const following = runner.run(opts(root, "after-spawn-error", ""));
  assert.equal((await finished(runner, following.id)).state, "succeeded");
  const reopened = new JobRunner(root);
  try {
    assert.equal(reopened.get(failed.id, "p1").state, "failed");
  } finally {
    await reopened.close();
  }
});

test("idempotency key returns the same job without executing twice", async (t) => {
  const { root, runner } = fixture(t);
  const o = opts(root, "same", 'console.log("once")');
  const a = runner.run(o);
  const b = runner.run(o);
  assert.equal(a.id, b.id);
  await finished(runner, a.id);
  const reload = new JobRunner(root);
  assert.equal(reload.run(o).id, a.id);
  await reload.close();
});
test("reusing a key for different input is rejected", async (t) => {
  const { root, runner } = fixture(t);
  runner.run(opts(root, "key", "console.log(1)"));
  assert.throws(
    () => runner.run(opts(root, "key", "console.log(2)")),
    /IDEMPOTENCY_CONFLICT/,
  );
});
test("project cannot read another project job", async (t) => {
  const { root, runner } = fixture(t);
  const j = runner.run(opts(root, "job", ""));
  assert.throws(() => runner.get(j.id, "p2"), /JOB_NOT_FOUND/);
});
test("concurrency limit queues excess work and drains it without retry", async (t) => {
  const { root, runner } = fixture(t);
  const first = runner.run(opts(root, "one", "setTimeout(()=>{},150)"));
  const second = runner.run(opts(root, "two", 'console.log("second")'));
  assert.equal(first.state, "running");
  assert.equal(second.state, "queued");
  assert.equal(runner.capacity(root).queuedJobs, 1);

  assert.equal((await finished(runner, first.id)).state, "succeeded");
  const secondDone = await finished(runner, second.id);
  assert.equal(secondDone.state, "succeeded");
  assert.match(secondDone.output, /second/);
});
test("captures failure and enforces output cap", async (t) => {
  const { root, runner } = fixture(t);
  const j = runner.run(
    opts(root, "fail", 'console.log("x".repeat(200000));process.exit(7)'),
  );
  const done = await finished(runner, j.id);
  assert.equal(done.exitCode, 7);
  assert.equal(done.state, "failed");
  assert.ok(Buffer.byteLength(done.output) <= 32768);
  assert.equal(done.truncated, true);
});
test("verbose failures retain ending diagnostics without leaking secrets", async (t) => {
  const { root, runner } = fixture(t);
  const script = [
    'process.stdout.write("BEGIN_GATE_CONTEXT\\n");',
    'process.stdout.write("x".repeat(150000));',
    'process.stdout.write("\\nACTUAL_FAILURE_AT_END token=extremelyprivatevalue\\n");',
    "process.exitCode = 11;",
  ].join("");
  const job = runner.run(opts(root, "long-fail", script));
  const done = await finished(runner, job.id);
  assert.equal(done.exitCode, 11);
  assert.equal(done.state, "failed");
  assert.equal(done.truncated, true);
  assert.match(done.output, /BEGIN_GATE_CONTEXT/);
  assert.match(done.output, /output truncated; final diagnostic lines follow/);
  assert.match(done.output, /ACTUAL_FAILURE_AT_END/);
  assert.match(done.output, /token=\[REDACTED\]/);
  assert.doesNotMatch(done.output, /extremelyprivatevalue/);
  assert.ok(Buffer.byteLength(done.output) <= 32768);
  const reload = new JobRunner(root);
  assert.match(reload.get(job.id, "p1").output, /ACTUAL_FAILURE_AT_END/);
  await reload.close();
});

test("timeout terminates the job", async (t) => {
  const { root, runner } = fixture(t);
  const j = runner.run({
    ...opts(root, "timeout", "setTimeout(()=>{},10000)"),
    timeoutMs: 100,
  });
  const done = await finished(runner, j.id);
  assert.equal(done.state, "timed_out");
});
test("cancel terminates a running job", async (t) => {
  const { root, runner } = fixture(t);
  const j = runner.run(opts(root, "cancel", "setTimeout(()=>{},10000)"));
  runner.cancel(j.id, "p1");
  assert.equal((await finished(runner, j.id)).state, "cancelled");
});
test("shutdown preserves the first accepted cancellation reason", async (t) => {
  const { root, runner } = fixture(t);
  const job = runner.run(
    opts(root, "cancel-close", "setTimeout(()=>{},10000)"),
  );
  runner.cancel(job.id, "p1");
  await runner.close();
  assert.equal(runner.get(job.id, "p1").state, "cancelled");
});

test("subsequent stop requests cannot overwrite a timeout", async (t) => {
  const { root, runner } = fixture(t);
  const job = runner.run(
    opts(root, "timeout-cancel", "setTimeout(()=>{},10000)"),
  );
  runner.stop(job.id, "timed_out");
  runner.cancel(job.id, "p1");
  assert.equal((await finished(runner, job.id)).state, "timed_out");
});

test("restart marks stale running records interrupted, never reruns", async (t) => {
  const { root, runner } = fixture(t);
  await runner.close();
  fs.writeFileSync(
    path.join(root, "orphan.json"),
    JSON.stringify({
      id: "orphan",
      project: "p1",
      key: "old",
      fingerprint: "x",
      state: "running",
      output: "",
    }),
  );
  const reload = new JobRunner(root);
  assert.equal(reload.get("orphan", "p1").state, "interrupted");
  await reload.close();
});
test(
  "cancel kills SIGTERM-ignoring descendants even after parent exits",
  { skip: process.platform === "win32" },
  async (t) => {
    const { root, runner } = fixture(t);
    const marker = path.join(root, "child.pid"),
      beat = path.join(root, "beat");
    const childCode = `process.on('SIGTERM',()=>{});const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>fs.writeFileSync(${JSON.stringify(beat)},String(Date.now())),30);`;
    const script = `const {spawn}=require('node:child_process');spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'ignore'});setInterval(()=>{},1000);`;
    const job = runner.run({
      ...opts(root, "descendant", script),
      timeoutMs: 30000,
    });
    let pid;
    t.after(() => {
      if (pid)
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
    });
    for (let i = 0; i < 100 && !fs.existsSync(beat); i++)
      await new Promise((r) => setTimeout(r, 10));
    pid = Number(fs.readFileSync(marker, "utf8"));
    runner.cancel(job.id, "p1");
    await finished(runner, job.id);
    await new Promise((r) => setTimeout(r, 800));
    const before = fs.readFileSync(beat, "utf8");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(
      fs.readFileSync(beat, "utf8"),
      before,
      "cancelled jobs must not leave running descendants",
    );
  },
);

test("capacity blocks execution under critical memory or disk pressure", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-jobs-pressure-"));
  const runner = new JobRunner(root, {
    maxConcurrent: 4,
    resourceProbe: () => ({
      cpuCount: 8,
      loadOne: 1,
      totalMemoryBytes: 8 * 1024 ** 3,
      freeMemoryBytes: 64 * 1024 ** 2,
      freeDiskBytes: 10 * 1024 ** 3,
    }),
  });
  t.after(async () => {
    await runner.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const capacity = runner.capacity(root);
  assert.equal(capacity.blocked, true);
  assert.equal(capacity.blockReason, "LOW_MEMORY");
  assert.equal(capacity.effectiveMaxConcurrent, 0);
  assert.throws(
    () => runner.run(opts(root, "blocked-memory", "")),
    /RESOURCE_PRESSURE/,
  );

  runner.resourceProbe = () => ({
    cpuCount: 8,
    loadOne: 1,
    totalMemoryBytes: 8 * 1024 ** 3,
    freeMemoryBytes: 4 * 1024 ** 3,
    freeDiskBytes: 128 * 1024 ** 2,
  });
  const diskCapacity = runner.capacity(root);
  assert.equal(diskCapacity.blockReason, "LOW_DISK");
  assert.throws(
    () => runner.run(opts(root, "blocked-disk", "")),
    /RESOURCE_PRESSURE/,
  );
});

test("capacity throttles high load to one active job", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-jobs-throttle-"));
  const runner = new JobRunner(root, {
    maxConcurrent: 4,
    resourceProbe: () => ({
      cpuCount: 4,
      loadOne: 8,
      totalMemoryBytes: 8 * 1024 ** 3,
      freeMemoryBytes: 4 * 1024 ** 3,
      freeDiskBytes: 10 * 1024 ** 3,
    }),
  });
  t.after(async () => {
    await runner.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const capacity = runner.capacity(root);
  assert.equal(capacity.blocked, false);
  assert.equal(capacity.constrained, true);
  assert.equal(capacity.effectiveMaxConcurrent, 1);

  const first = runner.run(
    opts(root, "pressure-one", "setTimeout(()=>{},1000)"),
  );
  const second = runner.run(opts(root, "pressure-two", ""));
  assert.equal(second.state, "queued");
  assert.equal(runner.capacity(root).queuedJobs, 1);
  assert.equal(runner.cancel(second.id, "p1").state, "cancelled");
  runner.cancel(first.id, "p1");
  await finished(runner, first.id);
});

test("capacity preserves configured concurrency when resources are healthy", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-jobs-healthy-"));
  const runner = new JobRunner(root, {
    maxConcurrent: 4,
    resourceProbe: () => ({
      cpuCount: 8,
      loadOne: 2,
      totalMemoryBytes: 16 * 1024 ** 3,
      freeMemoryBytes: 12 * 1024 ** 3,
      freeDiskBytes: 50 * 1024 ** 3,
    }),
  });
  t.after(async () => {
    await runner.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const capacity = runner.capacity(root);
  assert.equal(capacity.blocked, false);
  assert.equal(capacity.constrained, false);
  assert.equal(capacity.configuredMaxConcurrent, 4);
  assert.equal(capacity.effectiveMaxConcurrent, 4);
});

test("four independently queued jobs overlap and retain separate output without exceeding signed slots", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-owner-four-"));
  const runner = new JobRunner(root, {
    maxConcurrent: 4,
    resourceProbe: () => ({
      cpuCount: 8,
      loadOne: 0,
      totalMemoryBytes: 16 * 1024 ** 3,
      freeMemoryBytes: 12 * 1024 ** 3,
      freeDiskBytes: 50 * 1024 ** 3,
    }),
  });
  t.after(async () => {
    await runner.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const jobs = Array.from({ length: 4 }, (_, i) =>
    runner.run(
      opts(
        root,
        "owner-lane-" + i,
        'setTimeout(()=>require("node:fs").writeFileSync("lane-' +
          i +
          '.txt","verified-' +
          i +
          '"),250)',
      ),
    ),
  );
  assert.ok(jobs.every((job) => job.state === "running"));
  const atFour = runner.capacity(root);
  assert.equal(atFour.configuredMaxConcurrent, 4);
  assert.equal(atFour.effectiveMaxConcurrent, 4);
  assert.equal(atFour.activeJobs, 4);
  const fifth = runner.run(
    opts(root, "owner-overflow", 'console.log("fifth")'),
  );
  assert.equal(fifth.state, "queued");
  assert.equal(runner.capacity(root).queuedJobs, 1);
  for (const job of jobs) {
    assert.equal((await finished(runner, job.id)).state, "succeeded");
  }
  assert.equal((await finished(runner, fifth.id)).state, "succeeded");
  for (let i = 0; i < 4; i++) {
    assert.equal(
      fs.readFileSync(path.join(root, "lane-" + i + ".txt"), "utf8"),
      "verified-" + i,
    );
  }
});

test("approved Composer CI gets a private home without inherited environment", async (t) => {
  const { root, runner } = fixture(t);
  const script = [
    'const fs=require("node:fs");',
    'const path=require("node:path");',
    "const home=process.env.HOME;",
    "const ok=Boolean(home) && home===process.env.COMPOSER_HOME &&",
    "fs.statSync(home).isDirectory() && home!==process.cwd() &&",
    "path.isAbsolute(home);",
    'console.log(ok ? "PRIVATE_COMPOSER_HOME_PASS" : "PRIVATE_COMPOSER_HOME_FAIL");',
    "if (!ok) process.exitCode=1;",
  ].join("");
  const job = runner.run({
    ...opts(root, "composer-private", script),
    gate: "command:main_platform_php_deps:ci:build@test#123",
  });
  const done = await finished(runner, job.id);
  assert.equal(done.state, "succeeded");
  assert.match(done.output, /PRIVATE_COMPOSER_HOME_PASS/);
});

test("approved PHP test job gets only the fixed in-memory testing environment", async (t) => {
  const { root, runner } = fixture(t);
  const script = [
    "const e=process.env;",
    'const ok=e.APP_ENV==="testing" && e.DB_CONNECTION==="sqlite" &&',
    'e.DB_DATABASE===":memory:" && e.DB_URL==="" &&',
    'e.CACHE_STORE==="array" && e.SESSION_DRIVER==="array" &&',
    'e.QUEUE_CONNECTION==="sync" && e.APP_DEBUG==="false" &&',
    '/^base64:[A-Za-z0-9+\\/]{43}=$/.test(e.APP_KEY||"") &&',
    "!e.DB_HOST && !e.DB_PASSWORD && !e.DB_USERNAME;",
    'console.log(ok ? "PHP_TEST_ENV_PASS" : "PHP_TEST_ENV_FAIL");',
    "if (!ok) process.exitCode=1;",
  ].join("");
  const job = runner.run({
    ...opts(root, "php-test-env", script),
    gate: "command:main_platform_php_deps:test:build@test#901",
  });
  const done = await finished(runner, job.id);
  assert.equal(done.state, "succeeded");
  assert.match(done.output, /PHP_TEST_ENV_PASS/);
});

test("other jobs never receive the PHP testing environment", async (t) => {
  const { root, runner } = fixture(t);
  const job = runner.run({
    ...opts(
      root,
      "php-test-env-isolated",
      'console.log(process.env.APP_KEY===undefined && process.env.DB_DATABASE===undefined ? "NO_TEST_ENV_PASS" : "NO_TEST_ENV_FAIL")',
    ),
    gate: "command:main_platform_php_deps:routes:build@test#902",
  });
  const done = await finished(runner, job.id);
  assert.match(done.output, /NO_TEST_ENV_PASS/);
});

test("Composer job rejects a symlinked private-home parent without execution", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX symlink fixture");
    return;
  }
  const { root, runner } = fixture(t);
  const outside = fs.mkdtempSync(
    path.join(os.tmpdir(), "cb-composer-outside-"),
  );
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.symlinkSync(outside, path.join(root, "composer-homes"));
  const job = runner.run({
    ...opts(root, "composer-symlink", 'console.log("SHOULD_NOT_EXECUTE")'),
    gate: "command:main_platform_php_deps:ci:build@test#456",
  });
  const done = await finished(runner, job.id);
  assert.equal(done.state, "failed");
  assert.match(done.output, /JOB_COMPOSER_HOME_UNSAFE/);
  assert.doesNotMatch(done.output, /SHOULD_NOT_EXECUTE/);
});

test("Composer private home requires owner-only parent permissions", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX permissions fixture");
    return;
  }
  const { root, runner } = fixture(t);
  const parent = path.join(root, "composer-homes");
  fs.mkdirSync(parent, { mode: 0o700 });
  fs.chmodSync(parent, 0o750);
  const job = runner.run({
    ...opts(root, "composer-parent-mode", 'console.log("SHOULD_NOT_EXECUTE")'),
    gate: "command:main_platform_php_deps:ci:build@test#789",
  });
  const done = await finished(runner, job.id);
  assert.equal(done.state, "failed");
  assert.match(done.output, /JOB_COMPOSER_HOME_UNSAFE/);
  assert.doesNotMatch(done.output, /SHOULD_NOT_EXECUTE/);
});

test("Composer private home uses the current agent UID", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX UID fixture");
    return;
  }
  const { root, runner } = fixture(t);
  const job = runner.run({
    ...opts(root, "composer-owner", 'console.log("OWNER_CHECK_PASS")'),
    gate: "command:main_platform_php_deps:ci:build@test#790",
  });
  const done = await finished(runner, job.id);
  assert.equal(done.state, "succeeded");
  assert.match(done.output, /OWNER_CHECK_PASS/);
  const parent = path.join(root, "composer-homes");
  const homes = fs.readdirSync(parent);
  assert.equal(homes.length, 1);
  assert.equal(fs.statSync(parent).uid, process.getuid());
  assert.equal(fs.statSync(path.join(parent, homes[0])).uid, process.getuid());
});

test("Windows CPU pressure limits parallel admission without changing license", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-windows-cpu-"));
  let windowsCpu = { state: "WARMUP", busyRatio: null };
  const runner = new JobRunner(root, {
    maxConcurrent: 4,
    resourceProbe: () => ({
      cpuCount: 8,
      loadOne: 0,
      totalMemoryBytes: 16 * 1024 ** 3,
      freeMemoryBytes: 12 * 1024 ** 3,
      freeDiskBytes: 50 * 1024 ** 3,
      windowsCpu,
    }),
  });
  t.after(async () => {
    await runner.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.equal(runner.capacity(root).effectiveMaxConcurrent, 1);
  windowsCpu = { state: "MEASURED", busyRatio: 0.95 };
  assert.equal(runner.capacity(root).effectiveMaxConcurrent, 1);
  windowsCpu = { state: "MEASURED", busyRatio: 0.2 };
  assert.equal(runner.capacity(root).effectiveMaxConcurrent, 4);
  assert.equal(runner.capacity(root).configuredMaxConcurrent, 4);
});

test("adaptive capacity never exceeds licensed CPU or memory ceilings", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-jobs-ceilings-"));
  let cpuCount = 2;
  let freeMemoryBytes = 12 * 1024 ** 3;
  const runner = new JobRunner(root, {
    maxConcurrent: 16,
    resourceProbe: () => ({
      cpuCount,
      loadOne: 0,
      totalMemoryBytes: 16 * 1024 ** 3,
      freeMemoryBytes,
      freeDiskBytes: 50 * 1024 ** 3,
    }),
  });
  t.after(async () => {
    await runner.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.equal(runner.capacity(root).configuredMaxConcurrent, 16);
  assert.equal(runner.capacity(root).effectiveMaxConcurrent, 2);
  cpuCount = 16;
  freeMemoryBytes = 3 * 1024 ** 3;
  assert.equal(runner.capacity(root).effectiveMaxConcurrent, 2);
  for (const cpu of [1, 2, 4, 16, 32]) {
    for (const freeGiB of [0, 0.25, 2, 4, 12, 16]) {
      cpuCount = cpu;
      freeMemoryBytes = freeGiB * 1024 ** 3;
      const cap = runner.capacity(root);
      assert.ok(cap.effectiveMaxConcurrent <= cpu);
      assert.ok(cap.effectiveMaxConcurrent <= 16);
      assert.ok(cap.effectiveMaxConcurrent >= 0);
      if (cap.blocked) assert.equal(cap.effectiveMaxConcurrent, 0);
    }
  }
});
