import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("V3 Supervisor fixed owner idle rollover remains fail-closed", (t) => {
  if (process.platform !== "linux")
    return t.skip("Linux-specific pinned root rollover source");
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const run = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_owner_v3_supervisor_idle_rollover.py"],
    { encoding: "utf8", timeout: 30000, cwd: repo },
  );
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
