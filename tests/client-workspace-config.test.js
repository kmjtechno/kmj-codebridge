import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const endpoint = "https://kmjtechno.com/mcp";
const profiles = [
  ["vscode-json", ".vscode", "servers", { type: "http", url: endpoint }],
  ["cursor-json", ".cursor", "mcpServers", { url: endpoint }],
];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-client-workspace-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // macOS temp directories can be aliases; use the actual local directory.
  return fs.realpathSync.native(root);
}

function install(workspace, format, target = endpoint) {
  const run = spawnSync(
    process.execPath,
    [
      "scripts/client-config.js",
      target,
      "--format",
      format,
      "--install-workspace",
      workspace,
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(run.stderr, "");
  return { code: run.status, result: JSON.parse(run.stdout) };
}

test("VS Code and Cursor install only their project-local OAuth configuration", (t) => {
  for (const [format, directory, collection, server] of profiles) {
    const root = fixture(t);
    const first = install(root, format);
    assert.equal(first.code, 0);
    assert.deepEqual(first.result, {
      status: "CREATED",
      file: directory + "/mcp.json",
      oauthRequired: true,
      connectionVerified: false,
      extensionInstalled: false,
    });
    const target = path.join(root, directory, "mcp.json");
    const original = fs.readFileSync(target, "utf8");
    assert.deepEqual(JSON.parse(original), {
      [collection]: { "kmj-codebridge": server },
    });
    assert.deepEqual(fs.readdirSync(root), [directory]);
    assert.deepEqual(fs.readdirSync(path.dirname(target)), ["mcp.json"]);
    const second = install(root, format);
    assert.equal(second.code, 0);
    assert.equal(second.result.status, "ALREADY_CONFIGURED");
    assert.equal(fs.readFileSync(target, "utf8"), original);
  }
});

test("existing matching configuration preserves other servers and all bytes", (t) => {
  for (const [format, directory, collection, server] of profiles) {
    const root = fixture(t);
    fs.mkdirSync(path.join(root, directory));
    const target = path.join(root, directory, "mcp.json");
    const content = JSON.stringify({
      [collection]: {
        "kmj-codebridge": server,
        other: { command: "owner-managed", args: ["private-setting"] },
      },
      settings: { preserve: true },
    });
    fs.writeFileSync(target, content);
    const run = install(root, format);
    assert.equal(run.code, 0);
    assert.equal(run.result.status, "ALREADY_CONFIGURED");
    assert.equal(fs.readFileSync(target, "utf8"), content);
    assert.doesNotMatch(JSON.stringify(run.result), /private-setting/);
  }
});

test("conflicting, malformed and oversized configuration is never overwritten", (t) => {
  for (const content of [
    '{"servers":{"other":{"url":"https://example.invalid/mcp"}}}',
    '{"servers":{"kmj-codebridge":{"url":"https://example.invalid/mcp"}}}',
    "{broken-private-setting",
    "x".repeat(256 * 1024 + 1),
  ]) {
    const root = fixture(t);
    const directory = path.join(root, ".vscode");
    fs.mkdirSync(directory);
    const file = path.join(directory, "mcp.json");
    fs.writeFileSync(file, content);
    const run = install(root, "vscode-json");
    assert.equal(run.code, 1);
    assert.equal(run.result.status, "EXISTING_CONFIG_REVIEW_REQUIRED");
    assert.equal(fs.readFileSync(file, "utf8"), content);
    assert.deepEqual(fs.readdirSync(directory), ["mcp.json"]);
    assert.doesNotMatch(JSON.stringify(run.result), /private-setting/);
  }
});

test("unsupported profiles and foreign endpoints cannot write workspace files", (t) => {
  const root = fixture(t);
  for (const [format, target] of [
    ["jetbrains-json", endpoint],
    ["vscode-json", "https://example.invalid/mcp"],
  ]) {
    const run = install(root, format, target);
    assert.equal(run.code, 1);
    assert.equal(run.result.status, "UNSUPPORTED_WORKSPACE_PROFILE");
  }
  assert.deepEqual(fs.readdirSync(root), []);
});

test("linked configuration directory is rejected without writing outside workspace", (t) => {
  const root = fixture(t);
  const outside = fixture(t);
  fs.symlinkSync(outside, path.join(root, ".vscode"), "junction");
  const run = install(root, "vscode-json");
  assert.equal(run.code, 1);
  assert.equal(run.result.status, "UNSAFE_WORKSPACE");
  assert.deepEqual(fs.readdirSync(outside), []);
});

test(
  "linked existing file is rejected without modifying its target",
  { skip: process.platform === "win32" },
  (t) => {
    const root = fixture(t);
    const outside = fixture(t);
    const target = path.join(outside, "private.json");
    fs.writeFileSync(target, "private");
    const directory = path.join(root, ".cursor");
    fs.mkdirSync(directory);
    fs.symlinkSync(target, path.join(directory, "mcp.json"));
    const run = install(root, "cursor-json");
    assert.equal(run.code, 1);
    assert.equal(run.result.status, "EXISTING_CONFIG_REVIEW_REQUIRED");
    assert.equal(fs.readFileSync(target, "utf8"), "private");
  },
);

test("a missing workspace is not created automatically", (t) => {
  const root = fixture(t);
  const absent = path.join(root, "missing");
  const run = install(absent, "vscode-json");
  assert.equal(run.code, 1);
  assert.equal(run.result.status, "LOCAL_WORKSPACE_UNAVAILABLE");
  assert.equal(fs.existsSync(absent), false);
});
