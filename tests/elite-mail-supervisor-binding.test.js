import test from "node:test";
import assert from "node:assert/strict";
import {
  assertSupervisorProjectSocketScope,
  resolveEliteMailSupervisorSocket,
} from "../src/agent.js";
import {
  ELITE_MAIL_SUPERVISOR_SOCKET,
  ELITE_DEV_SUPERVISOR_SOCKET,
  ELITE_CLOUDOS_SUPERVISOR_SOCKET,
  SUPERVISOR_SOCKET,
  isAuthorizedSupervisorSocket,
} from "../src/supervisor-client.js";
import { enrolledAgentSchema } from "../src/config.js";

const DEVICE = "kmj-mail-engine-kmj-elite";
const PROJECT = "kmj-mail-engine";
const PARENT = "/run/kmj-codebridge-mail";
const UID = 1962;
const GID = 1962;
const enrolled = () => ({ id: DEVICE, projects: [{ id: PROJECT }] });
const dir = (extra = {}) => ({
  isDirectory: () => true,
  uid: 0,
  mode: 0o40711,
  ...extra,
});
const socket = (extra = {}) => ({
  isSocket: () => true,
  uid: UID,
  gid: GID,
  nlink: 1,
  mode: 0o140600,
  ...extra,
});
function options({
  env,
  parent,
  sock,
  stat,
  uid = UID,
  gid = GID,
  platform = "linux",
} = {}) {
  return {
    env: env ?? { KMJ_CODEBRIDGE_ELITE_MAIL_SUPERVISOR_BIND: "1" },
    platform,
    uid,
    gid,
    stat:
      stat ??
      ((path) => {
        if (path === PARENT) return parent ?? dir();
        if (path === ELITE_MAIL_SUPERVISOR_SOCKET) return sock ?? socket();
        throw new Error("UNEXPECTED_PATH");
      }),
  };
}

test("Mail Supervisor is an exact Linux socket, never alias to another service", () => {
  assert.equal(
    ELITE_MAIL_SUPERVISOR_SOCKET,
    "/run/kmj-codebridge-mail/supervisor.sock",
  );
  assert.notEqual(ELITE_MAIL_SUPERVISOR_SOCKET, SUPERVISOR_SOCKET);
  assert.notEqual(ELITE_MAIL_SUPERVISOR_SOCKET, ELITE_DEV_SUPERVISOR_SOCKET);
  assert.notEqual(
    ELITE_MAIL_SUPERVISOR_SOCKET,
    ELITE_CLOUDOS_SUPERVISOR_SOCKET,
  );
  assert.equal(
    isAuthorizedSupervisorSocket(ELITE_MAIL_SUPERVISOR_SOCKET, "linux"),
    true,
  );
  for (const candidate of [
    "/run/kmj-codebridge-mail/../kmj-codebridge/supervisor.sock",
    "/run/kmj-codebridge-mail/supervisor.sock/",
    "/run/kmj-codebridge-mail/supervisor.sock.other",
    "/tmp/supervisor.sock",
  ])
    assert.equal(isAuthorizedSupervisorSocket(candidate, "linux"), false);
  assert.equal(
    isAuthorizedSupervisorSocket(ELITE_MAIL_SUPERVISOR_SOCKET, "win32"),
    false,
  );
  assert.equal(
    enrolledAgentSchema.shape.supervisorSocket.safeParse(
      ELITE_MAIL_SUPERVISOR_SOCKET,
    ).success,
    true,
  );
});

test("Mail Supervisor requires exact enrolled device and sole mail project", () => {
  assert.doesNotThrow(() =>
    assertSupervisorProjectSocketScope({
      ...enrolled(),
      supervisorSocket: ELITE_MAIL_SUPERVISOR_SOCKET,
    }),
  );
  const invalid = [
    { id: "kmj-elite-main-platform", projects: [{ id: PROJECT }] },
    { id: "kmj-codebridge-elite", projects: [{ id: PROJECT }] },
    { id: DEVICE, projects: [{ id: "kmj-main-platform" }] },
    { id: DEVICE, projects: [] },
    { id: DEVICE, projects: [{ id: PROJECT }, { id: "kmj-codebridge" }] },
  ];
  for (const config of invalid) {
    assert.throws(
      () =>
        assertSupervisorProjectSocketScope({
          ...config,
          supervisorSocket: ELITE_MAIL_SUPERVISOR_SOCKET,
        }),
      /ELITE_MAIL_SUPERVISOR_PROJECT_MISMATCH/,
    );
  }
});

