import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test(
  "AutoOps fixed dispatch Python policies and real Unix peer identity",
  { skip: process.platform !== "linux" },
  () => {
    const r = spawnSync(
      "python3",
      [
        "-I",
        "-B",
        "-m",
        "unittest",
        "discover",
        "-s",
        "scripts/autoops",
        "-p",
        "test_*.py",
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    assert.equal(r.status, 0, r.stdout + "\n" + r.stderr);
    assert.match(r.stderr, /Ran 19 tests/);
    assert.match(r.stderr, /^OK(?: \(skipped=1\))?$/m);
  },
);
