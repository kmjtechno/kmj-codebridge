import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  createWindowsAgentIdentityObserver,
  WINDOWS_IDENTITY_PROBE_SOURCE_SHA256,
} from "../src/windows-agent-identity-observer.js";
import { boundedWindowsIdentityObservation } from "../src/windows-update-readiness.js";

const config = { pipeName: "kmj-codebridge-supervisor-customer-01" };
const configFile = String.raw`C:\Private\CodeBridge\supervisor.json`;
const configSha256 = "a".repeat(64);
const expected = [
  "WINDOWS_AGENT_PROCESS_IDENTITY=CORRELATED_READ_ONLY",
  "WINDOWS_SIGNED_RUNTIME=NOT_ATTESTED",
  "WINDOWS_RESTART_AUTHORIZATION=NOT_GRANTED",
  "WINDOWS_AUTOMATIC_UPDATE=NOT_ACTIVATED",
].join("\n");
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("only a fixed Windows local Supervisor path and pipe may run process probe", () => {
  for (const file of [
    "../relative.json",
    String.raw`C:\Users\user\..\other.json`,
    String.raw`C:\private\test'evil.json`,
    String.raw`\\.\pipe\something`,
  ]) {
    assert.equal(
      createWindowsAgentIdentityObserver({
        configFile: file,
        configSha256,
        config,
        platform: "win32",
        runner: () => assert.fail("unexpected process"),
      }),
      null,
    );
  }
  assert.equal(
    createWindowsAgentIdentityObserver({
      configFile,
      configSha256,
      config,
      platform: "linux",
    }),
    null,
  );
  assert.equal(
    createWindowsAgentIdentityObserver({
      configFile,
      configSha256,
      config: { pipeName: "another-pipe" },
      platform: "win32",
    }),
    null,
  );
  assert.equal(
    createWindowsAgentIdentityObserver({
      configFile,
      config,
      configSha256: "b".repeat(63),
      platform: "win32",
    }),
    null,
  );
  assert.match(WINDOWS_IDENTITY_PROBE_SOURCE_SHA256, /^[a-f0-9]{64}$/);
});

test("fixed generic process probe is bounded, private and read-only", async () => {
  let calls = 0;
  let now = 1000;
  const observe = createWindowsAgentIdentityObserver({
    configFile,
    configSha256,
    config,
    platform: "win32",
    now: () => now,
    runner: async (exe, args, opts) => {
      calls++;
      assert.match(exe, /powershell.exe$/i);
      assert.deepEqual(args.slice(0, 4), [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
      ]);
      const source = Buffer.from(args[4], "base64").toString("utf16le");
      for (const required of [
        "Get-CimInstance Win32_Process",
        "GetOwnerSid",
        "agent.lock",
        "AGENT_PROCESS",
        "CreationDate",
        "Get-FileHash",
        "PrivateAcl",
        "agent",
        "WINDOWS_SIGNED_RUNTIME=NOT_ATTESTED",
      ]) {
        assert.ok(source.includes(required), required);
      }
      assert.ok(source.includes("'" + configFile + "'"));
      assert.ok(
        source.includes("get-FileHash") || source.includes("Get-FileHash"),
      );
      assert.ok(source.includes(configSha256));
      assert.ok(!source.includes("__CONFIG_SHA256__"));
      assert.doesNotMatch(
        source,
        /\b(?:Start|Stop|Set|Register|Unregister)-ScheduledTask\b|\b(?:Start|Stop)-Process\b|\b(?:Remove|Move|Copy|New|Set)-Item\b|Invoke-Expression/i,
      );
      assert.equal(opts.timeoutMs, 12000);
      assert.equal(opts.maxBytes, 4096);
      return { exitCode: 0, output: expected };
    },
  });
  assert.equal(observe().state, "OBSERVATION_PENDING");
  assert.equal(observe().state, "OBSERVATION_PENDING");
  await tick();
  assert.equal(calls, 1);
  const result = boundedWindowsIdentityObservation(observe());
  assert.equal(result.processIdentityCorrelated, true);
  assert.equal(result.signedRuntimeVerified, false);
  assert.equal(result.restartAuthorized, false);
  assert.equal(result.updateActivated, false);
  now += 5001;
  assert.equal(observe().state, "OBSERVATION_PENDING");
  await tick();
  assert.equal(calls, 2);
});

test("spoofed, failed, stale or truncated generic outputs do not verify identity", async () => {
  for (const result of [
    { exitCode: 0, output: expected + "\nsecret=XXX" },
    { exitCode: 0, output: expected, truncated: true },
    { exitCode: 0, output: expected, timedOut: true },
    { exitCode: 2, output: expected },
    { exitCode: 0, output: "WINDOWS_AGENT_IDENTITY=UNVERIFIED" },
  ]) {
    const observe = createWindowsAgentIdentityObserver({
      configFile,
      configSha256,
      config,
      platform: "win32",
      runner: async () => result,
    });
    observe();
    await tick();
    assert.equal(observe().state, "UNVERIFIED");
    assert.equal(observe().processIdentityCorrelated, false);
    assert.equal(observe().restartAuthorized, false);
  }
});

test(
  "fixed native Windows PowerShell probe passes AST parser without execution",
  { skip: process.platform !== "win32" },
  async () => {
    const observe = createWindowsAgentIdentityObserver({
      configFile,
      configSha256,
      config,
      platform: "win32",
      runner: async (exe, args) => {
        assert.match(exe, /powershell.exe$/i);
        assert.ok(args[4].length <= 31000);
        const ps = [
          "$code=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" +
            args[4] +
            "'))",
          "$tokens=$null",
          "$errors=$null",
          "[Management.Automation.Language.Parser]::ParseInput($code,[ref]$tokens,[ref]$errors)|Out-Null",
          "if($errors.Count -ne 0){exit 4}",
        ].join("; ");
        const parsed = spawnSync(
          "powershell.exe",
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", ps],
          { encoding: "utf8", timeout: 20000, windowsHide: true },
        );
        assert.equal(parsed.status, 0, parsed.stdout + parsed.stderr);
        return { exitCode: 2, output: "WINDOWS_AGENT_IDENTITY=UNVERIFIED" };
      },
    });
    observe();
    await tick();
    assert.equal(observe().processIdentityCorrelated, false);
  },
);
