import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import test from "node:test";
import { startGateway } from "../src/gateway.js";
import {
  WindowsNativeHealthTickets,
  WINDOWS_NATIVE_HEALTH_PROTOCOL,
  WINDOWS_NATIVE_HEALTH_BINDING_FIELDS,
  WINDOWS_NATIVE_HEALTH_ISSUE,
  WINDOWS_NATIVE_HEALTH_VERIFY,
  prepareWindowsNativeHealthRequest,
  parseWindowsNativeHealthRequest,
  windowsNativeProjectSetSha256,
  windowsNativeHealthError,
} from "../src/windows-native-health-tickets.js";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const agentToken = "native-test-agent-" + "a".repeat(48);
const userToken = "native-test-user-" + "u".repeat(48);
const projects = ["projectA", "projectZ"];
const protocol = WINDOWS_NATIVE_HEALTH_PROTOCOL;
const unauthorized = { error: "NATIVE_HEALTH_UNAUTHORIZED" };

function issueRequest(secret = randomBytes(32), changes = {}) {
  return {
    schema: 1,
    protocol,
    transactionId: randomUUID(),
    launchId: randomUUID(),
    nonce: randomBytes(32).toString("hex"),
    operation: "observe",
    requestId: 1,
    tenant: "tenant-a",
    device: "desk1",
    project: "projectA",
    projectSetSha256: windowsNativeProjectSetSha256(projects),
    sequence: 62,
    revision: "a".repeat(40),
    nativePairManifestSha256: "b".repeat(64),
    releaseManifestSha256: "c".repeat(64),
    journalSha256: "d".repeat(64),
    gatewayChallenge: randomBytes(32).toString("hex"),
    projects: [...projects],
    launchSecretSha256: hash(secret),
    ...changes,
  };
}
function verifyRequest(request, ticket, changes = {}) {
  return {
    schema: 1,
    protocol,
    ...Object.fromEntries(
      WINDOWS_NATIVE_HEALTH_BINDING_FIELDS.map((key) => [key, request[key]]),
    ),
    ticket,
    ...changes,
  };
}
function fixture() {
  let now = 1000;
  let authority = {
    tenant: "tenant-a",
    device: "desk1",
    tokenHash: hash(agentToken),
    projects: [...projects],
    grantsSha256: "e".repeat(64),
    authenticatedAt: now,
  };
  const store = new WindowsNativeHealthTickets({
    currentAuthority: () => authority,
    catalogSha256: "f".repeat(64),
    gatewayRevision: "2".repeat(40),
    now: () => now,
  });
  return {
    store,
    authority: () => authority,
    changeAuthority(value) {
      authority = value;
    },
    advance(ms) {
      now += ms;
    },
    refreshAuthority() {
      authority = { ...authority, authenticatedAt: now };
    },
  };
}

test("canonical gateway requests reject duplicate/unknown fields, alternate encodings and coercion", () => {
  const request = issueRequest();
  const raw = prepareWindowsNativeHealthRequest("issue", request);
  assert.deepEqual(parseWindowsNativeHealthRequest("issue", raw), request);
  const badBytes = [
    Buffer.from(raw.toString().replace('"schema":1', '"schema":1,"schema":1')),
    Buffer.from(raw.toString().replace('"schema":1', '"schema":1.0')),
    Buffer.from(raw.toString() + "\n"),
    Buffer.from(raw.toString().replace('"tenant-a"', '"tenant\\u002da"')),
    Buffer.from(JSON.stringify({ protocol, ...request })),
    Buffer.from(raw.toString().replace('"tenant-a"', '"tenant\u0000a"')),
    Buffer.concat([raw.subarray(0, 1), Buffer.from([0xff]), raw.subarray(1)]),
  ];
  for (const bytes of badBytes)
    assert.throws(
      () => parseWindowsNativeHealthRequest("issue", bytes),
      /NATIVE_HEALTH_REQUEST_INVALID/,
    );
  for (const changes of [
    { runtimeCustodyVerified: true },
    { requestId: "1" },
    { requestId: 0 },
    { requestId: Number.MAX_SAFE_INTEGER + 1 },
    { sequence: -0 },
    { revision: request.revision + "\n" },
    { tenant: request.tenant + "\n" },
    { nonce: [request.nonce] },
    { launchId: request.launchId.toUpperCase() },
    { operation: "stop_committed_predecessor" },
    { projects: ["projectZ", "projectA"] },
    { projects: ["projectA", "projectA"] },
    { project: "missing" },
    { projectSetSha256: "0".repeat(64) },
    { launchSecretSha256: request.launchSecretSha256 + "\n" },
  ])
    assert.throws(
      () =>
        prepareWindowsNativeHealthRequest("issue", { ...request, ...changes }),
      /NATIVE_HEALTH_REQUEST_INVALID/,
    );
  assert.throws(
    () => parseWindowsNativeHealthRequest("issue", Buffer.alloc(16385)),
    /NATIVE_HEALTH_BODY_TOO_LARGE/,
  );
  assert.throws(
    () => parseWindowsNativeHealthRequest("verify", Buffer.alloc(4097)),
    /NATIVE_HEALTH_BODY_TOO_LARGE/,
  );
});

