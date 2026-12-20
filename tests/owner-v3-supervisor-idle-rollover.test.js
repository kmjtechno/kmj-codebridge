import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("V3 Supervisor fixed owner idle rollover remains fail-closed", (t) => {
  if (process.platform !== "linux")
    return t.skip("Linux-specific pinned root rollover source");
  const run = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_owner_v3_supervisor_idle_rollover.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
