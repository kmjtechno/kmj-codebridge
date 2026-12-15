import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

for (const [pattern, count] of [
  ["test_main_prepare_reconciliation_20261215.py", 8],
  ["test_main_prepare_disposition_auth.py", 24],
]) {
  test(
    `historical prepare Linux fixtures: ${pattern}`,
    { skip: process.platform !== "linux" },
    () => {
      const run = spawnSync(
        "python3",
        [
          "-B",
          "-m",
          "unittest",
          "discover",
          "-s",
          "tests",
          "-p",
          pattern,
          "-v",
        ],
        { encoding: "utf8", timeout: 30000 },
      );
      assert.equal(run.status, 0, String(run.stderr || run.error).slice(-4000));
      assert.match(run.stderr, new RegExp(`Ran ${count} tests`));
    },
  );
}

test("historical controller owner installer pins exact reviewed source bytes", () => {
  const root = new URL("../scripts/production/", import.meta.url);
  const installer = readFileSync(
    new URL("owner_upgrade_historical_disposition_controller.py", root),
    "utf8",
  );
  for (const name of [
    "elite_fast_release_v2.py",
    "main_prepare_disposition_auth.py",
    "main_prepare_reconciliation_controller.py",
  ]) {
    const digest = createHash("sha256")
      .update(readFileSync(new URL(name, root)))
      .digest("hex");
    const key =
      name === "elite_fast_release_v2.py" ? "APP" : JSON.stringify(name);
    assert.ok(installer.includes(`${key}: "${digest}"`), name);
  }
});