test("only the broker preimage redeems an exact transcript once, without runtime attestation", () => {
  const f = fixture();
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = f.store.issue(request, f.authority());
  assert.deepEqual(Object.keys(issued), [
    "schema",
    "protocol",
    "ticket",
    "expiresInMs",
  ]);
  assert.match(issued.ticket, /^[0-9a-f]{64}$/);
  assert.equal(issued.expiresInMs, 30000);
  const redemption = verifyRequest(request, issued.ticket);
  for (const credential of [
    undefined,
    "Bearer " + agentToken,
    "NativeLaunch " + request.launchSecretSha256,
    "NativeLaunch " + randomBytes(32).toString("hex"),
    "NativeLaunch " + secret.toString("hex") + "\n",
  ])
    assert.throws(
      () => f.store.verify(redemption, credential),
      /NATIVE_HEALTH_UNAUTHORIZED/,
    );
  const receipt = f.store.verify(
    redemption,
    "NativeLaunch " + secret.toString("hex"),
  );
  assert.equal(receipt.state, "VERIFIED_ISSUANCE");
  assert.equal(receipt.scopeAuthenticatedAtIssue, true);
  assert.equal(receipt.runtimeCustodyVerified, false);
  assert.equal(receipt.gatewayRevision, "2".repeat(40));
  for (const key of WINDOWS_NATIVE_HEALTH_BINDING_FIELDS)
    assert.equal(receipt[key], request[key]);
  const text = JSON.stringify(receipt);
  for (const sensitive of [
    secret.toString("hex"),
    request.launchSecretSha256,
    issued.ticket,
    agentToken,
  ])
    assert.equal(text.includes(sensitive), false);
  assert.throws(
    () => f.store.verify(redemption, "NativeLaunch " + secret.toString("hex")),
    /NATIVE_HEALTH_UNAUTHORIZED/,
  );
});

test("every nonce, scope, manifest and request binding is compared without consuming on mismatch", () => {
  const f = fixture();
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = f.store.issue(request, f.authority());
  const auth = "NativeLaunch " + secret.toString("hex");
  for (const field of WINDOWS_NATIVE_HEALTH_BINDING_FIELDS) {
    let value = request[field];
    if (["transactionId", "launchId"].includes(field)) value = randomUUID();
    else if (field === "operation") value = "close_admission";
    else if (typeof value === "number") value += 1;
    else if (["tenant", "device", "project"].includes(field)) value += "x";
    else value = (value[0] === "0" ? "1" : "0") + value.slice(1);
    assert.throws(
      () =>
        f.store.verify(
          verifyRequest(request, issued.ticket, { [field]: value }),
          auth,
        ),
      /NATIVE_HEALTH_UNAUTHORIZED/,
      field,
    );
  }
  assert.equal(
    f.store.verify(verifyRequest(request, issued.ticket), auth).state,
    "VERIFIED_ISSUANCE",
  );
});

