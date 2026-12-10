#!/usr/bin/env python3
"""Elite owner-only replacement of the existing private read-only dev Supervisor.

Reuse the signed archive pair and exact renderer, the V3 release flock and the
existing Linux update-maintenance lease. No agent restart, configuration edit,
socket ACL change, release publication or new update authority. An unavailable
drain or unknown previous transaction fails closed. Retain rollback evidence.
"""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import select
import socket
import stat
import subprocess
import sys
import tempfile
import types

SERVICE = "kmj-codebridge-dev-supervisor.service"
SOCKET = "kmj-codebridge-dev-supervisor.socket"
AGENT = "kmj-codebridge-dev.service"
UNIT_DIR = Path("/etc/systemd/system")
TARGET = UNIT_DIR / SERVICE
SOCKET_PATH = Path("/run/kmj-codebridge-dev/supervisor.sock")
CURRENT = Path("/opt/kmj-codebridge-stable/current")
LOCK = Path("/var/lib/kmj-codebridge-release/artifact-v3.lock")
MAINTENANCE = Path("/run/kmj-codebridge-update/maintenance/request.json")
STATE = "/var/lib/kmj-codebridge-dev"
NODE = "/opt/kmj-codebridge-node/bin/node"
CONFIRM = "--confirm-owner-signed-dev-supervisor-replacement"
RECOVER = "--confirm-owner-verified-restored-dev-supervisor"
PINS = {
    "owner_install_elite_dev_supervisor.py": "d62ab1a0c2f03eb92268e2be9f415c5925f0ad52",
    "owner_upgrade_elite_artifact_release_v3.py": "6888a9339be137f9a87ba2f8ae629bd4f4280b30",
    "elite_dev_supervisor_binding_replacement.py": "85cd4d0ec9796d87ddda6ef4989b5d638df5ad42",
    "elite_dev_supervisor_signed_runtime_pair.py": "fb2b05245e6c63f1e1d6c3a8d5ee29e1d14a65a0",
    "render-elite-dev-supervisor-units.py": "9616de9b5cadc2e1a9258b5354c456ea8b27bc5b",
    "owner_stage_elite_dev_supervisor_binding.py": "dd92c80735fca6dc1fe19ffbe8977fad94289fad",
}
UNIT_FIELDS = ("Id", "LoadState", "ActiveState", "MainPID", "NeedDaemonReload",
               "FragmentPath", "DropInPaths", "User", "Group", "WorkingDirectory",
               "ExecStart", "Job")
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}


class Blocked(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Blocked(reason)


def pinned_module(name):
    path = Path(__file__).resolve().parent / name
    for parent in reversed(path.parents):
        st = os.lstat(parent)
        need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
             "DEV_SWAP_SOURCE_PARENT_UNTRUSTED")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        first = os.fstat(fd)
        need(stat.S_ISREG(first.st_mode) and first.st_uid == 0 and first.st_nlink == 1
             and not first.st_mode & 0o6022 and 0 < first.st_size < 1048576,
             "DEV_SWAP_SOURCE_UNTRUSTED")
        raw = bytearray()
        while len(raw) < first.st_size:
            piece = os.read(fd, first.st_size - len(raw))
            need(piece, "DEV_SWAP_SOURCE_SHORT_READ")
            raw.extend(piece)
        def key(st):
            return (st.st_dev, st.st_ino, st.st_uid, st.st_mode, st.st_nlink,
                    st.st_size, st.st_mtime_ns, st.st_ctime_ns)
        need(key(first) == key(os.fstat(fd)) == key(os.lstat(path)),
             "DEV_SWAP_SOURCE_CHANGED")
    finally:
        os.close(fd)
    need(hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
         == PINS[name], "DEV_SWAP_SOURCE_PIN_MISMATCH")
    module = types.ModuleType(name.removesuffix(".py"))
    module.__file__ = str(path)
    exec(compile(raw, str(path), "exec"), module.__dict__)
    return module


def command(*args):
    result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=45, check=False,
                            cwd="/", env=ENV)
    need(result.returncode == 0 and len(result.stdout) <= 32768,
         "DEV_SWAP_SYSTEMD_COMMAND_FAILED")
    return result.stdout.decode("utf-8", "strict").strip()


