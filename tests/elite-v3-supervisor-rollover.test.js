import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("repeatable signed V3 Supervisor rollover guards", (t) => {
  if (process.platform !== "linux")
    return t.skip("Linux-specific owner operation");
  const run = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_v3_supervisor_rollover.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
