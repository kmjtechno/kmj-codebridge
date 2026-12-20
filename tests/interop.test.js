import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { startGateway, gatewayRequestTools } from "../src/gateway.js";
import { startAgent } from "../src/agent.js";
import { VERSION } from "../src/version.js";
import { definitions } from "../src/tools.js";
import {
  parseToolCatalog,
  verifyCriticalToolSchemas,
} from "../scripts/verify-public-mcp-catalog.mjs";

// Vendor-neutral MCP interoperability contract. ChatGPT, Claude.ai, Claude
// Desktop, Claude Code and future clients all speak standard MCP over
// Streamable HTTP to the same gateway. These tests drive the real gateway and
// device agent with the official MCP SDK client and assert protocol behavior;
// nothing here imitates a specific vendor's private implementation.
const digest = (s) => createHash("sha256").update(s).digest("hex");
const fullToken = "f".repeat(48),
  readToken = "r".repeat(48),
  agentToken = "a".repeat(48);
const clientNames = ["claude-code", "claude-ai", "openai-mcp", "future-client"];
const accept = "application/json, text/event-stream";

async function bridge(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-interop-"));
  const root = path.join(dir, "project");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "hello.txt"), "hello");
  fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(262145));
  fs.writeFileSync(
    path.join(root, "many.txt"),
    Array.from({ length: 150 }, (_, i) => `needle ${i}`).join("\n"),
  );
  const devices = { d1: ["p1"], offline: ["p1"] };
  const gw = await startGateway({
    host: "127.0.0.1",
    port: 0,
    // Successful interop contracts must tolerate a busy Windows runner. The
    // offline-device test explicitly supplies its separate short deadline.
    deviceTimeoutMs: extra.deviceTimeoutMs ?? 10000,
    users: extra.users ?? [
      {
        id: "full",
        tenant: "t1",
        tokenHash: digest(fullToken),
        devices,
        permissions: ["read", "write", "execute"],
      },
      {
        id: "reader",
        tenant: "t1",
        tokenHash: digest(readToken),
        devices,
        permissions: ["read"],
      },
    ],
    agents: [
      { id: "d1", tenant: "t1", tokenHash: digest(agentToken) },
      { id: "offline", tenant: "t1", tokenHash: digest("o".repeat(48)) },
    ],
    ...(extra.oauth ? { oauth: extra.oauth } : {}),
  });
  let delayedAgentResults = 0;
  if (extra.delayFirstAgentResultMs || extra.resultTransport) {
    const fetchNormally = globalThis.fetch;
    const resultUrl = new URL("/agent/result", gw.url).href;
    t.mock.method(globalThis, "fetch", async (input, init) => {
      const requestUrl =
        typeof input === "string" || input instanceof URL
          ? String(input)
          : input.url;
      if (
        requestUrl === resultUrl &&
        extra.delayFirstAgentResultMs &&
        delayedAgentResults === 0
      ) {
        delayedAgentResults++;
        // Delay only transport delivery after the real agent has executed
        // its first tool. No queue/journal/lease result is fabricated here.
        await new Promise((resolve) =>
          setTimeout(resolve, extra.delayFirstAgentResultMs),
        );
      }
      if (requestUrl === resultUrl && extra.resultTransport)
        return extra.resultTransport(() => fetchNormally(input, init), init);
      return fetchNormally(input, init);
    });
  }
  const agent = await startAgent({
    gateway: gw.url,
    token: agentToken,
    id: "d1",
    tenant: "t1",
    stateDir: path.join(dir, "state"),
    pollMs: 10,
    projects: [
      {
        id: "p1",
        root,
        writable: true,
        gates: {
          unit: {
            command: process.execPath,
            args: ["-e", 'console.log("PASS")'],
            timeoutMs: 2000,
          },
        },
      },
    ],
    license: { mode: "free" },
  });
  const connectionState = path.join(dir, "state", "connection.json");
  for (let i = 0; i < 100 && !fs.existsSync(connectionState); i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(
    fs.existsSync(connectionState),
    "agent must complete authenticated gateway health probe before client contract tests",
  );

  const clients = [];
  t.after(async () => {
    for (const c of clients) await c.close();
    await agent.close();
    await gw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function connect(token, name = "contract-test") {
    const client = new Client({ name, version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", gw.url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    clients.push(client);
    return client;
  }
  return { gw, root, connect, delayedAgentResults: () => delayedAgentResults };
}
const body = (r) => JSON.parse(r.content[0].text);
const successfulBody = (response) => {
  const result = body(response);
  assert.equal(response.isError ?? false, false, JSON.stringify(result));
  return result;
};
const scoped = { device: "d1", project: "p1" };
async function expectRejected(promise, code) {
  let result;
  try {
    result = await promise;
  } catch (e) {
    // Protocol-level rejection (invalid params) is equally acceptable.
    assert.equal(typeof e.code, "number");
    return;
  }
  assert.equal(result.isError, true);
  if (code) assert.equal(body(result).error, code);
}

test("handshake and tools/list are identical for every client identity", async (t) => {
  const { connect } = await bridge(t);
  const lists = [];
  for (const name of clientNames) {
    const client = await connect(fullToken, name);
    const server = client.getServerVersion();
    assert.equal(server.name, "kmj-codebridge");
    assert.equal(server.title, "KMJ CodeBridge");
    assert.equal(server.version, VERSION);
    assert.equal(server.websiteUrl, "https://kmjtechno.com");
    assert.ok(client.getServerCapabilities()?.tools);
    lists.push(JSON.stringify((await client.listTools()).tools));
  }
  assert.equal(new Set(lists).size, 1);
});

test("tools/list exposes one canonical contract with schemas and annotations", async (t) => {
  const { connect } = await bridge(t);
  const { tools } = await (await connect(fullToken)).listTools();
  assert.deepEqual(
    tools.map((x) => x.name).sort(),
    Object.keys(definitions).sort(),
  );
  for (const tool of tools) {
    const d = definitions[tool.name];
    assert.equal(tool.title, d.title);
    assert.equal(tool.description, d.description);
    assert.equal(tool.inputSchema.type, "object");
    for (const key of Object.keys(d.input))
      assert.ok(tool.inputSchema.properties?.[key], `${tool.name}.${key}`);
    const a = tool.annotations;
    assert.equal(a.title, d.title);
    assert.equal(a.readOnlyHint, d.access === "read");
    assert.equal(a.destructiveHint, d.access !== "read");
    assert.equal(a.idempotentHint, d.access === "read");
    assert.equal(a.openWorldHint, tool.name === "run_quality_gate");
    // Static-bearer mode adds no client-specific metadata.
    assert.equal(tool._meta?.securitySchemes, undefined);
  }
  // Run the release validator against JSON schemas published by the real
  // official MCP SDK (not only fixtures). Zod z.number().int() must appear
  // as JSON Schema type "integer", so a stale "number"-only gate fails CI.
  const publicCatalog = parseToolCatalog(
    JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools } }),
  );
  assert.equal(verifyCriticalToolSchemas(publicCatalog), true);

  const write = tools.find((x) => x.name === "write_file");
  assert.deepEqual(
    [...write.inputSchema.required].sort(),
    ["content", "device", "expectedHash", "path", "project"].sort(),
  );
});

test("native mission specification survives MCP discovery and round-trip without granting authority", async (t) => {
  const { connect } = await bridge(t);
  const writer = await connect(fullToken, "openai-mcp");
  const reader = await connect(readToken, "claude-code");
  for (const client of [writer, reader]) {
    const { tools } = await client.listTools();
    const schema = tools.find(
      (tool) => tool.name === "mission_compile",
    ).inputSchema;
    const spec = schema.properties.specification;
    assert.equal(spec.type, "object");
    assert.ok(!schema.required.includes("specification"));
    assert.deepEqual(Object.keys(spec.properties).sort(), [
      "constitution",
      "mode",
      "policyDigest",
      "sourceSha",
      "taskCriteria",
    ]);
  }

  const args = {
    ...scoped,
    key: "interop-native-spec",
    objective: "Verify a native specification round-trip.",
    acceptanceCriteria: ["Build verified", "Review verified"],
    requirements: {},
    tasks: [
      { key: "build", objective: "Build" },
      { key: "review", objective: "Review", dependsOn: ["build"] },
    ],
    definitionOfDone: "Independent evidence recorded.",
    specification: {
      mode: "feature",
      sourceSha: "a".repeat(40),
      policyDigest: "b".repeat(64),
      constitution: ["No security bypass"],
      taskCriteria: [
        { key: "build", criteria: [0] },
        { key: "review", criteria: [1] },
      ],
    },
  };
  const compile = (client, input) =>
    client.callTool({ name: "mission_compile", arguments: input });
  await expectRejected(compile(reader, args), "ACCESS_DENIED");
  const mission = successfulBody(await compile(writer, args));
  assert.match(mission.specificationRevision, /^[a-f0-9]{64}$/);
  const observed = successfulBody(
    await reader.callTool({
      name: "mission_status",
      arguments: { ...scoped, mission: mission.id },
    }),
  );
  assert.equal(observed.specificationRevision, mission.specificationRevision);
  const review = observed.tasks.find((task) => task.key === "review");
  assert.deepEqual(review.specHandoff.acceptance, ["Review verified"]);
  assert.equal(review.specHandoff.workAuthorized, false);
  assert.equal(observed.specificationConvergence.independentlyVerified, false);
  assert.equal(observed.specificationConvergence.deploymentAuthorized, false);

  const repeated = successfulBody(await compile(writer, args));
  assert.equal(repeated.id, mission.id);
  await expectRejected(
    compile(writer, {
      ...args,
      specification: { ...args.specification, sourceSha: "c".repeat(40) },
    }),
    "MISSION_IDEMPOTENCY_CONFLICT",
  );
  const legacy = successfulBody(
    await compile(writer, {
      ...args,
      key: "interop-legacy-mission",
      specification: undefined,
    }),
  );
  assert.equal(legacy.specificationRevision, undefined);
});

test("Claude and ChatGPT MCP clients see claim holder schema and receive fenced lease tokens", async (t) => {
  // Reproduce an enqueue that commits before its response arrives, slower
  // than the former 1.5s fixture timeout. The actual gateway, agent and MCP
  // clients must still complete the full lease-fencing contract successfully.
  const { connect, delayedAgentResults } = await bridge(t, {
    delayFirstAgentResultMs: 2000,
  });
  const claude = await connect(fullToken, "claude-code");
  const chatgpt = await connect(fullToken, "openai-mcp");
  for (const client of [claude, chatgpt]) {
    const { tools } = await client.listTools();
    const claim = tools.find((entry) => entry.name === "autopilot_claim");
    assert.ok(claim, "autopilot claim must be in published tool catalog");
    assert.equal(claim.inputSchema.properties.holder.type, "string");
    assert.ok(
      !claim.inputSchema.required.includes("holder"),
      "holder is optional for legacy clients",
    );
    const complete = tools.find((entry) => entry.name === "autopilot_complete");
    assert.equal(complete.inputSchema.properties.leaseToken.type, "string");
  }

  const queued = successfulBody(
    await claude.callTool({
      name: "autopilot_enqueue",
      arguments: {
        ...scoped,
        key: "mcp-claim-contract",
        objective: "prove client-visible token fencing",
        dependsOn: [],
      },
    }),
  );
  assert.match(queued.id, /^[a-f0-9-]{36}$/i);
  assert.equal(queued.state, "queued");
  assert.equal(
    delayedAgentResults(),
    1,
    "the real enqueue response was delayed",
  );
  const claimed = successfulBody(
    await claude.callTool({
      name: "autopilot_claim",
      arguments: { ...scoped, holder: "Claude Code/P720 #1" },
    }),
  );
  assert.equal(claimed.id, queued.id);
  assert.equal(claimed.state, "running");
  assert.equal(claimed.lease.holder, "Claude Code/P720 #1");
  assert.match(claimed.leaseToken, /^[a-f0-9-]{36}$/i);

  const status = successfulBody(
    await chatgpt.callTool({
      name: "autopilot_status",
      arguments: { ...scoped, limit: 2 },
    }),
  );
  assert.ok(!JSON.stringify(status).includes(claimed.leaseToken));

  const refused = await chatgpt.callTool({
    name: "autopilot_complete",
    arguments: {
      ...scoped,
      task: queued.id,
      state: "succeeded",
      result: "unsafe tokenless completion",
    },
  });
  assert.equal(refused.isError, true);
  assert.equal(body(refused).error, "AUTOPILOT_LEASE_LOST");

  const done = successfulBody(
    await claude.callTool({
      name: "autopilot_complete",
      arguments: {
        ...scoped,
        task: queued.id,
        state: "succeeded",
        result: "fenced completion verified",
        leaseToken: claimed.leaseToken,
      },
    }),
  );
  assert.equal(done.state, "succeeded");
});

test("tool invocation returns structured results through the device agent", async (t) => {
  const { connect } = await bridge(t);
  const client = await connect(fullToken, "claude-code");
  const info = body(
    await client.callTool({ name: "inspect_project", arguments: scoped }),
  );
  assert.equal(info.device, "d1");
  assert.deepEqual(info.gates, ["unit"]);
  // The agent reports the source revision it actually runs, or null.
  assert.ok(Object.hasOwn(info, "runtimeRevision"));
  if (info.runtimeRevision !== null)
    assert.match(info.runtimeRevision.commit, /^[a-f0-9]{40}$/);
  const file = body(
    await client.callTool({
      name: "read_file",
      arguments: { ...scoped, path: "hello.txt" },
    }),
  );
  assert.equal(file.content, "hello");
  assert.match(file.sha256, /^[a-f0-9]{64}$/);
});

test("file tools expose identical text and structured receipts", async (t) => {
  const { connect, root } = await bridge(t);
  const client = await connect(fullToken, "openai-mcp");
  const read = await client.callTool({
    name: "read_file",
    arguments: { ...scoped, path: "hello.txt" },
  });
  assert.equal(read.isError ?? false, false);
  assert.deepEqual(read.structuredContent, body(read));
  assert.equal(read.structuredContent.content, "hello");
  const write = await client.callTool({
    name: "write_file",
    arguments: {
      ...scoped,
      path: "hello.txt",
      content: "",
      expectedHash: read.structuredContent.sha256,
    },
  });
  assert.equal(write.isError ?? false, false);
  assert.deepEqual(write.structuredContent, body(write));
  assert.equal(fs.readFileSync(path.join(root, "hello.txt"), "utf8"), "");
  const empty = await client.callTool({
    name: "read_file",
    arguments: { ...scoped, path: "hello.txt" },
  });
  assert.deepEqual(empty.structuredContent, body(empty));
  assert.equal(empty.structuredContent.content, "");
  assert.equal(empty.structuredContent.sha256, digest(""));
});

test("MCP discovery is public while tool execution stays authenticated", async (t) => {
  const { gw } = await bridge(t);
  const init = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-ai", version: "1" },
    },
  });
  for (const authorization of [
    undefined,
    "Bearer " + "z".repeat(48),
    "Basic " + Buffer.from("a:b").toString("base64"),
    "Bearer " + agentToken,
  ]) {
    const r = await fetch(gw.url + "/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept,
        ...(authorization ? { authorization } : {}),
      },
      body: init,
    });
    assert.equal(r.status, 200);
  }
  const denied = await fetch(gw.url + "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "list_devices", arguments: {} },
    }),
  });
  assert.equal(denied.status, 401);

  const origin = await fetch(gw.url + "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept,
      authorization: "Bearer " + fullToken,
      origin: "https://evil.example",
    },
    body: init,
  });
  assert.equal(origin.status, 403);
});

