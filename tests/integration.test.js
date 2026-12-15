import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startGateway } from "../src/gateway.js";
import { startAgent } from "../src/agent.js";
import { VERSION } from "../src/version.js";
import { APPROVED_ICON_URL } from "../src/branded-status.js";
const digest = (s) => createHash("sha256").update(s).digest("hex");
const userToken = "u".repeat(48),
  agentToken = "a".repeat(48),
  otherToken = "b".repeat(48);
async function setup(
  t,
  {
    includeMainPlatformCi = false,
    includeArtifactCommand = false,
    includeUnassignedAgent = false,
    blockConnectionMarker = false,
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-e2e-"));
  const root = path.join(dir, "project");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "hello.txt"), "hello");
  if (blockConnectionMarker) {
    const state = path.join(dir, "state");
    fs.mkdirSync(state, { mode: 0o700 });
    fs.mkdirSync(path.join(state, "connection.json"), { mode: 0o700 });
  }
  const gw = await startGateway({
    host: "127.0.0.1",
    port: 0,
    users: [
      {
        id: "u1",
        tenant: "t1",
        tokenHash: digest(userToken),
        devices: { d1: ["p1"] },
        permissions: ["read", "write", "execute"],
      },
      {
        id: "u2",
        tenant: "t2",
        tokenHash: digest(otherToken),
        devices: { d1: ["p1"] },
        permissions: ["read"],
      },
    ],
    agents: [
      { id: "d1", tenant: "t1", tokenHash: digest(agentToken) },
      ...(includeUnassignedAgent
        ? [
            {
              id: "unassigned",
              tenant: "t1",
              tokenHash: digest("unassigned-token"),
            },
          ]
        : []),
    ],
  });
  const agentConfig = {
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
          pwd: {
            command: process.execPath,
            args: ["-e", "console.log(process.cwd())"],
            timeoutMs: 2000,
          },
        },
        commands: {
          inspect_node: {
            category: "inspect",
            description: "Read the configured Node runtime version.",
            command: process.execPath,
            variants: {
              version: { args: ["--version"], timeoutMs: 2000 },
            },
          },
          build_echo: {
            category: "build",
            description: "Run a bounded build fixture.",
            command: process.execPath,
            variants: {
              default: {
                args: [
                  "-e",
                  'console.log("BUILD_OK"); console.log("cwd=" + process.cwd()); console.log("token=supersecret")',
                ],
                timeoutMs: 2000,
              },
            },
          },
          ...(includeArtifactCommand
            ? {
                build_artifact: {
                  category: "build",
                  description: "Build fixture with a declared output receipt.",
                  command: process.execPath,
                  variants: {
                    default: {
                      args: [
                        "-e",
                        'require("fs").mkdirSync("out",{recursive:true});require("fs").writeFileSync("out/app.bin","v1")',
                      ],
                      timeoutMs: 2000,
                      artifacts: { include: ["out"] },
                    },
                    failing: {
                      args: [
                        "-e",
                        'require("fs").mkdirSync("out",{recursive:true});require("fs").writeFileSync("out/app.bin","v1");process.exit(3)',
                      ],
                      timeoutMs: 2000,
                      artifacts: { include: ["out"] },
                    },
                  },
                },
              }
            : {}),
          ...(includeMainPlatformCi
            ? {
                main_platform_ui_ci: {
                  category: "build",
                  description: "Isolated Main Platform CI fixture.",
                  command: process.execPath,
                  variants: {
                    check: {
                      args: ["-e", 'console.log("CI_CWD=" + process.cwd())'],
                      timeoutMs: 2000,
                    },
                  },
                },
              }
            : {}),
        },
      },
    ],
    license: { mode: "free" },
  };
  let agent = await startAgent(agentConfig);
  const client = new Client({ name: "test", version: "1.0" });
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", gw.url), {
    requestInit: { headers: { Authorization: `Bearer ${userToken}` } },
  });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
    await agent.close();
    await gw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    client,
    gw,
    root,
    dir,
    restartAgent: async () => {
      await agent.close();
      agent = await startAgent(agentConfig);
    },
  };
}
const content = (r) => JSON.parse(r.content[0].text);
test("real MCP SDK discovers tools and reaches outbound agent", async (t) => {
  const { client } = await setup(t);
  const server = client.getServerVersion();
  assert.equal(server?.name, "kmj-codebridge");
  assert.equal(server?.title, "KMJ CodeBridge");
  assert.equal(server?.version, VERSION);
  assert.equal(server?.websiteUrl, "https://kmjtechno.com");
  const list = await client.listTools();
  assert.ok(list.tools.some((x) => x.name === "read_file"));
  const r = await client.callTool({
    name: "read_file",
    arguments: { device: "d1", project: "p1", path: "hello.txt" },
  });
  assert.equal(content(r).content, "hello");
});

test("isolated agent restart reconnects and preserves durable job identity", async (t) => {
  const { client, dir, root, restartAgent } = await setup(t);
  const scope = { device: "d1", project: "p1" };
  const request = { ...scope, gate: "unit", requestKey: "restart-proof" };
  const invoke = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined);
    return content(result);
  };
  const before = await invoke("run_quality_gate", request);
  let done;
  for (let i = 0; i < 30; i++) {
    done = await invoke("get_job_status", {
      ...scope,
      job: before.id,
      waitMs: 1000,
    });
    if (done.state === "succeeded") break;
    assert.ok(["running", "queued"].includes(done.state));
  }
  assert.equal(done.state, "succeeded");
  assert.equal(done.exitCode, 0);
  const marker = path.join(dir, "state", "connection.json");
  const prior = Date.parse(
    JSON.parse(fs.readFileSync(marker, "utf8")).connectedAt,
  );
  assert.ok(Number.isFinite(prior));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const restartAt = Date.now();
  await restartAgent();
  const fresh = await invoke("read_file", { ...scope, path: "hello.txt" });
  assert.equal(fresh.content, "hello");
  const connected = Date.parse(
    JSON.parse(fs.readFileSync(marker, "utf8")).connectedAt,
  );
  assert.ok(connected > prior && connected >= restartAt);
  const replay = await invoke("run_quality_gate", request);
  assert.equal(replay.id, before.id);
  const retained = await invoke("get_job_status", { ...scope, job: replay.id });
  assert.equal(retained.state, "succeeded");
  assert.equal(retained.exitCode, 0);
  assert.equal(fs.readFileSync(path.join(root, "hello.txt"), "utf8"), "hello");
});

test("fast context composes legacy read tools behind one MCP call", async (t) => {
  const { client } = await setup(t);
  const list = await client.listTools();
  assert.ok(list.tools.some((x) => x.name === "fast_context"));

  const result = content(
    await client.callTool({
      name: "fast_context",
      arguments: { device: "d1", project: "p1", autopilotLimit: 5 },
    }),
  );

  assert.equal(result.device, "d1");
  assert.equal(result.project, "p1");
  assert.equal(result.parts.project.ok, true);
  assert.equal(result.parts.project.value.version, VERSION);
  assert.equal(result.parts.project.value.writable, true);
  assert.deepEqual(result.parts.project.value.gates, ["unit", "pwd"]);
  assert.equal(result.parts.git.ok, false);
  assert.equal(result.parts.git.error, "GIT_ROOT_OUTSIDE_PROJECT");
  assert.equal(result.parts.autopilot.ok, true);
  assert.equal(result.parts.autopilot.value.counts.queued, 0);
});