def unit(name, fields):
    need(name in (SERVICE, SOCKET, AGENT), "DEV_SWAP_UNIT_SCOPE")
    output = command("/usr/bin/systemctl", "show", "--no-pager", name,
                     "--property=" + ",".join(fields))
    pairs = [line.split("=", 1) for line in output.splitlines()]
    need(len(pairs) == len(fields) and all(len(pair) == 2 for pair in pairs)
         and {pair[0] for pair in pairs} == set(fields), "DEV_SWAP_UNIT_PROPERTIES")
    return dict(pairs)


def stat_identity(text, pid):
    fields = text[text.rindex(")") + 2:].split()
    need(int(text.split(" ", 1)[0]) == pid and pid > 1
         and len(fields) > 19 and re.fullmatch(r"[0-9]+", fields[19]),
         "DEV_SWAP_PROCESS_STAT_INVALID")
    need(fields[0] not in ("Z", "X", "x"), "DEV_SWAP_PROCESS_EXITED")
    return fields[19]


def status_uid(text, uid):
    # proc directory ownership can reflect dumpability rather than real
    # credentials. Require all four kernel-reported UIDs (real, effective,
    # saved and filesystem) to match the fixed expected account.
    rows = [line.split()[1:] for line in text.splitlines() if line.startswith("Uid:")]
    need(rows == [[str(uid)] * 4], "DEV_SWAP_PROCESS_UID_MISMATCH")


def process_identity(pid, uid):
    path = Path("/proc") / str(pid)
    start = stat_identity((path / "stat").read_text("ascii"), pid)
    status_uid((path / "status").read_text("utf-8"), uid)
    boot = Path("/proc/sys/kernel/random/boot_id").read_text("ascii").strip()
    need(re.fullmatch(r"[a-f0-9-]{36}", boot), "DEV_SWAP_BOOT_IDENTITY")
    need(stat_identity((path / "stat").read_text("ascii"), pid) == start,
         "DEV_SWAP_PROCESS_REUSED")
    return boot + ":" + start


def socket_identity():
    parent = os.lstat(SOCKET_PATH.parent)
    s = os.lstat(SOCKET_PATH)
    user = pwd.getpwnam("kmjdev")
    need(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and not parent.st_mode & 0o022
         and stat.S_ISSOCK(s.st_mode) and s.st_uid == user.pw_uid and s.st_gid == user.pw_gid
         and stat.S_IMODE(s.st_mode) == 0o600, "DEV_SWAP_SOCKET_ACL")
    p = unit(SOCKET, ("Id", "LoadState", "ActiveState", "FragmentPath",
                      "DropInPaths", "NeedDaemonReload"))
    need(p == {"Id": SOCKET, "LoadState": "loaded", "ActiveState": "active",
               "FragmentPath": str(UNIT_DIR / SOCKET), "DropInPaths": "",
               "NeedDaemonReload": "no"}, "DEV_SWAP_SOCKET_UNIT")
    return (s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode)


def agent_identity(installer, binding):
    installer.verify_enrollment(allow_existing=True)
    p = binding.fixed_status(installer)
    pid = int(p["MainPID"])
    return (pid, p["NRestarts"], process_identity(pid, pwd.getpwnam("kmjdev").pw_uid),
            binding.verify_private_config(installer))


def expected_process(fields, runtime):
    want = NODE + " " + runtime + "/src/cli.js supervisor"
    matches = re.findall(r"argv\[\]=(.*?) ;", fields["ExecStart"])
    need(fields["Id"] == SERVICE and fields["LoadState"] == "loaded"
         and fields["FragmentPath"] == str(TARGET) and fields["DropInPaths"] == ""
         and fields["NeedDaemonReload"] == "no" and fields["User"] == "kmjdev"
         and fields["Group"] == "kmjdev" and fields["WorkingDirectory"] == runtime
         and matches == [want] and fields["Job"] in ("", "0", "0 /"),
         "DEV_SWAP_EFFECTIVE_BINDING")
    need(fields["ActiveState"] == "active" and fields["MainPID"].isdigit()
         and int(fields["MainPID"]) > 1, "DEV_SWAP_PROCESS_NOT_ACTIVE")
    pid = int(fields["MainPID"])
    identity = process_identity(pid, pwd.getpwnam("kmjdev").pw_uid)
    proc = Path("/proc") / str(pid)
    need(os.readlink(proc / "cwd") == runtime
         and (proc / "exe").resolve(strict=True) == Path(NODE).resolve(strict=True),
         "DEV_SWAP_PROCESS_RUNTIME")
    cmd = (proc / "cmdline").read_bytes().split(b"\0")
    need(len(cmd) == 4 and cmd[-1] == b""
         and cmd[0].decode("utf-8") in (NODE, str(Path(NODE).resolve(strict=True)))
         and cmd[1:] == [(runtime + "/src/cli.js").encode(), b"supervisor", b""]
         and process_identity(pid, pwd.getpwnam("kmjdev").pw_uid) == identity,
         "DEV_SWAP_PROCESS_ARGV")
    return (pid, identity)