test("invalid arguments are rejected and never touch files", async (t) => {
  const { connect, root } = await bridge(t);
  const client = await connect(fullToken);
  await expectRejected(
    client.callTool({ name: "read_file", arguments: { ...scoped } }),
  );
  await expectRejected(
    client.callTool({
      name: "read_file",
      arguments: { ...scoped, path: "../outside.txt" },
    }),
  );
  await expectRejected(
    client.callTool({
      name: "write_file",
      arguments: {
        ...scoped,
        path: "hello.txt",
        content: "x",
        expectedHash: "not-a-hash",
      },
    }),
  );
  assert.equal(fs.readFileSync(path.join(root, "hello.txt"), "utf8"), "hello");
});

test("insufficient permission is denied and the file is unchanged", async (t) => {
  const { connect, root } = await bridge(t);
  const reader = await connect(readToken, "claude-ai");
  const before = body(
    await reader.callTool({
      name: "read_file",
      arguments: { ...scoped, path: "hello.txt" },
    }),
  );
  await expectRejected(
    reader.callTool({
      name: "write_file",
      arguments: {
        ...scoped,
        path: "hello.txt",
        content: "changed",
        expectedHash: before.sha256,
      },
    }),
    "ACCESS_DENIED",
  );
  await expectRejected(
    reader.callTool({
      name: "run_quality_gate",
      arguments: { ...scoped, gate: "unit", requestKey: "k" },
    }),
    "ACCESS_DENIED",
  );
  assert.equal(fs.readFileSync(path.join(root, "hello.txt"), "utf8"), "hello");
});

