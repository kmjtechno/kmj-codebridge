import { test } from "node:test";
import assert from "node:assert/strict";
import { startGateway } from "../src/gateway.js";
import { resolveV4ToolCatalog } from "../src/gateway-v4-runtime.js";
import { selectSkillPacks } from "../src/skill-packs.js";
import { selectFabricSkills } from "../src/fabric-skill-workflows.js";
import { readFileSync } from "node:fs";

test("real HTTP profile requests are bounded, share no extra tools and preserve auth", async (t) => {
  const gateway = await startGateway({
    host: "127.0.0.1",
    port: 0,
    users: [
      {
        id: "u1",
        tenant: "t1",
        tokenHash: "a".repeat(64),
        devices: { d1: ["p1"] },
        permissions: ["read"],
      },
    ],
    agents: [{ id: "d1", tenant: "t1", tokenHash: "b".repeat(64) }],
  });
  t.after(() => gateway.close());
  async function request(path, method = "tools/list", headers = {}) {
    return fetch(new URL(path, gateway.url), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method,
        id: 1,
        ...(method === "tools/call"
          ? { params: { name: "list_devices", arguments: {} } }
          : {}),
      }),
    });
  }
  async function catalog(path, headers) {
    const r = await request(path, "tools/list", headers);
    assert.equal(r.status, 200, path);
    let s = await r.text();
    if (s.includes("data: "))
      s = s
        .split("\n")
        .find((l) => l.startsWith("data: "))
        .slice(6);
    return JSON.parse(s).result.tools;
  }
  const tools = await catalog("/mcp?profile=engineering");
  assert.equal(tools.length, 20);
  for (const id of [
    "fast_read_batch",
    "hyperspeed_plan",
    "skill_recommendations",
    "multi_chat_sync",
  ])
    assert(tools.some((t) => t.name === id));
  assert(tools.every((t) => t.description.startsWith("Use this when ")));
  assert.equal((await catalog("/mcp?profile=core")).length, 16);
  assert.equal(
    (await catalog("/mcp", { "X-MCP-Toolsets": "engineering" })).length,
    20,
  );
  assert((await catalog("/mcp")).length > 100);
  for (const path of [
    "/mcp?profile=typo",
    "/mcp?profile=core&profile=full",
    "/mcp?profile=core&toolsets=full",
    "/mcp?profile=",
    "/mcp?profile=core&token=x",
  ])
    assert.equal((await request(path)).status, 400, path);
  assert.equal(
    (await request("/mcp?profile=engineering", "tools/call")).status,
    401,
  );
});
test("equal-size distinct agent capability sets resolve independently", () => {
  const allTools = [{ name: "read_file" }, { name: "git_status" }],
    profileCache = new Map();
  const list = (name) =>
    resolveV4ToolCatalog({
      allTools,
      reqUrl: "/mcp?profile=core",
      profileCache,
      agentSupportedTools: [name],
    }).tools.map((t) => t.name);
  assert.deepEqual(list("read_file"), ["read_file"]);
  assert.deepEqual(list("git_status"), ["git_status"]);
});
for (const [i, example] of JSON.parse(
  readFileSync(new URL("../evals/engineering-intents.json", import.meta.url)),
).entries()) {
  test("multilingual engineering intent " + i, () => {
    const got = [
      ...selectSkillPacks(example.input),
      ...selectFabricSkills(example.input),
    ].map((s) => s.id);
    if (!example.expected.length) assert.deepEqual(got, []);
    for (const id of example.expected)
      assert(got.includes(id), id + " absent from " + got);
  });
}
