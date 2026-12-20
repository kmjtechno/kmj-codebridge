import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startAgent } from "../src/agent.js";
import { LocalFirstCodingWorker } from "../src/autopilot-coding-worker.js";
import { JobRunner } from "../src/jobs.js";

test("agent close awaits the coding loop before closing jobs or releasing its lock", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cb-agent-workers-"));
  const root = path.join(base, "project");
  const stateDir = path.join(base, "state");
  fs.mkdirSync(root);
  const entered = Promise.withResolvers();
  const finishTick = Promise.withResolvers();
  const tickExited = Promise.withResolvers();
  const events = [];
  let coding;
  let agent;
  t.after(async () => {
    // Also let the pre-fix omitted worker leave its polling loop after the
    // regression assertion fails, so the test itself never leaks a timer.
    if (coding)
      t.mock.method(coding.journal, "subscribe", () => {
        throw new Error("TEST_WORKER_CLEANUP");
      });
    finishTick.resolve();
    if (agent) await agent.close();
    if (coding) await tickExited.promise;
    await new Promise(setImmediate);
    fs.rmSync(base, { recursive: true, force: true });
  });
  t.mock.method(LocalFirstCodingWorker.prototype, "tick", async function () {
    coding = this;
    this.busy = true;
    entered.resolve();
    try {
      await finishTick.promise;
    } finally {
      this.busy = false;
      events.push("coding-tick-exited");
      tickExited.resolve();
    }
  });
  const closeRunner = JobRunner.prototype.close;
  t.mock.method(JobRunner.prototype, "close", async function () {
    events.push("runner-close");
    await closeRunner.call(this);
  });
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(new URL(input).origin, "https://gateway.example");
    if (new URL(input).pathname === "/agent/health")
      return Response.json({ ok: true });
    assert.equal(new URL(input).pathname, "/agent/poll");
    return new Promise((_, reject) => {
      const abort = () => reject(init.signal.reason);
      if (init.signal.aborted) abort();
      else init.signal.addEventListener("abort", abort, { once: true });
    });
  });
  agent = await startAgent(
    {
      gateway: "https://gateway.example",
      token: "a".repeat(48),
      id: "d1",
      tenant: "t1",
      stateDir,
      projects: [
        {
          id: "p1",
          root,
          writable: true,
          autopilotCodingWorker: {
            enabled: true,
            // The signed agent intentionally excludes local/legacy coding.
            // Exercise shutdown custody using an owner-approved native route
            // without issuing any live ModelFabric inference request.
            inferenceRoute: "native-verified-free-cloud-only",
            nativeModelFabricApproved: true,
            cloudSourceTransferApproved: true,
            cloudProxyApproved: false,
            localProcessingApproved: false,
            model: "modelfabric-auto",
            nativeTokenEnv: "CODEBRIDGE_KMJ_MODELFABRIC_TOKEN",
            recipes: {
              feature: {
                verifyGate: "check",
                paths: ["src/"],
                contextPaths: ["src/app.js"],
              },
            },
          },
          gates: {
            check: {
              command: "node",
              args: ["--test"],
              autopilotCodingSafe: true,
            },
          },
        },
      ],
      license: { mode: "free" },
    },
    {
      createUpdateGuard: () => ({
        // Closing the existing timer guard does not itself close admission.
        canStart: () => true,
        start() {},
        close() {},
        track: (operation) => operation(),
        run: (operation) => operation(),
      }),
    },
  );
  await entered.promise;
  assert.equal(coding.projects.length, 1);
  assert.equal(
    coding.projects[0].autopilotCodingWorker.inferenceRoute,
    "native-verified-free-cloud-only",
  );
  let closed = false;
  const closing = agent.close();
  void closing.then(() => {
    closed = true;
  });
  assert.equal(agent.close(), closing, "concurrent close shares cleanup");
  await new Promise(setImmediate);

  assert.equal(closed, false, "coding work is still in flight");
  assert.equal(fs.existsSync(path.join(stateDir, "agent.lock")), true);
  assert.equal(events.includes("runner-close"), false);
  assert.equal(coding.canStart(), false, "shutdown closes coding admission");
  finishTick.resolve();
  await closing;
  assert.deepEqual(events, ["coding-tick-exited", "runner-close"]);
  assert.equal(fs.existsSync(path.join(stateDir, "agent.lock")), false);
});