test("fast read batch isolates read-only results behind one MCP call", async (t) => {
  const { client } = await setup(t);
  const list = await client.listTools();
  assert.ok(list.tools.some((x) => x.name === "fast_read_batch"));

  const result = content(
    await client.callTool({
      name: "fast_read_batch",
      arguments: {
        device: "d1",
        project: "p1",
        calls: [
          { key: "project", tool: "inspect_project", args: {} },
          {
            key: "range",
            tool: "read_file_range",
            args: { path: "hello.txt", startLine: 1, maxLines: 1 },
          },
          { key: "environment", tool: "project_environment", args: {} },
          { key: "git", tool: "git_status", args: {} },
          {
            key: "autopilot",
            tool: "autopilot_status",
            args: { limit: 5 },
          },
        ],
      },
    }),
  );

  assert.equal(result.device, "d1");
  assert.equal(result.project, "p1");
  assert.equal(result.results.length, 5);
  assert.equal(result.results[0].key, "project");
  assert.equal(result.results[0].ok, true);
  assert.equal(result.results[0].value.version, VERSION);
  assert.equal(result.results[1].key, "range");
  assert.equal(result.results[1].ok, true);
  assert.equal(result.results[1].value.content, "hello");
  assert.equal(result.results[2].key, "environment");
  assert.equal(result.results[2].ok, true);
  assert.equal(result.results[3].key, "git");
  assert.equal(result.results[3].ok, false);
  assert.equal(result.results[3].error, "GIT_ROOT_OUTSIDE_PROJECT");
  assert.equal(result.results[4].key, "autopilot");
  assert.equal(result.results[4].ok, true);
  assert.equal(result.results[4].value.counts.queued, 0);
});
test("structured project commands expose profiles without raw argv and run exact variants", async (t) => {
  const { client } = await setup(t);

  const listed = content(
    await client.callTool({
      name: "list_project_commands",
      arguments: { device: "d1", project: "p1" },
    }),
  );
  assert.deepEqual(listed.commands, [
    {
      id: "inspect_node",
      invocationTool: "ide_run_project_task",
      category: "inspect",
      description: "Read the configured Node runtime version.",
      risk: "READ",
      approvalRequired: false,
      variants: ["version"],
    },
    {
      id: "build_echo",
      invocationTool: "ide_run_project_task",
      category: "build",
      description: "Run a bounded build fixture.",
      risk: "TEST",
      approvalRequired: false,
      variants: ["default"],
    },
  ]);
  assert.ok(!JSON.stringify(listed).includes(process.execPath));
  assert.ok(!JSON.stringify(listed).includes("supersecret"));

  const started = content(
    await client.callTool({
      name: "run_project_command",
      arguments: {
        device: "d1",
        project: "p1",
        command: "build_echo",
        variant: "default",
        requestKey: "build-echo-1",
      },
    }),
  );
  assert.equal(started.state, "running");
  assert.equal(started.gate, "command:build_echo:default:build");

  let done = started;
  for (let i = 0; i < 40 && done.state === "running"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    done = content(
      await client.callTool({
        name: "get_job_status",
        arguments: { device: "d1", project: "p1", job: started.id },
      }),
    );
  }
  assert.equal(done.state, "succeeded");
  assert.match(done.output, /BUILD_OK/);
  assert.ok(!done.output.includes("supersecret"));
  assert.match(done.output, /token=\[REDACTED\]/);

  const replay = content(
    await client.callTool({
      name: "run_project_command",
      arguments: {
        device: "d1",
        project: "p1",
        command: "build_echo",
        variant: "default",
        requestKey: "build-echo-1",
      },
    }),
  );
  assert.equal(replay.id, started.id);

  const denied = await client.callTool({
    name: "run_project_command",
    arguments: {
      device: "d1",
      project: "p1",
      command: "build_echo",
      variant: "not_allowed",
      requestKey: "build-echo-denied",
    },
  });
  assert.equal(denied.isError, true);
  assert.equal(content(denied).error, "COMMAND_NOT_ALLOWED");
});

test("a profile variant with artifacts returns a SHA-256 receipt only for a succeeded job", async (t) => {
  const { client, root } = await setup(t, { includeArtifactCommand: true });
  const run = async (variant, requestKey) => {
    const started = content(
      await client.callTool({
        name: "run_project_command",
        arguments: {
          device: "d1",
          project: "p1",
          command: "build_artifact",
          variant,
          requestKey,
        },
      }),
    );
    let done = started;
    for (let i = 0; i < 80 && done.state === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      done = content(
        await client.callTool({
          name: "get_job_status",
          arguments: { device: "d1", project: "p1", job: started.id },
        }),
      );
    }
    return done;
  };
  const ok = await run("default", "artifact-ok");
  assert.equal(ok.state, "succeeded");
  assert.equal(ok.artifactReceipt.totalFiles, 1);
  assert.equal(ok.artifactReceipt.totalBytes, 2);
  assert.match(ok.artifactReceipt.receiptSha256, /^[a-f0-9]{64}$/);
  assert.equal(ok.artifactReceiptError, undefined);
  assert.ok(!JSON.stringify(ok).includes(root), "no absolute path leaks");
  const bad = await run("failing", "artifact-fail");
  assert.equal(bad.state, "failed");
  assert.equal(bad.artifactReceipt, undefined);
});

test("policy catalog exposes deterministic risk metadata without raw commands", async (t) => {
  const { client } = await setup(t);
  const result = content(
    await client.callTool({
      name: "policy_catalog",
      arguments: { device: "d1", project: "p1" },
    }),
  );

  assert.deepEqual(result.riskClasses, [
    "READ",
    "TEST",
    "EDIT",
    "GIT_WRITE",
    "SERVICE",
    "DEPLOY",
    "PRIVILEGED",
    "DESTRUCTIVE",
  ]);
  assert.deepEqual(result.approvalRequiredFor, [
    "DEPLOY",
    "PRIVILEGED",
    "DESTRUCTIVE",
  ]);
  assert.deepEqual(result.commands, [
    {
      id: "build_echo",
      category: "build",
      risk: "TEST",
      approvalRequired: false,
      variants: ["default"],
    },
    {
      id: "inspect_node",
      category: "inspect",
      risk: "READ",
      approvalRequired: false,
      variants: ["version"],
    },
  ]);
  assert.ok(
    result.tools.some(
      (tool) =>
        tool.tool === "supervisor_restart" &&
        tool.risk === "SERVICE" &&
        tool.approvalRequired === false,
    ),
  );
  assert.ok(
    result.tools.some(
      (tool) =>
        tool.tool === "write_file" &&
        tool.risk === "EDIT" &&
        tool.approvalRequired === false,
    ),
  );
  assert.ok(!JSON.stringify(result).includes(process.execPath));
  assert.ok(!JSON.stringify(result).includes("supersecret"));
});

test("account diagnostics expose safe membership and same-tenant agent visibility", async (t) => {
  const { client } = await setup(t);
  const result = content(
    await client.callTool({ name: "account_diagnostics", arguments: {} }),
  );

  assert.equal(result.dynamic, false);
  assert.equal(result.subject, null);
  assert.deepEqual(result.memberships, [
    {
      tenant: "t1",
      permissions: ["execute", "read", "write"],
      devices: { d1: ["p1"] },
    },
  ]);
  assert.equal(result.visibleAgents.length, 1);
  assert.equal(result.visibleAgents[0].id, "d1");
  assert.equal(result.visibleAgents[0].tenant, "t1");
  assert.deepEqual(result.visibleAgents[0].projects, []);
  assert.equal(result.visibleAgents[0].online, true);
  assert.equal(result.visibleAgents[0].connectionState, "online");
  assert.ok(Number.isFinite(Date.parse(result.visibleAgents[0].lastSeenAt)));
  assert.ok(result.visibleAgents[0].lastSeenAgeMs >= 0);
  assert.ok(result.visibleAgents[0].lastSeenAgeMs < 30000);
  assert.equal(result.visibleAgents[0].gatewaySessionCount, 1);
  assert.ok(
    Number.isFinite(Date.parse(result.visibleAgents[0].sessionStartedAt)),
  );
  assert.ok(Number.isFinite(Date.parse(result.visibleAgents[0].lastHealthAt)));
  assert.equal(result.visibleAgents[0].dynamic, false);
});

test("account diagnostics do not reveal ungranted same-tenant agents", async (t) => {
  const { client } = await setup(t, { includeUnassignedAgent: true });
  const result = content(
    await client.callTool({ name: "account_diagnostics", arguments: {} }),
  );
  assert.deepEqual(
    result.visibleAgents.map((agent) => agent.id),
    ["d1"],
  );
});

test("device listing includes safe account context for visibility diagnostics", async (t) => {
  const { client } = await setup(t);
  const result = content(
    await client.callTool({ name: "list_devices", arguments: {} }),
  );

  assert.deepEqual(result.account, {
    tenants: ["t1"],
    explicitDeviceGrants: { d1: ["p1"] },
  });
  assert.ok(result.devices.some((device) => device.id === "d1"));
  assert.deepEqual(
    result.devices.find((device) => device.id === "d1"),
    { id: "d1", projects: ["p1"], online: true },
  );
});

test("agent persists authenticated gateway connectivity heartbeat", async (t) => {
  const { client, dir } = await setup(t);
  await client.listTools();
  const state = path.join(dir, "state", "connection.json");
  for (let i = 0; i < 20 && !fs.existsSync(state); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(state));
  const saved = JSON.parse(fs.readFileSync(state, "utf8"));
  assert.ok(Number.isFinite(Date.parse(saved.connectedAt)));
  if (process.platform !== "win32")
    assert.equal(fs.statSync(state).mode & 0o077, 0);
});

test("unavailable local marker does not discard authenticated gateway work", async (t) => {
  const { client, dir } = await setup(t, { blockConnectionMarker: true });
  const result = await client.callTool({
    name: "read_file",
    arguments: { device: "d1", project: "p1", path: "hello.txt" },
  });
  assert.equal(content(result).content, "hello");
  const state = path.join(dir, "state");
  assert.equal(
    fs.statSync(path.join(state, "connection.json")).isDirectory(),
    true,
  );
  const status = JSON.parse(
    fs.readFileSync(path.join(state, "connection-status.json"), "utf8"),
  );
  assert.equal(status.status, "connected");
  assert.equal(status.errorCode, null);
});

