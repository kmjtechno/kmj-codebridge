import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  currentNodeMajor,
  defaultStableUpdatePreflight,
  freshAuthenticatedConnection,
  readAcceptedUpdateState,
  runStableRollback as realStableRollback,
  runStableUpdate as realStableUpdate,
} from "../src/stable-updater.js";
import { releaseDirectoryName } from "../src/update.js";

// These fixtures exercise signatures/activation without a host Supervisor.
const maintenanceFixture = () => ({ drain: async () => {}, close: () => {} });
const runStableUpdate = (config, deps) =>
  realStableUpdate(config, { acquireMaintenance: maintenanceFixture, ...deps });
const runStableRollback = (config, deps) =>
  realStableRollback(config, {
    acquireMaintenance: maintenanceFixture,
    ...deps,
  });

function signedFixture(overrides = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const manifest = {
    schema: 1,
    product: "KMJ CodeBridge",
    channel: "stable",
    sequence: 42,
    version: "0.2.3",
    revision: "a".repeat(40),
    archive: "https://downloads.kmjtechno.com/codebridge/runtime.tar.gz",
    sha256: "b".repeat(64),
    bytes: 123,
    nodeMajor: 24,
    publishedAt: "2026-10-05T00:00:00Z",
    keyId: "release-2026",
    ...overrides,
  };
  const rawManifest = Buffer.from(JSON.stringify(manifest));
  const signature = sign(null, rawManifest, privateKey).toString("base64url");
  return {
    manifest,
    rawManifest,
    signature,
    trustedKeys: {
      "release-2026": publicKey.export({ type: "spki", format: "pem" }),
    },
  };
}

function config(root, trustedKeys, overrides = {}) {
  fs.mkdirSync(path.join(root, "agent-state"), { recursive: true });
  return {
    schema: 1,
    channel: "stable",
    manifestUrl: "https://updates.example/codebridge/manifest.json",
    signatureUrl: "https://updates.example/codebridge/manifest.sig",
    trustedKeys,
    installRoot: path.join(root, "install"),
    stateDir: path.join(root, "update-state"),
    agentStateDir: path.join(root, "agent-state"),
    workDir: path.join(root, "work"),
    supervisorSocket: "/run/kmj-codebridge/supervisor.sock",
    health: { attempts: 3, delayMs: 100 },
    ...overrides,
  };
}

function fakeStore(root, current = null) {
  const releases = path.join(root, "install", "releases");
  fs.mkdirSync(releases, { recursive: true });
  return {
    releases,
    status: () => ({ current, previous: null, history: [] }),
  };
}

function writeMarker(store, manifest) {
  const name = releaseDirectoryName(manifest);
  const target = path.join(store.releases, name);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(
    path.join(target, "package.json"),
    JSON.stringify({ codebridgeAgentUpdateProtocol: 1 }),
  );
  fs.writeFileSync(
    path.join(target, ".codebridge-release.json"),
    JSON.stringify({
      schema: 1,
      version: manifest.version,
      revision: manifest.revision,
      sequence: manifest.sequence,
      sha256: manifest.sha256,
    }) + "\n",
  );
  return name;
}

test("stable preflight installs locked production dependencies before syntax checks", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-preflight-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), "{}\n");
  fs.writeFileSync(path.join(root, "package-lock.json"), "{}\n");
  for (const relative of [
    "cli.js",
    "agent.js",
    "supervisor.js",
    "supervisor-client.js",
  ])
    fs.writeFileSync(path.join(root, "src", relative), "export {};\n");

  const calls = [];
  const npmPath = path.join(root, "bin", "npm");
  const result = defaultStableUpdatePreflight(
    { stagingDir: root },
    {
      npmPath,
      run: (command, args, options) => {
        calls.push({ command, args, options });
        if (command === npmPath) fs.mkdirSync(path.join(root, "node_modules"));
        return "";
      },
    },
  );

  assert.equal(result, true);
  assert.equal(calls[0].command, npmPath);
  assert.deepEqual(calls[0].args, [
    "ci",
    "--omit=dev",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  assert.equal(calls[0].options.cwd, root);
  assert.equal(calls[0].options.env.HOME, root);
  assert.equal(
    calls[0].options.env.npm_config_cache,
    path.join(root, ".npm-cache"),
  );
  assert.equal(calls.slice(1).length, 4);
  assert.ok(calls.slice(1).every((call) => call.command === process.execPath));
});

