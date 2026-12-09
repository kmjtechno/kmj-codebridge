import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("Elite Mail signed Supervisor installer contract", (t) => {
  if (process.platform !== "linux") return t.skip("Linux owner-host installer");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_owner_install_elite_mail_supervisor.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