test("healthy agent does not rewrite connection state without a reconnect", async (t) => {
  const { client, dir } = await setup(t);
  const state = path.join(dir, "state", "connection.json");
  for (let i = 0; i < 20 && !fs.existsSync(state); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(state));
  const before = fs.readFileSync(state, "utf8");
  const realNow = Date.now;
  Date.now = () => realNow() + 31000;
  try {
    const result = await client.callTool({
      name: "read_file",
      arguments: { device: "d1", project: "p1", path: "hello.txt" },
    });
    assert.equal(content(result).content, "hello");
  } finally {
    Date.now = realNow;
  }
  assert.equal(
    fs.readFileSync(state, "utf8"),
    before,
    "healthy traffic must not rewrite connection.json",
  );
});

test("agent immediately re-polls after a successful dispatch", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-fast-repoll-"));
  const root = path.join(dir, "project");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "hello.txt"), "fast");
  const gw = await startGateway({
    host: "127.0.0.1",
    port: 0,
    users: [
      {
        id: "u1",
        tenant: "t1",
        tokenHash: digest(userToken),
        devices: { d1: ["p1"] },
        permissions: ["read"],
      },
    ],
    agents: [{ id: "d1", tenant: "t1", tokenHash: digest(agentToken) }],
  });
  const agent = await startAgent({
    gateway: gw.url,
    token: agentToken,
    id: "d1",
    tenant: "t1",
    stateDir: path.join(dir, "state"),
    pollMs: 500,
    projects: [{ id: "p1", root, writable: true, gates: {} }],
    license: { mode: "free" },
  });
  const client = new Client({ name: "fast-repoll-test", version: "1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", gw.url), {
      requestInit: { headers: { Authorization: `Bearer ${userToken}` } },
    }),
  );
  t.after(async () => {
    await client.close();
    await agent.close();
    await gw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const args = {
    device: "d1",
    project: "p1",
    path: "hello.txt",
  };
  assert.equal(
    content(await client.callTool({ name: "read_file", arguments: args }))
      .content,
    "fast",
  );
  const started = Date.now();
  assert.equal(
    content(await client.callTool({ name: "read_file", arguments: args }))
      .content,
    "fast",
  );
  assert.ok(
    Date.now() - started < 250,
    "successful dispatch should not sleep for pollMs before polling again",
  );
});

test("gateway empty agent poll timeout is configurable", async (t) => {
  const gw = await startGateway({
    host: "127.0.0.1",
    port: 0,
    pollWaitMs: 50,
    users: [
      {
        id: "u1",
        tenant: "t1",
        tokenHash: digest(userToken),
        devices: {},
        permissions: ["read"],
      },
    ],
    agents: [{ id: "d1", tenant: "t1", tokenHash: digest(agentToken) }],
  });
  t.after(async () => gw.close());

  const started = Date.now();
  const response = await fetch(gw.url + "/agent/poll", {
    method: "POST",
    headers: {
      authorization: `Bearer ${agentToken}`,
      "content-type": "application/json",
    },
    body: "{}",
    signal: AbortSignal.timeout(500),
  });
  const elapsed = Date.now() - started;
  assert.equal(response.status, 200);
  assert.ok(elapsed >= 35, `empty poll returned too quickly: ${elapsed}ms`);
  assert.ok(elapsed < 300, `empty poll ignored pollWaitMs: ${elapsed}ms`);
});

test("project snapshot combines capabilities, directory map and git status", async (t) => {
  const { client, root } = await setup(t);
  const { execFileSync } = await import("node:child_process");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(
    path.join(root, "src", "app.js"),
    "export const ready = true;\n",
  );
  fs.writeFileSync(path.join(root, ".env"), "SECRET=hidden\n");
  execFileSync("git", ["init"], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["add", "hello.txt"], { cwd: root, stdio: "pipe" });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "snapshot baseline",
    ],
    { cwd: root, stdio: "pipe" },
  );
  fs.writeFileSync(path.join(root, "hello.txt"), "changed\n");

  const snapshot = content(
    await client.callTool({
      name: "project_snapshot",
      arguments: { device: "d1", project: "p1", maxEntries: 20 },
    }),
  );

  assert.equal(snapshot.device, "d1");
  assert.equal(snapshot.project, "p1");
  assert.equal(snapshot.writable, true);
  assert.deepEqual(snapshot.gates, ["unit", "pwd"]);
  assert.equal(snapshot.git.available, true);
  assert.match(snapshot.git.status, /hello\.txt/);
  assert.ok(snapshot.entries.some((entry) => entry.name === "src"));
  assert.ok(!snapshot.entries.some((entry) => entry.name === ".env"));
  assert.equal(typeof snapshot.entriesTruncated, "boolean");
});

test("directory listing and precise edit accelerate scoped coding", async (t) => {
  const { client, root } = await setup(t);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "app.js"), 'const mode = "slow";\n');
  fs.writeFileSync(path.join(root, ".env"), "SECRET=hidden\n");

  const listed = content(
    await client.callTool({
      name: "list_directory",
      arguments: { device: "d1", project: "p1", path: "" },
    }),
  );
  assert.ok(listed.entries.some((entry) => entry.name === "src"));
  assert.ok(!listed.entries.some((entry) => entry.name === ".env"));

  const args = { device: "d1", project: "p1", path: "src/app.js" };
  const before = content(
    await client.callTool({ name: "read_file", arguments: args }),
  );
  const edited = await client.callTool({
    name: "edit_file",
    arguments: {
      ...args,
      oldText: "slow",
      newText: "fast",
      expectedHash: before.sha256,
    },
  });
  assert.equal(edited.isError, undefined);
  assert.equal(
    content(await client.callTool({ name: "read_file", arguments: args }))
      .content,
    'const mode = "fast";\n',
  );
});

test("precise edit rejects stale hashes and ambiguous replacements", async (t) => {
  const { client, root } = await setup(t);
  fs.writeFileSync(path.join(root, "repeat.txt"), "same same\n");
  const args = { device: "d1", project: "p1", path: "repeat.txt" };
  const before = content(
    await client.callTool({ name: "read_file", arguments: args }),
  );
  const ambiguous = await client.callTool({
    name: "edit_file",
    arguments: {
      ...args,
      oldText: "same",
      newText: "new",
      expectedHash: before.sha256,
    },
  });
  assert.equal(content(ambiguous).error, "EDIT_TEXT_AMBIGUOUS");

  fs.writeFileSync(path.join(root, "repeat.txt"), "changed\n");
  const stale = await client.callTool({
    name: "edit_file",
    arguments: {
      ...args,
      oldText: "changed",
      newText: "new",
      expectedHash: before.sha256,
    },
  });
  assert.equal(content(stale).error, "CONTENT_CONFLICT");
});

test("partial reads and git diff keep coding context bounded", async (t) => {
  const { client, root } = await setup(t);
  fs.writeFileSync(
    path.join(root, "lines.txt"),
    Array.from({ length: 30 }, (_, i) => `line-${i + 1}`).join("\n"),
  );
  const range = content(
    await client.callTool({
      name: "read_file_range",
      arguments: {
        device: "d1",
        project: "p1",
        path: "lines.txt",
        startLine: 11,
        maxLines: 5,
      },
    }),
  );
  assert.equal(range.content, "line-11\nline-12\nline-13\nline-14\nline-15");
  assert.equal(range.startLine, 11);
  assert.equal(range.endLine, 15);
  assert.equal(range.hasMore, true);

  const { execFileSync } = await import("node:child_process");
  execFileSync("git", ["init"], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["add", "hello.txt"], { cwd: root, stdio: "pipe" });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "init",
    ],
    { cwd: root, stdio: "pipe" },
  );
  fs.writeFileSync(path.join(root, "hello.txt"), "hello changed\n");
  const diff = content(
    await client.callTool({
      name: "git_diff",
      arguments: { device: "d1", project: "p1" },
    }),
  );
  assert.match(diff.diff, /hello changed/);
  assert.equal(typeof diff.truncated, "boolean");
});