test("the authenticated complete project set and current grants cannot be caller-selected", () => {
  const f = fixture();
  const request = issueRequest();
  for (const changes of [
    { tenant: "tenant-b" },
    { device: "desk2" },
    {
      projects: ["projectA"],
      projectSetSha256: windowsNativeProjectSetSha256(["projectA"]),
    },
    {
      projects: ["projectA", "projectB", "projectZ"],
      projectSetSha256: windowsNativeProjectSetSha256([
        "projectA",
        "projectB",
        "projectZ",
      ]),
    },
  ])
    assert.throws(
      () => f.store.issue({ ...request, ...changes }, f.authority()),
      /NATIVE_HEALTH_SCOPE_UNVERIFIED/,
    );
  assert.throws(
    () => f.store.issue(request, { active: true, authorized: true }),
    /NATIVE_HEALTH_SCOPE_UNVERIFIED/,
  );
  const secret = randomBytes(32);
  const correct = issueRequest(secret);
  const issued = f.store.issue(correct, f.authority());
  f.changeAuthority({ ...f.authority(), grantsSha256: "0".repeat(64) });
  assert.throws(
    () =>
      f.store.verify(
        verifyRequest(correct, issued.ticket),
        "NativeLaunch " + secret.toString("hex"),
      ),
    /NATIVE_HEALTH_UNAUTHORIZED/,
  );
});

test("expiry uses monotonic time and expires at exactly 30 seconds; invalidation and shutdown are final", () => {
  for (const action of ["expiry", "invalidated", "closed"]) {
    const f = fixture();
    const secret = randomBytes(32);
    const request = issueRequest(secret);
    const issued = f.store.issue(request, f.authority());
    if (action === "expiry") f.advance(30000);
    else if (action === "invalidated")
      f.store.invalidateAuthority(f.authority().tokenHash);
    else f.store.close();
    f.refreshAuthority();
    assert.throws(
      () =>
        f.store.verify(
          verifyRequest(request, issued.ticket),
          "NativeLaunch " + secret.toString("hex"),
        ),
      action === "closed"
        ? /NATIVE_HEALTH_UNAVAILABLE/
        : /NATIVE_HEALTH_UNAUTHORIZED/,
    );
  }
  const f = fixture();
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = f.store.issue(request, f.authority());
  f.advance(29999);
  assert.equal(
    f.store.verify(
      verifyRequest(request, issued.ticket),
      "NativeLaunch " + secret.toString("hex"),
    ).state,
    "VERIFIED_ISSUANCE",
  );
  f.advance(-1);
  assert.throws(
    () => f.store.issue(issueRequest(), f.authority()),
    /NATIVE_HEALTH_UNAVAILABLE/,
  );
});

test("pending capacity rejects duplicate launches and a fifth ticket without evicting valid evidence", () => {
  const f = fixture();
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = f.store.issue(request, f.authority());
  assert.throws(
    () =>
      f.store.issue(
        { ...request, requestId: 2, gatewayChallenge: "1".repeat(64) },
        f.authority(),
      ),
    /NATIVE_HEALTH_CAPACITY/,
  );
  for (let index = 0; index < 3; index++)
    f.store.issue(issueRequest(), f.authority());
  assert.throws(
    () => f.store.issue(issueRequest(), f.authority()),
    /NATIVE_HEALTH_CAPACITY/,
  );
  assert.equal(
    f.store.verify(
      verifyRequest(request, issued.ticket),
      "NativeLaunch " + secret.toString("hex"),
    ).state,
    "VERIFIED_ISSUANCE",
  );
  assert.ok(f.store.issue(issueRequest(), f.authority()).ticket);
});

test("successful redemption does not bypass the bounded rolling issuance rate", () => {
  const f = fixture();
  for (let index = 0; index < 30; index++) {
    const secret = randomBytes(32);
    const request = issueRequest(secret);
    const issued = f.store.issue(request, f.authority());
    f.store.verify(
      verifyRequest(request, issued.ticket),
      "NativeLaunch " + secret.toString("hex"),
    );
  }
  assert.throws(
    () => f.store.issue(issueRequest(), f.authority()),
    /NATIVE_HEALTH_CAPACITY/,
  );
  f.advance(30000);
  f.refreshAuthority();
  assert.ok(f.store.issue(issueRequest(), f.authority()).ticket);
});

