import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test(
  "fixed stage coordinator rejects drift and suppresses private output",
  {
    skip: process.platform === "win32",
  },
  () => {
    const result = spawnSync(
      "python3",
      [
        "-I",
        "-B",
        "-c",
        String.raw`
import json, runpy
from types import SimpleNamespace
m = runpy.run_path("scripts/production/elite_stage_diagnostic_coordinator.py")
def denied(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError("not denied")
encode = lambda x: json.dumps(x).encode()
identity = {"schema": "kmj.elite.stage-diagnostic-binding.v1",
            "stageSeal": "a"*64, "candidateSeal": "b"*64}
assert m["binding"](encode(identity)) == identity
denied(lambda: m["binding"](encode({**identity, "sha": "c"*40})))
denied(lambda: m["binding"](encode({**identity, "stageSeal": "wrong"})))
denied(lambda: m["parse_json"](b'{"schema":1,"schema":2}'))
manifest = {"stageSha": m["STAGE"], "candidateSha": m["CANDIDATE"],
            "backupSha256": m["BACKUP_DIGEST"], "baselineMigrations": 77,
            "pendingMigrations": 11}
assert m["manifest"](encode(manifest)) == manifest
for k,v in (("stageSha", "x"*40), ("candidateSha", "x"*40),
            ("backupSha256", "x"*64), ("baselineMigrations", 83), ("pendingMigrations", 5)):
    denied(lambda: m["manifest"](encode({**manifest, k: v})))
events = []
deps = SimpleNamespace(scope=lambda: events.append("scope") or "fixed",
                       backup=lambda: events.append("backup") or b"manifest",
                       run=lambda *a: events.append("run") or (0, ("marker",)))
assert m["coordinate"](deps) == (0, ("marker",))
assert events == ["scope", "backup", "scope", "run", "scope", "backup"]
stages = iter(["fixed", "drift"])
denied(lambda: m["coordinate"](SimpleNamespace(scope=lambda: next(stages),
    backup=lambda: b"manifest", run=lambda *_: (_ for _ in ()).throw(AssertionError("run")))))
digests = iter([b"manifest", b"drift"])
denied(lambda: m["coordinate"](SimpleNamespace(scope=lambda: "fixed",
    backup=lambda: next(digests), run=lambda *_: (0, ()))))
lines = (b"NEW_MIGRATIONS=5\nsecret=data\nFAILURE_CATEGORY=MISSING_CLASS\n"
         b"MISSING_CLASS=Vendor\\Provider\nMISSING_CLASS=bad class\n"
         b"ALL_11_MIGRATIONS_REHEARSED=PASS\n")
assert m["safe_result"](lines) == ("NEW_MIGRATIONS=5", "FAILURE_CATEGORY=MISSING_CLASS",
                                    r"MISSING_CLASS=Vendor\Provider")
denied(lambda: m["safe_result"](b"x"*16385))
# Distinct fresh-process invocations; first failure or proof mismatch cannot
# start or certify the exact eleven path.
calls = []
def clone(exact):
    calls.append(exact)
    return (0, (*m["EXACT11_PROOF"], "EXACT11_REAPPLY_SCHEMA_CLASS=IDENTICAL") if exact else m["LIMITED_PROOF"])
assert m["run_both_clones"](clone, lambda: calls.append("guard"))[:2] == (True, True)
assert calls == [False, "guard", True, "guard"]
calls.clear()
def fail_first(exact):
    calls.append(exact)
    return (2, ())
assert m["run_both_clones"](fail_first, lambda: None)[:2] == (False, False)
assert calls == [False]
calls.clear()
def incomplete_second(exact):
    calls.append(exact)
    return (0, m["EXACT11_PROOF"][:-1] if exact else m["LIMITED_PROOF"])
assert m["run_both_clones"](incomplete_second, lambda: None)[:2] == (True, False)
assert calls == [False, True]
def conflicting_second(exact):
    return (0, (*m["EXACT11_PROOF"], "EXACT11_REAPPLY_SCHEMA_CLASS=IDENTICAL", "EXACT11_DISPOSABLE_REHEARSAL=FAIL:BASELINE_LEDGER_COUNT")
            if exact else m["LIMITED_PROOF"])
assert m["run_both_clones"](conflicting_second, lambda: None)[:2] == (True, False)
calls.clear()
denied(lambda: m["run_both_clones"](clone, lambda: (_ for _ in ()).throw(ValueError("drift"))))
assert calls == [False]
assert m["safe_result"](b"EXACT11_BASELINE_COUNT=77\nEXACT11_BASELINE_COUNT=83\n") == (
    "EXACT11_BASELINE_COUNT=77", "EXACT11_BASELINE_COUNT=83")
def conflicting_count(exact):
    return (0, (*m["EXACT11_PROOF"], "EXACT11_REAPPLY_SCHEMA_CLASS=IDENTICAL", "EXACT11_BASELINE_COUNT=83")
            if exact else m["LIMITED_PROOF"])
assert m["run_both_clones"](conflicting_count, lambda: None)[:2] == (True, False)
assert "ALL_11_MIGRATIONS_REHEARSED=VERIFIED" not in m["safe_result"](
    b"ALL_11_MIGRATIONS_REHEARSED=VERIFIED")
def conflicting_schema(exact):
    return (0, (*m["EXACT11_PROOF"], "EXACT11_REAPPLY_SCHEMA_CLASS=IDENTICAL",
                "EXACT11_REAPPLY_SCHEMA_CLASS=PHYSICAL_SLOT_ADVANCE_ONLY")
            if exact else m["LIMITED_PROOF"])
assert m["run_both_clones"](conflicting_schema, lambda: None)[:2] == (True, False)
def missing_schema(exact):
    return (0, m["EXACT11_PROOF"] if exact else m["LIMITED_PROOF"])
assert m["run_both_clones"](missing_schema, lambda: None)[:2] == (True, False)
assert m["safe_result"](b"EXACT11_REAPPLY_SCHEMA_CLASS=PHYSICAL_SLOT_ADVANCE_ONLY\n") == (
    "EXACT11_REAPPLY_SCHEMA_CLASS=PHYSICAL_SLOT_ADVANCE_ONLY",)
compile(m["EXACT11_BOOTSTRAP"], "<synthetic bootstrap syntax>", "exec")

`,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);