test("Only operator opt-in binds verified protected Mail socket; no config rewrite", () => {
  const config = enrolled();
  const before = structuredClone(config);
  assert.equal(
    resolveEliteMailSupervisorSocket(config, options()),
    ELITE_MAIL_SUPERVISOR_SOCKET,
  );
  assert.deepEqual(config, before);
  assert.equal(
    resolveEliteMailSupervisorSocket(config, options({ env: {} })),
    undefined,
  );
});

test("Mail Supervisor opt-in fails closed on alternate devices or privileges", () => {
  const invalid = [
    { ...enrolled(), id: "kmj-codebridge-elite" },
    { ...enrolled(), projects: [{ id: "kmj-main-platform" }] },
    { ...enrolled(), projects: [{ id: PROJECT }, { id: "kmj-cloudos" }] },
    { ...enrolled(), supervisorSocket: SUPERVISOR_SOCKET },
    { ...enrolled(), supervisorSocket: ELITE_DEV_SUPERVISOR_SOCKET },
    { ...enrolled(), supervisorPipe: "\\\\.\\pipe\\wrong" },
    { ...enrolled(), supervisorTokenFile: "/tmp/secret" },
  ];
  for (const config of invalid)
    assert.throws(
      () => resolveEliteMailSupervisorSocket(config, options()),
      /ELITE_MAIL_SUPERVISOR_BINDING_DENIED/,
    );
  for (const flag of ["", "0", "true", "../supervisor.sock"])
    assert.throws(
      () =>
        resolveEliteMailSupervisorSocket(
          enrolled(),
          options({ env: { KMJ_CODEBRIDGE_ELITE_MAIL_SUPERVISOR_BIND: flag } }),
        ),
      /ELITE_MAIL_SUPERVISOR_BINDING_DENIED/,
    );
  assert.throws(
    () => resolveEliteMailSupervisorSocket(enrolled(), options({ uid: 0 })),
    /ELITE_MAIL_SUPERVISOR_BINDING_DENIED/,
  );
  assert.throws(
    () =>
      resolveEliteMailSupervisorSocket(
        enrolled(),
        options({ platform: "win32" }),
      ),
    /ELITE_MAIL_SUPERVISOR_BINDING_DENIED/,
  );
});

test("Mail Supervisor denies untrusted parent/socket and never falls back", () => {
  const bad = [
    { parent: dir({ uid: UID }) },
    { parent: dir({ mode: 0o40777 }) },
    { parent: dir({ isDirectory: () => false }) },
    { sock: socket({ uid: 0 }) },
    { sock: socket({ gid: GID + 1 }) },
    { sock: socket({ mode: 0o140666 }) },
    { sock: socket({ nlink: 2 }) },
    { sock: socket({ isSocket: () => false }) },
    {
      stat: () => {
        throw new Error("ENOENT");
      },
    },
  ];
  for (const candidate of bad)
    assert.throws(
      () => resolveEliteMailSupervisorSocket(enrolled(), options(candidate)),
      /ELITE_MAIL_SUPERVISOR_BINDING_UNAVAILABLE/,
    );
});

test("Mail agent cannot borrow other project supervisors", () => {
  for (const other of [
    SUPERVISOR_SOCKET,
    ELITE_CLOUDOS_SUPERVISOR_SOCKET,
    ELITE_DEV_SUPERVISOR_SOCKET,
  ]) {
    assert.throws(
      () =>
        assertSupervisorProjectSocketScope({
          ...enrolled(),
          supervisorSocket: other,
        }),
      /ELITE_MAIL_SUPERVISOR_PROJECT_MISMATCH/,
    );
  }
  assert.throws(
    () =>
      resolveEliteMailSupervisorSocket(
        { ...enrolled(), supervisorSocket: ELITE_MAIL_SUPERVISOR_SOCKET },
        options({ env: {} }),
      ),
    /ELITE_MAIL_SUPERVISOR_BINDING_DENIED/,
  );
});

test("Mail Supervisor cannot bind on non-Linux Unix platforms", () => {
  assert.equal(
    isAuthorizedSupervisorSocket(ELITE_MAIL_SUPERVISOR_SOCKET, "darwin"),
    false,
  );
  assert.equal(
    isAuthorizedSupervisorSocket(ELITE_MAIL_SUPERVISOR_SOCKET, "freebsd"),
    false,
  );
});