def probe_live(installer, runtime, *, exclude=None):
    # A socket-activated Supervisor may legitimately be inactive during
    # expensive archive verification. Wake it through the existing private
    # authorized RPC, then bind a second RPC to the same verified process.
    # Never turn an arbitrary identity/ACL mismatch into a retry.
    installer.private_socket_probe()
    live = expected_process(unit(SERVICE, UNIT_FIELDS), runtime)
    need(exclude is None or live != exclude, "DEV_SWAP_FRESH_PROCESS_REQUIRED")
    installer.private_socket_probe()
    need(expected_process(unit(SERVICE, UNIT_FIELDS), runtime) == live,
         "DEV_SWAP_RPC_PROCESS_CHANGED")
    return live


# Execute ONLY the maintenance implementation from the verified signed
# candidate archive. The lease owner is a child whose stdin is held by
# this transaction; EOF releases the lease even if its parent dies.
DRAIN_JS = r"""
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
const source=process.argv[1];
const {acquireUpdateMaintenance}=await import(pathToFileURL(source+'/src/update-maintenance.js'));
const done=new Promise(resolve=>{process.stdin.once('end',resolve);process.stdin.resume()});
const status=()=>{
 const s=execFileSync('/usr/bin/systemctl',['show','--no-pager',
 'kmj-codebridge-dev.service','-p','ActiveState','-p','MainPID'],
 {encoding:'utf8',timeout:3000,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
 const d=Object.fromEntries(s.trim().split('\n').map(x=>x.split('=')));
 return {activeState:d.ActiveState,mainPid:Number(d.MainPID)};
};
const lease=acquireUpdateMaintenance({agentStateDir:'/var/lib/kmj-codebridge-dev'},
 {status,attempts:40});
try {await lease.drain();lease.assertHeld();process.stdout.write('DRAINED\n');
 await done;lease.assertHeld();
} finally {lease.close()}
"""


@contextlib.contextmanager
def drained(helper, runtime):
    helper.strict_parents(MAINTENANCE.parent)
    process = subprocess.Popen([NODE, "--input-type=module", "-e", DRAIN_JS, runtime],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, cwd="/", env=ENV)
    try:
        ready, _, _ = select.select([process.stdout], [], [], 20)
        need(ready and process.stdout.readline(64) == b"DRAINED\n"
             and process.poll() is None, "DEV_SWAP_DRAIN_UNVERIFIED")
        initial = json.loads(helper.snapshot(MAINTENANCE, limit=4096)["data"])
        need(initial.get("schema") == 1 and initial.get("phase") == "drain"
             and initial.get("pid") == process.pid
             and initial.get("identity") == process_identity(process.pid, 0)
             and re.fullmatch(r"[a-f0-9-]{36}", initial.get("token", "")),
             "DEV_SWAP_DRAIN_OWNER")
        def held():
            need(process.poll() is None and
                 process_identity(process.pid, 0) == initial["identity"]
                 and json.loads(helper.snapshot(MAINTENANCE, limit=4096)["data"]) == initial,
                 "DEV_SWAP_DRAIN_LOST")
        held()
        yield held
        held()
    finally:
        # Preserve the actual admission/transaction error if the child already
        # exited and the fixed lease path is absent. Never erase an unknown
        # or retained lease to make a diagnostic look successful.
        failing = sys.exc_info()[0] is not None
        process.stdin.close()
        try:
            exit_code = process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            raise Blocked("DEV_SWAP_DRAIN_RELEASE_UNVERIFIED") from None
        need(not os.path.lexists(MAINTENANCE.parent)
             and (exit_code == 0 or failing), "DEV_SWAP_DRAIN_RELEASE_UNVERIFIED")


