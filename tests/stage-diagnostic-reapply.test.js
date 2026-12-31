import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test(
  "exact eleven reapply accepts only attested physical slot advancement",
  { skip: process.platform === "win32" },
  () => {
    const result = spawnSync(
      "python3",
      [
        "-I",
        "-B",
        "-c",
        String.raw`
import runpy
m = runpy.run_path("scripts/production/elite_stage_exact_11_rehearsal.py")
proof = m["reapply_schema_class"]
def attr(table, name, slot, typ="text"):
    return ("attribute", table, name, str(slot), "pg_catalog", typ, "", "", "", "", "NO", "NEVER")
def catalog(*rows):
    return frozenset(rows)
old = attr("ai_providers", "id", 1, "int8")
a = attr("ai_providers", "hourly_cap", 3, "int4")
b = attr("ai_providers", "monthly_cap", 4, "int4")
a2 = attr("ai_providers", "hourly_cap", 5, "int4")
b2 = attr("ai_providers", "monthly_cap", 6, "int4")
index = ("index", "ai_providers", "fixed", "CREATE INDEX fixed ON ai_providers(id)")
base = catalog(old, index)
forward = base | catalog(a, b)
replay = base | catalog(a2, b2)
retired = {("ai_providers", "3"), ("ai_providers", "4")}
assert proof(base, forward, forward, set()) == "IDENTICAL"
assert proof(base, forward, replay, retired) == "PHYSICAL_SLOT_ADVANCE_ONLY"
assert proof(base, forward, replay, set()) == "MISMATCH"
assert proof(base, forward, replay, {("ai_providers", "3")}) == "MISMATCH"
assert proof(base, forward, base | catalog(b2, attr("ai_providers", "hourly_cap", 7, "int4")), retired) == "MISMATCH"
assert proof(base, forward, base | catalog(a2, attr("ai_providers", "monthly_cap", 6)), retired) == "MISMATCH"
assert proof(base, forward, replay - {index}, retired) == "MISMATCH"
assert proof(base, forward, replay | catalog(("constraint", "ai_providers", "new", "CHECK (false)")), retired) == "MISMATCH"
assert proof(base, forward, replay - {old} | catalog(attr("ai_providers", "id", 2, "int8")), retired) == "MISMATCH"
assert proof(base, forward, base | catalog(a2, attr("ai_providers", "monthly_cap", 5, "int4")), retired) == "MISMATCH"
assert proof(base, forward, base | catalog(attr("ai_providers", "hourly_cap", 2, "int4"), b2), retired) == "MISMATCH"
assert proof(base, forward | catalog(attr("new_table", "id", 1)),
             replay | catalog(attr("new_table", "id", 2)),
             retired | {("new_table", "1")}) == "MISMATCH"
assert proof(base, forward, replay | catalog(attr("ai_providers", "extra", 7)), retired) == "MISMATCH"
`,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);