test("repository map ranks relevant symbols without exposing denied files", async (t) => {
  const { client, root } = await setup(t);
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(
    path.join(root, "src", "auth.ts"),
    [
      "export interface Session { id: string }",
      "export async function authenticate(user: string) { return user; }",
      "export class SessionManager {}",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "src", "billing.ts"),
    "export function invoice() { return true; }\n",
  );
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "repo-map-fixture" }),
  );
  fs.writeFileSync(path.join(root, ".env"), "AUTH_SECRET=must-not-appear\n");
  fs.writeFileSync(
    path.join(root, "node_modules", "ignored.js"),
    "function authenticateSecret() {}\n",
  );

  const result = content(
    await client.callTool({
      name: "repo_map",
      arguments: {
        device: "d1",
        project: "p1",
        query: "auth",
        maxFiles: 10,
        maxSymbolsPerFile: 8,
      },
    }),
  );

  assert.equal(result.files[0].path, "src/auth.ts");
  assert.ok(
    result.files[0].symbols.some(
      (symbol) => symbol.name === "authenticate" && symbol.kind === "function",
    ),
  );
  assert.ok(
    result.files[0].symbols.some(
      (symbol) => symbol.name === "SessionManager" && symbol.kind === "class",
    ),
  );
  assert.ok(result.files.some((file) => file.path === "package.json"));
  assert.ok(!result.files.some((file) => file.path === ".env"));
  assert.ok(!result.files.some((file) => file.path.includes("node_modules")));
  assert.ok(!JSON.stringify(result).includes("must-not-appear"));
  assert.equal(typeof result.scannedBytes, "number");
  assert.equal(typeof result.truncated, "boolean");
});

test("repository map stays bounded on large candidate sets", async (t) => {
  const { client, root } = await setup(t);
  fs.mkdirSync(path.join(root, "src"));
  for (let i = 0; i < 12; i++)
    fs.writeFileSync(
      path.join(root, "src", `file-${i}.js`),
      `export function fn${i}() { return ${i}; }\n`,
    );

  const result = content(
    await client.callTool({
      name: "repo_map",
      arguments: {
        device: "d1",
        project: "p1",
        maxFiles: 3,
        maxSymbolsPerFile: 2,
      },
    }),
  );

  assert.equal(result.files.length, 3);
  assert.equal(result.count, 3);
  assert.ok(result.candidateFiles >= 12);
  assert.equal(result.truncated, true);
});

test("repository map strict subtree reduces scanning and preserves policy", async (t) => {
  const { client, root } = await setup(t);
  for (const dir of ["src", "tests", "scripts"])
    fs.mkdirSync(path.join(root, dir));
  for (let i = 0; i < 8; i++) {
    fs.writeFileSync(
      path.join(root, "src", `source-${i}.js`),
      `export function source${i}() { return ${i}; }\n`,
    );
    fs.writeFileSync(
      path.join(root, "tests", `test-${i}.js`),
      `export function check${i}() { return ${i}; }\n`,
    );
  }
  fs.writeFileSync(
    path.join(root, "scripts", "audit.js"),
    "export const audit = true;\n",
  );
  fs.writeFileSync(
    path.join(root, "src", ".env"),
    "TOKEN=secret-must-not-leak\n",
  );
  const read = async (pathPrefix) =>
    content(
      await client.callTool({
        name: "repo_map",
        arguments: {
          device: "d1",
          project: "p1",
          query: "",
          pathPrefix,
          maxFiles: 20,
          maxSymbolsPerFile: 4,
        },
      }),
    );
  const unscoped = await read("");
  const scoped = await read("src");
  assert.equal(scoped.pathPrefix, "src");
  assert.equal(scoped.candidateFiles, 8);
  assert.equal(scoped.files.length, 8);
  assert.equal(scoped.truncated, false);
  assert.ok(scoped.files.every((row) => row.path.startsWith("src/")));
  assert.ok(!JSON.stringify(scoped).includes("secret-must-not-leak"));
  assert.ok(scoped.visitedEntries < unscoped.visitedEntries);
  assert.ok(scoped.scannedBytes < unscoped.scannedBytes);
  const second = await read("tests");
  assert.equal(second.candidateFiles, 8);
  assert.equal(second.truncated, false);
  assert.ok(second.files.every((row) => row.path.startsWith("tests/")));
  assert.deepEqual(
    scoped.files.map((row) => row.path).sort(),
    (await read("src")).files.map((row) => row.path).sort(),
  );
});

test("repository map subtree refuses traversal and protected paths", async (t) => {
  const { client, root } = await setup(t);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "safe.js"), "export const x = 1;\n");
  const read = async (pathPrefix) =>
    content(
      await client.callTool({
        name: "repo_map",
        arguments: { device: "d1", project: "p1", pathPrefix },
      }),
    );
  for (const bad of ["../src", "/src", "src/..", "src/", ".env", ".git"]) {
    const result = await read(bad);
    assert.equal(result.error, "INVALID_PATH", bad);
  }
  const missing = await read("not-a-dir");
  assert.equal(missing.error, "FILE_NOT_FOUND");
  const scoped = await read("src");
  assert.deepEqual(
    scoped.files.map((x) => x.path),
    ["src/safe.js"],
  );
});

test("repository map cannot scan ignored or generated subtrees by prefix", async (t) => {
  const { client, root } = await setup(t);
  for (const location of [
    "node_modules",
    "vendor",
    "build",
    ".codebridge-state",
    "src/node_modules",
    "src/.codebridge-cache",
  ]) {
    const target = path.join(root, ...location.split("/"));
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(
      path.join(target, "credential.js"),
      "export const shouldNeverBeIndexed = true;\n",
    );
  }
  const read = async (pathPrefix) =>
    content(
      await client.callTool({
        name: "repo_map",
        arguments: { device: "d1", project: "p1", pathPrefix },
      }),
    );
  for (const prefix of [
    "node_modules",
    "vendor",
    "build",
    ".codebridge-state",
    "src/node_modules",
    "src/.codebridge-cache",
  ]) {
    const result = await read(prefix);
    assert.equal(result.error, "INVALID_PATH", prefix);
    assert.ok(!JSON.stringify(result).includes("shouldNeverBeIndexed"));
  }
  const unscoped = await read("");
  assert.equal(unscoped.candidateFiles, 0);
  assert.ok(!JSON.stringify(unscoped).includes("shouldNeverBeIndexed"));
});

test("repository audit pages cover all flat source files without repetition", async (t) => {
  const { client, root } = await setup(t);
  fs.mkdirSync(path.join(root, "src"));
  for (let i = 0; i < 13; i++)
    fs.writeFileSync(
      path.join(root, "src", `module-${i}.js`),
      `export function module${i}() { return ${i}; }\n`,
    );
  const scan = async (options) =>
    content(
      await client.callTool({
        name: "repo_map",
        arguments: {
          device: "d1",
          project: "p1",
          query: "",
          pathPrefix: "src",
          maxFiles: 4,
          maxSymbolsPerFile: 2,
          ...options,
        },
      }),
    );
  const first = await scan({});
  assert.equal(first.candidateFiles, 13);
  assert.equal(first.inventoryComplete, true);
  assert.equal(first.coverageComplete, false);
  assert.equal(first.nextPageOffset, 4);
  assert.match(first.inventoryDigest, /^[a-f0-9]{64}$/);
  const seen = [];
  let current = first;
  let pages = 0;
  while (current) {
    assert.ok(++pages <= 5, "bounded page traversal");
    seen.push(...current.files.map((row) => row.path));
    assert.equal(current.inventoryDigest, first.inventoryDigest);
    assert.equal(current.inventoryComplete, true);
    assert.ok(!JSON.stringify(current).includes("sourceSha256"));
    if (current.nextPageOffset === null) {
      assert.equal(current.coverageComplete, true);
      break;
    }
    assert.ok(Number.isSafeInteger(current.nextPageOffset));
    assert.ok(current.nextPageOffset > current.pageOffset);
    current = await scan({
      pageOffset: current.nextPageOffset,
      expectedInventoryDigest: first.inventoryDigest,
    });
  }
  assert.equal(seen.length, 13);
  assert.equal(new Set(seen).size, 13);
  assert.equal((await scan({})).inventoryDigest, first.inventoryDigest);
  const unbound = await scan({ pageOffset: 4 });
  assert.equal(unbound.error, "INVALID_REPO_MAP");
  fs.appendFileSync(path.join(root, "src", "module-0.js"), "// mutation\n");
  const stale = await scan({
    pageOffset: 4,
    expectedInventoryDigest: first.inventoryDigest,
  });
  assert.equal(stale.error, "REPO_MAP_STALE_OR_INVALID_PAGE");
  const refreshed = await scan({});
  assert.notEqual(refreshed.inventoryDigest, first.inventoryDigest);
  assert.equal(refreshed.nextPageOffset, 4);
  const outOfRange = await scan({
    pageOffset: 99,
    expectedInventoryDigest: refreshed.inventoryDigest,
  });
  assert.equal(outOfRange.error, "REPO_MAP_STALE_OR_INVALID_PAGE");
});

