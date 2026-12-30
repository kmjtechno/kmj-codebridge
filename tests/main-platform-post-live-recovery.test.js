import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test(
  "post-live recovery binding and guards fail closed without any host action",
  { skip: process.platform === "win32" },
  () => {
    const result = spawnSync(
      "python3",
      [
        "-I",
        "-B",
        "-c",
        `import json
import runpy
from types import SimpleNamespace
m = runpy.run_path("scripts/production/elite_post_live_isolated_recovery.py")
good = {"schema":"kmj.elite.post-live-recovery-binding.v1",
        "liveSha":"a"*40,"predecessorSha":"b"*40,"backupSha256":"c"*64}
def blocked(f):
    try: f()
    except ValueError: return
    raise AssertionError("expected fail closed")
parse = lambda x: m["binding"](json.dumps(x).encode())
assert parse(good) == good
for bad in ({}, {**good, "approval":True}, {**good,"liveSha":"a"*12},
            {**good,"predecessorSha":"a"*12+"d"*28}, {**good,"backupSha256":"!"*64}):
    blocked(lambda: parse(bad))
blocked(lambda: m["binding"](b'{"schema":1,"schema":2}'))

def scenario(mode):
    calls = []
    state = {"scope":("platform-"+"a"*12, "stage"), "digest":"c"*64}
    def scope(live, previous):
        assert (live,previous) == ("a"*40,"b"*40)
        if mode == "no-live": raise ValueError("unverified exact live release")
        return state["scope"]
    def witness(live, previous):
        if mode == "no-witness": raise ValueError("missing historic witness")
        return "d"*64 if mode == "wrong-witness" else state["digest"]
    def restore(live, previous, digest, guard):
        calls.append("restore")
        guard()
        if mode == "live-drift": state["scope"] = ("platform-"+"d"*12, "stage")
        if mode == "stage-drift": state["scope"] = (state["scope"][0], "changed")
        if mode == "witness-drift": state["digest"] = "d"*64
        if mode == "restore-failure": raise ValueError("restore failure")
        guard()
        calls.append("complete")
    fn = lambda: m["coordinate"](good, SimpleNamespace(
        scope=scope,witness=witness,restore=restore))
    if mode == "success": fn()
    else: blocked(fn)
    return calls
assert scenario("success") == ["restore", "complete"]
for mode in ("no-live", "no-witness", "wrong-witness"):
    assert scenario(mode) == []
for mode in ("live-drift", "stage-drift", "witness-drift", "restore-failure"):
    assert scenario(mode) == ["restore"]
`,
      ],
      { encoding: "utf8", timeout: 5000 },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);
