import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  GatewayReleaseDrain,
  createGatewayReleaseDrain,
  GATEWAY_RELEASE_REQUEST,
  GATEWAY_RELEASE_ACK,
} from "../src/gateway-release-drain.js";
import { startGateway } from "../src/gateway.js";

const linux = { skip: process.platform !== "linux" };
const revision = "a".repeat(40);
const boot = "a1234567-1234-1234-1234-123456789abc";
const ownerPid = 70000001;
const ownerIdentity = `${boot}:42`;
const selfIdentity = `${boot}:71`;
const uid = process.geteuid?.();
const userToken = "u".repeat(48);
const agentToken = "a".repeat(48);
const digest = (value) => createHash("sha256").update(value).digest("hex");

function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-gateway-drain-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const control = path.join(root, "control");
  const state = path.join(root, "state");
  const gateway = path.join(state, "gateway");
  fs.mkdirSync(control, { mode: 0o755 });
  fs.mkdirSync(state, { mode: 0o755 });
  fs.mkdirSync(gateway, { mode: 0o700 });
  const requestPath = path.join(control, "gateway-maintenance", "request.json");
  const ackPath = path.join(gateway, "gateway-drained.json");
  const options = {
    revision,
    pendingRequests: () => 0,
    requestPath,
    ackPath,
    trustedUid: uid,
    gatewayUid: uid,
    rootBoundary: root,
    identify: (pid) => {
      if (pid === process.pid) return { id: selfIdentity, uid };
      if (pid === ownerPid) return { id: ownerIdentity, uid };
      return null;
    },
    ...overrides,
  };
  const guard = new GatewayReleaseDrain(options);
  t.after(() => guard.close());
  const request = (changes = {}) => {
    fs.mkdirSync(path.dirname(requestPath), { mode: 0o755, recursive: true });
    fs.chmodSync(path.dirname(requestPath), 0o755);
    const record = {
      schema: 1,
      token: randomUUID(),
      pid: ownerPid,
      identity: ownerIdentity,
      phase: "drain",
      ...changes,
    };
    fs.writeFileSync(requestPath, JSON.stringify(record), { mode: 0o644 });
    fs.chmodSync(requestPath, 0o644);
    return record;
  };
  const ack = () => JSON.parse(fs.readFileSync(ackPath, "utf8"));
  return {
    root,
    control,
    state,
    gateway,
    requestPath,
    ackPath,
    options,
    guard,
    request,
    ack,
  };
}

test(
  "drain fixtures retain exact modes under restrictive owner umask",
  linux,
  (t) => {
    const previous = process.umask(0o077);
    try {
      const f = fixture(t);
      const request = f.request();
      assert.equal(
        fs.statSync(path.dirname(f.requestPath)).mode & 0o777,
        0o755,
      );
      assert.equal(fs.statSync(f.requestPath).mode & 0o777, 0o644);
      assert.equal(f.guard.refresh(), true);
      assert.equal(f.ack().token, request.token);
    } finally {
      process.umask(previous);
    }
  },
);

test("production gateway factory keeps release custody paths fixed", () => {
  const guard = createGatewayReleaseDrain({
    revision,
    pendingRequests: () => 0,
    requestPath: "/tmp/untrusted-request",
    ackPath: "/tmp/untrusted-ack",
  });
  assert.equal(guard.requestPath, GATEWAY_RELEASE_REQUEST);
  assert.equal(guard.ackPath, GATEWAY_RELEASE_ACK);
  assert.equal(guard.trustedUid, 0);
  guard.close();
});

test(
  "an unenrolled gateway works without trusting an unsafe host layout",
  linux,
  (t) => {
    const f = fixture(t, { trustedUid: uid + 1 });
    assert.equal(f.guard.available, false);
    const finish = f.guard.begin();
    finish();
    assert.equal(f.guard.refresh(), false);
    f.request();
    assert.throws(() => f.guard.begin(), /GATEWAY_RELEASE_DRAIN/);
    assert.equal(f.guard.refresh(), false);
    assert.equal(fs.existsSync(f.ackPath), false);
  },
);

