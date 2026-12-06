import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("V3 enrolled ancestry upgrade exact predecessor qualification", (t) => {
  if (process.platform !== "linux") return t.skip("Linux owner-host adapter");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_artifact_ancestry_upgrade_v3.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