test("stable updater uses fixed Supervisor restart and fresh authenticated reconnect", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-update-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root);
  const fetches = [];
  const restarts = [];
  let nowCall = 0;

  const result = await runStableUpdate(cfg, {
    fetchBytes: async (url) => {
      fetches.push(url);
      return Buffer.from(
        url.endsWith(".sig") ? signed.signature : signed.rawManifest,
      );
    },
    createStore: () => store,
    prepare: async ({ preflight }) => {
      const staging = path.join(root, "staging");
      fs.mkdirSync(path.join(staging, "src"), { recursive: true });
      for (const relative of [
        "cli.js",
        "agent.js",
        "supervisor.js",
        "supervisor-client.js",
      ])
        fs.writeFileSync(path.join(staging, "src", relative), "export {};\n");
      assert.equal(await preflight({ stagingDir: staging }), true);
      writeMarker(store, signed.manifest);
      return {
        release: {
          name: releaseDirectoryName(signed.manifest),
          target: path.join(
            store.releases,
            releaseDirectoryName(signed.manifest),
          ),
        },
      };
    },
    activate: async ({ releaseName, restart, healthCheck }) => {
      await restart();
      fs.writeFileSync(
        path.join(cfg.agentStateDir, "connection.json"),
        JSON.stringify({
          connectedAt: new Date(2000).toISOString(),
          version: signed.manifest.version,
          release: {
            sequence: signed.manifest.sequence,
            version: signed.manifest.version,
            revision: signed.manifest.revision,
            sha256: signed.manifest.sha256,
          },
        }) + "\n",
      );
      assert.equal(await healthCheck(), true);
      return {
        changed: true,
        current: releaseName,
        previous: "0.2.2-cccccccccccc",
        healthy: true,
      };
    },
    restartRequest: async (socket, request) => {
      restarts.push([socket, request]);
      return { service: "agent", accepted: true };
    },
    preflight: async () => true,
    now: () => (nowCall++ === 0 ? 1000 : 3000),
    sleep: async () => {},
    nodeMajor: 24,
  });

  assert.deepEqual(fetches, [cfg.manifestUrl, cfg.signatureUrl]);
  assert.deepEqual(restarts, [
    [
      "/run/kmj-codebridge/supervisor.sock",
      { op: "restart", service: "agent" },
    ],
  ]);
  assert.equal(result.updated, true);
  assert.equal(result.healthy, true);
  assert.equal(result.sequence, 42);
  assert.equal(result.version, "0.2.3");

  const accepted = readAcceptedUpdateState(cfg.stateDir);
  assert.equal(accepted.sequence, 42);
  assert.equal(accepted.version, "0.2.3");
  assert.equal(accepted.revision, signed.manifest.revision);
  if (process.platform !== "win32")
    assert.equal(
      fs.statSync(path.join(cfg.stateDir, "stable-update-state.json")).mode &
        0o777,
      0o600,
    );
});

test("stable updater is idempotent for the exact already-current signed release", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-current-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root);
  const name = writeMarker(store, signed.manifest);
  store.status = () => ({ current: name, previous: null, history: [] });
  let prepared = false;
  let activated = false;

  const result = await runStableUpdate(cfg, {
    fetchBytes: async (url) =>
      Buffer.from(url.endsWith(".sig") ? signed.signature : signed.rawManifest),
    createStore: () => store,
    prepare: async () => {
      prepared = true;
      throw new Error("must not prepare current release");
    },
    activate: async () => {
      activated = true;
      throw new Error("must not activate current release");
    },
    nodeMajor: 24,
  });

  assert.deepEqual(result, {
    updated: false,
    current: name,
    sequence: 42,
    version: "0.2.3",
  });
  assert.equal(prepared, false);
  assert.equal(activated, false);
});