test("stale write preconditions conflict instead of overwriting", async (t) => {
  const { connect, root } = await bridge(t);
  const client = await connect(fullToken);
  await expectRejected(
    client.callTool({
      name: "write_file",
      arguments: {
        ...scoped,
        path: "hello.txt",
        content: "overwrite",
        expectedHash: "0".repeat(64),
      },
    }),
    "CONTENT_CONFLICT",
  );
  assert.equal(fs.readFileSync(path.join(root, "hello.txt"), "utf8"), "hello");
});

test("an offline device times out with safe retry guidance", async (t) => {
  const { connect } = await bridge(t, { deviceTimeoutMs: 1500 });
  const client = await connect(fullToken);
  const started = Date.now();
  const result = await client.callTool({
    name: "inspect_project",
    arguments: { device: "offline", project: "p1" },
  });
  assert.equal(result.isError, true);
  const error = body(result);
  assert.equal(error.error, "DEVICE_TIMEOUT");
  assert.match(error.retry, /Inspect state before repeating writes/);
  assert.ok(Date.now() - started < 5000);
  const devices = body(
    await client.callTool({ name: "list_devices", arguments: {} }),
  ).devices;
  assert.equal(devices.find((d) => d.id === "offline").online, false);
});

test("retries with the same requestKey reuse one durable job", async (t) => {
  // This test checks durable idempotence, not the 1.5s offline-device
  // timeout contract tested separately. A busy Windows CI runner can delay
  // even the first successful device RPC; do not mistake that timeout for
  // an accepted job with an undefined id.
  const { connect } = await bridge(t, { deviceTimeoutMs: 10000 });
  const client = await connect(fullToken, "claude-desktop");
  const args = { ...scoped, gate: "unit", requestKey: "retry-contract" };
  const firstResponse = await client.callTool({
    name: "run_quality_gate",
    arguments: args,
  });
  assert.equal(
    firstResponse.isError ?? false,
    false,
    JSON.stringify(body(firstResponse)),
  );
  const first = body(firstResponse);
  assert.match(first.id, /^[a-f0-9-]{36}$/i);
  const secondResponse = await client.callTool({
    name: "run_quality_gate",
    arguments: args,
  });
  assert.equal(
    secondResponse.isError ?? false,
    false,
    JSON.stringify(body(secondResponse)),
  );
  const second = body(secondResponse);
  assert.equal(second.id, first.id);
});