test("a consumed request and challenge cannot be replayed through a newly issued ticket", () => {
  const f = fixture();
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = f.store.issue(request, f.authority());
  f.store.verify(
    verifyRequest(request, issued.ticket),
    "NativeLaunch " + secret.toString("hex"),
  );
  for (const changes of [
    {},
    { requestId: 2 },
    { gatewayChallenge: randomBytes(32).toString("hex") },
  ])
    assert.throws(
      () => f.store.issue({ ...request, ...changes }, f.authority()),
      /NATIVE_HEALTH_CAPACITY/,
    );
  assert.ok(
    f.store.issue(
      {
        ...request,
        requestId: 2,
        gatewayChallenge: randomBytes(32).toString("hex"),
      },
      f.authority(),
    ).ticket,
  );
});

test("global capacity is bounded and expiration releases it without evicting live tickets", () => {
  let now = 1000;
  const authorities = new Map();
  const store = new WindowsNativeHealthTickets({
    catalogSha256: "e".repeat(64),
    now: () => now,
    currentAuthority: ({ tokenHash }) => authorities.get(tokenHash),
  });
  let first;
  for (let index = 0; index < 257; index++) {
    const authority = {
      tenant: "tenant-a",
      device: "desk" + Math.floor(index / 4),
      tokenHash: hash("issuer" + Math.floor(index / 4)),
      projects: [...projects],
      grantsSha256: "f".repeat(64),
      authenticatedAt: now,
    };
    authorities.set(authority.tokenHash, authority);
    const secret = randomBytes(32);
    const request = issueRequest(secret, { device: authority.device });
    if (index === 256) {
      assert.throws(
        () => store.issue(request, authority),
        /NATIVE_HEALTH_CAPACITY/,
      );
      const receipt = store.verify(
        verifyRequest(first.request, first.issued.ticket),
        "NativeLaunch " + first.secret.toString("hex"),
      );
      assert.equal(receipt.state, "VERIFIED_ISSUANCE");
      assert.ok(store.issue(request, authority).ticket);
      now += 30000;
      authority.authenticatedAt = now;
      assert.ok(store.issue(request, authority).ticket);
    } else {
      const issued = store.issue(request, authority);
      if (index === 0) first = { secret, request, issued };
    }
  }
});

