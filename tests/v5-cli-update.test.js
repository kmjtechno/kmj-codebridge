import test from "node:test";
import assert from "node:assert/strict";
import { runV5Cli } from "../src/v5-cli.js";
import { DEFAULT_UPDATE_FEED_URL } from "../src/v5-updater.js";

test("v5 CLI help lists the update command", async () => {
  const logs = [];
  const res = await runV5Cli(["--help"], { log: (l) => logs.push(l) });
  assert.equal(res.ok, true);
  assert.match(res.usage, /codebridge update/);
});

test("v5 CLI update --check runs dry-run signed update check against default feed", async () => {
  const logs = [];
  let captured = null;
  const res = await runV5Cli(["update", "--check"], {
    log: (l) => logs.push(l),
    runSelfUpdate: async (opts) => {
      captured = opts;
      return { ok: true, action: "update_available", version: "5.1.0" };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.command, "update");
  assert.equal(res.dryRun, true);
  assert.equal(res.feedUrl, DEFAULT_UPDATE_FEED_URL);
  assert.equal(captured.dryRun, true);
  assert.equal(captured.feedUrl, DEFAULT_UPDATE_FEED_URL);
  assert.match(logs.join("\n"), /update_available \(v5\.1\.0\)/);
});

test("v5 CLI update --feed rejects insecure HTTP feed URL fail-closed", async () => {
  const logs = [];
  const res = await runV5Cli(
    ["update", "--check", "--feed", "http://evil.invalid/release.json"],
    { log: (l) => logs.push(l) },
  );
  assert.equal(res.ok, false);
  assert.equal(res.action, "unsafe_feed_url");
});