test("universal MCP clients can opt into compact batch receipts without losing authorization", async (t) => {
  const { connect } = await bridge(t);
  const client = await connect(readToken, "portable-token-efficient-client");
  const calls = [
    { key: "project", tool: "inspect_project", args: {} },
    { key: "file", tool: "read_file", args: { path: "hello.txt" } },
    { key: "long", tool: "read_file", args: { path: "many.txt" } },
  ];
  const full = body(
    await client.callTool({
      name: "fast_read_batch",
      arguments: { ...scoped, calls },
    }),
  );
  assert.equal(full.responseMode, "full");
  assert.equal(full.results.length, 3);
  assert.equal(full.results[1].value.content, "hello");

  const compact = body(
    await client.callTool({
      name: "fast_read_batch",
      arguments: { ...scoped, calls, responseMode: "compact" },
    }),
  );
  assert.equal(compact.responseMode, "compact");
  assert.equal(compact.results.length, 3);
  assert.ok(compact.results.every((row) => row.ok === true));
  assert.ok(compact.results.every((row) => row.detailsReturned === false));
  assert.ok(
    compact.results.every((row) => /^[a-f0-9]{64}$/.test(row.contentSha256)),
  );
  assert.ok(!JSON.stringify(compact).includes('content":"hello"'));
  assert.ok(JSON.stringify(compact).length < JSON.stringify(full).length);

  const adaptive = body(
    await client.callTool({
      name: "fast_read_batch",
      arguments: { ...scoped, calls, responseMode: "auto" },
    }),
  );
  assert.equal(adaptive.responseMode, "auto");
  assert.equal(adaptive.results.length, 3);
  assert.equal(adaptive.results[1].value.content, "hello");
  assert.equal(adaptive.results[2].responseMode, "compact");
  assert.equal(adaptive.results[2].detailsReturned, false);
  assert.match(adaptive.results[2].contentSha256, /^[a-f0-9]{64}$/);
  assert.ok(JSON.stringify(adaptive).length < JSON.stringify(full).length);

  await expectRejected(
    client.callTool({
      name: "fast_read_batch",
      arguments: {
        ...scoped,
        responseMode: "compact",
        calls: [{ key: "invalid", tool: "run_quality_gate", args: {} }],
      },
    }),
  );
});

