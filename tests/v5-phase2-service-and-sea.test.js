import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildWindowsTaskArgs,
  checkIdleSelfUpdate,
  createServiceManager,
  renderMacosLaunchAgentPlist,
  renderSystemdUserUnit,
} from "../src/v5-service-manager.js";
import {
  buildSeaConfig,
  resolveBinaryName,
  runSeaBuild,
} from "../scripts/build-sea.mjs";

test("renders user-level systemd unit and macOS LaunchAgent plist cleanly", () => {
  const unit = renderSystemdUserUnit({
    execPath: "/usr/local/bin/codebridge",
    configPath: "/home/dev/.config/kmj-codebridge/agent.json",
    workingDirectory: "/home/dev",
  });
  assert.match(unit, /NoNewPrivileges=true/);
  assert.match(unit, /WantedBy=default\.target/);

  const plist = renderMacosLaunchAgentPlist({
    execPath: "/usr/local/bin/codebridge",
    configPath: "/Users/dev/.config/kmj-codebridge/agent.json",
    logDir: "/Users/dev/Library/Logs/kmj-codebridge",
  });
  assert.match(plist, /com\.kmjtechno\.codebridge/);
  assert.match(plist, /<key>KeepAlive<\/key>/);

  const winArgs = buildWindowsTaskArgs({
    execPath: "C:\\CodeBridge\\codebridge.exe",
    configPath: "C:\\Users\\Dev\\.config\\kmj-codebridge\\agent.json",
  });
  assert.ok(winArgs.includes("ONLOGON"));
  assert.ok(winArgs.includes("KMJCodeBridgeAgent"));
});

test("service manager installs, checks status, and uninstalls without sudo", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v5-svc-"));
  const calls = [];
  try {
    const mgr = createServiceManager({
      platform: "linux",
      homeDir: tmp,
      execPath: "/usr/local/bin/codebridge",
      runCommand: (cmd, args) => {
        calls.push([cmd, ...args]);
        if (args.includes("is-active")) return "active\n";
        return "";
      },
    });
    const installed = mgr.install();
    assert.equal(installed.ok, true);
    assert.equal(installed.requiresAdmin, false);
    assert.equal(fs.existsSync(installed.unitPath), true);

    const st = mgr.status();
    assert.equal(st.installed, true);
    assert.equal(st.active, true);

    const removed = mgr.uninstall();
    assert.equal(removed.ok, true);
    assert.equal(fs.existsSync(installed.unitPath), false);
    assert.ok(calls.some((c) => c[0] === "systemctl" && c[1] === "--user"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("checkIdleSelfUpdate defers when busy and verifies Ed25519 signature when idle", async () => {
  const busy = await checkIdleSelfUpdate({
    currentVersion: "0.3.2",
    currentSequence: 162,
    activeJobs: 2,
  });
  assert.equal(busy.action, "deferred_busy");

  const rejected = await checkIdleSelfUpdate({
    currentVersion: "0.3.2",
    currentSequence: 162,
    activeJobs: 0,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ version: "0.4.0", sequence: 163 }),
    }),
    verifySignature: async () => false,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.action, "signature_rejected");

  const ready = await checkIdleSelfUpdate({
    currentVersion: "0.3.2",
    currentSequence: 162,
    activeJobs: 0,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ version: "0.4.0", sequence: 163 }),
    }),
    verifySignature: async () => true,
  });
  assert.equal(ready.ok, true);
  assert.equal(ready.action, "update_ready");
  assert.equal(ready.latestVersion, "0.4.0");
});

test("SEA build script generates deterministic cross-platform plan", () => {
  assert.equal(resolveBinaryName("win32", "x64"), "codebridge-win32-x64.exe");
  assert.equal(resolveBinaryName("darwin", "arm64"), "codebridge-darwin-arm64");
  const cfg = buildSeaConfig();
  assert.equal(cfg.useCodeCache, true);
  assert.equal(cfg.disableExperimentalSEAWarning, true);

  const plan = runSeaBuild({
    planOnly: true,
    platform: "linux",
    arch: "x64",
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.mode, "plan");
  assert.equal(plan.binaryName, "codebridge-linux-x64");
});