test("query-ranked pagination never repeats dependency neighbors", async (t) => {
  const { client, root } = await setup(t);
  fs.mkdirSync(path.join(root, "src"));
  const fixtures = {
    "focus-a.js":
      'import { value } from "./z.js";\nexport const focusA = value;\n',
    "focus-b.js": "export const focusB = true;\n",
    "x.js": "export const x = 1;\n",
    "y.js": "export const y = 2;\n",
    "z.js": "export const value = 3;\n",
  };
  for (const [name, source] of Object.entries(fixtures))
    fs.writeFileSync(path.join(root, "src", name), source);
  const scan = async (pageOffset = 0, expectedInventoryDigest) =>
    content(
      await client.callTool({
        name: "repo_map",
        arguments: {
          device: "d1",
          project: "p1",
          query: "focus",
          pathPrefix: "src",
          maxFiles: 3,
          pageOffset,
          ...(expectedInventoryDigest ? { expectedInventoryDigest } : {}),
        },
      }),
    );
  const first = await scan();
  assert.equal(first.candidateFiles, 5);
  assert.equal(first.files.length, 3);
  assert.equal(first.nextPageOffset, 3);
  const second = await scan(3, first.inventoryDigest);
  assert.equal(second.coverageComplete, true);
  assert.equal(second.nextPageOffset, null);
  assert.equal(second.inventoryDigest, first.inventoryDigest);
  const combined = [...first.files, ...second.files].map((row) => row.path);
  assert.equal(combined.length, 5);
  assert.equal(new Set(combined).size, 5);
  assert.deepEqual(
    [...combined].sort(),
    Object.keys(fixtures)
      .map((name) => `src/${name}`)
      .sort(),
  );
  assert.deepEqual((await scan()).files, first.files);
});

test("context pack is delta-first, bounded and deterministic", async (t) => {
  const { client, root } = await setup(t);
  const { execFileSync } = await import("node:child_process");

  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(
    path.join(root, "src", "auth.ts"),
    [
      "export interface Session { id: string }",
      "export async function authenticate(user: string) {",
      "  return user;",
      "}",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "src", "billing.ts"),
    "export function invoice() { return true; }\n",
  );
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "context-pack-fixture" }),
  );
  fs.writeFileSync(path.join(root, ".env"), "TOKEN=must-not-appear\n");

  execFileSync("git", ["init"], { cwd: root, stdio: "pipe" });
  execFileSync(
    "git",
    ["add", "src/auth.ts", "src/billing.ts", "package.json", ".env"],
    { cwd: root, stdio: "pipe" },
  );
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "baseline",
    ],
    { cwd: root, stdio: "pipe" },
  );

  fs.appendFileSync(
    path.join(root, "src", "auth.ts"),
    "export const authVersion = 2;\n",
  );
  fs.writeFileSync(path.join(root, ".env"), "TOKEN=changed-secret\n");

  const first = content(
    await client.callTool({
      name: "context_pack",
      arguments: {
        device: "d1",
        project: "p1",
        query: "authenticate",
        budget: "small",
      },
    }),
  );

  assert.equal(first.budget, "small");
  assert.equal(first.git.available, true);
  assert.equal(first.git.dirty, true);
  assert.match(first.git.head, /^[a-f0-9]{40}$/);
  assert.equal(first.git.runtimeMarkerNotSignature, true);
  assert.ok(
    [
      "CLEAN_RUNTIME_MARKER_MATCH",
      "CHECKOUT_NOT_RUNTIME_MARKER",
      "RUNTIME_MARKER_UNVERIFIED",
      "GIT_UNAVAILABLE",
    ].includes(first.git.sourceParity),
  );
  assert.equal(
    first.git.runtimeSource === "release-marker" &&
      first.git.runtimeCommit === first.git.head &&
      first.git.dirty === false,
    first.git.sourceParity === "CLEAN_RUNTIME_MARKER_MATCH",
  );
  assert.match(first.contextKey, /^[a-f0-9]{64}$/);
  assert.equal(first.cacheable, true);
  assert.ok(first.bytes <= first.budgetBytes);
  assert.ok(first.changedFiles.includes("src/auth.ts"));
  assert.ok(!first.changedFiles.includes(".env"));
  assert.equal(first.files[0].path, "src/auth.ts");
  assert.equal(first.files[0].changed, true);
  assert.ok(
    first.files.some((entry) =>
      entry.symbols.some((symbol) => symbol.name === "authenticate"),
    ),
  );
  assert.ok(!JSON.stringify(first).includes("changed-secret"));
  assert.ok(!JSON.stringify(first).includes("must-not-appear"));

  const repeated = content(
    await client.callTool({
      name: "context_pack",
      arguments: {
        device: "d1",
        project: "p1",
        query: "authenticate",
        budget: "small",
      },
    }),
  );
  assert.equal(repeated.contextKey, first.contextKey);
  assert.equal(repeated.responseDigest, first.responseDigest);
  const microArgs = {
    device: "d1",
    project: "p1",
    query: "authenticate",
    budget: "micro",
  };
  const micro = content(
    await client.callTool({ name: "context_pack", arguments: microArgs }),
  );
  assert.equal(micro.budgetBytes, 4096);
  assert.ok(micro.bytes <= 4096);
  assert.ok(micro.files.length <= 2);
  assert.match(micro.responseDigest, /^[a-f0-9]{64}$/);
  const unchanged = content(
    await client.callTool({
      name: "context_pack",
      arguments: { ...microArgs, ifNoneMatch: micro.responseDigest },
    }),
  );
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.revalidated, true);
  assert.equal(unchanged.files, undefined);
  fs.appendFileSync(path.join(root, "src", "auth.ts"), "// fresh bytes\n");
  const updated = content(
    await client.callTool({
      name: "context_pack",
      arguments: { ...microArgs, ifNoneMatch: micro.responseDigest },
    }),
  );
  assert.equal(updated.unchanged, undefined);
  assert.notEqual(updated.responseDigest, micro.responseDigest);
  const preflight = content(
    await client.callTool({
      name: "verification_plan",
      arguments: {
        device: "d1",
        project: "p1",
        preflightPaths: ["src/auth.ts", ".env"],
      },
    }),
  );
  assert.equal(preflight.preflight.checked, 1);
  assert.equal(preflight.preflight.incomplete, true);
  assert.equal(preflight.preflight.releaseAuthorized, false);
  assert.equal(preflight.preflight.observations[1].status, "NOT_INSPECTED");

  fs.appendFileSync(
    path.join(root, "src", "billing.ts"),
    "export const billingVersion = 2;\n",
  );
  const changed = content(
    await client.callTool({
      name: "context_pack",
      arguments: {
        device: "d1",
        project: "p1",
        query: "authenticate",
        budget: "small",
      },
    }),
  );
  assert.notEqual(changed.contextKey, first.contextKey);
  assert.ok(changed.changedFiles.includes("src/billing.ts"));
});

test("micro context centers content-only tool keys after the first delta", async (t) => {
  const { client, root } = await setup(t);
  const { execFileSync } = await import("node:child_process");
  fs.writeFileSync(
    path.join(root, "a.js"),
    "const a = 1;\n" + ("// " + "x".repeat(300) + "\n").repeat(35),
  );
  fs.writeFileSync(path.join(root, "b.js"), "const b = 1;\n");
  fs.writeFileSync(
    path.join(root, "z-registry.js"),
    ("// " + "y".repeat(500) + "\n").repeat(60) +
      "const registry = { context_pack: true };\n",
  );
  execFileSync("git", ["init"], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["add", "a.js", "b.js", "z-registry.js"], {
    cwd: root,
    stdio: "pipe",
  });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "baseline",
    ],
    { cwd: root, stdio: "pipe" },
  );
  fs.appendFileSync(path.join(root, "a.js"), "// changed\n");
  fs.appendFileSync(path.join(root, "b.js"), "// changed\n");
  const result = content(
    await client.callTool({
      name: "context_pack",
      arguments: {
        device: "d1",
        project: "p1",
        query: "contextPack",
        budget: "micro",
      },
    }),
  );
  assert.equal(result.files[0].path, "a.js");
  assert.ok(result.files[0].bytes <= 2048);
  assert.equal(result.files[0].hasMore, true);
  assert.equal(result.files[1].path, "z-registry.js");
  assert.ok(result.files[1].content.includes("context_pack: true"));
  assert.ok(result.files[1].startLine > 1);
  assert.ok(result.changedFiles.includes("b.js"));
  assert.ok(result.bytes <= result.budgetBytes);
});

