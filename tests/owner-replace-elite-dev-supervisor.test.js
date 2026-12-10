import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("Elite dev Supervisor replacement retains exact rollback and drain guards", (t) => {
  if (process.platform !== "linux") return t.skip("Linux owner-host candidate");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_owner_replace_elite_dev_supervisor.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