def require_no_uncertain_transaction(recovery=None):
    for stage in UNIT_DIR.glob(".kmj-dev-supervisor-transaction-*"):
        info = os.lstat(stage)
        need(stat.S_ISDIR(info.st_mode) and info.st_uid == 0
             and stat.S_IMODE(info.st_mode) == 0o700,
             "DEV_SWAP_TRANSACTION_CUSTODY")
        terminals = [stage / name for name in ("committed.json", "rolled-back.json")
                     if os.path.lexists(stage / name)]
        if stage == recovery:
            need(not terminals, "DEV_SWAP_RECOVERY_ALREADY_TERMINAL")
        else:
            need(len(terminals) == 1, "DEV_SWAP_RETAINED_TRANSACTION_REVIEW")


def restored_snapshot(helper, stage, before, plan):
    """Observe the predecessor, never claim the missing rollback executed."""
    info = os.lstat(stage)
    need(stage.parent == UNIT_DIR and
         stat.S_ISDIR(info.st_mode) and info.st_uid == 0
         and stat.S_IMODE(info.st_mode) == 0o700,
         "DEV_SWAP_RECOVERY_STAGE_UNTRUSTED")
    need({p.name for p in stage.iterdir()} == {"original.service", "prepared.json"},
         "DEV_SWAP_RECOVERY_STAGE_CONTENTS")
    receipt = helper.snapshot(stage / "prepared.json", private=True, limit=4096)
    backup = helper.snapshot(stage / "original.service", private=True, limit=32768)
    record = json.loads(receipt["data"])
    need(type(record) is dict and set(record) == {"original", "candidate", "sha256"},
         "DEV_SWAP_RECOVERY_PREPARED_INVALID")
    def identity(value):
        return (type(value) is list and len(value) == 3
                and all(type(x) is int for x in value)
                and value[0] == before["identity"][0] and value[1] > 0 and value[2] == 0)
    need(identity(record["original"]) and identity(record["candidate"])
         and record["original"] != record["candidate"]
         and list(before["identity"]) != record["candidate"]
         and list(backup["identity"]) not in (record["original"], record["candidate"])
         and backup["identity"] != before["identity"],
         "DEV_SWAP_RECOVERY_PREPARED_IDENTITY")
    need(receipt["mode"] == backup["mode"] == 0o600 and before["mode"] == 0o644
         and backup["data"] == before["data"]
         and plan["state"] == "REPLACEMENT_CANDIDATE"
         and hashlib.sha256(before["data"]).hexdigest() == plan["originalSha256"]
         and record["sha256"] == plan["candidateSha256"]
         and plan["originalSha256"] != plan["candidateSha256"],
         "DEV_SWAP_RECOVERY_PREIMAGE_UNVERIFIED")
    need(helper.snapshot(TARGET) == before, "DEV_SWAP_RECOVERY_TARGET_CHANGED")
    return ((info.st_dev, info.st_ino, info.st_uid, info.st_mode), receipt, backup)


def reconcile_restored(helper, stage, before, plan, check, probe):
    evidence = restored_snapshot(helper, stage, before, plan)
    check()
    probe()
    check()
    need(restored_snapshot(helper, stage, before, plan) == evidence,
         "DEV_SWAP_RECOVERY_EVIDENCE_CHANGED")
    # No unit write, restart, archive mutation, or claim of historical
    # transaction authorship. Record only the verified current predecessor.
    raw = (json.dumps({
        "state": "RECONCILED_PREDECESSOR",
        "originalSha256": plan["originalSha256"],
        "candidateSha256": plan["candidateSha256"],
        "observedIdentity": list(before["identity"]),
        "preparedSha256": hashlib.sha256(evidence[1]["data"]).hexdigest(),
        "unitChanged": False,
        "historicalRollbackProven": False,
    }, sort_keys=True) + "\n").encode()
    terminal = stage / "rolled-back.json"
    created = helper.exclusive(terminal, raw, 0o600)
    check()
    need(helper.snapshot(terminal, private=True) == created
         and helper.snapshot(stage / "prepared.json", private=True, limit=4096) == evidence[1]
         and helper.snapshot(stage / "original.service", private=True, limit=32768) == evidence[2]
         and helper.snapshot(TARGET) == before,
         "DEV_SWAP_RECOVERY_TERMINAL_UNVERIFIED")
    return "RESTORED_PREDECESSOR_RECONCILED"


