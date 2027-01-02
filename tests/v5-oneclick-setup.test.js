import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runV5Cli } from "../src/v5-cli.js";
import {
  buildWindowsTaskArgs,
  checkIdleSelfUpdate,
  createServiceManager,
  renderMacosLaunchAgentPlist,
} from "../src/v5-service-manager.js";

function fixture(t) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-up-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const root = path.join(homeDir, "Demo");
  fs.mkdirSync(root);
  const configPath = path.join(homeDir, "private", "agent.json");
  const logs = [];
  const deps = {
    homeDir,
    configPath,
    credentialStore: { load: () => ({ found: true }) },
    log: (line) => logs.push(line),
    sleepImpl: async () => {},
    connectClients: () => [],
  };
  return { root, configPath, logs, deps };
}

test("up pairs once, keeps the private grant and waits for health", async (t) => {
  const { root, configPath, logs, deps } = fixture(t);
  let installs = 0;
  let device;
  const token = "synthetic".repeat(6);
  const options = {
    ...deps,
    serviceManager: {
      status: () => ({ ok: true, installed: installs > 0, active: true }),
      install: () => {
        installs++;
        return { ok: true };
      },
    },
    fetchImpl: async (url, init) => {
      if (url.pathname.endsWith("/readiness"))
        return Response.json({ protocol: 2, pairing_config: "ready" });
      if (url.pathname.endsWith("/health"))
        return new Response(null, { status: 401 });
      if (url.pathname.endsWith("/device-enrollments")) {
        const body = JSON.parse(init.body);
        assert.deepEqual(body.requested_permissions, ["read"]);
        assert.ok(!device);
        device = body.device.id;
        return Response.json(
          {
            device_code: "a".repeat(48),
            user_code: "DEMO",
            verification_uri: "https://kmjtechno.com/verify",
            expires_in: 120,
          },
          { status: 201 },
        );
      }
      assert.ok(url.pathname.endsWith("/token"));
      return Response.json({
        agent: { id: device, tenant: "test", token },
        projects: [{ id: "demo" }],
        permissions: ["read"],
      });
    },
  };
  const first = await runV5Cli(["up", root], options);
  assert.equal(first.startup, "awaiting_heartbeat");
  assert.equal(first.connected, false);
  const grant = fs.readFileSync(configPath + ".enrolled", "utf8");
  assert.equal(JSON.parse(grant).id, device);
  const second = await runV5Cli(["up", root], options);
  assert.equal(second.startup, "running_unverified");
  assert.equal(installs, 1);
  assert.equal(fs.readFileSync(configPath + ".enrolled", "utf8"), grant);
  assert.equal(logs.join("").includes(token), false);
});

test("opt out, conflicting roots and invalid configs cannot start a service", async (t) => {
  const { root, deps, configPath } = fixture(t);
  const argv = ["up", root, "--no-service"];
  deps.serviceManager = {
    status: () => ({ ok: true, installed: false }),
    install: () => assert.fail("unexpected install"),
  };
  assert.equal((await runV5Cli(argv, deps)).startup, "opted_out");
  const other = path.join(root, "demo");
  fs.mkdirSync(other);
  const original = fs.readFileSync(configPath);
  await assert.rejects(
    runV5Cli(["up", other, "--no-service"], deps),
    /PROJECT_ID_CONFLICT/,
  );
  assert.deepEqual(fs.readFileSync(configPath), original);
  await assert.rejects(
    runV5Cli(["service", "install"], deps),
    /AGENT_ENROLLMENT_REQUIRED/,
  );
});

test("user registrations preserve foreign units and invoke runtime CLI", (t) => {
  const { deps, configPath } = fixture(t);
  const mgr = createServiceManager({
    homeDir: deps.homeDir,
    configPath,
    platform: "linux",
    runCommand: () => "",
  });
  const { unitPath } = mgr.install();
  assert.match(fs.readFileSync(unitPath, "utf8"), /cli\.js" agent "/);
  fs.writeFileSync(unitPath, "existing registration");
  assert.throws(() => mgr.install(), /EEXIST/);
  assert.equal(fs.readFileSync(unitPath, "utf8"), "existing registration");
  const paths = { configPath, entry: "cli.js", execPath: "node" };
  const args = buildWindowsTaskArgs(paths);
  assert.ok(!args.includes("/F"));
  assert.match(args.at(-1), /"cli\.js" agent/);
  const plist = renderMacosLaunchAgentPlist({ ...paths, logDir: "a&b" });
  assert.match(plist, /a&amp;b/);
});

test("idle discovery requires trust and handles same-version releases", async () => {
  const options = {
    currentVersion: "5.0.0",
    currentSequence: 197,
    fetchImpl: async () => Response.json({ version: "5.0.0", sequence: 198 }),
  };
  const untrusted = await checkIdleSelfUpdate(options);
  assert.equal(untrusted.action, "signature_required");
  const verified = await checkIdleSelfUpdate({
    ...options,
    verifySignature: async () => true,
  });
  assert.equal(verified.action, "update_ready");
});
