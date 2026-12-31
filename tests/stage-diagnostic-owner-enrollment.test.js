import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test(
  "fixed owner enrollment is source-pinned, dry-run by default, exclusive and rollback-safe",
  { skip: process.platform === "win32" },
  () => {
    const result = spawnSync(
      "python3",
      [
        "-I",
        "-B",
        "-c",
        String.raw`
import hashlib, io, json, runpy, stat, tarfile, tempfile
from pathlib import Path
from types import SimpleNamespace

src = Path("scripts/production")
m = runpy.run_path(str(src / "owner_install_elite_stage_diagnostic.py"))
digest = lambda raw: hashlib.sha256(raw).hexdigest()
for name, pin in m["PINS"].items():
    if name != m["RUNNER"]:
        assert digest((src / name).read_bytes()) == pin
assert digest((src / m["UNIT_NAME"]).read_bytes()) == m["UNIT_PIN"]
assert digest(Path(m["VERIFIER"]).read_bytes()) == m["VERIFIER_PIN"]
assert digest((src / m["PRE_NAME"]).read_bytes()) == m["PRE_PIN"]

def denied(fn):
    try:
        fn()
    except (ValueError, OSError):
        return
    raise AssertionError("not denied")

rev = "a"*40
assert not m["args"](["--revision", rev]).apply
assert m["args"](["--revision", rev, "--apply", "--confirm", m["CONFIRM"]]).apply
denied(lambda: m["args"](["--revision", rev, "--apply"]))
denied(lambda: m["args"](["--revision", rev, "--confirm", m["CONFIRM"]]))
denied(lambda: m["args"](["--revision", "main"]))
assert m["args"](["--revision", rev, "--upgrade"]).upgrade
assert m["args"](["--revision", rev, "--upgrade", "--apply",
                  "--confirm", m["UPGRADE_CONFIRM"]]).apply
denied(lambda: m["args"](["--revision", rev, "--upgrade", "--apply",
                          "--confirm", m["CONFIRM"]]))
denied(lambda: m["args"](["--revision", rev, "--apply",
                          "--confirm", m["UPGRADE_CONFIRM"]]))
raw = m["identity_bytes"]("a"*64, "b"*64)
assert json.loads(raw) == {"schema": "kmj.elite.stage-diagnostic-binding.v1",
                           "stageSeal": "a"*64, "candidateSeal": "b"*64}
denied(lambda: m["identity_bytes"]("a"*63, "b"*64))

# Membership test: a root-owned extra must not substitute for a signed member.
def archive_of(name, value):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tar:
        info = tarfile.TarInfo("stem/" + name)
        info.size = len(value)
        tar.addfile(info, io.BytesIO(value))
    return out.getvalue()

original = m["signed_members"].__globals__["root_bytes"]
try:
    events = []
    m["signed_members"].__globals__["root_bytes"] = lambda path: b"reviewed"
    archive = archive_of("installer.py", b"reviewed")
    files = {"release-manifest.json": b"manifest",
             "release-manifest.sig": b"signature", "archive.tar.gz": archive}
    verifier = SimpleNamespace(STATIC=Path("/fake"),
        root_file=lambda path, limit: files[path.name],
        manifest_identity=lambda raw, revision: ({"bytes": len(archive),
            "sha256": digest(archive)}, "stem", "archive.tar.gz"),
        verify_signature=lambda raw, sig: events.append("signature"))
    m["signed_members"](verifier, rev, Path("/fake"), ["installer.py"])
    assert events == ["signature"]
    denied(lambda: m["signed_members"](verifier, rev, Path("/fake"), ["extra.py"]))
    m["signed_members"].__globals__["root_bytes"] = lambda path: b"changed"
    denied(lambda: m["signed_members"](verifier, rev, Path("/fake"), ["installer.py"]))
    verifier.verify_signature = lambda *_: (_ for _ in ()).throw(ValueError("SIGNATURE"))
    denied(lambda: m["signed_members"](verifier, rev, Path("/fake"), ["installer.py"]))
finally:
    m["signed_members"].__globals__["root_bytes"] = original

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    profile, unit = root / "profile", root / "diagnostic.service"
    data = {"runner.py": b"pinned", "identity.json": raw}
    events = []
    def validate():
        events.append("validate")
        assert profile.is_dir() and not unit.exists()
        assert (profile / "runner.py").read_bytes() == b"pinned"
    def reload():
        events.append("reload")
    def verify():
        events.append("verify")
        assert unit.read_bytes() == b"unit"
    m["publish_profile"](profile, unit, data, b"unit", validate, reload, verify)
    assert events == ["validate", "reload", "verify"]
    assert stat.S_IMODE(profile.stat().st_mode) == 0o700
    assert stat.S_IMODE((profile / "identity.json").stat().st_mode) == 0o600
    assert stat.S_IMODE(unit.stat().st_mode) == 0o644
    denied(lambda: m["publish_profile"](profile, unit, data, b"wrong", validate, reload, verify))
    assert unit.read_bytes() == b"unit"
    assert (profile / "runner.py").read_bytes() == b"pinned"

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    profile, unit = root / "profile", root / "diagnostic.service"
    events = []
    def fail():
        raise ValueError("DRIFT")
    denied(lambda: m["publish_profile"](profile, unit, {"identity.json": raw},
        b"unit", fail, lambda: events.append("reload"), lambda: None))
    assert not profile.exists() and not unit.exists() and events == []
    denied(lambda: m["publish_profile"](profile, unit, {"identity.json": raw},
        b"unit", lambda: None, lambda: events.append("reload"), fail))
    assert not profile.exists() and not unit.exists() and events == ["reload", "reload"]
    unit.write_bytes(b"owner existing")
    denied(lambda: m["publish_profile"](profile, unit, {"identity.json": raw},
        b"unit", lambda: None, lambda: None, lambda: None))
    assert unit.read_bytes() == b"owner existing" and not profile.exists()
    denied(lambda: m["publish_profile"](profile, root / "new.service",
        {"../outside": raw}, b"unit", lambda: None, lambda: None, lambda: None))
    assert not profile.exists() and not (root / "outside").exists()
# Upgrade exchanges the directory atomically and retains the prior exact profile.
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    profile, archive = root / "profile", root / "archive"
    profile.mkdir(mode=0o700)
    (profile / "runner.py").write_bytes(b"old")
    def before():
        assert (profile / "runner.py").read_bytes() == b"old"
    def after():
        assert (profile / "runner.py").read_bytes() == b"new"
        assert (archive / "runner.py").read_bytes() == b"old"
    def rollback_guard():
        assert (archive / "runner.py").read_bytes() == b"old"
    def failure():
        raise ValueError("POST_EXCHANGE_DRIFT")
    denied(lambda: m["publish_upgrade"](profile, archive, {"runner.py": b"new"},
                                         before, failure, rollback_guard))
    assert not archive.exists()
    assert (profile / "runner.py").read_bytes() == b"old"
    m["publish_upgrade"](profile, archive, {"runner.py": b"new"},
                          before, after, rollback_guard)
    after()
    denied(lambda: m["publish_upgrade"](profile, archive, {"runner.py": b"bad"},
                                         before, after, rollback_guard))
    after()

`,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);