def replace_exact(helper, before, stage, data, check, activate):
    """Check before every write; never replace an unknown unit during rollback."""
    backup = helper.exclusive(stage / "original.service", before["data"], 0o600)
    pending = helper.exclusive(stage / "candidate.service", data, before["mode"])
    helper.exclusive(stage / "prepared.json", (json.dumps({
        "original": list(before["identity"]), "candidate": list(pending["identity"]),
        "sha256": hashlib.sha256(data).hexdigest()}) + "\n").encode(), 0o600)
    check()
    need(helper.snapshot(TARGET) == before, "DEV_SWAP_TARGET_CHANGED")
    os.replace(stage / "candidate.service", TARGET)
    helper.sync_directory(TARGET.parent)
    helper.sync_directory(stage)
    try:
        need(helper.same_replacement(helper.snapshot(TARGET), pending),
             "DEV_SWAP_TARGET_CHANGED")
        check()
        activate(data)
    except Exception:
        check()
        need(helper.same_replacement(helper.snapshot(TARGET), pending)
             and helper.snapshot(stage / "original.service", private=True) == backup,
             "DEV_SWAP_ROLLBACK_PREIMAGE_CHANGED")
        restored = helper.exclusive(stage / "restore.service", backup["data"], before["mode"])
        check()
        need(helper.same_replacement(helper.snapshot(TARGET), pending),
             "DEV_SWAP_ROLLBACK_TARGET_CHANGED")
        os.replace(stage / "restore.service", TARGET)
        helper.sync_directory(TARGET.parent)
        helper.sync_directory(stage)
        need(helper.same_replacement(helper.snapshot(TARGET), restored),
             "DEV_SWAP_ROLLBACK_WRITE_UNVERIFIED")
        activate(before["data"])
        check()
        helper.exclusive(stage / "rolled-back.json", b'{"state":"ROLLED_BACK"}\n', 0o600)
        return "ROLLED_BACK"
    # Terminal write uncertainty is not permission to restart again.
    check()
    helper.exclusive(stage / "committed.json", b'{"state":"COMMITTED"}\n', 0o600)
    return "UPDATED_DEV_SUPERVISOR_ONLY"


