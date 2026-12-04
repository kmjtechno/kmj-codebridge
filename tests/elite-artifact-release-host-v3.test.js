import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

test("V3 host publication, restart recovery, drain and durability regressions", (t) => {
  if (process.platform !== "linux") return t.skip("Linux owner-host adapter");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_artifact_release_v3.py"],
    {
      encoding: "utf8",
      timeout: 30000,
    },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("V3 installer migration and rollback survive write and fsync faults", (t) => {
  if (process.platform !== "linux") return t.skip("Linux owner-host installer");
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_artifact_install_v3.py"],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("V3 installer source pins match every installed dependency", () => {
  const installer = fs.readFileSync(
    "scripts/production/owner_install_elite_artifact_release_v3.py",
    "utf8",
  );
  const section = installer.split("FILES = {")[1]?.split("\n}")[0];
  assert.ok(section, "versioned installer must include compiled source pins");
  const pins = [...section.matchAll(/"([^"\n]+)":\s*"([a-f0-9]{64})"/g)];
  assert.ok(pins.length >= 16);
  for (const [, file, expected] of pins) {
    const actual = createHash("sha256")
      .update(fs.readFileSync(file))
      .digest("hex");
    assert.equal(actual, expected, file);
  }
});
