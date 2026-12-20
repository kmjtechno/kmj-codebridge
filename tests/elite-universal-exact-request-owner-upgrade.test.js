import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("Elite exact V3 request protected migration, backup and rollback", (t) => {
  if (process.platform !== "linux") return t.skip("Linux-only host migration");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_universal_exact_request_owner_upgrade.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
