import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

for (const [pattern, count] of [
  ["test_main_prepare_reconciliation_20261215.py", 8],
  ["test_main_prepare_disposition_auth.py", 19],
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
