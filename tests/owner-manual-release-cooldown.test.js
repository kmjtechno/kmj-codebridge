import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("Elite manual release skips only automatic cooldown", () => {
  if (process.platform === "win32") return;
  const result = spawnSync(
    "python3",
    [
      "-B",
      "-c",
      `
import importlib.util
s = importlib.util.spec_from_file_location("release", "scripts/production/owner_elite_artifact_release_manual_v3.py")
m = importlib.util.module_from_spec(s)
s.loader.exec_module(m)
class Adapter:
    def __init__(self): self.admitted = 0; self.selected = 0
    def admit(self): self.admitted += 1
    def next_release(self): self.selected += 1; return None
state = {"schemaVersion": 3, "phase": "idle", "release": None, "lastCutoverAt": 100, "errorCode": None, "policySha256": None, "cutoverFence": None}
# Isolate the cooldown decision; real state validation is tested independently.
m.validate_state = lambda value: value
def persist(value): raise AssertionError("unexpected mutation")
a = Adapter()
assert m.cycle(a, state, 101, persist)[0] == "COOLDOWN"
assert a.admitted == 1 and a.selected == 0
a = Adapter()
assert m.cycle(a, state, 101, persist, owner_manual=True)[0] == "NO_READY_RELEASE"
assert a.admitted == 1 and a.selected == 1
class Denied(Adapter):
    def admit(self): raise m.Blocked("V3_DISABLED_BY_OWNER")
try:
    m.cycle(Denied(), state, 101, persist, owner_manual=True)
except m.Blocked as e:
    assert str(e) == "V3_DISABLED_BY_OWNER"
else:
    raise AssertionError("manual must not bypass admission")
`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr || String(result.error || ""));
});
