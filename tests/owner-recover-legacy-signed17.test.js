import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("legacy signed17 owner recovery preserves the running release and rejects uncertain changes", () => {
  const result = spawnSync(
    "python3",
    [
      "-I",
      "-B",
      "-m",
      "unittest",
      "discover",
      "-s",
      "tests",
      "-p",
      "test_owner_recover_legacy_signed17.py",
      "-v",
    ],
    {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  assert.ifError(result.error);
  assert.equal(result.signal, null, output);
  assert.equal(result.status, 0, output);
  assert.match(output, /Ran [1-9][0-9]* tests? in /);
  assert.match(output, /\bOK\b/);
});