test("adaptive duplicate reads preserve caller keys and refresh across batches", async (t) => {
  const { connect, root } = await bridge(t);
  const client = await connect(readToken);
  const calls = ["first", "second"].map((key) => ({
    key,
    tool: "read_file",
    args: { path: "hello.txt" },
  }));
  const read = async () =>
    body(
      await client.callTool({
        name: "fast_read_batch",
        arguments: { ...scoped, calls, responseMode: "compact" },
      }),
    ).results;
  const first = await read();
  assert.deepEqual(
    first.map((row) => row.key),
    ["first", "second"],
  );
  assert.ok(first.every((row) => row.ok && !row.detailsReturned));
  assert.equal(first[0].contentSha256, first[1].contentSha256);
  fs.writeFileSync(path.join(root, "hello.txt"), "changed");
  const next = await read();
  assert.equal(next[0].contentSha256, next[1].contentSha256);
  assert.notEqual(next[0].contentSha256, first[0].contentSha256);
  await expectRejected(
    client.callTool({
      name: "fast_read_batch",
      arguments: { ...scoped, project: "other", calls },
    }),
    "ACCESS_DENIED",
  );
});

test("responses are bounded for large files and broad searches", async (t) => {
  const { connect } = await bridge(t);
  const client = await connect(fullToken);
  await expectRejected(
    client.callTool({
      name: "read_file",
      arguments: { ...scoped, path: "big.txt" },
    }),
    "FILE_TOO_LARGE",
  );
  const search = body(
    await client.callTool({
      name: "search_code",
      arguments: { ...scoped, query: "needle" },
    }),
  );
  assert.ok(search.matches.length <= 100);
  assert.equal(search.truncated, true);
});

