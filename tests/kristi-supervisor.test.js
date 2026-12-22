import test from "node:test";
import assert from "node:assert/strict";
import { createSupervisorHandler } from "../src/supervisor.js";
import {
  assertSupervisorProjectSocketScope,
  resolveEliteKristiSupervisorSocket,
} from "../src/agent.js";
import {
  ELITE_KRISTI_SUPERVISOR_SOCKET as socket,
  isAuthorizedSupervisorSocket,
  SUPERVISOR_SOCKET,
} from "../src/supervisor-client.js";

test("Kristi profile exposes only dedicated agent and device status", async () => {
  const calls = [];
  const handle = createSupervisorHandler({
    profile: "kristi-elite",
    run(binary, args) {
      calls.push(args);
      assert.equal(binary, "/usr/bin/systemctl");
      assert.equal(args[0], "show");
      assert.equal(args[1], "kmj-codebridge-kmj-kristi.service");
      return "LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=42\nNRestarts=0\n";
    },
  });
  const result = await handle({ op: "status", service: "agent" });
  assert.equal(result.response.mainPid, 42);
  await assert.rejects(handle({ op: "status", service: "gateway" }));
  for (const op of [
    "restart",
    "logs",
    "update_status",
    "disk_space",
    "artifact_v3_exact_request",
  ]) {
    await assert.rejects(handle({ op }), /SUPERVISOR_OPERATION_NOT_ALLOWED/);
  }
  assert.equal(calls.length, 2);
});

test("Kristi binding requires exact identity, opt-in and private Linux socket", () => {
  const config = {
    id: "kmj-kristi-kmj-elite",
    projects: [{ id: "kmj-kristi" }],
  };
  const opts = {
    env: { KMJ_CODEBRIDGE_ELITE_KRISTI_SUPERVISOR_BIND: "1" },
    uid: 1010,
    gid: 1010,
    platform: "linux",
    stat: (path) =>
      path === socket
        ? { uid: 1010, gid: 1010, mode: 0o600, nlink: 1, isSocket: () => true }
        : { uid: 0, mode: 0o711, isDirectory: () => true },
  };
  assert.ok(isAuthorizedSupervisorSocket(socket, "linux"));
  assert.ok(!isAuthorizedSupervisorSocket(socket, "darwin"));
  assert.equal(resolveEliteKristiSupervisorSocket(config, opts), socket);
  const bound = { ...config, supervisorSocket: socket };
  assertSupervisorProjectSocketScope(bound);
  for (const bad of [
    { uid: 0 },
    { gid: 42 },
    { env: {} },
    { platform: "win32" },
  ]) {
    assert.throws(() =>
      resolveEliteKristiSupervisorSocket(bound, { ...opts, ...bad }),
    );
  }
  for (const bad of [
    { id: "other" },
    { projects: [] },
    { supervisorSocket: SUPERVISOR_SOCKET },
  ]) {
    assert.throws(() =>
      assertSupervisorProjectSocketScope({ ...bound, ...bad }),
    );
    assert.throws(() =>
      resolveEliteKristiSupervisorSocket({ ...bound, ...bad }, opts),
    );
  }
});