test("batch reads return multiple bounded files in one MCP call", async (t) => {
  const { client, root } = await setup(t);
  fs.writeFileSync(path.join(root, "a.txt"), "a1\na2\na3\n");
  fs.writeFileSync(path.join(root, "b.txt"), "b1\nb2\n");

  const result = content(
    await client.callTool({
      name: "read_files_batch",
      arguments: {
        device: "d1",
        project: "p1",
        files: [
          { path: "a.txt", startLine: 2, maxLines: 2 },
          { path: "b.txt" },
        ],
      },
    }),
  );

  assert.equal(result.count, 2);
  assert.equal(result.files[0].content, "a2\na3");
  assert.equal(result.files[1].content, "b1\nb2\n");
  assert.match(result.files[0].sha256, /^[a-f0-9]{64}$/);
  assert.match(result.files[1].sha256, /^[a-f0-9]{64}$/);
});

test("atomic multi-file write commits all changes or none", async (t) => {
  const { client, root } = await setup(t);
  fs.writeFileSync(path.join(root, "one.txt"), "one\n");
  fs.writeFileSync(path.join(root, "two.txt"), "two\n");

  const one = content(
    await client.callTool({
      name: "read_file",
      arguments: { device: "d1", project: "p1", path: "one.txt" },
    }),
  );
  const two = content(
    await client.callTool({
      name: "read_file",
      arguments: { device: "d1", project: "p1", path: "two.txt" },
    }),
  );

  const changed = await client.callTool({
    name: "write_files_atomic",
    arguments: {
      device: "d1",
      project: "p1",
      changes: [
        { path: "one.txt", content: "ONE\n", expectedHash: one.sha256 },
        { path: "two.txt", content: "TWO\n", expectedHash: two.sha256 },
        { path: "new.txt", content: "NEW\n", expectedHash: null },
      ],
    },
  });
  assert.equal(changed.isError, undefined);
  assert.equal(fs.readFileSync(path.join(root, "one.txt"), "utf8"), "ONE\n");
  assert.equal(fs.readFileSync(path.join(root, "two.txt"), "utf8"), "TWO\n");
  assert.equal(fs.readFileSync(path.join(root, "new.txt"), "utf8"), "NEW\n");

  const oneAfter = content(
    await client.callTool({
      name: "read_file",
      arguments: { device: "d1", project: "p1", path: "one.txt" },
    }),
  );
  fs.writeFileSync(path.join(root, "two.txt"), "externally changed\n");
  const rejected = await client.callTool({
    name: "write_files_atomic",
    arguments: {
      device: "d1",
      project: "p1",
      changes: [
        {
          path: "one.txt",
          content: "must-not-change\n",
          expectedHash: oneAfter.sha256,
        },
        { path: "two.txt", content: "also-no\n", expectedHash: two.sha256 },
      ],
    },
  });
  assert.equal(content(rejected).error, "CONTENT_CONFLICT");
  assert.equal(fs.readFileSync(path.join(root, "one.txt"), "utf8"), "ONE\n");
  assert.equal(
    fs.readFileSync(path.join(root, "two.txt"), "utf8"),
    "externally changed\n",
  );
});

test("bounded git log and show expose recent history without shell helpers", async (t) => {
  const { client, root } = await setup(t);
  const { execFileSync } = await import("node:child_process");
  execFileSync("git", ["init"], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["add", "hello.txt"], { cwd: root, stdio: "pipe" });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "initial history",
    ],
    { cwd: root, stdio: "pipe" },
  );

  const log = content(
    await client.callTool({
      name: "git_log",
      arguments: { device: "d1", project: "p1", limit: 5 },
    }),
  );
  assert.match(log.log, /initial history/);
  const commit = log.log.split("\t")[0];
  assert.match(commit, /^[a-f0-9]{40}$/);

  const shown = content(
    await client.callTool({
      name: "git_show",
      arguments: { device: "d1", project: "p1", commit },
    }),
  );
  assert.match(shown.show, /initial history/);
  assert.match(shown.show, /hello\.txt/);
  assert.equal(typeof shown.truncated, "boolean");
});

test("real read-preview-write-test workflow verifies results", async (t) => {
  const { client } = await setup(t);
  const args = { device: "d1", project: "p1", path: "hello.txt" };
  const before = content(
    await client.callTool({ name: "read_file", arguments: args }),
  );
  const changed = await client.callTool({
    name: "write_file",
    arguments: { ...args, content: "changed", expectedHash: before.sha256 },
  });
  assert.equal(changed.isError, undefined);
  assert.equal(
    content(await client.callTool({ name: "read_file", arguments: args }))
      .content,
    "changed",
  );
  const job = content(
    await client.callTool({
      name: "run_quality_gate",
      arguments: {
        device: "d1",
        project: "p1",
        gate: "unit",
        requestKey: "integration",
      },
    }),
  );
  let done;
  for (let i = 0; i < 30; i++) {
    done = content(
      await client.callTool({
        name: "get_job_status",
        arguments: { device: "d1", project: "p1", job: job.id },
      }),
    );
    if (done.state !== "running") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(done.state, "succeeded");
  assert.equal(done.exitCode, 0);
});
test("run_quality_gate with laneId runs inside the isolated worktree, never the shared checkout", async (t) => {
  const { client, root } = await setup(t);
  const { execFileSync } = await import("node:child_process");
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString();
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["add", "hello.txt"], { cwd: root, stdio: "pipe" });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "initial",
    ],
    { cwd: root, stdio: "pipe" },
  );
  const head = git("rev-parse", "HEAD").trim();

  const baseline = content(
    await client.callTool({
      name: "run_quality_gate",
      arguments: {
        device: "d1",
        project: "p1",
        gate: "pwd",
        requestKey: "pwd-root",
      },
    }),
  );
  let baseDone;
  for (let i = 0; i < 30; i++) {
    baseDone = content(
      await client.callTool({
        name: "get_job_status",
        arguments: { device: "d1", project: "p1", job: baseline.id },
      }),
    );
    if (baseDone.state !== "running") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(fs.realpathSync(baseDone.output.trim()), fs.realpathSync(root));

  const lane = content(
    await client.callTool({
      name: "worktree_lane_prepare",
      arguments: {
        device: "d1",
        project: "p1",
        laneId: "laneA",
        expectedHead: head,
        approveLocalGitCheckout: true,
      },
    }),
  );
  assert.notEqual(fs.realpathSync(lane.path), fs.realpathSync(root));

  const inLane = content(
    await client.callTool({
      name: "run_quality_gate",
      arguments: {
        device: "d1",
        project: "p1",
        gate: "pwd",
        requestKey: "pwd-lane",
        laneId: "laneA",
      },
    }),
  );
  let laneDone;
  for (let i = 0; i < 30; i++) {
    laneDone = content(
      await client.callTool({
        name: "get_job_status",
        arguments: { device: "d1", project: "p1", job: inLane.id },
      }),
    );
    if (laneDone.state !== "running") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(laneDone.state, "succeeded");
  assert.equal(
    fs.realpathSync(laneDone.output.trim()),
    fs.realpathSync(lane.path),
  );
  assert.notEqual(
    fs.realpathSync(laneDone.output.trim()),
    fs.realpathSync(root),
  );

  const unknownLane = await client.callTool({
    name: "run_quality_gate",
    arguments: {
      device: "d1",
      project: "p1",
      gate: "pwd",
      requestKey: "pwd-missing-lane",
      laneId: "neverPrepared",
    },
  });
  assert.equal(content(unknownLane).error, "WORKTREE_NOT_FOUND");

  // A lane changed by another chat must never silently run user-defined
  // quality gates. The shared checkout remains unaffected.
  fs.writeFileSync(path.join(lane.path, "local-untracked.txt"), "dirty");
  const dirtyLane = await client.callTool({
    name: "run_quality_gate",
    arguments: {
      device: "d1",
      project: "p1",
      gate: "pwd",
      requestKey: "pwd-dirty-lane",
      laneId: "laneA",
    },
  });
  assert.equal(content(dirtyLane).error, "WORKTREE_HAS_UNSAVED_WORK");
});
test("run_project_command with laneId runs the exact profile inside the isolated worktree", async (t) => {
  const { client, root } = await setup(t);
  const { execFileSync } = await import("node:child_process");
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["add", "hello.txt"], { cwd: root, stdio: "pipe" });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "initial",
    ],
    { cwd: root, stdio: "pipe" },
  );
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root })
    .toString()
    .trim();
  const finish = async (job) => {
    let done = job;
    for (let i = 0; i < 40 && done.state === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      done = content(
        await client.callTool({
          name: "get_job_status",
          arguments: { device: "d1", project: "p1", job: job.id },
        }),
      );
    }
    return done;
  };
  const cwdOf = (output) =>
    fs.realpathSync(/^cwd=(.+)$/m.exec(output)[1].trim());

  const lane = content(
    await client.callTool({
      name: "worktree_lane_prepare",
      arguments: {
        device: "d1",
        project: "p1",
        laneId: "buildLane",
        expectedHead: head,
        approveLocalGitCheckout: true,
      },
    }),
  );
  const run = (requestKey, laneId) =>
    client.callTool({
      name: "run_project_command",
      arguments: {
        device: "d1",
        project: "p1",
        command: "build_echo",
        variant: "default",
        requestKey,
        ...(laneId !== undefined ? { laneId } : {}),
      },
    });

  const shared = await finish(content(await run("cmd-root")));
  assert.equal(shared.gate, "command:build_echo:default:build");
  assert.equal(cwdOf(shared.output), fs.realpathSync(root));

  const started = content(await run("cmd-lane", "buildLane"));
  assert.equal(started.gate, "command:build_echo:default:build@buildLane");
  const inLane = await finish(started);
  assert.equal(inLane.state, "succeeded");
  assert.equal(cwdOf(inLane.output), fs.realpathSync(lane.path));
  assert.notEqual(cwdOf(inLane.output), fs.realpathSync(root));
  assert.match(inLane.output, /token=\[REDACTED\]/);

  // Retries stay idempotent per requestKey inside the lane.
  assert.equal(content(await run("cmd-lane", "buildLane")).id, started.id);

  const missing = await run("cmd-missing-lane", "neverPrepared");
  assert.equal(missing.isError, true);
  assert.equal(content(missing).error, "WORKTREE_NOT_FOUND");

  // A lane id can never smuggle a path or traversal into the job cwd.
  const traversal = await run("cmd-traversal", "../outside");
  assert.equal(traversal.isError, true);
});
test("fixed Main Platform UI CI auto-creates a private exact-HEAD lane with limited client args", async (t) => {
  const { client, root } = await setup(t, { includeMainPlatformCi: true });
  const { execFileSync } = await import("node:child_process");
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString().trim();
  git("init", "-q");
  git("add", "hello.txt");
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "initial",
    ],
    { cwd: root, stdio: "pipe" },
  );
  const head = git("rev-parse", "HEAD");
  fs.writeFileSync(path.join(root, "untracked-owner-work.txt"), "PRESERVE");

  // This is the four-argument shape exposed to some installed ChatGPT clients.
  const args = {
    device: "d1",
    project: "p1",
    command: "main_platform_ui_ci",
    variant: "check",
    requestKey: "main-platform-safe-lane-1",
  };
  const started = content(
    await client.callTool({
      name: "run_project_command",
      arguments: args,
    }),
  );
  assert.equal(started.state, "running");
  assert.match(started.gate, /@mainplatform_ci_[a-f0-9]{12}#[a-f0-9]{40}$/);
  assert.ok(started.gate.endsWith(head));

  let done = started;
  for (let i = 0; i < 80 && ["running", "queued"].includes(done.state); i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    done = content(
      await client.callTool({
        name: "get_job_status",
        arguments: { device: "d1", project: "p1", job: started.id },
      }),
    );
  }
  assert.equal(done.state, "succeeded");
  const match = /^CI_CWD=(.+)$/m.exec(done.output);
  assert.ok(match, "CI output must expose the isolated cwd");
  const cwd = fs.realpathSync(match[1].trim());
  assert.notEqual(cwd, fs.realpathSync(root));
  assert.equal(
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
    }).trim(),
    head,
  );
  assert.equal(
    fs.readFileSync(path.join(root, "untracked-owner-work.txt"), "utf8"),
    "PRESERVE",
  );
  assert.equal(
    git("status", "--porcelain").trim(),
    "?? untracked-owner-work.txt",
  );
  assert.equal(
    content(
      await client.callTool({
        name: "run_project_command",
        arguments: args,
      }),
    ).id,
    started.id,
  );

  // Never silently build from a dirty private lane.
  fs.writeFileSync(path.join(cwd, "unsaved-lane-file.txt"), "UNSAVED");
  const blocked = await client.callTool({
    name: "run_project_command",
    arguments: { ...args, requestKey: "main-platform-safe-lane-2" },
  });
  assert.equal(blocked.isError, true);
  assert.equal(content(blocked).error, "WORKTREE_HAS_UNSAVED_WORK");
  assert.equal(
    fs.readFileSync(path.join(cwd, "unsaved-lane-file.txt"), "utf8"),
    "UNSAVED",
  );
});