test("OAuth discovery and scopes work for standards-based remote clients", async (t) => {
  const pair = await generateKeyPair("EdDSA");
  const oauth = {
    issuer: "https://identity.example",
    resource: "https://bridge.example/mcp",
    jwks: { keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1" }] },
  };
  const devices = { d1: ["p1"], offline: ["p1"] };
  const { gw, connect } = await bridge(t, {
    oauth,
    users: [
      {
        id: "full",
        tenant: "t1",
        subject: "user-1",
        devices,
        permissions: ["read", "write", "execute"],
      },
    ],
  });
  const jwt = (scope, audience = oauth.resource) =>
    new SignJWT({ scope })
      .setProtectedHeader({ alg: "EdDSA", kid: "k1" })
      .setSubject("user-1")
      .setIssuer(oauth.issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(pair.privateKey);

  const challenge = await fetch(gw.url + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept },
    body: "{}",
  });
  assert.equal(challenge.status, 401);
  const header = challenge.headers.get("www-authenticate");
  assert.match(
    header,
    /^Bearer resource_metadata="https:\/\/bridge\.example\//,
  );
  assert.match(
    header,
    /scope="codebridge:read codebridge:write codebridge:execute"/,
  );
  for (const suffix of ["", "/mcp"]) {
    const r = await fetch(
      gw.url + "/.well-known/oauth-protected-resource" + suffix,
    );
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {
      resource: oauth.resource,
      authorization_servers: [oauth.issuer],
      scopes_supported: [
        "codebridge:read",
        "codebridge:write",
        "codebridge:execute",
      ],
    });
  }
  const wrongAudience = await fetch(gw.url + "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept,
      authorization:
        "Bearer " + (await jwt("codebridge:read", "https://other.example/mcp")),
    },
    body: "{}",
  });
  assert.equal(wrongAudience.status, 401);

  const client = await connect(await jwt("codebridge:read"), "claude-ai");
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((x) => x.name).sort(),
    Object.keys(definitions).sort(),
  );
  const denied = await client.callTool({
    name: "write_file",
    arguments: {
      ...scoped,
      path: "hello.txt",
      content: "x",
      expectedHash: null,
    },
  });
  assert.equal(denied.isError, true);
  assert.equal(body(denied).error, "ACCESS_DENIED");
  assert.match(denied._meta["mcp/www_authenticate"][0], /insufficient_scope/);
  assert.equal(
    body(await client.callTool({ name: "inspect_project", arguments: scoped }))
      .device,
    "d1",
  );
});

