import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JobRunner } from "../src/jobs.js";

const GiB = 1024 ** 3;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-prestart-"));
  const runner = new JobRunner(path.join(root, "jobs"), {
    resourceProbe: () => ({
      cpuCount: 8,
      loadOne: 0,
      totalMemoryBytes: 16 * GiB,
      freeMemoryBytes: 8 * GiB,
      freeDiskBytes: 40 * GiB,
    }),
  });
  t.after(async () => {
    await runner.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, runner };
}

function guardedRequest(root, key, beforeStart) {
  const marker = path.join(root, "unapproved-spawn.txt");
  return {
    spec: {
      project: "unit",
      gate: "test-only",
      key,
      cwd: root,
      command: process.execPath,
      args: [
        "-e",
        `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "SPAWNED")`,
      ],
      beforeStart,
    },
    marker,
  };
}

test("explicit false pre-spawn check refuses a child without journal misreporting", async (t) => {
  const { root, runner } = fixture(t);
  const { spec, marker } = guardedRequest(root, "false-precheck", () => false);
  const job = runner.run(spec);
  assert.equal(job.state, "failed");
  assert.equal(job.output, "JOB_PRECONDITION_FAILED");
  assert.equal(fs.existsSync(marker), false);
  assert.equal(runner.capacity(root).activeJobs, 0);
});

test("async pre-spawn guard cannot race child launch or leak a rejected promise", async (t) => {
  const { root, runner } = fixture(t);
  const { spec, marker } = guardedRequest(root, "async-precheck", async () => {
    await Promise.resolve();
    throw new Error("LATE_PRESTART_FAILURE");
  });
  const job = runner.run(spec);
  assert.equal(job.state, "failed");
  assert.equal(job.output, "JOB_PRECONDITION_FAILED");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fs.existsSync(marker), false);
  assert.equal(runner.capacity(root).activeJobs, 0);
});

test("a custom thenable is also denied and cannot start the job", async (t) => {
  const { root, runner } = fixture(t);
  const { spec, marker } = guardedRequest(root, "thenable-precheck", () => ({
    then: (resolve, reject) => {
      reject(new Error("LATE_THENABLE_FAILURE"));
    },
  }));
  const job = runner.run(spec);
  assert.equal(job.state, "failed");
  assert.equal(job.output, "JOB_PRECONDITION_FAILED");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fs.existsSync(marker), false);
});

test("a throwing then accessor is denied rather than treated as a clean guard", async (t) => {
  const { root, runner } = fixture(t);
  const { spec, marker } = guardedRequest(root, "getter-precheck", () => ({
    get then() {
      throw new Error("UNTRUSTED_THENABLE_GETTER");
    },
  }));
  const job = runner.run(spec);
  assert.equal(job.state, "failed");
  assert.equal(job.output, "JOB_PRECONDITION_FAILED");
  assert.equal(fs.existsSync(marker), false);
});
