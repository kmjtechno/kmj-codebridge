#!/usr/bin/env python3
"""Fenced owner-only migration of the installed V3 controller. Dry-run by default."""
import hashlib
import os
from pathlib import Path
import re
import socket
import stat
import sys
import types

OLD = "7444025fb6b98b459d6d9aa3d6ef4963fb764a2b59a60d129b2f036c74597ec3"
NEW = "8b5872f8d518be7f6711bd99b9a435a4de1fb787940b100c2953438acce70246"
ROOT = Path(__file__).absolute().parents[2]
CONFIRM = "--confirm-owner-v3-exact-cooldown"
PINS = {
    "owner_install_elite_dev_supervisor": "c94deae246956f5546d1d1846f378cea5a10fef73dccd6d88e6ca4204dd5dd4e",
    "owner_upgrade_elite_artifact_release_v3": "16deaf026e9ecfc20f1fb26fc377e53c331aea55163e48e893e479e24cea6749",
    "owner_upgrade_elite_universal_exact_request": "55e85e141beb63c8b8b60717d9e2ac7a403a1b7793375fdfe1112d1658aad1ff",
    "elite_universal_exact_request_candidate": "eaafc5e090a7e02789b76e37021963bfc2e9a5db73697002ce7c38fd4acc0953",
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def load(name):
    file = ROOT / "scripts/production" / (name + ".py")
    for parent in file.parents:
        st = parent.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                "SOURCE_PARENT_UNTRUSTED")
    st = file.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
            and not st.st_mode & 0o6022 and 0 < st.st_size < 1048576, "SOURCE_UNTRUSTED")
    raw = file.read_bytes()
    require(digest(raw) == PINS[name], "SOURCE_PIN_CHANGED")
    module = types.ModuleType(name)
    module.__file__ = str(file)
    exec(compile(raw, str(file), "exec"), module.__dict__)
    return module


def qualify(raw, builder):
    require(digest(raw) == OLD, "CONTROLLER_PREDECESSOR_CHANGED")
    candidate = builder(raw)
    require(digest(candidate) == NEW, "CONTROLLER_SUCCESSOR_CHANGED")
    return candidate


CURRENT = Path("/opt/kmj-codebridge-stable/current")
UNIT = "kmj-codebridge-supervisor.service"
FRAGMENT = Path("/etc/systemd/system") / UNIT
NODES = ("/opt/kmj-codebridge-node/bin/node", "/usr/bin/node")
PROPS = ("Id", "LoadState", "ActiveState", "MainPID", "User", "Group", "Job",
         "NeedDaemonReload", "WorkingDirectory", "ExecStart", "FragmentPath", "DropInPaths")


def current_identity(helper, source):
    # Follow only the updater's direct, root-owned pointer to this signed tree.
    helper.strict_parents(CURRENT)
    helper.strict_parents(source)
    link = CURRENT.lstat()
    release = source.lstat()
    require(source.parent == CURRENT.parent / "releases"
            and stat.S_ISDIR(release.st_mode) and release.st_uid == 0
            and not release.st_mode & 0o022
            and stat.S_ISLNK(link.st_mode) and link.st_uid == 0 and link.st_nlink == 1
            and os.readlink(CURRENT) in (str(source), str(source.relative_to(CURRENT.parent)))
            and CURRENT.resolve(strict=True) == source
            and helper.file_fields(link) == helper.file_fields(CURRENT.lstat()),
            "SUPERVISOR_POINTER_UNTRUSTED")
    return helper.file_fields(link), helper.file_fields(release)


def binding_fields(raw, source):
    pairs = [row.split("=", 1) for row in raw.splitlines() if row]
    require(len(pairs) == len(PROPS) and all(len(row) == 2 for row in pairs)
            and {row[0] for row in pairs} == set(PROPS), "SUPERVISOR_PROPERTIES_INVALID")
    fields = dict(pairs)
    require(fields["Id"] == UNIT and fields["LoadState"] == "loaded"
            and fields["NeedDaemonReload"] == "no" and fields["FragmentPath"] == str(FRAGMENT)
            and fields["User"] in ("", "root") and fields["Group"] in ("", "root"),
            "SUPERVISOR_UNIT_UNVERIFIED")
    require(fields["ActiveState"] == "inactive" and fields["MainPID"] == "0"
            and fields["Job"] in ("", "0", "0 /"), "SUPERVISOR_NOT_IDLE")
    cwd = fields["WorkingDirectory"]
    require(cwd in (str(source), str(CURRENT)), "SUPERVISOR_BINDING_NOT_CURRENT")
    # systemctl show serializes one structure per command. Check both the
    # executable and argv; a custom argv[0] alone cannot prove the binary.
    cmd = re.fullmatch(r"\{\s*path=([^;\s]+)\s*;\s*argv\[\]=([^;{}]+);"
                       r"\s*ignore_errors=no\s*;[^{}]*\}", fields["ExecStart"])
    require(cmd and cmd[1] in NODES and cmd[2].strip() == cmd[1] + " " + cwd +
            "/src/cli.js supervisor", "SUPERVISOR_EXEC_UNVERIFIED")
    return fields, Path(cmd[1])