test(
  "a timed-out durable job acknowledges a late result without replay",
  { timeout: 45000 },
  async (t) => {
    const release = Promise.withResolvers();
    const acknowledged = Promise.withResolvers();
    let original;
    const { gw, connect } = await bridge(t, {
      deviceTimeoutMs: 10000,
      resultTransport: async (send, init) => {
        if (original) return send();
        original = JSON.parse(init.body);
        await release.promise;
        const response = await send();
        acknowledged.resolve(await response.clone().json());
        return response;
      },
    });
    const client = await connect(fullToken);
    const args = {
      ...scoped,
      gate: "unit",
      requestKey: "late-result-contract",
    };
    try {
      const timedOut = await client.callTool({
        name: "run_quality_gate",
        arguments: args,
      });
      assert.equal(timedOut.isError, true);
      assert.equal(body(timedOut).error, "DEVICE_TIMEOUT");
      assert.ok(original, "the real job must have been admitted before expiry");
    } finally {
      release.resolve();
    }
    assert.deepEqual(await acknowledged.promise, {
      ok: true,
      disposition: "CALLER_TIMEOUT_RESULT_DISCARDED",
    });
    // A different enrolled agent cannot acknowledge the old request.
    const foreign = await fetch(gw.url + "/agent/result", {
      method: "POST",
      headers: {
        authorization: "Bearer " + "o".repeat(48),
        "content-type": "application/json",
      },
      body: JSON.stringify(original),
    });
    assert.equal(foreign.status, 404);
    const conflicting = await fetch(gw.url + "/agent/result", {
      method: "POST",
      headers: {
        authorization: "Bearer " + agentToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...original, result: { content: [] } }),
    });
    assert.equal(conflicting.status, 409);
    assert.deepEqual(await conflicting.json(), {
      error: "RESULT_ACK_CONFLICT",
    });

    const recovered = successfulBody(
      await client.callTool({ name: "run_quality_gate", arguments: args }),
    );
    assert.equal(recovered.id, body(original.result).id);
    const jobs = successfulBody(
      await client.callTool({ name: "list_project_jobs", arguments: scoped }),
    );
    assert.equal(jobs.jobs.length, 1);
    assert.equal(jobs.jobs[0].id, recovered.id);
  },
);

test(
  "lost result acknowledgement retries delivery without redispatch",
  { timeout: 45000 },
  async (t) => {
    const retried = Promise.withResolvers();
    let original;
    let attempts = 0;
    const { connect } = await bridge(t, {
      resultTransport: async (send, init) => {
        const response = await send();
        attempts++;
        if (attempts === 1) {
          original = init.body;
          await response.arrayBuffer();
          throw new TypeError(
            "simulated lost response after gateway acceptance",
          );
        }
        if (attempts === 2) {
          assert.equal(init.body, original);
          retried.resolve(await response.clone().json());
        }
        return response;
      },
    });
    const client = await connect(fullToken);
    const result = successfulBody(
      await client.callTool({
        name: "run_quality_gate",
        arguments: { ...scoped, gate: "unit", requestKey: "lost-ack-contract" },
      }),
    );
    assert.deepEqual(await retried.promise, {
      ok: true,
      disposition: "RESULT_ALREADY_ACCEPTED",
    });
    assert.equal(attempts, 2);
    const jobs = successfulBody(
      await client.callTool({ name: "list_project_jobs", arguments: scoped }),
    );
    assert.equal(jobs.jobs.length, 1);
    assert.equal(jobs.jobs[0].id, result.id);
  },
);

test("known single requests register only the exact tool, discovery retains the full catalog", () => {
  const all = [{ name: "read_file" }, { name: "write_file" }];
  const byName = new Map(all.map((item) => [item.name, item]));
  const call = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "read_file" },
  };
  assert.deepEqual(gatewayRequestTools(call, byName, all), [all[0]]);
  for (const data of [
    { ...call, method: "tools/list" },
    { ...call, method: "initialize" },
    { ...call, params: { name: "unknown" } },
    { ...call, params: { name: "__proto__" } },
    { ...call, jsonrpc: "invalid" },
    { jsonrpc: "2.0", method: "tools/call", params: call.params },
    [call],
    null,
  ]) {
    assert.equal(gatewayRequestTools(data, byName, all), all);
  }
});