test("unauthenticated requests fail before MCP handling", async (t) => {
  const { gw } = await setup(t);
  const r = await fetch(gw.url + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(r.status, 401);
});
test("account-authorized devices remain discoverable while offline", async (t) => {
  const gw = await startGateway({
    host: "127.0.0.1",
    port: 0,
    users: [
      {
        id: "u1",
        tenant: "t1",
        tokenHash: digest(userToken),
        devices: { paired: ["project1"] },
        permissions: ["read"],
      },
    ],
    agents: [{ id: "seed", tenant: "t1", tokenHash: digest(agentToken) }],
  });
  const client = new Client({ name: "offline-discovery", version: "1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", gw.url), {
      requestInit: { headers: { Authorization: `Bearer ${userToken}` } },
    }),
  );
  t.after(async () => {
    await client.close();
    await gw.close();
  });

  assert.deepEqual(
    content(await client.callTool({ name: "list_devices", arguments: {} }))
      .devices,
    [{ id: "paired", projects: ["project1"], online: false }],
  );
});

test("cross-tenant device listing is empty and calls are denied", async (t) => {
  const { gw } = await setup(t);
  const client = new Client({ name: "other", version: "1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", gw.url), {
      requestInit: { headers: { Authorization: `Bearer ${otherToken}` } },
    }),
  );
  t.after(() => client.close());
  assert.deepEqual(
    content(await client.callTool({ name: "list_devices", arguments: {} }))
      .devices,
    [],
  );
  const r = await client.callTool({
    name: "read_file",
    arguments: { device: "d1", project: "p1", path: "hello.txt" },
  });
  assert.equal(r.isError, true);
  assert.equal(content(r).error, "ACCESS_DENIED");
});
test("unauthorized projects and paths return structured errors", async (t) => {
  const { client } = await setup(t);
  for (const [project, file, error] of [
    ["other", "hello.txt", "ACCESS_DENIED"],
    ["p1", "../hello.txt", "INVALID_PATH"],
    ["p1", ".env", "PATH_DENIED"],
  ]) {
    const r = await client.callTool({
      name: "read_file",
      arguments: { device: "d1", project, path: file },
    });
    assert.equal(content(r).error, error);
  }
});
test("agent route rejects user credential and malicious Origin", async (t) => {
  const { gw } = await setup(t);
  assert.equal(
    (
      await fetch(gw.url + "/agent/poll", {
        method: "POST",
        headers: {
          authorization: `Bearer ${userToken}`,
          "content-type": "application/json",
        },
        body: "{}",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await fetch(gw.url + "/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${userToken}`,
          origin: "https://evil.test",
          "content-type": "application/json",
        },
        body: "{}",
      })
    ).status,
    403,
  );
});
test("redacted files cannot be overwritten with redacted placeholders", async (t) => {
  const { client, root } = await setup(t);
  fs.writeFileSync(
    path.join(root, "settings.txt"),
    "api_key=never-share-this-value",
  );
  const args = { device: "d1", project: "p1", path: "settings.txt" };
  const r = content(
    await client.callTool({ name: "read_file", arguments: args }),
  );
  assert.ok(!r.content.includes("never-share"));
  assert.equal(r.redacted, true);
  const write = await client.callTool({
    name: "write_file",
    arguments: { ...args, content: r.content, expectedHash: r.sha256 },
  });
  assert.equal(content(write).error, "SENSITIVE_CONTENT_PROTECTED");
  assert.match(
    fs.readFileSync(path.join(root, "settings.txt"), "utf8"),
    /never-share/,
  );
});
test("Git status cannot discover a repository above authorized project root", async (t) => {
  const { client, root } = await setup(t);
  const { execFileSync } = await import("node:child_process");
  execFileSync("git", ["init"], { cwd: path.dirname(root), stdio: "pipe" });
  fs.writeFileSync(
    path.join(path.dirname(root), "outside-customer-file.txt"),
    "private",
  );
  const result = await client.callTool({
    name: "git_status",
    arguments: { device: "d1", project: "p1" },
  });
  assert.equal(content(result).error, "GIT_ROOT_OUTSIDE_PROJECT");
  assert.ok(!JSON.stringify(result).includes("outside-customer-file"));
});
test("signed entitlement file must remain outside project roots", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-license-boundary-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "project");
  fs.mkdirSync(root);
  const tokenFile = path.join(root, "license.jws");
  fs.writeFileSync(tokenFile, "not-a-real-license");
  let service;
  try {
    await assert.rejects(async () => {
      service = await startAgent({
        gateway: "http://127.0.0.1:1",
        token: "a".repeat(48),
        id: "d1",
        tenant: "t1",
        stateDir: path.join(dir, "state"),
        projects: [{ id: "p1", root }],
        license: { mode: "signed", tokenFile, keys: {} },
      });
    }, /LICENSE_INSIDE_PROJECT/);
  } finally {
    if (service) await service.close();
  }
});

