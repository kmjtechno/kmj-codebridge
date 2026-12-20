import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("Elite dev Supervisor exact runtime replacement plan", (t) => {
  if (process.platform !== "linux") return t.skip("Linux owner-host candidate");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_dev_supervisor_binding_replacement.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