def observe_binding(host, helper, source, pointer, guards):
    require(current_identity(helper, source) == pointer, "SUPERVISOR_POINTER_CHANGED")
    raw = host.command("/usr/bin/systemctl", "show", UNIT, "--all", "--no-pager",
                       "--property=" + ",".join(PROPS))
    fields, node = binding_fields(raw, source)
    helper.strict_parents(node)
    resolved = node.resolve(strict=True)
    helper.strict_parents(resolved)
    binary = resolved.lstat()
    require(node.lstat().st_uid == 0 and binary.st_uid == 0 and stat.S_ISREG(binary.st_mode)
            and not binary.st_mode & 0o022 and os.access(resolved, os.X_OK)
            and (resolved.is_relative_to("/opt/kmj-codebridge-node")
                 or str(resolved) in ("/usr/bin/node", "/usr/bin/nodejs")),
            "SUPERVISOR_NODE_UNTRUSTED")
    directory = FRAGMENT.with_name(UNIT + ".d")
    drops = [Path(p) for p in fields["DropInPaths"].split()]
    require(len(drops) <= 64 and all(p.parent == directory and p.suffix == ".conf"
                                     for p in drops), "SUPERVISOR_DROPIN_UNTRUSTED")
    for file in [FRAGMENT, *drops, source / "src/cli.js"]:
        helper.strict_parents(file)
        guards[file] = helper.snapshot(file)
    # Host.verify compares these observations before and inside the V3 lock,
    # immediately before replacement and again before resuming the timer.
    guards[CURRENT] = (pointer, fields, helper.file_fields(node.lstat()),
                       str(resolved), helper.file_fields(binary))
    require(current_identity(helper, source) == pointer, "SUPERVISOR_POINTER_CHANGED")


def host_for(helper, request, qualifier, builder, source, revision, pointer):
    # snapshot_host validates the exact signer, manifest, owner policy, systemd
    # units, flock, release state, installed dependencies and both gateway probes.
    # The migration changes only the controller. Never stage a signer replacement.
    pins = types.SimpleNamespace(**vars(qualifier))
    pins.CONTROLLER_OLD, pins.CONTROLLER_NEW = OLD, NEW
    pins.build_exact_request_successor = lambda signer, raw: (signer, qualify(raw, builder))

    class Host(helper.Host):
        def plan(self):
            base = request.snapshot_host(helper, pins)
            require(base["state"]["phase"] == "live" and base["gateway"][1] == revision
                    and base["gateway"][3] == str(source),
                    "LIVE_SIGNED_RELEASE_REQUIRED")
            require(base["timer"]["UnitFileState"] == "enabled", "TIMER_NOT_ENABLED")
            require(digest(base["dependencies"][request.SIGNER]) == qualifier.SIGNER_NEW,
                    "SIGNER_PIN_CHANGED")
            guards = base["guards"]
            base["target"] = guards.pop(self.target)
            raw = base["target"]["data"]
            base["new"] = raw if digest(raw) == NEW else qualify(raw, builder)
            for relative in ("src/supervisor.js",
                             "scripts/production/owner_recover_orphaned_gateway_lock_v3.py"):
                file = source / relative
                guards[file] = helper.snapshot(file)
                require(all(pin.encode() in guards[file]["data"] for pin in (OLD, NEW)),
                        "CALLER_PINS_NOT_ALIGNED")
            observe_binding(self, helper, source, pointer, guards)
            return base

    return Host()


def run(args):
    require(len(args) in (1, 3) and re.fullmatch("[0-9a-f]{40}", args[0])
            and args[1:] in ([], ["--apply", CONFIRM]), "BAD_ARGUMENTS")
    require(sys.platform == "linux" and os.geteuid() == 0
            and socket.gethostname().split(".")[0].lower() == "kmj-elite", "ELITE_OWNER_ONLY")
    signed = load("owner_install_elite_dev_supervisor")
    helper = load("owner_upgrade_elite_artifact_release_v3")
    pointer = current_identity(helper, ROOT)
    source, _ = signed.signed_source(args[0])
    require(source == ROOT, "SIGNED_TREE_REQUIRED")
    request = load("owner_upgrade_elite_universal_exact_request")
    qualifier = load("elite_universal_exact_request_candidate")
    raw = helper.snapshot(source / "scripts/production/elite_v3_cooldown_candidate.py")["data"]
    require(hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
            == "85e7efb380dc036f8ebfc11aa8f500413292abf1", "BUILDER_PIN_CHANGED")
    candidate = helper.loaded_module(raw, source / "scripts/production/elite_v3_cooldown_candidate.py",
                                     "reviewed_cooldown")
    host = host_for(helper, request, qualifier, candidate.build_candidate, source, args[0], pointer)
    require(host.plan()["timerActive"], "ACTIVE_TIMER_REQUIRED")
    result = helper.upgrade_transaction(host, apply=len(args) == 3)
    final = host.plan()
    expected = NEW if result["status"] != "DRY_RUN" else OLD
    require(final["timerActive"] and digest(final["controller"]) == expected,
            "TERMINAL_READBACK_FAILED")
    print("V3_COOLDOWN=" + result["status"])
    print("CONTROLLER_SHA256=" + expected)
    print("EXACT_SECONDS=" + ("300" if expected == NEW else "1800"))
    print("TIMER_SECONDS=1800")


if __name__ == "__main__":
    try:
        run(sys.argv[1:])
    except Exception as exc:
        reason = str(exc)
        print("V3_COOLDOWN=BLOCKED")
        print("REASON=" + (reason if re.fullmatch("[A-Z0-9_]{2,80}", reason) else "UNVERIFIED"))
        raise SystemExit(2)