test("stable updater rejects channel mismatch and replay", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-reject-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const store = fakeStore(root);

  await assert.rejects(
    runStableUpdate(config(root, signed.trustedKeys, { channel: "beta" }), {
      fetchBytes: async (url) =>
        Buffer.from(
          url.endsWith(".sig") ? signed.signature : signed.rawManifest,
        ),
      createStore: () => store,
    }),
    /UPDATE_CHANNEL_MISMATCH/,
  );

  const newer = signedFixture({ sequence: 43, revision: "c".repeat(40) });
  const currentName = writeMarker(store, newer.manifest);
  store.status = () => ({
    current: currentName,
    previous: null,
    history: [],
  });

  await assert.rejects(
    runStableUpdate(config(root, signed.trustedKeys), {
      fetchBytes: async (url) =>
        Buffer.from(
          url.endsWith(".sig") ? signed.signature : signed.rawManifest,
        ),
      createStore: () => store,
      nodeMajor: 24,
    }),
    /UPDATE_ROLLBACK_REJECTED/,
  );
});

test("currentNodeMajor parses the running major version and rejects garbage", () => {
  assert.equal(currentNodeMajor("24.5.1"), 24);
  assert.equal(currentNodeMajor("24.0.0-rc.1"), 24);
  assert.throws(
    () => currentNodeMajor("not-a-version"),
    /UPDATE_NODE_VERSION_INVALID/,
  );
  assert.throws(() => currentNodeMajor(""), /UPDATE_NODE_VERSION_INVALID/);
});

// The signed manifest's nodeMajor is a compatibility contract, not metadata:
// activating a release this host's own interpreter cannot run would replace
// the known-good `current` symlink with one that fails to start. This must
// be rejected before any archive is downloaded or the release store touched.
test("stable updater rejects a signed release when the running Node major version does not match", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-nodever-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root);
  let prepared = false;
  let activated = false;

  await assert.rejects(
    runStableUpdate(cfg, {
      fetchBytes: async (url) =>
        Buffer.from(
          url.endsWith(".sig") ? signed.signature : signed.rawManifest,
        ),
      createStore: () => store,
      prepare: async () => {
        prepared = true;
        throw new Error("must not prepare on an incompatible host");
      },
      activate: async () => {
        activated = true;
        throw new Error("must not activate on an incompatible host");
      },
      nodeMajor: 22,
    }),
    /UPDATE_NODE_INCOMPATIBLE/,
  );
  assert.equal(prepared, false);
  assert.equal(activated, false);
});

test("stable updater rejects updater state that shares the agent state directory", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-isolation-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const shared = path.join(root, "shared-state");
  fs.mkdirSync(shared, { recursive: true });

  await assert.rejects(
    runStableUpdate(
      config(root, signed.trustedKeys, {
        stateDir: shared,
        agentStateDir: shared,
      }),
      {
        fetchBytes: async () => {
          throw new Error("must fail before network fetch");
        },
      },
    ),
    /custom|Updater state must be isolated from agent state/,
  );
});

test("stable updater fails closed on malformed accepted state before network fetch", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  fs.mkdirSync(cfg.stateDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(cfg.stateDir, "stable-update-state.json"),
    "{broken\n",
    { mode: 0o600 },
  );
  let fetched = false;

  await assert.rejects(
    runStableUpdate(cfg, {
      fetchBytes: async () => {
        fetched = true;
        return Buffer.alloc(0);
      },
      createStore: () => fakeStore(root),
    }),
    /UPDATE_STATE_INVALID/,
  );
  assert.equal(fetched, false);
});

test("fresh authenticated connection requires time and expected signed runtime identity", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-health-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  fs.writeFileSync(
    path.join(root, "connection.json"),
    JSON.stringify({
      connectedAt: new Date(1000).toISOString(),
      version: signed.manifest.version,
      release: {
        sequence: signed.manifest.sequence,
        version: signed.manifest.version,
        revision: signed.manifest.revision,
        sha256: signed.manifest.sha256,
      },
    }) + "\n",
  );
  assert.equal(freshAuthenticatedConnection(root, 1000), true);
  assert.equal(freshAuthenticatedConnection(root, 1001), false);
  assert.equal(freshAuthenticatedConnection(root, 1000, signed.manifest), true);
  assert.equal(
    freshAuthenticatedConnection(root, 1000, {
      ...signed.manifest,
      revision: "d".repeat(40),
    }),
    false,
  );
});