def run(old_rev, new_rev, apply, recovery=None):
    installer = pinned_module("owner_install_elite_dev_supervisor.py")
    helper = pinned_module("owner_upgrade_elite_artifact_release_v3.py")
    pair = pinned_module("elite_dev_supervisor_signed_runtime_pair.py")
    planner = pinned_module("elite_dev_supervisor_binding_replacement.py")
    renderer = pinned_module("render-elite-dev-supervisor-units.py")
    binding = pinned_module("owner_stage_elite_dev_supervisor_binding.py")
    helper.strict_parents(TARGET)
    helper.strict_parents(LOCK)
    with helper.existing_lock(LOCK) as release_held:
        require_no_uncertain_transaction(recovery)
        fields = unit(SERVICE, UNIT_FIELDS)
        signed = pair.signed_pair(installer, old_rev, new_rev, fields["WorkingDirectory"])
        old, new = signed["predecessor"], signed["candidate"]
        before = helper.snapshot(TARGET)
        sockfile = helper.snapshot(UNIT_DIR / SOCKET)
        need(before["mode"] == sockfile["mode"] == 0o644, "DEV_SWAP_UNIT_MODE")
        plan = planner.plan(renderer, {SERVICE: before["data"], SOCKET: sockfile["data"]},
                            old["version"], old_rev, new["version"], new_rev, NODE)
        agent = agent_identity(installer, binding)
        sock = socket_identity()
        # Verify signed archives and exact unit pair before triggering any RPC.
        # The initial systemd read selects a signed directory, not a PID lease.
        probe_live(installer, old["runtime"])
        need(socket_identity() == sock and agent_identity(installer, binding) == agent
             and helper.snapshot(TARGET) == before
             and helper.snapshot(UNIT_DIR / SOCKET) == sockfile,
             "DEV_SWAP_PREFLIGHT_CHANGED")
        if recovery is not None:
            restored_snapshot(helper, recovery, before, plan)
        elif plan["state"] == "ALREADY_CONFIGURED":
            return "ALREADY_CONFIGURED"
        if not apply:
            return "PREFLIGHT_PASS"
        with drained(helper, new["runtime"]) as drain_held:
            def check():
                release_held()
                drain_held()
                need(CURRENT.resolve(strict=True) == Path(new["runtime"])
                     and agent_identity(installer, binding) == agent
                     and helper.snapshot(UNIT_DIR / SOCKET) == sockfile,
                     "DEV_SWAP_HOST_GUARDS_CHANGED")
                # Socket service itself is never stopped or changed.
                need(socket_identity() == sock, "DEV_SWAP_SOCKET_CHANGED")
            check()
            if recovery is not None:
                return reconcile_restored(helper, recovery, before, plan, check,
                                          lambda: probe_live(installer, old["runtime"]))
            # Admission is now drained. Re-observe the predecessor by exact
            # signed runtime, not a possibly expired preflight process.
            previous = probe_live(installer, old["runtime"])
            check()
            need(helper.snapshot(TARGET) == before
                 and expected_process(unit(SERVICE, UNIT_FIELDS), old["runtime"]) == previous,
                 "DEV_SWAP_PREDECESSOR_CHANGED")
            stage = Path(tempfile.mkdtemp(prefix=".kmj-dev-supervisor-transaction-", dir=UNIT_DIR))
            os.chmod(stage, 0o700)
            helper.sync_directory(UNIT_DIR)

            def activate(data):
                check()
                need(helper.snapshot(TARGET)["data"] == data, "DEV_SWAP_UNIT_BYTES_CHANGED")
                command("/usr/bin/systemctl", "daemon-reload")
                check()
                runtime = new["runtime"] if data == plan["replacement"] else old["runtime"]
                effective = unit(SERVICE, UNIT_FIELDS)
                need(effective["WorkingDirectory"] == runtime
                     and re.findall(r"argv\[\]=(.*?) ;", effective["ExecStart"])
                     == [NODE + " " + runtime + "/src/cli.js supervisor"]
                     and effective["DropInPaths"] == "" and effective["User"] == "kmjdev"
                     and effective["Group"] == "kmjdev" and effective["NeedDaemonReload"] == "no",
                     "DEV_SWAP_RELOAD_UNVERIFIED")
                command("/usr/bin/systemctl", "restart", SERVICE)
                probe_live(installer, runtime, exclude=previous)
                check()

            return replace_exact(helper, before, stage, plan["replacement"], check, activate)


def main(args):
    need(os.geteuid() == 0 and sys.platform == "linux"
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "DEV_SWAP_OWNER_HOST_REQUIRED")
    need(len(args) in (4, 6, 7) and args[0] == "--from" and args[2] == "--to"
         and all(re.fullmatch(r"[a-f0-9]{40}", args[i]) for i in (1, 3)),
         "DEV_SWAP_ARGUMENTS_DENIED")
    recovery = None
    if len(args) == 7:
        need(args[4] == "--recover-restored" and args[6] == RECOVER
             and re.fullmatch(r"\.kmj-dev-supervisor-transaction-[a-z0-9_]{8}", args[5]),
             "DEV_SWAP_RECOVERY_ARGUMENTS_DENIED")
        recovery = UNIT_DIR / args[5]
    else:
        need(len(args) == 4 or args[4:] == ["--apply", CONFIRM],
             "DEV_SWAP_ARGUMENTS_DENIED")
    result = run(args[1], args[3], len(args) != 4, recovery)
    print(json.dumps({"state": result, "agentRestarted": False,
                      "fleetVerified": False, "automaticUpdateEnabled": False}))
    return 2 if result == "ROLLED_BACK" else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as error:
        print(json.dumps({"state": "BLOCKED", "reason": str(error)
                          if isinstance(error, Blocked) else "DEV_SWAP_HOST_UNVERIFIED",
                          "fleetVerified": False}))
        raise SystemExit(2) from None
