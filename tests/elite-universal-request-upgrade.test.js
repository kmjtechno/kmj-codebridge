import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("Universal release atomic dispatcher successor installation", (t) => {
  if (process.platform !== "linux") return t.skip("Linux owner-host candidate");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_universal_request_upgrade.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
