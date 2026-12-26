import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveWorkspaceTarget,
  formatConciseResponse,
} from "../src/workspace-aliases.js";
import {
  resolveReadFacade,
  resolveEditFacade,
  resolveWorkspaceFacade,
} from "../src/core-facades.js";

test("resolveWorkspaceTarget fills defaults and resolves aliases without overriding explicit device", () => {
  const defaults = {
    device: "kmj-codebridge-elite",
    project: "kmj-codebridge",
  };
  const resolvedDefault = resolveWorkspaceTarget(
    { path: "README.md" },
    { defaults },
  );
  assert.equal(resolvedDefault.device, "kmj-codebridge-elite");
  assert.equal(resolvedDefault.project, "kmj-codebridge");

  const resolvedAlias = resolveWorkspaceTarget(
    { project: "Main Platform", path: "index.php" },
    { defaults },
  );
  assert.equal(resolvedAlias.project, "kmj-main-platform");
  assert.equal(resolvedAlias.device, "kmj-codebridge-elite");

  const explicitDevice = resolveWorkspaceTarget(
    { device: "desktop-5fvjmet", project: "kristi" },
    { defaults },
  );
  assert.equal(explicitDevice.device, "desktop-5fvjmet");
  assert.equal(explicitDevice.project, "kmj-kristi-mobile");
});

test("formatConciseResponse strips empty fields and truncates large arrays in concise mode", () => {
  const raw = {
    ok: true,
    empty: "",
    missing: null,
    emptyList: [],
    items: Array.from({ length: 30 }, (_, i) => i),
  };
  const concise = formatConciseResponse(raw, "concise", 5);
  assert.equal(concise.ok, true);
  assert.equal("empty" in concise, false);
  assert.equal("missing" in concise, false);
  assert.equal("emptyList" in concise, false);
  assert.equal(concise.items.truncated, true);
  assert.equal(concise.items.totalCount, 30);
  assert.equal(concise.items.items.length, 5);

  const detailed = formatConciseResponse(raw, "detailed", 5);
  assert.equal(detailed, raw);
});

test("unified core facades map read, edit, and workspace intents deterministically", () => {
  assert.equal(
    resolveReadFacade({ device: "d", project: "p", files: [{ path: "a.js" }] })
      .tool,
    "read_files_batch",
  );
  assert.equal(
    resolveReadFacade({
      device: "d",
      project: "p",
      path: "a.js",
      tailLines: 20,
    }).tool,
    "read_file_tail",
  );
  assert.equal(
    resolveReadFacade({
      device: "d",
      project: "p",
      path: "a.js",
      startLine: 10,
    }).tool,
    "read_file_range",
  );
  assert.equal(
    resolveReadFacade({ device: "d", project: "p", path: "a.js" }).tool,
    "read_file",
  );

  assert.equal(
    resolveEditFacade({
      device: "d",
      project: "p",
      changes: [{ path: "a.js", content: "x", expectedHash: null }],
    }).tool,
    "write_files_atomic",
  );
  assert.equal(
    resolveEditFacade({
      device: "d",
      project: "p",
      path: "a.js",
      oldText: "a",
      newText: "b",
      expectedHash: "0".repeat(64),
    }).tool,
    "edit_file",
  );
  assert.equal(
    resolveEditFacade({
      device: "d",
      project: "p",
      path: "a.js",
      content: "x",
      previewOnly: true,
    }).tool,
    "preview_file",
  );

  assert.equal(resolveWorkspaceFacade({}).tool, "fleet_overview");
  assert.equal(
    resolveWorkspaceFacade({ device: "d", project: "p", mode: "snapshot" })
      .tool,
    "project_snapshot",
  );
  assert.equal(
    resolveWorkspaceFacade({
      device: "d",
      project: "p",
      lane: "codebridge-24x7",
    }).tool,
    "chat_workspace_open",
  );
});