test("dynamically enrolled agent introspects once then serves MCP tools from cache", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-dynamic-agent-"));
  const root = path.join(dir, "project");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "hello.txt"), "dynamic");
  const dynamicToken = "d".repeat(48);
  const seedToken = "s".repeat(48);
  const originalFetch = globalThis.fetch;
  let introspections = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (
      String(url) ===
      "https://platform.example/api/codebridge/v1/device-credentials/introspect"
    ) {
      introspections++;
      assert.equal(options.headers.authorization, `Bearer ${dynamicToken}`);
      return Response.json({
        active: true,
        device_id: "dyn1",
        tenant_id: "t1",
        projects: ["p1"],
        permissions: ["read", "write", "execute"],
      });
    }
    return originalFetch(url, options);
  });

  const gw = await startGateway({
    host: "127.0.0.1",
    port: 0,
    users: [
      {
        id: "u1",
        tenant: "t1",
        tokenHash: digest(userToken),
        devices: { dyn1: ["p1"] },
        permissions: ["read", "write", "execute"],
      },
    ],
    agents: [{ id: "seed", tenant: "t1", tokenHash: digest(seedToken) }],
    agentIntrospection: {
      endpoint:
        "https://platform.example/api/codebridge/v1/device-credentials/introspect",
      cacheSeconds: 60,
    },
  });
  const agent = await startAgent({
    gateway: gw.url,
    token: dynamicToken,
    id: "dyn1",
    tenant: "t1",
    stateDir: path.join(dir, "state"),
    pollMs: 10,
    projects: [{ id: "p1", root, writable: true, gates: {} }],
    license: { mode: "free" },
  });
  const client = new Client({ name: "dynamic-test", version: "1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", gw.url), {
      requestInit: { headers: { Authorization: `Bearer ${userToken}` } },
    }),
  );
  t.after(async () => {
    await client.close();
    await agent.close();
    await gw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const devices = content(
    await client.callTool({ name: "list_devices", arguments: {} }),
  ).devices;
  assert.deepEqual(devices.find((device) => device.id === "dyn1")?.projects, [
    "p1",
  ]);
  const read = content(
    await client.callTool({
      name: "read_file",
      arguments: { device: "dyn1", project: "p1", path: "hello.txt" },
    }),
  );
  assert.equal(read.content, "dynamic");
  assert.equal(introspections, 1);
});

test("MCP server defaults to the pinned icon and honors custom icon override", async (t) => {
  const { client: defaultClient } = await setup(t);
  const defaultServer = defaultClient.getServerVersion();
  assert.deepEqual(defaultServer?.icons, [
    { src: APPROVED_ICON_URL, mimeType: "image/png" },
  ]);
  const defaultTools = await defaultClient.listTools();
  assert.ok(defaultTools.tools.length > 0);
  assert.equal(
    defaultTools.tools.find((tool) => tool.name === "chat_workspace_open")
      ?.inputSchema?.additionalProperties,
    false,
    "the unprotected gateway must advertise the same closed input contract as OAuth",
  );
  assert.ok(
    defaultTools.tools.every(
      (tool) =>
        tool.icons[0].mimeType === "image/png" &&
        (tool.icons[0].src === APPROVED_ICON_URL ||
          tool.icons[0].src.startsWith("data:image/png;base64,")),
    ),
    "non-OAuth catalog advertises bounded category or brand icons",
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-icon-"));
  const root = path.join(dir, "project");
  fs.mkdirSync(root);
  const gw = await startGateway({
    host: "127.0.0.1",
    port: 0,
    iconUrl: "https://kmjtechno.com/assets/kmj-codebridge-icon.png",
    users: [
      {
        id: "u1",
        tenant: "t1",
        tokenHash: digest(userToken),
        devices: { d1: ["p1"] },
        permissions: ["read"],
      },
    ],
    agents: [{ id: "d1", tenant: "t1", tokenHash: digest(agentToken) }],
  });
  const client = new Client({ name: "icon-test", version: "1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", gw.url), {
      requestInit: { headers: { Authorization: `Bearer ${userToken}` } },
    }),
  );
  t.after(async () => {
    await client.close();
    await gw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const server = client.getServerVersion();
  assert.deepEqual(server?.icons, [
    {
      src: "https://kmjtechno.com/assets/kmj-codebridge-icon.png",
      mimeType: "image/png",
    },
  ]);
  // The tools/list override advertises icons on every path; the hosted
  // OAuth variant is additionally verified in auth.test.js.
  const advertisedTools = await client.listTools();
  assert.ok(advertisedTools.tools.length >= 10);
  assert.equal(
    advertisedTools.tools.find((tool) => tool.name === "chat_workspace_open")
      ?.inputSchema?.additionalProperties,
    false,
  );
  assert.ok(
    advertisedTools.tools.every(
      (tool) => JSON.stringify(tool.icons) === JSON.stringify(server?.icons),
    ),
  );
});

test("agent-configured jobArchiveMaxEntries actually bounds the live job archive (issue #186)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-archive-cfg-"));
  const root = path.join(dir, "project");
  fs.mkdirSync(root);
  const gw = await startGateway({
    host: "127.0.0.1",
    port: 0,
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
  });
  const agent = await startAgent({
    gateway: gw.url,
    token: agentToken,
    id: "d1",
    tenant: "t1",
    stateDir: path.join(dir, "state"),
    pollMs: 10,
    jobArchiveMaxEntries: 7,
    projects: [{ id: "p1", root, writable: true, gates: {}, commands: {} }],
    license: { mode: "free" },
  });
  const client = new Client({ name: "test", version: "1.0" });
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", gw.url), {
    requestInit: { headers: { Authorization: `Bearer ${userToken}` } },
  });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
    await agent.close();
    await gw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const capacity = content(
    await client.callTool({
      name: "execution_capacity",
      arguments: { device: "d1", project: "p1" },
    }),
  );
  // Proves src/agent.js actually wires agentSchema's jobArchiveMaxEntries
  // into the JobRunner it constructs, not just that the schema parses it.
  assert.equal(capacity.archiveLimit, 7);
  assert.equal(capacity.archiveUsed, 0);
  assert.equal(capacity.archiveRemaining, 7);
});
test("gateway configuration rejects a local/loopback icon URL", async () => {
  const { gatewaySchema } = await import("../src/config.js");
  assert.throws(() =>
    gatewaySchema.parse({
      users: [
        {
          id: "u1",
          tenant: "t1",
          tokenHash: digest(userToken),
          devices: {},
          permissions: ["read"],
        },
      ],
      agents: [{ id: "d1", tenant: "t1", tokenHash: digest(agentToken) }],
      iconUrl: "https://127.0.0.1/icon.png",
    }),
  );
});

test("status progress is request scoped and JSON remains the default", async (t) => {
  const { gw } = await setup(t);
  const call = (
    project,
    token,
    bearer = userToken,
    name = "render_codebridge_status",
  ) =>
    fetch(gw.url + "/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + bearer,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 73,
        method: "tools/call",
        params: {
          name,
          arguments: { device: "d1", project },
          ...(token === undefined ? {} : { _meta: { progressToken: token } }),
        },
      }),
    });
  const streamed = await call("p1", "status-progress");
  assert.equal(streamed.status, 200);
  assert.match(streamed.headers.get("content-type"), /text\/event-stream/);
  const raw = await streamed.text();
  const messages = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:") && line.slice(5).trim())
    .map((line) => JSON.parse(line.slice(5)));
  const updates = messages.filter(
    (message) => message.method === "notifications/progress",
  );
  assert.deepEqual(
    updates.map((message) => message.params.progress),
    [1, 2],
  );
  assert.ok(
    updates.every(
      (message) => message.params.progressToken === "status-progress",
    ),
  );
  const final = messages.at(-1);
  assert.equal(final.id, 73);
  assert.equal(final.result.structuredContent.project, "p1");
  const plain = await call("p1");
  assert.match(plain.headers.get("content-type"), /application\/json/);
  assert.equal((await plain.json()).result.structuredContent.project, "p1");
  const denied = await call("p1", "denied", otherToken);
  assert.match(denied.headers.get("content-type"), /application\/json/);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.result.isError, true);
  const coding = await call("p1", 0, userToken, "fast_context");
  assert.match(coding.headers.get("content-type"), /text\/event-stream/);
  const codingEvents = (await coding.text())
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:") && line.slice(5).trim())
    .map((line) => JSON.parse(line.slice(5)));
  assert.equal(codingEvents.at(-1).id, 73);
  assert.equal(
    codingEvents.filter((event) => event.method === "notifications/progress")
      .length,
    2,
  );
});
