import test from "node:test";
import assert from "node:assert/strict";
import {
  CODEBRIDGE_MCP_INSTRUCTIONS,
  CORE_PROFILE_TOOLS,
  ONEOFF_PR_TOOLS,
  RETIRED_TOOLS,
  filterToolsByProfiles,
  resolveMcpToolsets,
  resolveWorkspaceDefaults,
  toolAnnotationsFor,
} from "../src/mcp-profiles.js";

test("CODEBRIDGE_MCP_INSTRUCTIONS enables zero-mention routing concisely", () => {
  assert.ok(CODEBRIDGE_MCP_INSTRUCTIONS.length > 100);
  assert.ok(CODEBRIDGE_MCP_INSTRUCTIONS.length < 1200);
  assert.match(
    CODEBRIDGE_MCP_INSTRUCTIONS,
    /without waiting for them to name CodeBridge/i,
  );
  assert.match(CODEBRIDGE_MCP_INSTRUCTIONS, /verified tool receipts/i);
});

test("core profile stays <= 20 tools and excludes retired and one-off PR tools", () => {
  assert.ok(CORE_PROFILE_TOOLS.size <= 20);
  for (const name of RETIRED_TOOLS) {
    assert.equal(CORE_PROFILE_TOOLS.has(name), false);
  }
  for (const name of ONEOFF_PR_TOOLS) {
    assert.equal(CORE_PROFILE_TOOLS.has(name), false);
  }
});

test("resolveMcpToolsets supports query profile, comma toolsets, header, and rejects invalid", () => {
  assert.deepEqual(resolveMcpToolsets("/mcp"), {
    ok: true,
    profiles: ["active"],
    cacheKey: "active",
  });
  assert.deepEqual(resolveMcpToolsets("/mcp?profile=core"), {
    ok: true,
    profiles: ["core"],
    cacheKey: "core",
  });
  assert.deepEqual(resolveMcpToolsets("/mcp?toolsets=github,core"), {
    ok: true,
    profiles: ["core", "github"],
    cacheKey: "core,github",
  });
  assert.deepEqual(
    resolveMcpToolsets("/mcp", { "x-mcp-toolsets": "ops, core" }),
    {
      ok: true,
      profiles: ["core", "ops"],
      cacheKey: "core,ops",
    },
  );
  const bad = resolveMcpToolsets("/mcp?profile=../secret");
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "INVALID_MCP_PROFILE");
});

test("filterToolsByProfiles filters cleanly while keeping full backward compatible", () => {
  const sample = [
    { name: "read_file" },
    { name: "github_pull_requests" },
    { name: "supervisor_status" },
    { name: "freellmapi_generate" },
    { name: "supervisor_private_pr322_ci_start" },
    { name: "supervisor_main_platform_production_status" },
  ];
  assert.deepEqual(
    filterToolsByProfiles(sample, ["core"]).map((t) => t.name),
    ["read_file"],
  );
  assert.deepEqual(
    filterToolsByProfiles(sample, ["active"]).map((t) => t.name),
    ["read_file", "github_pull_requests", "supervisor_status"],
  );
  assert.equal(filterToolsByProfiles(sample, ["full"]).length, 6);
  assert.deepEqual(
    filterToolsByProfiles(sample, ["ops"]).map((t) => t.name),
    ["supervisor_status", "supervisor_main_platform_production_status"],
  );
});

test("toolAnnotationsFor sets accurate 4-hint metadata without confirmation fatigue", () => {
  const readAnn = toolAnnotationsFor("read_file", {
    title: "Read file",
    access: "read",
  });
  assert.deepEqual(readAnn, {
    title: "Read file",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });

  const additiveAnn = toolAnnotationsFor("compact_session_save", {
    title: "Compact session",
    access: "write",
  });
  assert.equal(additiveAnn.readOnlyHint, false);
  assert.equal(additiveAnn.destructiveHint, false);
  assert.equal(additiveAnn.idempotentHint, true);
  assert.equal(additiveAnn.openWorldHint, false);

  const editAnn = toolAnnotationsFor("edit_file", {
    title: "Edit file",
    access: "write",
  });
  assert.equal(editAnn.destructiveHint, true);
  assert.equal(editAnn.openWorldHint, false);

  const ghAnn = toolAnnotationsFor("github_merge_pull_request", {
    title: "Merge PR",
    access: "write",
  });
  assert.equal(ghAnn.destructiveHint, true);
  assert.equal(ghAnn.openWorldHint, true);
});

test("resolveWorkspaceDefaults fills omitted device/project and resolves aliases without overriding explicit args", () => {
  const defaults = {
    device: "kmj-codebridge-elite",
    project: "kmj-codebridge",
    aliases: {
      "main-platform": {
        device: "kmj-elite-main-platform",
        project: "kmj-main-platform",
      },
    },
  };
  assert.deepEqual(resolveWorkspaceDefaults({ path: "README.md" }, defaults), {
    path: "README.md",
    device: "kmj-codebridge-elite",
    project: "kmj-codebridge",
  });
  assert.deepEqual(
    resolveWorkspaceDefaults({ project: "main-platform" }, defaults),
    {
      device: "kmj-elite-main-platform",
      project: "kmj-main-platform",
    },
  );
  assert.deepEqual(
    resolveWorkspaceDefaults(
      { device: "custom-dev", project: "main-platform" },
      defaults,
    ),
    {
      device: "custom-dev",
      project: "kmj-main-platform",
    },
  );
});
