import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createWindowsSupervisorHandler } from "../src/windows-supervisor.js";
import {
  createP520IdentityObserver,
  encodeP520IdentityProbe,
} from "../src/windows-p520-identity-observer.js";

const config = {
  pipeName: "kmj-codebridge-supervisor-p520-studio",
  agent: {},
  projects: [],
  rustProjects: [],
  readOnlyProjects: [{ id: "kmj-calibration-studio" }],
};

const output = [
  "P520_AGENT_TASK=NOT_REQUIRED_OWNER_SCOPE",
  "P520_AGENT_LOCK=CORRELATED_READ_ONLY",
  "P520_AGENT_PROCESS_IDENTITY=CORRELATED_READ_ONLY",
  "P520_SIGNED_RUNTIME=NOT_ATTESTED",
  "P520_RESTART_AUTHORIZATION=NOT_GRANTED",
  "P520_AUTOMATIC_UPDATE=NOT_ACTIVATED",
].join("\n");

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("only fixed P520 read-only Studio scope can enable the observer", () => {
  for (const invalid of [
    { pipeName: "kmj-codebridge-supervisor-other" },
    { agent: { restartTask: "other" } },
    { projects: [{}] },
    { rustProjects: [{}] },
    { readOnlyProjects: [{ id: "other" }] },
  ]) {
    assert.equal(
      createP520IdentityObserver({
        config: { ...config, ...invalid },
        platform: "win32",
        runner: () => assert.fail("unexpected probe"),
      }),
      null,
    );
  }
});

test("status probe is single flight and stale evidence is not returned", async () => {
  let now = 100;
  let calls = 0;
  const observe = createP520IdentityObserver({
    config,
    platform: "win32",
    now: () => now,
    runner: async (exe, args, options) => {
      calls++;
      assert.match(exe, /powershell[.]exe$/i);
      assert.deepEqual(args.slice(0, 4), [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
      ]);
      const decoded = Buffer.from(args[4], "base64").toString("utf16le");
      assert.match(decoded, /P520_AGENT_PROCESS_IDENTITY=CORRELATED_READ_ONLY/);
      assert.ok(args[4].length <= 31000);
      assert.equal(options.maxBytes, 4096);
      return { exitCode: 0, output };
    },
  });
  assert.equal(observe().state, "OBSERVATION_PENDING");
  assert.equal(observe().state, "OBSERVATION_PENDING");
  await tick();
  assert.equal(calls, 1);
  const result = observe();
  assert.equal(result.processIdentityCorrelated, true);
  assert.equal(result.signedRuntimeVerified, false);
  assert.equal(result.restartAuthorized, false);
  assert.equal(result.updateActivated, false);
  now += 5001;
  assert.equal(observe().state, "OBSERVATION_PENDING");
  await tick();
  assert.equal(calls, 2);
});

test("truncated or unexpected probe output never verifies identity", async () => {
  for (const result of [
    { exitCode: 0, output, truncated: true },
    { exitCode: 0, output: output + "\nunexpected" },
    { exitCode: 2, output },
    { exitCode: 0, output, timedOut: true },
  ]) {
    const observe = createP520IdentityObserver({
      config,
      platform: "win32",
      runner: async () => result,
    });
    observe();
    await tick();
    assert.equal(observe().state, "UNVERIFIED");
    assert.equal(observe().restartAuthorized, false);
  }
});

test("authenticated supervisor status preserves separate restart denial", async () => {
  const observation = {
    state: "CORRELATED_READ_ONLY",
    processIdentityCorrelated: true,
    observationAgeMs: 120,
    signedRuntimeVerified: false,
    restartAuthorized: false,
    updateActivated: false,
  };
  const handler = createWindowsSupervisorHandler({
    config: { ...config, agent: { installDir: "C:\\runtime" } },
    revision: () => null,
    exists: () => true,
    observeP520Identity: () => observation,
    runner: () => assert.fail("unexpected task command"),
  });
  const { response } = await handler({ op: "status", service: "agent" });
  assert.deepEqual(response.processIdentityObservation, observation);
  assert.equal(response.activeProcessRuntime.verified, false);
  assert.equal(response.restart.supported, false);
  assert.equal(response.update.supported, false);
});

test("only exact pinned probe source may execute", () => {
  const source = fs.readFileSync(
    new URL(
      "../scripts/windows/P520-AGENT-PROCESS-IDENTITY-READBACK.ps1",
      import.meta.url,
    ),
  );
  const encoded = encodeP520IdentityProbe(source);
  assert.equal(
    Buffer.from(encoded, "base64").toString("utf16le"),
    source.toString("ascii").replaceAll("\r\n", "\n"),
  );
  const text = source.toString("ascii").replaceAll("\r\n", "\n");
  assert.ok(
    text.includes(
      String.raw`$studioRoots = @('D:\KMJ Calibration Studio', 'F:\KMJ Calibration Studio')`,
    ),
  );
  assert.ok(text.includes("$studioRoot -cin $studioRoots"));
  assert.ok(
    text.includes(
      "[string]$sup.readOnlyProjects[0].repoRoot -ieq $studioRoot",
    ),
  );
  assert.ok(
    !text.includes(
      "$studioRoot = [string]$sup.readOnlyProjects[0].repoRoot",
    ),
  );
  assert.throws(
    () => encodeP520IdentityProbe(Buffer.concat([source, Buffer.from(" ")])),
    /P520_IDENTITY_PROBE_UNVERIFIED/,
  );
});

test("Supervisor redacts unexpected process identity observer output", async () => {
  const handler = createWindowsSupervisorHandler({
    config: { ...config, agent: { installDir: "C:\\runtime" } },
    revision: () => null,
    exists: () => true,
    observeP520Identity: () => ({
      state: "CORRELATED_READ_ONLY",
      observationAgeMs: 25,
      processIdentityCorrelated: true,
      signedRuntimeVerified: false,
      restartAuthorized: false,
      updateActivated: false,
      accessToken: "PRIVATE_DO_NOT_LEAK",
      commandLine: "--private-argument",
      elevatedIdentity: true,
    }),
    runner: () => assert.fail("unexpected task command"),
  });
  const { response } = await handler({ op: "status", service: "agent" });
  assert.equal(
    response.processIdentityObservation.processIdentityCorrelated,
    true,
  );
  assert.equal(response.activeProcessRuntime.verified, false);
  assert.equal(response.restart.supported, false);
  assert.equal(response.update.supported, false);
  assert.ok(!JSON.stringify(response).includes("PRIVATE_DO_NOT_LEAK"));
  assert.ok(!JSON.stringify(response).includes("private-argument"));
  assert.equal(
    Object.hasOwn(response.processIdentityObservation, "elevatedIdentity"),
    false,
  );
});