async function gatewayFixture(t, { staticAgent = false } = {}) {
  const realFetch = globalThis.fetch;
  const state = {
    calls: 0,
    handler: null,
    result: {
      active: true,
      device_id: "desk1",
      tenant_id: "tenant-a",
      projects: projects.map((id) => ({
        id,
        status: "active",
        permissions: ["read", "execute"],
      })),
      permissions: ["read", "execute"],
    },
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://native-auth.example/agent");
    state.calls++;
    assert.equal(options.redirect, "error");
    if (options.headers.authorization !== "Bearer " + agentToken)
      return Response.json({ active: false }, { status: 401 });
    if (state.handler) return state.handler(options);
    return Response.json(state.result);
  });
  const gateway = await startGateway({
    host: "127.0.0.1",
    port: 0,
    users: [
      {
        id: "user",
        tenant: "tenant-a",
        tokenHash: hash(userToken),
        devices: { desk1: [...projects] },
        permissions: ["read"],
      },
    ],
    agents: staticAgent
      ? [{ id: "desk1", tenant: "tenant-a", tokenHash: hash(agentToken) }]
      : [],
    agentIntrospection: {
      endpoint: "https://native-auth.example/agent",
      cacheSeconds: 5,
    },
  });
  t.after(() => gateway.close());
  const send = async (
    path,
    authorization,
    data,
    { raw, method = "POST", headers = {} } = {},
  ) => {
    const response = await realFetch(gateway.url + path, {
      method,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(authorization ? { authorization } : {}),
        ...headers,
      },
      ...(method === "POST" ? { body: raw ?? JSON.stringify(data) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const issue = (request, changes = {}) =>
    send(
      WINDOWS_NATIVE_HEALTH_ISSUE,
      changes.authorization ?? "Bearer " + agentToken,
      request,
      { raw: prepareWindowsNativeHealthRequest("issue", request), ...changes },
    );
  const verify = (request, secret, changes = {}) =>
    send(
      WINDOWS_NATIVE_HEALTH_VERIFY,
      changes.authorization ?? "NativeLaunch " + secret.toString("hex"),
      request,
      { raw: prepareWindowsNativeHealthRequest("verify", request), ...changes },
    );
  return { gateway, state, send, issue, verify };
}

test("real HTTP issuance authenticates fresh full scope and direct verification matches the actual public catalog", async (t) => {
  const f = await gatewayFixture(t);
  assert.equal(
    (await f.send("/agent/health", "Bearer " + agentToken, {})).status,
    200,
  );
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = await f.issue(request);
  assert.equal(issued.status, 200);
  assert.equal(
    f.state.calls,
    2,
    "native issue bypasses an otherwise fresh agent cache",
  );
  const result = await f.verify(
    verifyRequest(request, issued.body.ticket),
    secret,
  );
  assert.equal(result.status, 200);
  assert.equal(
    f.state.calls,
    2,
    "verification does not forward or retain an agent bearer",
  );
  assert.equal(result.body.scopeAuthenticatedAtIssue, true);
  assert.equal(result.body.runtimeCustodyVerified, false);
  const catalog = await f.send("/mcp", null, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  assert.equal(catalog.status, 200);
  const canonical = (value) =>
    Array.isArray(value)
      ? value.map(canonical)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, canonical(value[key])]),
          )
        : value;
  assert.equal(
    result.body.catalogSha256,
    hash(JSON.stringify(canonical(catalog.body.result.tools))),
  );
  const replay = await f.verify(
    verifyRequest(request, issued.body.ticket),
    secret,
  );
  assert.deepEqual(replay, { status: 401, body: unauthorized });
});

test("real HTTP auth schemes remain separate and caller authority/foreign scope are rejected", async (t) => {
  const f = await gatewayFixture(t);
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  for (const authorization of [
    "Bearer " + userToken,
    "NativeLaunch " + secret.toString("hex"),
    "Bearer wrong",
  ])
    assert.equal((await f.issue(request, { authorization })).status, 401);
  for (const path of ["/agent/health", "/agent/poll", "/agent/result"])
    assert.equal(
      (await f.send(path, "NativeLaunch " + secret.toString("hex"), {})).status,
      401,
    );
  for (const changes of [
    { tenant: "other" },
    { device: "other" },
    {
      projects: ["projectA"],
      projectSetSha256: windowsNativeProjectSetSha256(["projectA"]),
    },
  ])
    assert.equal((await f.issue({ ...request, ...changes })).status, 403);
  const asserted = Buffer.from(
    JSON.stringify({ ...request, nativeActivationVerified: true }),
  );
  assert.equal((await f.issue(request, { raw: asserted })).status, 400);
  assert.equal(
    (
      await f.send(
        WINDOWS_NATIVE_HEALTH_VERIFY,
        "NativeLaunch " + secret.toString("hex"),
        null,
        { method: "GET" },
      )
    ).status,
    405,
  );
});

test("static legacy health remains available but native issuance requires authenticated project grants", async (t) => {
  const f = await gatewayFixture(t, { staticAgent: true });
  assert.deepEqual(await f.send("/agent/health", "Bearer " + agentToken, {}), {
    status: 200,
    body: { ok: true },
  });
  assert.equal((await f.issue(issueRequest())).status, 403);
  assert.equal(f.state.calls, 0);
});

test("paused or revoked grants fail closed and old tickets do not revive after reauthentication", async (t) => {
  const f = await gatewayFixture(t);
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = await f.issue(request);
  const original = structuredClone(f.state.result);
  f.state.result.active = false;
  assert.equal((await f.issue(issueRequest())).status, 401);
  assert.deepEqual(
    await f.verify(verifyRequest(request, issued.body.ticket), secret),
    { status: 401, body: unauthorized },
  );
  f.state.result = original;
  assert.equal((await f.issue(issueRequest())).status, 200);
  assert.equal(
    (await f.verify(verifyRequest(request, issued.body.ticket), secret)).status,
    401,
  );
  f.state.result.projects[1].status = "paused";
  assert.notEqual((await f.issue(issueRequest())).status, 200);
});

test("a pending fresh probe blocks redemption and duplicate probes without discarding a valid ticket", async (t) => {
  const f = await gatewayFixture(t);
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = await f.issue(request);
  let release;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  f.state.handler = async () => {
    markStarted();
    await new Promise((resolve) => {
      release = resolve;
    });
    return Response.json(f.state.result);
  };
  const pending = f.issue(request);
  await started;
  assert.equal(
    (await f.verify(verifyRequest(request, issued.body.ticket), secret)).status,
    401,
  );
  assert.equal((await f.issue(request)).status, 429);
  release();
  assert.equal((await pending).status, 429);
  assert.equal(
    (await f.verify(verifyRequest(request, issued.body.ticket), secret)).status,
    200,
  );
});

test("late generic introspection success cannot resurrect newer revoked native evidence", async (t) => {
  const f = await gatewayFixture(t);
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = await f.issue(request);
  const original = structuredClone(f.state.result);
  const wallNow = Date.now();
  t.mock.method(Date, "now", () => wallNow + 6000);
  let release;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  let calls = 0;
  f.state.handler = async () => {
    if (++calls === 1) {
      markStarted();
      await new Promise((resolve) => {
        release = resolve;
      });
      return Response.json(original);
    }
    return Response.json({ active: false });
  };
  const oldProbe = f.send("/agent/health", "Bearer " + agentToken, {});
  await started;
  assert.equal((await f.issue(issueRequest())).status, 401);
  release();
  assert.equal((await oldProbe).status, 200);
  assert.equal(
    (await f.verify(verifyRequest(request, issued.body.ticket), secret)).status,
    401,
  );
});

test("late native probe success cannot overwrite a newer generic revocation", async (t) => {
  const f = await gatewayFixture(t);
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = await f.issue(request);
  const original = structuredClone(f.state.result);
  const wallNow = Date.now();
  t.mock.method(Date, "now", () => wallNow + 6000);
  let release;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  let calls = 0;
  f.state.handler = async () => {
    if (++calls === 1) {
      markStarted();
      await new Promise((resolve) => {
        release = resolve;
      });
      return Response.json(original);
    }
    return Response.json({ active: false });
  };
  const oldProbe = f.issue(issueRequest());
  await started;
  assert.equal(
    (await f.send("/agent/health", "Bearer " + agentToken, {})).status,
    401,
  );
  release();
  assert.equal((await oldProbe).status, 401);
  assert.equal(
    (await f.verify(verifyRequest(request, issued.body.ticket), secret)).status,
    401,
  );
});

for (const failure of [
  "network",
  "JSON",
  "schema",
  "duplicate grants",
  "identity conflict",
]) {
  test(`newer generic introspection ${failure} failure permanently invalidates native tickets`, async (t) => {
    const f = await gatewayFixture(t);
    const secret = randomBytes(32);
    const request = issueRequest(secret);
    const issued = await f.issue(request);
    assert.equal(issued.status, 200);
    const wallNow = Date.now();
    t.mock.method(Date, "now", () => wallNow + 6000);
    f.state.handler = async () => {
      if (failure === "network") throw new Error("fixture network unavailable");
      if (failure === "JSON") return new Response("{", { status: 200 });
      const result = structuredClone(f.state.result);
      if (failure === "schema") result.permissions = [];
      if (failure === "duplicate grants")
        result.projects = [result.projects[0], result.projects[0]];
      if (failure === "identity conflict") result.tenant_id = "tenant-other";
      return Response.json(result);
    };
    assert.equal(
      (await f.send("/agent/health", "Bearer " + agentToken, {})).status,
      401,
    );
    assert.deepEqual(
      await f.verify(verifyRequest(request, issued.body.ticket), secret),
      {
        status: 401,
        body: unauthorized,
      },
    );
    f.state.handler = null;
    assert.equal((await f.issue(issueRequest())).status, 200);
    assert.equal(
      (await f.verify(verifyRequest(request, issued.body.ticket), secret))
        .status,
      401,
    );
  });
}

test("two real HTTP redemptions race to exactly one success", async (t) => {
  const f = await gatewayFixture(t);
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = await f.issue(request);
  const redemption = verifyRequest(request, issued.body.ticket);
  const results = await Promise.all([
    f.verify(redemption, secret),
    f.verify(redemption, secret),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 401]);
});

test("real HTTP route rejects duplicate JSON keys, oversized and unfinished bodies with bounded errors", async (t) => {
  const f = await gatewayFixture(t);
  const request = issueRequest();
  const raw = prepareWindowsNativeHealthRequest("issue", request).toString();
  assert.equal(
    (
      await f.issue(request, {
        raw: raw.replace('"schema":1', '"schema":1,"schema":1'),
      })
    ).status,
    400,
  );
  assert.equal(
    (await f.issue(request, { raw: "x".repeat(16385) })).status,
    413,
  );
  const introspections = f.state.calls;
  assert.deepEqual(
    await f.send(WINDOWS_NATIVE_HEALTH_VERIFY, null, null, {
      raw: "x".repeat(4097),
    }),
    { status: 413, body: { error: "NATIVE_HEALTH_BODY_TOO_LARGE" } },
  );
  assert.equal(
    f.state.calls,
    introspections,
    "anonymous verify never reaches agent introspection",
  );
  const result = await new Promise((resolve, reject) => {
    const req = http.request(
      f.gateway.url + WINDOWS_NATIVE_HEALTH_VERIFY,
      {
        method: "POST",
        headers: {
          authorization: "NativeLaunch " + randomBytes(32).toString("hex"),
          "content-type": "application/json",
        },
      },
      (res) => {
        const parts = [];
        res.on("data", (part) => parts.push(part));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body: JSON.parse(Buffer.concat(parts)),
          }),
        );
      },
    );
    req.once("error", reject);
    req.write('{"schema":');
    t.after(() => req.destroy());
  });
  assert.deepEqual(result, {
    status: 408,
    body: { error: "NATIVE_HEALTH_BODY_TIMEOUT" },
  });
});

