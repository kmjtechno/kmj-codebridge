import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("fixed V3 idle broker requires pinned signed helper and never claims RPC LIVE", (t) => {
  if (process.platform !== "linux")
    return t.skip("Linux-specific owner broker source");
  const run = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_owner_v3_supervisor_idle_broker.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
