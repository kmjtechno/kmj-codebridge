import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";

test(
  "ELITE V3 exact seq175 reconciliation tests pass without host mutation",
  { skip: process.platform !== "linux" },
  () => {
    const testScript = path.resolve("tests/test_v3_seq175_reconcile.py");
    const run = spawnSync("python3", ["-I", "-B", testScript], {
      encoding: "utf8",
      timeout: 20000,
      shell: false,
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  },
);
