import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const script = "scripts/autoops/owner_bootstrap.py";

test(
  "AutoOps fixed maintenance source contract",
  { skip: process.platform !== "linux" },
  () => {
    const r = spawnSync("python3", ["-I", "-B", script, "--self-test"], {
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /AUTOOPS_SOURCE_SELF_TEST=PASS/);
  },
);