test("stable rollback only uses the recorded previous immutable release", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-rollback-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root);
  const previous = writeMarker(store, signed.manifest);
  let rollbackCalls = 0;
  store.status = () => ({ current: "current-release", previous, history: [] });
  store.rollback = () => {
    rollbackCalls += 1;
    return { current: previous, previous: "current-release" };
  };
  fs.writeFileSync(
    path.join(cfg.agentStateDir, "connection.json"),
    JSON.stringify({
      connectedAt: new Date(2000).toISOString(),
      version: signed.manifest.version,
      release: {
        sequence: signed.manifest.sequence,
        version: signed.manifest.version,
        revision: signed.manifest.revision,
        sha256: signed.manifest.sha256,
      },
    }) + "\n",
  );

  const result = await runStableRollback(cfg, {
    createStore: () => store,
    restartRequest: async () => ({ service: "agent", accepted: true }),
    now: () => 1000,
    sleep: async () => {},
  });

  assert.equal(result.rolledBack, true);
  assert.equal(result.current, previous);
  assert.equal(rollbackCalls, 1);
});

test("stable rollback fails closed when no previous release is recorded", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-stable-no-rollback-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root);

  await assert.rejects(
    runStableRollback(cfg, { createStore: () => store }),
    /UPDATE_ROLLBACK_UNAVAILABLE/,
  );
});

test("signed sequence is durable before activation and survives a failed switch", async (t) => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "cb-preactivate-watermark-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root);
  writeMarker(store, signed.manifest);
  let activationCalls = 0;
  const dependencies = {
    nodeMajor: 24,
    createStore: () => store,
    fetchBytes: async (url) =>
      Buffer.from(url.endsWith(".sig") ? signed.signature : signed.rawManifest),
    activate: async () => {
      activationCalls++;
      // A crash or failed restart after the release switch must not permit
      // the old signed sequence to be replayed.
      assert.equal(readAcceptedUpdateState(cfg.stateDir).sequence, 42);
      throw Error("INJECTED_ACTIVATION_FAILURE");
    },
  };

  await assert.rejects(
    runStableUpdate(cfg, dependencies),
    /INJECTED_ACTIVATION_FAILURE/,
  );
  assert.equal(activationCalls, 1);
  assert.equal(readAcceptedUpdateState(cfg.stateDir).sequence, 42);
  // A failed activation may require an explicit protected rollback, but
  // automatic replay cannot retry the same accepted sequence.
  await assert.rejects(
    runStableUpdate(cfg, dependencies),
    /UPDATE_ROLLBACK_REJECTED/,
  );
  assert.equal(activationCalls, 1);
});

test("busy maintenance prevents signed activation and always releases its lease", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-update-busy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root);
  writeMarker(store, signed.manifest);
  let closed = false;
  let activated = false;
  await assert.rejects(
    runStableUpdate(cfg, {
      nodeMajor: 24,
      acquireMaintenance: () => ({
        drain: async () => {
          throw Error("UPDATE_AGENT_BUSY_OR_UNSUPPORTED");
        },
        close: () => {
          closed = true;
        },
      }),
      createStore: () => store,
      fetchBytes: async (url) =>
        Buffer.from(
          url.endsWith(".sig") ? signed.signature : signed.rawManifest,
        ),
      activate: async () => {
        activated = true;
        return { changed: true };
      },
    }),
    /UPDATE_AGENT_BUSY_OR_UNSUPPORTED/,
  );
  assert.equal(activated, false);
  assert.equal(closed, true);
  assert.equal(readAcceptedUpdateState(cfg.stateDir), null);
});

test("busy maintenance prevents rollback before release links change", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-rollback-busy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root);
  const name = writeMarker(store, signed.manifest);
  store.status = () => ({ current: "current", previous: name });
  let changed = false,
    closed = false;
  store.rollback = () => {
    changed = true;
  };
  await assert.rejects(
    runStableRollback(cfg, {
      createStore: () => store,
      acquireMaintenance: () => ({
        drain: async () => {
          throw Error("UPDATE_AGENT_BUSY_OR_UNSUPPORTED");
        },
        close: () => {
          closed = true;
        },
      }),
    }),
    /UPDATE_AGENT_BUSY_OR_UNSUPPORTED/,
  );
  assert.equal(changed, false);
  assert.equal(closed, true);
});

