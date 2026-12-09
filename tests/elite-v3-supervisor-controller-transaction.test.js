import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("V3 supervisor controller durable replacement and rollback", (t) => {
  if (process.platform !== "linux") return t.skip("Linux controller candidate");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_v3_supervisor_controller_transaction.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
