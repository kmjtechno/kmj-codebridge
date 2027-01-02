import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test(
  "V3 exact cooldown preserves autonomous and gateway admission gates",
  { skip: process.platform === "win32" },
  () => {
    const root = fileURLToPath(
      new URL("../scripts/production/", import.meta.url),
    );
    const code = String.raw`
import hashlib, runpy, sys, types
from pathlib import Path
from unittest.mock import Mock
root = Path(sys.argv[1])
p = runpy.run_path(str(root / "elite_universal_exact_request_candidate.py"))
b = runpy.run_path(str(root / "elite_v3_cooldown_candidate.py"))
base = (root / "owner_elite_artifact_release_v3.py").read_bytes()
signer = (root / "elite-auto-sign-artifact-v3.mjs").read_bytes()
_, old = p["build_exact_request_successor"](signer, p["build_installed_observer_fixture"](base))
new = b["build_candidate"](old)
assert new.replace(b["AFTER"], b["BEFORE"]) == old
for raw in (base, old + b" ", new):
    try:
        b["build_candidate"](raw)
    except ValueError:
        continue
    raise AssertionError("unexpected source accepted")
upgrade = runpy.run_path(str(root / "owner_upgrade_elite_v3_cooldown.py"))
for name, pin in upgrade["PINS"].items():
    assert hashlib.sha256((root / (name + ".py")).read_bytes()).hexdigest() == pin
assert upgrade["qualify"](old, b["build_candidate"]) == new
for raw, transform in [(new, lambda x: x), (old, lambda x: x)]:
    try:
        upgrade["qualify"](raw, transform)
    except ValueError:
        continue
    raise AssertionError("unexpected deployment bytes")
for path in (root / "owner_recover_orphaned_gateway_lock_v3.py",
             root.parents[1] / "src/supervisor.js"):
    assert all(upgrade[k] in path.read_text() for k in ("OLD", "NEW"))
# Exercise the owner migration with simulated effective systemd properties.
# Neither the real Supervisor nor the installed symlink is consulted here.
from unittest.mock import patch
import stat
current = upgrade["CURRENT"]
source = current.parent / "releases" / "5.0.0-962a0ce8bbd7"
node = upgrade["NODES"][0]
def unit(cwd, **changes):
    values = dict(Id=upgrade["UNIT"], LoadState="loaded", ActiveState="inactive",
                  MainPID="0", User="", Group="", Job="", NeedDaemonReload="no",
                  FragmentPath=str(upgrade["FRAGMENT"]), DropInPaths="",
                  WorkingDirectory=str(cwd),
                  ExecStart="{ path=" + node + " ; argv[]=" + node + " " + str(cwd)
                            + "/src/cli.js supervisor ; ignore_errors=no ; pid=0 ; status=0/0 }")
    values.update(changes)
    return "\n".join(k + "=" + str(v) for k, v in values.items())

parse = upgrade["binding_fields"]
for cwd in (current, source):
    assert parse(unit(cwd), source)[1] == Path(node)
for bad in (unit(source.parent / "5.0.0-4b08562add1f"), unit(current, MainPID="88"),
            unit(current, ActiveState="activating"), unit(current, Job="1"),
            unit(current, NeedDaemonReload="yes"), unit(current, User="other"),
            unit(current) + "\nMainPID=0", unit(current, ExecStart=""),
            unit(current).replace("path=" + node, "path=/tmp/node"),
            unit(current).replace(" supervisor ;", " supervisor extra ;"),
            unit(current).replace("current/src/", "releases/old/src/"),
            unit(current).replace("ignore_errors=no", "ignore_errors=yes"),
            unit(current).replace("WorkingDirectory=", "WorkingDirectory=/tmp/")):
    try:
        parse(bad, source)
    except ValueError:
        continue
    raise AssertionError("unverified Supervisor was accepted")

def fs_record(mode, inode, uid=0):
    return types.SimpleNamespace(st_mode=mode, st_uid=uid, st_ino=inode, st_nlink=1)

identity = upgrade["current_identity"]
inspector = Mock()
inspector.file_fields.side_effect = lambda st: (st.st_ino, st.st_uid, st.st_mode)
link = fs_record(stat.S_IFLNK | 0o777, 123)
tree = fs_record(stat.S_IFDIR | 0o755, 456)
rotated = fs_record(link.st_mode, 789)
relative = str(source.relative_to(current.parent))
with patch.object(Path, "resolve", return_value=source), patch("os.readlink", return_value=relative) as read:
    with patch.object(Path, "lstat", side_effect=[link, tree, link]):
        before = identity(inspector, source)
    for entry, folder, end, target in (
            (link, tree, rotated, relative), (link, tree, link, "releases/other"),
            (fs_record(link.st_mode, 123, 99), tree, link, relative),
            (link, fs_record(stat.S_IFDIR | 0o777, 456), link, relative)):
        read.return_value = target
        with patch.object(Path, "lstat", side_effect=[entry, folder, end]):
            try:
                identity(inspector, source)
            except ValueError:
                continue
            raise AssertionError("untrusted or moving current pointer accepted")
    read.return_value = str(source)
    with patch.object(Path, "lstat", side_effect=[rotated, tree, rotated]):
        try:
            upgrade["observe_binding"](Mock(), inspector, source, before, {})
        except ValueError as exc:
            assert str(exc) == "SUPERVISOR_POINTER_CHANGED"
        else:
            raise AssertionError("new inode with identical target accepted")
import tempfile
helper = types.ModuleType("upgrade_helper")
helper.__dict__.update(runpy.run_path(str(root / "owner_upgrade_elite_artifact_release_v3.py")))
with tempfile.TemporaryDirectory() as tmp:
    class Fixture:
        target = Path(tmp) / "controller.py"
        lock = Path(tmp) / "lock"
        active = True
        fail = True
        def plan(self):
            return dict(target=helper.snapshot(self.target), new=new, timerActive=self.active)
        def verify(self, plan, target, paused):
            assert paused != self.active
            assert helper.snapshot(self.target) == target
            if self.fail and target["data"] == new:
                raise ValueError("injected")
        def stop_timer(self):
            self.active = False
        def restore_timer(self, plan):
            self.active = True
    h = Fixture()
    h.lock.touch(mode=0o600)
    h.target.write_bytes(old)
    assert helper.upgrade_transaction(h)["status"] == "DRY_RUN"
    try:
        helper.upgrade_transaction(h, True)
    except ValueError as exc:
        assert str(exc) == "injected"
    else:
        raise AssertionError("rollback not exercised")
    assert h.active and h.target.read_bytes() == old
    h.fail = False
    assert helper.upgrade_transaction(h, True)["status"] == "APPLIED"
    assert helper.upgrade_transaction(h, True)["status"] == "ALREADY_INSTALLED"
    assert h.active and h.target.read_bytes() == new
m = types.ModuleType("v3")
exec(compile(new, "<candidate>", "exec"), m.__dict__)
live = dict(m.initial_state(), phase="live", lastCutoverAt=2000, policySha256="b"*64,
            release=dict(sequence=197, revision="a"*40, manifestSha256="b"*64, archiveSha256="c"*64))
for requested, elapsed, allowed in [
    (None, 1799, False), (None, 1800, True), ("a"*40, 300, False),
    ("x"*40, 300, False), ("d"*40, -1, False), ("d"*40, 299, False),
    ("d"*40, 300, True)]:
    a = Mock(requested_revision=requested)
    a.is_live.return_value = True
    a.next_release.return_value = None
    save = Mock()
    result, state = m.cycle(a, live, 2000 + elapsed, save)
    assert result == ("NO_READY_RELEASE" if allowed else "COOLDOWN")
    assert state == live and a.next_release.call_count == int(allowed)
    a.admit.assert_called_once()
    a.is_live.assert_called_once_with(live["release"])
    save.assert_not_called()
a = Mock(requested_revision="d"*40)
a.is_live.return_value = False
try:
    m.cycle(a, live, 2300, Mock())
except m.Blocked as exc:
    assert str(exc) == "V3_LIVE_RUNTIME_DRIFT"
else:
    raise AssertionError("runtime drift admitted")
a.next_release.assert_not_called()
print("V3_COOLDOWN_CANDIDATE_SHA256=" + hashlib.sha256(new).hexdigest())
`;
    const result = spawnSync("python3", ["-I", "-B", "-c", code, root], {
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /^V3_COOLDOWN_CANDIDATE_SHA256=[a-f0-9]{64}\s*$/,
    );
    console.log(result.stdout.trim());
  },
);
