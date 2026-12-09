import test from "node:test";
import assert from "node:assert/strict";
import { createSupervisorHandler } from "../src/supervisor.js";
import {
  ELITE_MAIL_SUPERVISOR_SOCKET,
  ELITE_CLOUDOS_SUPERVISOR_SOCKET,
  ELITE_DEV_SUPERVISOR_SOCKET,
  SUPERVISOR_SOCKET,
  isAuthorizedSupervisorSocket,
} from "../src/supervisor-client.js";

function readonlyFixture() {
  const used = [];
  const refuse =
    (method) =>
    (...args) => {
      used.push({ method, args });
      throw new Error("MAIL_PROFILE_PRIVILEGED_SIDE_EFFECT");
    };
  const handler = createSupervisorHandler({
    profile: "mail-elite",
    run: refuse("run"),
    restart: refuse("restart"),
    start: refuse("start"),
    readFile: refuse("readFile"),
    readLog: refuse("readLog"),
    readlink: refuse("readlink"),
    readdir: refuse("readdir"),
    stat: refuse("stat"),
    lstat: refuse("lstat"),
    exists: refuse("exists"),
    statfs: refuse("statfs"),
  });
  return { handler, used };
}

test("Elite Mail root profile provides only bounded device status", async () => {
  const { handler, used } = readonlyFixture();
  const r = await handler({ op: "device_status" });
  assert.equal(typeof r.response.cpuCount, "number");
  assert.ok(r.response.cpuCount >= 1);
  assert.deepEqual(used, []);
});

test("Elite Mail default-denies all privileged legacy, cross-project and file ops before I/O", async () => {
  const { handler, used } = readonlyFixture();
  for (const request of [
    { op: "status", service: "agent" },
    { op: "status", service: "gateway" },
    { op: "logs", service: "agent", lines: 1 },
    { op: "config_validate", service: "agent" },
    { op: "project_status", projectId: "kmj-mail-engine" },
    { op: "project_status", projectId: "kmj-main-platform" },
    { op: "disk_space" },
    { op: "update_status" },
    { op: "update_now" },
    { op: "update_rollback" },
    { op: "restart", service: "agent" },
    { op: "main_platform_mail_health" },
    { op: "main_platform_production_activate" },
    { op: "main_platform_production_status" },
    { op: "main_platform_refresh" },
    { op: "main_platform_offsite_diagnostic" },
    { op: "main_platform_receipt_readback" },
    { op: "private_pr322_ci_start" },
    { op: "development_ci_start" },
  ]) {
    await assert.rejects(
      handler(request),
      /SUPERVISOR_OPERATION_NOT_ALLOWED/,
      request.op,
    );
  }
  assert.deepEqual(used, []);
});

test("Only exact Mail socket is eligible; no aliases or borrowed root sockets", () => {
  assert.equal(
    ELITE_MAIL_SUPERVISOR_SOCKET,
    "/run/kmj-codebridge-mail/supervisor.sock",
  );
  assert.ok(
    [
      SUPERVISOR_SOCKET,
      ELITE_CLOUDOS_SUPERVISOR_SOCKET,
      ELITE_DEV_SUPERVISOR_SOCKET,
    ].every((other) => other !== ELITE_MAIL_SUPERVISOR_SOCKET),
  );
  assert.equal(
    isAuthorizedSupervisorSocket(ELITE_MAIL_SUPERVISOR_SOCKET, "linux"),
    true,
  );
  for (const alias of [
    "/run/kmj-codebridge-mail/../kmj-codebridge/supervisor.sock",
    "/run/kmj-codebridge-mail/supervisor.sock/",
    "/tmp/mail-supervisor.sock",
  ])
    assert.equal(isAuthorizedSupervisorSocket(alias, "linux"), false);
});

test("Supervisor profile cannot be selected by arbitrary alias", () => {
  for (const profile of [
    "mail",
    "elite-mail",
    "mail-admin",
    "mail-elite-write",
    "kmj-main-platform",
  ])
    assert.throws(
      () => createSupervisorHandler({ profile }),
      /SUPERVISOR_PROFILE_INVALID/,
    );
});

test("Unexpected payload cannot expand a Mail device status read", async () => {
  const { handler, used } = readonlyFixture();
  for (const req of [
    { op: "device_status", service: "agent" },
    { op: "device_status", projectId: "kmj-main-platform" },
    { op: "device_status", command: "/bin/sh" },
  ])
    await assert.rejects(handler(req), /INVALID_SUPERVISOR_REQUEST/);
  assert.deepEqual(used, []);
});
