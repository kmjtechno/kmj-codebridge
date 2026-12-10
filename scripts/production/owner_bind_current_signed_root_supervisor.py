#!/usr/bin/env python3
"""Owner-only stable binding of the existing idle Elite root Supervisor.

Only the fixed root Supervisor unit is in scope. Keep all existing security
and project drop-ins. Never restart an agent, socket, gateway or Supervisor.
The release flock excludes the existing V3 release controller during changes.
Default is a read-only preflight; explicit owner apply uses one reusable drop-in.
A committed but uncertain reload retains evidence, not a blind second attempt.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import sys
import tempfile
import types

UNIT = "kmj-codebridge-supervisor.service"
UNIT_FILE = Path("/etc/systemd/system") / UNIT
DIR = UNIT_FILE.with_name(UNIT + ".d")
DROP = DIR / "zzzzzzzz-kmj-current-signed-supervisor.conf"
NODE = "/opt/kmj-codebridge-node/bin/node"
BASE = Path("/opt/kmj-codebridge-stable/releases")
CURRENT = BASE.parent / "current"
LOCK = Path("/var/lib/kmj-codebridge-release/artifact-v3.lock")
CONFIRM = "--confirm-owner-signed-root-supervisor-binding"
PINS = {
    "owner_install_elite_dev_supervisor.py": "d62ab1a0c2f03eb92268e2be9f415c5925f0ad52",
    "owner_upgrade_elite_artifact_release_v3.py": "6888a9339be137f9a87ba2f8ae629bd4f4280b30",
}
PROPS = ("Id", "LoadState", "Type", "User", "Group", "ActiveState",
         "MainPID", "Job", "NeedDaemonReload", "FragmentPath", "DropInPaths",
         "WorkingDirectory", "ExecStart")
RUNTIME = re.compile(r"/opt/kmj-codebridge-stable/releases/[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{12}")


class Blocked(Exception):
    pass


def need(condition, reason):
    if not condition:
        raise Blocked(reason)


def render(runtime):
    need(type(runtime) is str and RUNTIME.fullmatch(runtime), "BINDING_RUNTIME_INVALID")
    return ("[Service]\nWorkingDirectory=" + runtime + "\nExecStart=\n"
            + "ExecStart=" + NODE + " " + runtime + "/src/cli.js supervisor\n").encode()


def argv(runtime):
    return NODE + " " + runtime + "/src/cli.js supervisor"


def effective_exec(text):
    found = re.findall(r"argv\[\]=(.*?) ;", text)
    need(len(found) == 1, "BINDING_EXEC_UNVERIFIED")
    return found[0]


def current_binding(fields):
    cwd = fields["WorkingDirectory"]
    cmd = effective_exec(fields["ExecStart"])
    need(RUNTIME.fullmatch(cwd), "BINDING_CWD_UNVERIFIED")
    match = re.fullmatch(re.escape(NODE) + " (" + RUNTIME.pattern +
                         r")/src/cli\.js supervisor", cmd)
    need(match is not None, "BINDING_EXEC_UNVERIFIED")
    return cwd, match.group(1)


def read_plan(fields, names, old, runtime):
    need(fields["Id"] == UNIT and fields["LoadState"] == "loaded"
         and fields["Type"] == "simple"
         and fields["User"] in ("", "root") and fields["Group"] in ("", "root")
         and fields["ActiveState"] == "inactive" and fields["MainPID"] == "0"
         and fields["Job"] in ("", "0", "0 /")
         and fields["NeedDaemonReload"] == "no"
         and fields["FragmentPath"] == str(UNIT_FILE),
         "BINDING_ROOT_UNIT_NOT_IDLE")
    cwd, executable = current_binding(fields)
    need(all(name < DROP.name or name == DROP.name for name in names),
         "BINDING_LATER_OVERRIDE_PRESENT")
    if old is not None:
        need(cwd == executable and old == render(cwd), "BINDING_MANAGED_DROPIN_DRIFT")
    return render(runtime)


def load(name):
    path = Path(__file__).resolve().parent / name
    for parent in reversed(path.parents):
        st = os.lstat(parent)
        need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
             "BINDING_SOURCE_PARENT_UNTRUSTED")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == 0
             and before.st_nlink == 1 and not before.st_mode & 0o6022
             and 0 < before.st_size < 1048576, "BINDING_SOURCE_UNTRUSTED")
        raw = bytearray()
        while len(raw) < before.st_size:
            piece = os.read(fd, before.st_size - len(raw))
            need(piece, "BINDING_SOURCE_SHORT_READ")
            raw.extend(piece)
        identity = lambda st: (st.st_dev, st.st_ino, st.st_size, st.st_mode,
                               st.st_uid, st.st_nlink, st.st_mtime_ns, st.st_ctime_ns)
        need(identity(before) == identity(os.fstat(fd)) == identity(os.lstat(path)),
             "BINDING_SOURCE_CHANGED")
    finally:
        os.close(fd)
    # Exact reviewed Git object identity, not a caller-supplied path or hash.
    need(hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
         == PINS[name], "BINDING_SOURCE_PIN_MISMATCH")
    module = types.ModuleType(name.removesuffix(".py"))
    module.__file__ = str(path)
    exec(compile(raw, str(path), "exec"), module.__dict__)
    return module


def signed_current(verifier, revision):
    folder = verifier.STATIC / revision
    raw = verifier.root_file(folder / "release-manifest.json", 65536)
    sig = verifier.root_file(folder / "release-manifest.sig", 4096)
    info, stem, name = verifier.manifest_identity(raw, revision)
    verifier.verify_signature(raw, sig)
    archive = verifier.root_file(folder / name, 300_000_000)
    need(len(archive) == info["bytes"] and hashlib.sha256(archive).hexdigest() == info["sha256"],
         "BINDING_SIGNED_ARCHIVE_MISMATCH")
    runtime = BASE / (info["version"] + "-" + revision[:12])
    verifier.verify_archive_tree(runtime, archive, stem)
    marker = json.loads(verifier.root_file(runtime / ".codebridge-release.json", 4096))
    need(marker == {"schema": 1, "version": info["version"], "revision": revision,
                    "sequence": info["sequence"], "sha256": info["sha256"]},
         "BINDING_SIGNED_MARKER_MISMATCH")
    need(CURRENT.is_symlink() and CURRENT.resolve(strict=True) == runtime,
         "BINDING_SIGNED_CURRENT_CHANGED")
    return str(runtime)


def observe(helper):
    raw = helper.Host().command("/usr/bin/systemctl", "show", "--no-pager", UNIT,
                                "--property=" + ",".join(PROPS))
    pairs = [line.split("=", 1) for line in raw.splitlines() if line]
    need(all(len(row) == 2 for row in pairs) and len(pairs) == len(PROPS)
         and {row[0] for row in pairs} == set(PROPS), "BINDING_PROPERTIES_INVALID")
    fields = dict(pairs)
    helper.strict_parents(DROP)
    paths = [Path(item) for item in fields["DropInPaths"].split()]
    need(len(paths) <= 64 and all(p.parent == DIR and p.suffix == ".conf" for p in paths),
         "BINDING_UNEXPECTED_DROPIN_SCOPE")
    names = sorted(p.name for p in DIR.iterdir() if p.name.endswith(".conf"))
    need(names == sorted(p.name for p in paths), "BINDING_DROPIN_SET_CHANGED")
    files = {p: helper.snapshot(p) for p in [UNIT_FILE, *paths]}
    return fields, names, files


def apply_binding(helper, verifier, revision, *, apply=False):
    with helper.existing_lock(LOCK) as held:
        runtime = signed_current(verifier, revision)
        before, names, files = observe(helper)
        old = files.get(DROP)
        candidate = read_plan(before, names, old["data"] if old else None, runtime)
        if old and old["data"] == candidate:
            return "ALREADY_CONFIGURED"
        if not apply:
            return "PREFLIGHT_PASS"
        held()
        need(observe(helper) == (before, names, files)
             and CURRENT.resolve(strict=True) == Path(runtime),
             "BINDING_BASELINE_CHANGED")
        stage = Path(tempfile.mkdtemp(prefix=".kmj-supervisor-binding-", dir=DIR))
        os.chmod(stage, 0o700)
        helper.sync_directory(DIR)
        if old:
            helper.exclusive(stage / "original.conf", old["data"], 0o600)
        prepared = helper.exclusive(stage / "candidate.conf", candidate, 0o644)
        helper.exclusive(stage / "prepared.json", (json.dumps({
            "revision": revision, "old": list(old["identity"]) if old else None,
            "candidate": list(prepared["identity"]),
            "sha256": hashlib.sha256(candidate).hexdigest()}) + "\n").encode(), 0o600)
        held()
        need(observe(helper) == (before, names, files)
             and CURRENT.resolve(strict=True) == Path(runtime),
             "BINDING_BASELINE_CHANGED")
        if old:
            os.replace(stage / "candidate.conf", DROP)
        else:
            os.link(stage / "candidate.conf", DROP, follow_symlinks=False)
            os.unlink(stage / "candidate.conf")
        helper.sync_directory(DIR)
        helper.sync_directory(stage)
        need(helper.same_replacement(helper.snapshot(DROP), prepared),
             "BINDING_PUBLICATION_UNVERIFIED")
        # If daemon-reload/readback is uncertain, retain the exact preimage
        # and staged receipt. Never rewrite a possibly activated root unit.
        helper.Host().command("/usr/bin/systemctl", "daemon-reload")
        after, new_names, new_files = observe(helper)
        need(new_names == sorted(set(names) | {DROP.name})
             and {p: value for p, value in new_files.items() if p != DROP}
             == {p: value for p, value in files.items() if p != DROP}
             and helper.same_replacement(new_files[DROP], prepared)
             and current_binding(after) == (runtime, runtime)
             and {k: v for k, v in after.items() if k not in
                  ("WorkingDirectory", "ExecStart", "DropInPaths")}
             == {k: v for k, v in before.items() if k not in
                 ("WorkingDirectory", "ExecStart", "DropInPaths")}
             and CURRENT.resolve(strict=True) == Path(runtime),
             "BINDING_EFFECTIVE_UNVERIFIED_RETAIN_EVIDENCE")
        held()
        helper.exclusive(stage / "committed.json", (json.dumps({
            "state": "CONFIGURED", "revision": revision,
            "identity": list(new_files[DROP]["identity"])}) + "\n").encode(), 0o600)
        return "CONFIGURED_NO_RESTART"


def main(args):
    need(sys.platform == "linux" and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite", "BINDING_OWNER_HOST_REQUIRED")
    need(len(args) in (2, 4) and args[0] == "--revision"
         and re.fullmatch(r"[a-f0-9]{40}", args[1])
         and (len(args) == 2 or args[2:] == ["--apply", CONFIRM]), "BINDING_ARGUMENTS_DENIED")
    verifier = load("owner_install_elite_dev_supervisor.py")
    helper = load("owner_upgrade_elite_artifact_release_v3.py")
    result = apply_binding(helper, verifier, args[1], apply=len(args) == 4)
    print(json.dumps({"state": result, "revision": args[1],
                      "serviceRestarted": False, "fleetVerified": False}))


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception as error:
        print(json.dumps({"state": "BLOCKED", "reason": str(error)
                          if isinstance(error, Blocked) else "BINDING_HOST_UNVERIFIED",
                          "fleetVerified": False}))
        raise SystemExit(2) from None
