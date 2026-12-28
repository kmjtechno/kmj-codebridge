import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { startGateway } from "../src/gateway.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const key = () => randomBytes(32).toString("hex");
const gate = async (first, second) =>
  startGateway({
    host: "127.0.0.1",
    port: 0,
    users: [
      {
        id: "one",
        tenant: "ta",
        tokenHash: hash(first),
        devices: { da: ["pa"] },
        permissions: ["read"],
      },
      {
        id: "two",
        tenant: "tb",
        tokenHash: hash(second),
        devices: { db: ["pb"] },
        permissions: ["read"],
      },
    ],
    agents: [
      { id: "da", tenant: "ta", tokenHash: hash(key()) },
      { id: "db", tenant: "tb", tokenHash: hash(key()) },
    ],
  });
async function connected(gateway, secret, header) {
  const c = new Client({ name: "codebridge-qa", version: "1.0.0" });
  const url = new URL(
    header ? "/mcp" : "/mcp?profile=engineering",
    gateway.url,
  );
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: {
      headers: {
        authorization: "Bearer " + secret,
        ...(header ? { "X-MCP-Toolsets": "engineering" } : {}),
      },
    },
  });
  try {
    await c.connect(transport);
    const { tools } = await c.listTools();
    assert.equal(tools.length, 20);
    assert.equal(new Set(tools.map((t) => t.name)).size, 20);
    assert(tools.every((t) => t.description.startsWith("Use this when ")));
    assert(
      !tools.some((t) => /^(?:supervisor_|freellmapi_|github_)/.test(t.name)),
    );
    const result = await c.callTool({ name: "list_devices", arguments: {} });
    assert(!result.isError);
    const value = JSON.parse(result.content[0].text);
    return {
      catalog: tools.map((t) => t.name).sort(),
      devices: value.devices.map((d) => d.id),
    };
  } finally {
    await c.close();
  }
}
test(
  "engineering SDK sessions preserve tenant isolation and reject retired credentials after rotation",
  { timeout: 20000 },
  async () => {
    const first = key(),
      second = key(),
      replacement = key();
    let gateway = await gate(first, second);
    try {
      const [a, b] = await Promise.all([
        connected(gateway, first, false),
        connected(gateway, second, true),
      ]);
      assert.deepEqual(a.catalog, b.catalog);
      assert.deepEqual(a.devices, ["da"]);
      assert.deepEqual(b.devices, ["db"]);
    } finally {
      await gateway.close();
    }
    gateway = await gate(replacement, second);
    try {
      const denial = await fetch(
        new URL("/mcp?profile=engineering", gateway.url),
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + first,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "list_devices", arguments: {} },
          }),
        },
      );
      assert.equal(denial.status, 401);
      await denial.text();
      assert.deepEqual((await connected(gateway, replacement, true)).devices, [
        "da",
      ]);
    } finally {
      await gateway.close();
    }
  },
);