test(
  "drain admission is synchronous and waits for active handlers and pending RPCs",
  linux,
  (t) => {
    let pending = 1;
    const f = fixture(t, { pendingRequests: () => pending });
    assert.equal(f.guard.available, true);
    const finish = f.guard.begin();
    const request = f.request();
    assert.throws(() => f.guard.begin(), /GATEWAY_RELEASE_DRAIN/);
    assert.equal(f.guard.refresh(), false);
    assert.equal(fs.existsSync(f.ackPath), false);
    finish();
    finish();
    assert.equal(f.guard.active, 0, "finishing once cannot underflow activity");
    assert.equal(
      fs.existsSync(f.ackPath),
      false,
      "pending RPC prevents a zero-activity receipt",
    );
    pending = 0;
    assert.equal(f.guard.refresh(), true);
    assert.deepEqual(f.ack(), {
      schema: 1,
      token: request.token,
      pid: process.pid,
      identity: selfIdentity,
      revision,
      activeRequests: 0,
      pendingRequests: 0,
    });
    assert.equal(fs.statSync(f.ackPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(f.gateway).mode & 0o777, 0o700);
    fs.unlinkSync(f.requestPath);
    f.guard.begin()();
  },
);

test(
  "a new gateway instance honors a held root drain and replaces the old nonce receipt",
  linux,
  (t) => {
    const f = fixture(t);
    const first = f.request();
    assert.equal(f.guard.refresh(), true);
    f.guard.close();
    const next = new GatewayReleaseDrain({
      ...f.options,
      revision: "b".repeat(40),
    });
    t.after(() => next.close());
    assert.throws(() => next.begin(), /GATEWAY_RELEASE_DRAIN/);
    assert.equal(next.refresh(), true);
    assert.equal(f.ack().token, first.token);
    assert.equal(f.ack().revision, "b".repeat(40));
    const second = f.request();
    assert.equal(next.refresh(), true);
    assert.equal(f.ack().token, second.token);
  },
);

test(
  "proven dead and reused root PIDs cannot hold a gateway or produce a receipt",
  linux,
  (t) => {
    for (const owner of [null, { id: `${boot}:99`, uid }]) {
      const f = fixture(t);
      f.request();
      f.guard.identify = (pid) =>
        pid === ownerPid ? owner : f.options.identify(pid);
      const finish = f.guard.begin();
      finish();
      assert.equal(f.guard.refresh(), false);
      assert.equal(fs.existsSync(f.ackPath), false);
      assert.equal(
        fs.existsSync(f.requestPath),
        true,
        "only root reconciles stale intent",
      );
    }
  },
);

test(
  "unknown root process state and a live non-root owner fail closed",
  linux,
  (t) => {
    for (const identify of [
      (pid) => {
        if (pid === ownerPid) throw new Error("proc unavailable");
        return { id: selfIdentity, uid };
      },
      (pid) => ({
        id: pid === ownerPid ? ownerIdentity : selfIdentity,
        uid: pid === ownerPid ? uid + 1 : uid,
      }),
    ]) {
      const f = fixture(t, { identify });
      f.request();
      assert.throws(() => f.guard.begin(), /GATEWAY_RELEASE_DRAIN/);
      assert.equal(f.guard.refresh(), false);
      assert.equal(fs.existsSync(f.ackPath), false);
    }
  },
);

for (const [name, change] of [
  ["invalid JSON", (f) => fs.writeFileSync(f.requestPath, "{")],
  ["extra authority field", (f) => f.request({ command: "ignored" })],
  ["invalid phase", (f) => f.request({ phase: "prepare" })],
  ["invalid nonce", (f) => f.request({ token: "1".repeat(36) })],
  ["invalid process identity", (f) => f.request({ identity: "boot:42" })],
  [
    "oversized intent",
    (f) => fs.writeFileSync(f.requestPath, " ".repeat(4097)),
  ],
  ["writable intent", (f) => fs.chmodSync(f.requestPath, 0o666)],
  [
    "hardlinked intent",
    (f) => fs.linkSync(f.requestPath, path.join(f.root, "intent-copy")),
  ],
  [
    "symlink intent",
    (f) => {
      fs.renameSync(f.requestPath, path.join(f.root, "real-intent"));
      fs.symlinkSync(path.join(f.root, "real-intent"), f.requestPath);
    },
  ],
  [
    "writable request parent",
    (f) => fs.chmodSync(path.dirname(f.requestPath), 0o777),
  ],
  ["writable root ancestor", (f) => fs.chmodSync(f.control, 0o777)],
  [
    "symlink root ancestor",
    (f) => {
      fs.renameSync(f.control, `${f.control}-real`);
      fs.symlinkSync(`${f.control}-real`, f.control);
    },
  ],
]) {
  test(`${name} cannot admit work or acknowledge a release`, linux, (t) => {
    const f = fixture(t);
    f.request();
    change(f);
    assert.throws(() => f.guard.begin(), /GATEWAY_RELEASE_DRAIN/);
    assert.equal(f.guard.refresh(), false);
    assert.equal(fs.existsSync(f.ackPath), false);
  });
}

test(
  "capability requires full revision, live gateway identity and safe ack layout",
  linux,
  (t) => {
    const f = fixture(t);
    fs.rmdirSync(f.gateway);
    assert.equal(f.guard.available, false);
    fs.mkdirSync(f.gateway, { mode: 0o700 });
    assert.equal(
      f.guard.available,
      true,
      "enrollment can prepare layout after gateway start",
    );
    f.request();
    for (const invalid of [null, "a".repeat(7), "x".repeat(40)]) {
      f.guard.revision = invalid;
      assert.equal(f.guard.available, false);
      assert.throws(() => f.guard.begin(), /GATEWAY_RELEASE_DRAIN/);
      assert.equal(f.guard.refresh(), false);
    }
    f.guard.revision = revision;
    f.guard.identify = (pid) =>
      pid === process.pid ? null : f.options.identify(pid);
    assert.equal(f.guard.available, false);
    assert.equal(f.guard.refresh(), false);
    f.guard.identify = f.options.identify;
    fs.chmodSync(f.gateway, 0o755);
    assert.equal(f.guard.available, false);
    assert.equal(f.guard.refresh(), false);
    fs.chmodSync(f.gateway, 0o700);
    fs.chmodSync(f.state, 0o777);
    assert.equal(f.guard.available, false);
    assert.equal(f.guard.refresh(), false);
  },
);

test(
  "receipt replacement syncs its parent and unchanged receipts avoid repeated writes",
  linux,
  (t) => {
    const f = fixture(t);
    const synced = [];
    const original = fs.fsyncSync;
    t.mock.method(fs, "fsyncSync", (fd) => {
      synced.push(fs.fstatSync(fd).isDirectory() ? "directory" : "file");
      return original(fd);
    });
    f.request();
    assert.equal(f.guard.refresh(), true);
    assert.deepEqual(synced, ["file", "directory"]);
    assert.equal(f.guard.refresh(), true);
    assert.equal(synced.length, 2);
    fs.unlinkSync(f.ackPath);
    assert.equal(
      f.guard.refresh(),
      true,
      "a removed receipt must be recreated",
    );
    assert.equal(synced.length, 4);
  },
);

test(
  "linked and unsafe existing receipts are never followed or replaced",
  linux,
  (t) => {
    for (const mode of ["symlink", "hardlink", "writable"]) {
      const f = fixture(t);
      f.request();
      const ownerFile = path.join(f.root, "owner-file");
      fs.writeFileSync(ownerFile, "preserve", { mode: 0o600 });
      if (mode === "symlink") fs.symlinkSync(ownerFile, f.ackPath);
      else if (mode === "hardlink") fs.linkSync(ownerFile, f.ackPath);
      else {
        fs.writeFileSync(f.ackPath, "{}", { mode: 0o666 });
        fs.chmodSync(f.ackPath, 0o666);
      }
      assert.equal(f.guard.refresh(), false);
      assert.equal(fs.readFileSync(ownerFile, "utf8"), "preserve");
    }
  },
);

test(
  "receipt and pending-accounting errors cannot change a completed tool outcome",
  linux,
  (t) => {
    const f = fixture(t);
    const finish = f.guard.begin();
    f.request();
    t.mock.method(fs, "renameSync", () => {
      throw Object.assign(new Error("disk"), { code: "EIO" });
    });
    assert.doesNotThrow(finish);
    assert.equal(f.guard.active, 0);
    assert.equal(fs.existsSync(f.ackPath), false);
    assert.deepEqual(fs.readdirSync(f.gateway), []);
    f.guard.pendingRequests = () => {
      throw new Error("unknown pending activity");
    };
    assert.equal(f.guard.refresh(), false);
    assert.throws(() => f.guard.begin(), /GATEWAY_RELEASE_DRAIN/);
  },
);

test(
  "close cancels polling and cannot issue a late receipt or admit new work",
  linux,
  (t) => {
    const f = fixture(t);
    f.guard.start();
    const timer = f.guard.timer;
    f.guard.start();
    assert.equal(f.guard.timer, timer, "start is idempotent");
    const finish = f.guard.begin();
    f.request();
    f.guard.close();
    finish();
    assert.equal(f.guard.timer, null);
    assert.equal(f.guard.available, false);
    assert.equal(f.guard.refresh(), false);
    assert.equal(fs.existsSync(f.ackPath), false);
    assert.throws(() => f.guard.begin(), /GATEWAY_RELEASE_DRAIN/);
  },
);

async function gatewayFixture(t, config = {}) {
  const f = fixture(t);
  let guard;
  const gateway = await startGateway(
    {
      host: "127.0.0.1",
      port: 0,
      pollWaitMs: 25,
      users: [
        {
          id: "u1",
          tenant: "t1",
          tokenHash: digest(userToken),
          devices: { d1: ["p1"] },
          permissions: ["read", "write", "execute"],
        },
      ],
      agents: [{ id: "d1", tenant: "t1", tokenHash: digest(agentToken) }],
      ...config,
    },
    {
      releaseDrainFactory: (options) => {
        guard = new GatewayReleaseDrain({ ...f.options, ...options, revision });
        return guard;
      },
    },
  );
  const client = new Client({
    name: "gateway-release-drain-test",
    version: "1.0",
  });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", gateway.url), {
      requestInit: { headers: { authorization: `Bearer ${userToken}` } },
    }),
  );
  t.after(async () => {
    await client.close();
    await gateway.close();
  });
  const agent = async (route, data = {}) => {
    const response = await fetch(gateway.url + `/agent/${route}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${agentToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const rpc = async (data) => {
    const response = await fetch(gateway.url + "/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json,text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...data }),
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  return { ...f, guard, gateway, client, agent, rpc };
}

test(
  "live MCP drain lets pending RPC results finish and public discovery/polls continue",
  linux,
  async (t) => {
    const f = await gatewayFixture(t);
    await f.agent("health");
    const inFlight = f.client.callTool({
      name: "read_file",
      arguments: { device: "d1", project: "p1", path: "hello.txt" },
    });
    const work = await f.agent("poll");
    assert.equal(work.tool, "read_file");
    assert.equal(f.guard.active, 1);
    assert.equal(f.guard.pendingRequests(), 1);
    const request = f.request();
    const denied = await f.client.callTool({
      name: "list_devices",
      arguments: {},
    });
    assert.equal(denied.isError, true);
    assert.equal(
      JSON.parse(denied.content[0].text).error,
      "GATEWAY_RELEASE_DRAIN",
    );
    assert.equal(f.guard.refresh(), false);
    assert.equal(fs.existsSync(f.ackPath), false);
    const health = await (await fetch(f.gateway.url + "/healthz")).json();
    assert.equal(health.status, "ok");
    assert.equal(health.capabilities.releaseDrain, true);
    assert.equal(
      health.activeRequests,
      undefined,
      "capability never publishes a drained claim",
    );
    assert.ok((await f.rpc({ method: "tools/list" })).result.tools.length > 0);
    assert.equal(
      (
        await f.rpc({
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "public", version: "1" },
          },
        })
      ).result.serverInfo.name,
      "kmj-codebridge",
    );
    await f.agent("health");
    assert.equal(await f.agent("poll"), null);
    await f.agent("result", {
      id: work.id,
      result: {
        content: [{ type: "text", text: JSON.stringify({ content: "done" }) }],
      },
    });
    assert.equal(JSON.parse((await inFlight).content[0].text).content, "done");
    assert.equal(f.guard.active, 0);
    assert.equal(f.guard.pendingRequests(), 0);
    assert.equal(f.guard.refresh(), true);
    assert.equal(f.ack().token, request.token);
    fs.unlinkSync(f.requestPath);
    assert.notEqual(
      (await f.client.callTool({ name: "list_devices", arguments: {} }))
        .isError,
      true,
    );
  },
);

test(
  "live MCP drain also waits for gateway-local async GitHub calls outside the RPC map",
  linux,
  async (t) => {
    const actualFetch = globalThis.fetch;
    let finish;
    let entered;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    t.mock.method(globalThis, "fetch", (url, options) => {
      if (String(url).startsWith("https://api.github.com/")) {
        entered();
        return new Promise((resolve) => {
          finish = () =>
            resolve(
              new Response(
                JSON.stringify({
                  full_name: "owner/repo",
                  default_branch: "main",
                  private: false,
                }),
                { status: 200 },
              ),
            );
        });
      }
      return actualFetch(url, options);
    });
    const f = await gatewayFixture(t, {
      github: { repositories: ["owner/repo"], publicReadOnly: true },
    });
    const inFlight = f.client.callTool({
      name: "github_repository",
      arguments: { repository: "owner/repo" },
    });
    await started;
    assert.equal(f.guard.active, 1);
    assert.equal(f.guard.pendingRequests(), 0);
    f.request();
    assert.equal(f.guard.refresh(), false);
    assert.equal(fs.existsSync(f.ackPath), false);
    finish();
    const result = await inFlight;
    assert.notEqual(result.isError, true);
    assert.equal(f.guard.active, 0);
    assert.equal(f.guard.refresh(), true);
  },
);

test(
  "a completed mutation stays active until its MCP response finishes flushing",
  linux,
  async (t) => {
    const f = await gatewayFixture(t);
    await f.agent("health");
    const original = StreamableHTTPServerTransport.prototype.handleRequest;
    let releaseResponse;
    let arrived;
    const responseReady = new Promise((resolve) => {
      arrived = resolve;
    });
    t.mock.method(
      StreamableHTTPServerTransport.prototype,
      "handleRequest",
      function (req, res, data) {
        if (data?.params?.name === "write_file") {
          const end = res.end;
          res.end = function (...args) {
            releaseResponse = () => end.apply(this, args);
            arrived();
            return this;
          };
        }
        return original.call(this, req, res, data);
      },
    );
    t.after(() => releaseResponse?.());
    const inFlight = f.client.callTool({
      name: "write_file",
      arguments: {
        device: "d1",
        project: "p1",
        path: "hello.txt",
        content: "saved",
        expectedHash: null,
      },
    });
    const work = await f.agent("poll");
    assert.equal(work.tool, "write_file");
    f.request();
    await f.agent("result", {
      id: work.id,
      result: {
        content: [{ type: "text", text: JSON.stringify({ saved: true }) }],
      },
    });
    await responseReady;
    assert.equal(f.guard.pendingRequests(), 0);
    assert.equal(
      f.guard.active,
      1,
      "handler return must not release an unflushed mutation response",
    );
    assert.equal(f.guard.refresh(), false);
    assert.equal(fs.existsSync(f.ackPath), false);
    releaseResponse();
    releaseResponse = undefined;
    assert.equal(JSON.parse((await inFlight).content[0].text).saved, true);
    assert.equal(f.guard.active, 0);
    assert.equal(f.guard.refresh(), true);
  },
);

test(
  "a closed client connection cannot release a still-running tool handler",
  linux,
  async (t) => {
    const actualFetch = globalThis.fetch;
    let finish;
    let entered;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    t.mock.method(globalThis, "fetch", (url, options) => {
      if (String(url).startsWith("https://api.github.com/")) {
        entered();
        return new Promise((resolve) => {
          finish = () =>
            resolve(
              new Response(JSON.stringify({ full_name: "owner/repo" }), {
                status: 200,
              }),
            );
        });
      }
      return actualFetch(url, options);
    });
    const f = await gatewayFixture(t, {
      github: { repositories: ["owner/repo"], publicReadOnly: true },
    });
    const original = StreamableHTTPServerTransport.prototype.handleRequest;
    let closed;
    const connectionClosed = new Promise((resolve) => {
      closed = resolve;
    });
    t.mock.method(
      StreamableHTTPServerTransport.prototype,
      "handleRequest",
      function (req, res, data) {
        if (data?.id === 999) res.once("close", closed);
        return original.call(this, req, res, data);
      },
    );
    const controller = new AbortController();
    const inFlight = fetch(f.gateway.url + "/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${userToken}`,
        "content-type": "application/json",
        accept: "application/json,text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 999,
        method: "tools/call",
        params: {
          name: "github_repository",
          arguments: { repository: "owner/repo" },
        },
      }),
      signal: controller.signal,
    }).catch((error) => error.name);
    await started;
    f.request();
    controller.abort();
    await connectionClosed;
    assert.equal(await inFlight, "AbortError");
    assert.equal(f.guard.active, 1);
    assert.equal(f.guard.refresh(), false);
    assert.equal(fs.existsSync(f.ackPath), false);
    finish();
    for (let attempt = 0; attempt < 20 && f.guard.active; attempt++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.guard.active, 0);
    assert.equal(f.guard.refresh(), true);
  },
);

