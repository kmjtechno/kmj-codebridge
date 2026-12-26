import test from "node:test";
import assert from "node:assert/strict";

import {
  applyV4WorkspaceDefaults,
  buildV4ServerInitOptions,
  formatV4ToolResponse,
  resolveV4ToolCatalog,
} from "../src/gateway-v4-runtime.js";
import { CODEBRIDGE_MCP_INSTRUCTIONS } from "../src/mcp-profiles.js";

const SAMPLE_TOOLS = [
  { name: "list_devices", title: "List devices", access: "read" },
  { name: "read_file", title: "Read file", access: "read" },
  { name: "edit_file", title: "Edit file", access: "write" },
  { name: "write_files_atomic", title: "Write batch", access: "write" },
  { name: "local_model_generate", title: "Retired stub", access: "write" },
  {
    name: "supervisor_private_pr322_ci_start",
    title: "PR322 verifier",
    access: "write",
  },
];

test("buildV4ServerInitOptions injects zero-mention instructions without overriding caller instructions", () => {
  const defaulted = buildV4ServerInitOptions({ capabilities: { tools: {} } });
  assert.equal(defaulted.instructions, CODEBRIDGE_MCP_INSTRUCTIONS);
  assert.deepEqual(defaulted.capabilities, { tools: {} });

  const custom = buildV4ServerInitOptions({ instructions: "custom-override" });
  assert.equal(custom.instructions, "custom-override");
});

test("resolveV4ToolCatalog preserves full default on bare /mcp and filters core cleanly", () => {
  const fullResult = resolveV4ToolCatalog({
    allTools: SAMPLE_TOOLS,
    reqUrl: "/mcp",
  });
  assert.equal(fullResult.ok, true);
  assert.deepEqual(fullResult.profiles, ["full"]);
  assert.equal(fullResult.tools.length, SAMPLE_TOOLS.length);

  const coreResult = resolveV4ToolCatalog({
    allTools: SAMPLE_TOOLS,
    reqUrl: "/mcp?profile=core",
    applyAnnotations: true,
  });
  assert.equal(coreResult.ok, true);
  assert.deepEqual(coreResult.profiles, ["core"]);
  const names = coreResult.tools.map((t) => t.name);
  assert.ok(names.includes("read_file"));
  assert.ok(names.includes("write_files_atomic"));
  assert.ok(!names.includes("local_model_generate"));
  assert.ok(!names.includes("supervisor_private_pr322_ci_start"));

  const atomic = coreResult.tools.find((t) => t.name === "write_files_atomic");
  assert.equal(atomic.annotations.destructiveHint, true);

  const invalid = resolveV4ToolCatalog({
    allTools: SAMPLE_TOOLS,
    reqUrl: "/mcp?profile=nonexistent_xyz",
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.tools.length, 0);
});

test("resolveV4ToolCatalog supports capability filtering and profile cache reuse", () => {
  const cache = new Map();
  const first = resolveV4ToolCatalog({
    allTools: SAMPLE_TOOLS,
    reqUrl: "/mcp?profile=core",
    agentSupportedTools: ["list_devices", "read_file"],
    profileCache: cache,
  });
  assert.equal(first.ok, true);
  assert.equal(first.cacheHit, false);
  assert.deepEqual(
    first.tools.map((t) => t.name),
    ["list_devices", "read_file"],
  );

  const second = resolveV4ToolCatalog({
    allTools: SAMPLE_TOOLS,
    reqUrl: "/mcp?profile=core",
    agentSupportedTools: ["list_devices", "read_file"],
    profileCache: cache,
  });
  assert.equal(second.ok, true);
  assert.equal(second.cacheHit, true);
  assert.equal(second.tools.length, 2);
});

test("applyV4WorkspaceDefaults and formatV4ToolResponse resolve aliases and concise output", () => {
  const resolved = applyV4WorkspaceDefaults(
    { project: "codebridge" },
    { defaults: { device: "kmj-codebridge-elite" } },
  );
  assert.equal(resolved.device, "kmj-codebridge-elite");
  assert.equal(resolved.project, "kmj-codebridge");

  const detailed = formatV4ToolResponse({ items: [1, 2, 3] });
  assert.deepEqual(detailed, { items: [1, 2, 3] });

  const concise = formatV4ToolResponse([1, 2, 3, 4], {
    responseFormat: "concise",
    maxArrayItems: 2,
  });
  assert.deepEqual(concise, { items: [1, 2], truncated: true, totalCount: 4 });
});
