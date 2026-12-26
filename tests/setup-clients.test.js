import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildProfileUrl,
  mergeJsonMcpConfig,
  runSetup,
} from "../scripts/setup-clients.mjs";

test("buildProfileUrl attaches ?profile=core and omits query for full", () => {
  assert.equal(
    buildProfileUrl("https://codebridge.kmjtechno.com/mcp", "core"),
    "https://codebridge.kmjtechno.com/mcp?profile=core",
  );
  assert.equal(
    buildProfileUrl("https://codebridge.kmjtechno.com/mcp", "full"),
    "https://codebridge.kmjtechno.com/mcp",
  );
});

test("runSetup preserves existing MCP servers and supports dry-run and apply", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-setup-test-"));
  try {
    const cursorDir = path.join(tmpHome, ".cursor");
    fs.mkdirSync(cursorDir, { recursive: true });
    const cursorFile = path.join(cursorDir, "mcp.json");
    fs.writeFileSync(
      cursorFile,
      JSON.stringify({
        mcpServers: { existing: { url: "https://example.com" } },
      }),
      "utf8",
    );

    const dryResults = runSetup({
      homeDir: tmpHome,
      client: "cursor",
      profile: "core",
      apply: false,
    });
    assert.equal(dryResults.length, 1);
    assert.equal(dryResults[0].applied, false);
    const afterDry = JSON.parse(fs.readFileSync(cursorFile, "utf8"));
    assert.equal(afterDry.mcpServers["kmj-codebridge"], undefined);

    const applyResults = runSetup({
      homeDir: tmpHome,
      client: "cursor",
      profile: "core",
      apply: true,
    });
    assert.equal(applyResults[0].applied, true);
    const afterApply = JSON.parse(fs.readFileSync(cursorFile, "utf8"));
    assert.equal(afterApply.mcpServers.existing.url, "https://example.com");
    assert.equal(
      afterApply.mcpServers["kmj-codebridge"].url,
      "https://codebridge.kmjtechno.com/mcp?profile=core",
    );

    const merged = mergeJsonMcpConfig({}, "claude", {
      type: "http",
      url: "https://codebridge.kmjtechno.com/mcp?profile=core",
    });
    assert.equal(
      merged.mcpServers["kmj-codebridge"].url,
      "https://codebridge.kmjtechno.com/mcp?profile=core",
    );
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