test("rollback refuses a legacy runtime that cannot honor the held drain", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-legacy-rollback-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture(),
    cfg = config(root, signed.trustedKeys),
    store = fakeStore(root);
  const name = writeMarker(store, signed.manifest);
  store.status = () => ({ current: "current", previous: name });
  fs.writeFileSync(
    path.join(store.releases, name, "package.json"),
    JSON.stringify({ version: signed.manifest.version }),
  );
  let changed = false;
  store.rollback = () => {
    changed = true;
  };
  await assert.rejects(
    runStableRollback(cfg, { createStore: () => store }),
    /UPDATE_RUNTIME_MAINTENANCE_UNSUPPORTED/,
  );
  assert.equal(changed, false);
});

test("activation refuses a signed legacy runtime before draining or changing links", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-legacy-update-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture(),
    cfg = config(root, signed.trustedKeys),
    store = fakeStore(root),
    name = writeMarker(store, signed.manifest);
  fs.writeFileSync(
    path.join(store.releases, name, "package.json"),
    JSON.stringify({ version: signed.manifest.version }),
  );
  let drained = false,
    activated = false,
    closed = false;
  await assert.rejects(
    runStableUpdate(cfg, {
      nodeMajor: 24,
      createStore: () => store,
      fetchBytes: async (url) =>
        Buffer.from(
          url.endsWith(".sig") ? signed.signature : signed.rawManifest,
        ),
      acquireMaintenance: () => ({
        drain: async () => {
          drained = true;
        },
        close: () => {
          closed = true;
        },
      }),
      activate: async () => {
        activated = true;
      },
    }),
    /UPDATE_RUNTIME_MAINTENANCE_UNSUPPORTED/,
  );
  assert.equal(drained, false);
  assert.equal(activated, false);
  assert.equal(closed, true);
  assert.equal(readAcceptedUpdateState(cfg.stateDir), null);
});

test("rollback rechecks the maintenance fence before changing release pointers", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-rollback-fence-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root);
  const previous = writeMarker(store, signed.manifest);
  store.status = () => ({ current: "current", previous });
  store.rollback = () => assert.fail("rollback pointer mutation forbidden");
  await assert.rejects(
    runStableRollback(cfg, {
      createStore: () => store,
      acquireMaintenance: () => ({
        drain: async () => {},
        assertHeld: () => {
          throw Error("UPDATE_MAINTENANCE_LOST");
        },
        close: () => {},
      }),
    }),
    /UPDATE_MAINTENANCE_LOST/,
  );
});

test("automatic rollback rejects reconnect evidence from before rollback", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-rollback-fresh-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signed = signedFixture();
  const predecessor = {
    ...signed.manifest,
    sequence: 41,
    revision: "c".repeat(40),
  };
  const cfg = config(root, signed.trustedKeys);
  const store = fakeStore(root, releaseDirectoryName(predecessor));
  writeMarker(store, predecessor);
  writeMarker(store, signed.manifest);
  const connection = (time) =>
    fs.writeFileSync(
      path.join(cfg.agentStateDir, "connection.json"),
      JSON.stringify({
        connectedAt: new Date(time).toISOString(),
        version: predecessor.version,
        release: predecessor,
      }),
    );
  let now = 1000;
  await runStableUpdate(cfg, {
    createStore: () => store,
    fetchBytes: async (url) =>
      Buffer.from(
        url.endsWith(".sig") ? signed.signature : signed.rawManifest,
      ),
    now: () => now,
    nodeMajor: 24,
    activate: async ({ beforeMutation, rollbackHealthCheck }) => {
      connection(1500);
      assert.equal(await rollbackHealthCheck(), false);
      now = 2000;
      beforeMutation("rollback");
      assert.equal(await rollbackHealthCheck(), false);
      connection(2100);
      assert.equal(await rollbackHealthCheck(), true);
      return {
        changed: false,
        current: releaseDirectoryName(predecessor),
        healthy: true,
      };
    },
  });
});
