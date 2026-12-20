import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("lossless detached worktree retirement retains owner data", (t) => {
  if (process.platform !== "linux" || process.getuid() === 0)
    return t.skip("Nonroot Linux Git transaction");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_lossless_worktree_retirement.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
