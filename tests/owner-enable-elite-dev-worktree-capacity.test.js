import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("Elite dev worktree capacity owner enrollment", (t) => {
  if (process.platform !== "linux") return t.skip("Linux owner-host adapter");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_owner_enable_elite_dev_worktree_capacity.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