test(
  "targeted claim is rejected before gateway forwarding on legacy agent capability",
  linux,
  async (t) => {
    const f = await gatewayFixture(t);
    const args = {
      device: "d1",
      project: "p1",
      task: randomUUID(),
    };
    // The old installed P520 code does not advertise selected-claim support.
    await f.agent("health");
    const refused = await f.client.callTool({
      name: "autopilot_claim",
      arguments: args,
    });
    assert.equal(refused.isError, true);
    assert.equal(
      JSON.parse(refused.content[0].text).error,
      "AGENT_TARGETED_CLAIM_CAPABILITY_UNVERIFIED",
    );

    // A new agent's health allows admission, but an old concurrent poller
    // cannot take the targeted task even when sharing its device enrollment.
    await f.agent("health", { targetedAutopilotClaim: 1 });
    const pending = f.client.callTool({
      name: "autopilot_claim",
      arguments: args,
    });
    // Ensure the authenticated request has actually entered the gateway
    // queue before the legacy poll. Otherwise RPC scheduling could race and
    // reject admission instead of exercising per-poller delivery fencing.
    for (let attempt = 0; attempt < 200; attempt++) {
      if (f.guard.pendingRequests() === 1) break;
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(f.guard.pendingRequests(), 1);
    assert.equal(await f.agent("poll"), null);
    let work = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (work !== null) break;
      work = await f.agent("poll", { targetedAutopilotClaim: 1 });
    }
    assert.ok(work, "only the opted-in poller should receive the queued claim");
    assert.equal(work.tool, "autopilot_claim");
    assert.equal(work.args.task, args.task);
    await f.agent("result", {
      id: work.id,
      result: {
        content: [{ type: "text", text: JSON.stringify({ fixture: "safe" }) }],
      },
    });
    assert.equal(JSON.parse((await pending).content[0].text).fixture, "safe");
  },
);