test("NativeLaunch and ticket material never enter logs, error bodies or the introspection path", async (t) => {
  const captured = [];
  for (const name of ["log", "info", "warn", "error", "debug"])
    t.mock.method(console, name, (...args) => captured.push(args));
  const f = await gatewayFixture(t);
  const secret = randomBytes(32);
  const request = issueRequest(secret);
  const issued = await f.issue(request);
  const before = f.state.calls;
  const errors = [
    await f.verify(
      verifyRequest(request, issued.body.ticket, { requestId: 2 }),
      secret,
    ),
    await f.send("/agent/health", "NativeLaunch " + secret.toString("hex"), {}),
  ];
  assert.equal(f.state.calls, before);
  assert.deepEqual(
    errors.map((result) => result.status),
    [401, 401],
  );
  f.state.handler = async () => {
    throw new Error(
      "Bearer " + agentToken + " NativeLaunch " + secret.toString("hex"),
    );
  };
  errors.push(await f.issue(issueRequest()));
  assert.equal(errors[2].status, 401);
  for (const sensitive of [
    agentToken,
    secret.toString("hex"),
    request.launchSecretSha256,
    issued.body.ticket,
  ])
    assert.equal(JSON.stringify(errors).includes(sensitive), false);
  assert.deepEqual(captured, []);
});

test("public errors never expose unknown messages, credentials or caller input", () => {
  assert.deepEqual(windowsNativeHealthError(new Error(agentToken)), {
    status: 503,
    body: { error: "NATIVE_HEALTH_UNAVAILABLE" },
  });
});
