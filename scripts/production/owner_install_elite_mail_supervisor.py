#!/usr/bin/env python3
"""Owner-signed, create-only dedicated Mail read-only Supervisor installer.

Run only from an independently verified signed current release. Dry-run by
default. Apply provisions the private socket and stages the binding; it
never restarts the enrolled Mail agent or touches SMTP/Postfix.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import pwd
import grp
import shlex
import re
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile

REV = re.compile(r"[a-f0-9]{40}\Z")
HASH = re.compile(r"[a-f0-9]{64}\Z")
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+\Z")
PRODUCT = "KMJ CodeBridge"
KEY_ID = "kmj-release-2026"
PIN = "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8"
PUBLIC = "https://kmjtechno.com/codebridge/releases/stable"
STATIC = Path("/var/lib/kmj-codebridge-releases/stable")
RELEASES = Path("/opt/kmj-codebridge-stable/releases")
CURRENT = Path("/opt/kmj-codebridge-stable/current")
TRUST = Path("/etc/kmj-codebridge-update/stable-update.json")
NODE = Path("/opt/kmj-codebridge-node/bin/node")
AGENTS = ("kmj-codebridge-kmj-mail-engine.service",
          "kmj-codebridge-mail-engine.service")
SOCKET = Path("/run/kmj-codebridge-mail/supervisor.sock")
SOCKET_UNIT = "kmj-codebridge-mail-supervisor.socket"
SERVICE_UNIT = "kmj-codebridge-mail-supervisor.service"
UNIT_DIR = Path("/etc/systemd/system")
THIS_FILE = "scripts/production/owner_install_elite_mail_supervisor.py"
RENDERER = THIS_FILE
CONFIRM = "--confirm-elite-mail-signed-supervisor-owner-go"


class Blocked(Exception):
    pass


def need(condition, code):
    if not condition:
        raise Blocked(code)


def manifest_identity(raw, revision):
    """Pure shape check; the signature is verified separately before use."""
    need(type(revision) is str and REV.fullmatch(revision) is not None,
         "EXACT_SOURCE_SHA_REQUIRED")
    try:
        d = json.loads(raw)
    except (TypeError, ValueError):
        raise Blocked("MANIFEST_INVALID") from None
    need(type(d) is dict and d.get("schema") == 1
         and d.get("product") == PRODUCT and d.get("channel") == "stable"
         and d.get("keyId") == KEY_ID and d.get("revision") == revision
         and type(d.get("version")) is str
         and VERSION.fullmatch(d["version"]) is not None
         and type(d.get("sha256")) is str
         and HASH.fullmatch(d["sha256"]) is not None
         and type(d.get("bytes")) is int
         and 1024 <= d["bytes"] <= 300_000_000
         and type(d.get("sequence")) is int
         and 1 <= d["sequence"] <= 99999,
         "SIGNED_MANIFEST_IDENTITY_INVALID")
    stem = f"kmj-codebridge-{d['version']}-{revision[:12]}"
    archive = f"{stem}.tar.gz"
    need(d.get("archive") == f"{PUBLIC}/{revision}/{archive}",
         "SIGNED_ARCHIVE_URL_INVALID")
    return d, stem, archive


def root_parents(path):
    for p in reversed(path.parents):
        s = os.lstat(p)
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0
             and not (s.st_mode & 0o022), "ROOT_PARENT_UNTRUSTED")


def root_file(path, limit=65536, private=False, allow_empty=False):
    root_parents(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_uid == 0
             and (s.st_size > 0 or allow_empty) and s.st_size <= limit
             and (s.st_mode & (0o077 if private else 0o022)) == 0,
             "SIGNED_FILE_UNTRUSTED")
        data = b""
        while len(data) < s.st_size:
            part = os.read(fd, s.st_size - len(data))
            need(bool(part), "SIGNED_FILE_SHORT_READ")
            data += part
        t = os.fstat(fd)
        need((s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
             == (t.st_dev, t.st_ino, t.st_size, t.st_mtime_ns, t.st_ctime_ns),
             "SIGNED_FILE_RACED")
        return data
    finally:
        os.close(fd)


def run(argv, timeout=20, input_bytes=None):
    try:
        p = subprocess.run(argv, input=input_bytes, stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL, timeout=timeout,
                           env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"},
                           check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise Blocked("OWNER_COMMAND_UNAVAILABLE") from None
    need(p.returncode == 0 and len(p.stdout) <= 8192, "OWNER_COMMAND_FAILED")
    return p.stdout.decode("utf-8", "replace").strip()


def verify_signature(raw, signature):
    try:
        trust = json.loads(root_file(TRUST, 65536, private=True))
        key = trust["trustedKeys"][KEY_ID]
    except (ValueError, TypeError, KeyError):
        raise Blocked("TRUST_CONFIG_INVALID") from None
    need(type(key) is str and 32 <= len(key) <= 8192,
         "TRUST_KEY_MISSING")
    root_parents(NODE)
    nstat = os.lstat(NODE)
    # Linux symlink mode bits do not grant permission to alter its target.
    # Trust the link owner and protected parents; validate the resolved file below.
    need(nstat.st_uid == 0
         and (stat.S_ISLNK(nstat.st_mode) or
              (stat.S_ISREG(nstat.st_mode) and not (nstat.st_mode & 0o022))),
         "NODE_LINK_UNTRUSTED")
    node = NODE.resolve(strict=True)
    need(str(node).startswith("/opt/kmj-codebridge-node/")
         or str(node) in ("/usr/bin/node", "/usr/bin/nodejs"),
         "NODE_TARGET_UNTRUSTED")
    root_parents(node)
    s = os.stat(node)
    need(stat.S_ISREG(s.st_mode) and s.st_uid == 0
         and (s.st_mode & 0o022) == 0 and os.access(node, os.X_OK),
         "NODE_BINARY_UNTRUSTED")
    js = r"""
const c=require('node:crypto'),fs=require('node:fs'),x=JSON.parse(fs.readFileSync(0,'utf8'));
const k=c.createPublicKey(x.key);
const fingerprint=c.createHash('sha256').update(k.export({type:'spki',format:'der'})).digest('hex');
const sig=Buffer.from(x.sig.trim(),'base64url');
if(k.asymmetricKeyType!=='ed25519'||fingerprint!==x.pin||sig.length!==64||
!c.verify(null,Buffer.from(x.manifest,'base64'),k,sig))process.exit(2);
"""
    payload = json.dumps({
        "key": key, "pin": PIN,
        "manifest": base64.b64encode(raw).decode("ascii"),
        "sig": signature.decode("ascii"),
    }).encode("utf-8")
    run([str(node), "-e", js], timeout=30, input_bytes=payload)


def archive_relative(name, stem, is_dir):
    """Path of an archive member below the signed prefix.

    `git archive --prefix=stem/` stores the top directory as its own entry, and
    tarfile reports it as `stem` without the trailing slash. That one entry is
    the root and maps to ""; every other member must live under `stem/`.
    """
    if name == stem:
        need(is_dir, "ARCHIVE_PREFIX_UNEXPECTED")
        return ""
    need(name.startswith(stem + "/"), "ARCHIVE_PREFIX_UNEXPECTED")
    return name[len(stem) + 1:]


def verify_archive_tree(source, archive_bytes, stem):
    """Compare every signed Git archive entry against the immutable installed files.

    The separate updater may install extra node_modules, but no signed source
    file may be omitted or changed. All tree members must be root controlled.
    """
    need(source.is_dir() and not source.is_symlink(), "IMMUTABLE_RUNTIME_MISSING")
    root_parents(source)
    parent = os.lstat(source)
    need(parent.st_uid == 0 and not (parent.st_mode & 0o022),
         "IMMUTABLE_RUNTIME_OWNER_UNTRUSTED")
    files_seen = set()
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:gz") as archive:
        for member in archive:
            relative = archive_relative(member.name, stem, member.isdir())
            if not relative:
                continue
            parts = PurePosixPath(relative).parts
            need(parts and all(p not in (".", "..") for p in parts)
                 and not relative.startswith("/"),
                 "ARCHIVE_TRAVERSAL")
            target = source.joinpath(*parts)
            need(target.resolve(strict=True).is_relative_to(source),
                 "ARCHIVE_TARGET_ESCAPES")
            if member.isdir():
                need(target.is_dir() and not target.is_symlink(),
                     "SIGNED_DIRECTORY_MISSING")
            else:
                need(member.isfile() and target.is_file()
                     and not target.is_symlink() and relative not in files_seen,
                     "ARCHIVE_TYPE_UNEXPECTED")
                files_seen.add(relative)
                need(member.size <= 100_000_000,
                     "SIGNED_MEMBER_TOO_LARGE")
                stream = archive.extractfile(member)
                need(stream is not None, "SIGNED_MEMBER_UNREADABLE")
                digest = hashlib.sha256()
                while True:
                    part = stream.read(65536)
                    if not part:
                        break
                    digest.update(part)
                need(hashlib.sha256(root_file(target, 100_000_000, allow_empty=True)).digest()
                     == digest.digest(), "IMMUTABLE_SOURCE_BYTES_MISMATCH")
    need(THIS_FILE in files_seen and "src/agent.js" in files_seen
         and "src/cli.js" in files_seen
         and "src/supervisor.js" in files_seen,
         "SIGNED_INSTALLER_FILES_MISSING")
    count = 0
    for directory, children, files in os.walk(source, followlinks=False):
        for name in children + files:
            count += 1
            need(count <= 250000, "RUNTIME_TREE_TOO_LARGE")
            path = Path(directory) / name
            item = os.lstat(path)
            need(item.st_uid == 0, "RUNTIME_WRITABLE_BY_AGENT")
            if stat.S_ISLNK(item.st_mode):
                target = path.resolve(strict=True)
                need(target.is_relative_to(source), "RUNTIME_SYMLINK_ESCAPE")
                root_parents(target)
                resolved = os.lstat(target)
                need(resolved.st_uid == 0 and not (resolved.st_mode & 0o022)
                     and (stat.S_ISREG(resolved.st_mode) or stat.S_ISDIR(resolved.st_mode)),
                     "RUNTIME_SYMLINK_TARGET_UNTRUSTED")
            else:
                need(not (item.st_mode & 0o022), "RUNTIME_WRITABLE_BY_AGENT")
                need(stat.S_ISREG(item.st_mode) or stat.S_ISDIR(item.st_mode),
                     "RUNTIME_SPECIAL_FILE")
    need((source / "node_modules").is_dir(), "RUNTIME_DEPENDENCIES_MISSING")


def signed_source(revision):
    need(REV.fullmatch(revision) is not None,
         "EXACT_SOURCE_SHA_REQUIRED")
    location = STATIC / revision
    manifest = root_file(location / "release-manifest.json", 65536)
    signature = root_file(location / "release-manifest.sig", 4096)
    d, stem, archive_name = manifest_identity(manifest, revision)
    verify_signature(manifest, signature)
    archive = root_file(location / archive_name, 300_000_000)
    need(len(archive) == d["bytes"]
         and hashlib.sha256(archive).hexdigest() == d["sha256"],
         "SIGNED_ARCHIVE_DIGEST_MISMATCH")
    source = RELEASES / f"{d['version']}-{revision[:12]}"
    verify_archive_tree(source, archive, stem)
    need(CURRENT.is_symlink() and CURRENT.resolve(strict=True) == source,
         "SIGNED_RELEASE_NOT_CURRENT")
    need(Path(__file__).absolute() == source / THIS_FILE,
         "OWNER_INSTALLER_MUST_RUN_FROM_SIGNED_RELEASE")
    return source, d["version"]



def render(source, username, group):
    for name in (username, group):
        need(type(name) is str and re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", name)
             and name != "root", "MAIL_PRINCIPAL_INVALID")
    need(source.parent == RELEASES and re.fullmatch(
        r"[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{12}", source.name), "MAIL_RUNTIME_INVALID")
    return {
        SERVICE_UNIT: f"""[Unit]
Description=KMJ Elite Mail read-only Supervisor
Requires={SOCKET_UNIT}
After={SOCKET_UNIT}

[Service]
Type=simple
User=root
Group=root
WorkingDirectory={source}
ExecStart={NODE} {source}/src/cli.js supervisor
Environment=KMJ_CODEBRIDGE_SUPERVISOR_PROFILE=mail-elite
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
PrivateNetwork=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX
CapabilityBoundingSet=
AmbientCapabilities=
UMask=0077
""".encode(),
        SOCKET_UNIT: f"""[Unit]
Description=KMJ Elite Mail private Supervisor socket

[Socket]
ListenStream={SOCKET}
SocketUser={username}
SocketGroup={group}
SocketMode=0600
DirectoryMode=0711
RemoveOnStop=yes
Service={SERVICE_UNIT}

[Install]
WantedBy=sockets.target
""".encode(),
    }


def show(unit, names):
    need(unit in (*AGENTS, SERVICE_UNIT, SOCKET_UNIT), "MAIL_UNIT_SCOPE")
    raw = run(["/usr/bin/systemctl", "show", unit, "--no-pager"] +
              [item for name in names for item in ("-p", name)])
    fields = {}
    for line in raw.splitlines():
        key, sep, value = line.partition("=")
        need(sep and key in names and key not in fields, "MAIL_SYSTEMD_FIELDS")
        fields[key] = value
    need(set(fields) == set(names), "MAIL_SYSTEMD_FIELDS")
    return fields


PROPS = ("LoadState", "ActiveState", "User", "Group", "MainPID",
         "FragmentPath", "NeedDaemonReload", "Environment", "DropInPaths")


def enrollment(source):
    rows = [(unit, show(unit, PROPS)) for unit in AGENTS]
    active = [(unit, p) for unit, p in rows if p["ActiveState"] == "active"]
    need(len(active) == 1, "MAIL_AGENT_NOT_UNIQUE")
    unit, props = active[0]
    user, group = props["User"], props["Group"] or props["User"]
    account = pwd.getpwnam(user)
    gid = grp.getgrnam(group).gr_gid
    need(account.pw_uid > 0 and gid > 0 and props["LoadState"] == "loaded"
         and props["NeedDaemonReload"] == "no"
         and props["FragmentPath"] == str(UNIT_DIR / unit),
         "MAIL_AGENT_IDENTITY_INVALID")
    root_file(UNIT_DIR / unit, 65536)
    pid = int(props["MainPID"])
    need(pid > 1 and Path(f"/proc/{pid}/cwd").resolve(strict=True) == source
         and Path(f"/proc/{pid}/exe").resolve(strict=True) == NODE.resolve(strict=True),
         "MAIL_AGENT_SIGNED_RUNTIME_MISMATCH")
    proc = Path(f"/proc/{pid}")
    need(proc.stat().st_uid == account.pw_uid, "MAIL_AGENT_PROCESS_OWNER")
    argv = (proc / "cmdline").read_bytes().split(b"\0")
    need(len(argv) == 5 and argv[2] == b"agent" and argv[-1] == b""
         and Path(os.fsdecode(argv[1])).resolve(strict=True) == source / "src/cli.js",
         "MAIL_AGENT_COMMAND_UNEXPECTED")
    config = Path(os.fsdecode(argv[3]))
    need(config.is_absolute() and config.is_relative_to("/etc")
         and config.resolve(strict=True) == config, "MAIL_CONFIG_PATH_UNTRUSTED")
    fd = os.open(config, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == account.pw_uid
             and st.st_nlink == 1 and stat.S_IMODE(st.st_mode) == 0o600
             and 0 < st.st_size <= 1048576, "MAIL_CONFIG_UNTRUSTED")
        with os.fdopen(fd, "rb", closefd=False) as stream:
            raw = stream.read(st.st_size + 1)
        end = os.fstat(fd)
        need(len(raw) == st.st_size and (st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
             == (end.st_ino, end.st_size, end.st_mtime_ns, end.st_ctime_ns),
             "MAIL_CONFIG_CHANGED")
    finally:
        os.close(fd)
    cfg = json.loads(raw)
    need(cfg.get("id") == "kmj-mail-engine-kmj-elite"
         and type(cfg.get("projects")) is list and len(cfg["projects"]) == 1
         and cfg["projects"][0].get("id") == "kmj-mail-engine"
         and cfg.get("supervisorSocket") is None
         and not cfg.get("supervisorPipe") and not cfg.get("supervisorTokenFile"),
         "MAIL_AGENT_ENROLLMENT_MISMATCH")
    flags = [x for x in shlex.split(props["Environment"])
             if x.startswith("KMJ_CODEBRIDGE_ELITE_MAIL_SUPERVISOR_BIND=")]
    return unit, user, group, account.pw_uid, gid, pid, hashlib.sha256(raw).hexdigest(), flags


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(path, data):
    root_parents(path)
    need(not os.path.lexists(path), "MAIL_FILE_COLLISION")
    fd, staged = tempfile.mkstemp(prefix=".mail-supervisor-", dir=path.parent)
    published = False
    try:
        with os.fdopen(fd, "wb", closefd=False) as stream:
            stream.write(data)
            stream.flush()
        os.fchmod(fd, 0o644)
        os.fsync(fd)
        identity = os.fstat(fd)
        os.link(staged, path, follow_symlinks=False)
        published = True
        os.unlink(staged)
        sync_dir(path.parent)
        return identity.st_dev, identity.st_ino, data
    except BaseException:
        if published:
            current = path.lstat()
            identity = os.fstat(fd)
            need((current.st_dev, current.st_ino) == (identity.st_dev, identity.st_ino),
                 "MAIL_PUBLISH_ROLLBACK_IDENTITY_CHANGED")
            path.unlink()
            sync_dir(path.parent)
        raise
    finally:
        os.close(fd)
        if os.path.lexists(staged):
            os.unlink(staged)


def own(path, receipt):
    st = os.lstat(path)
    need((st.st_dev, st.st_ino) == receipt[:2]
         and root_file(path, 65536) == receipt[2], "MAIL_ROLLBACK_IDENTITY_CHANGED")


def socket_acl(uid, gid):
    parent = SOCKET.parent.lstat()
    endpoint = SOCKET.lstat()
    need(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0
         and not parent.st_mode & 0o022 and stat.S_ISSOCK(endpoint.st_mode)
         and endpoint.st_uid == uid and endpoint.st_gid == gid
         and endpoint.st_nlink == 1 and stat.S_IMODE(endpoint.st_mode) == 0o600,
         "MAIL_SOCKET_ACL_INVALID")


def probe(user, group, source):
    js = r"""
import { supervisorRequest } from './src/supervisor-client.js';
const s='/run/kmj-codebridge-mail/supervisor.sock';
const ok=await supervisorRequest(s,{op:'device_status'});
if(!Number.isSafeInteger(ok.cpuCount)||ok.cpuCount<1)process.exit(2);
for(const req of [{op:'status',service:'agent'},{op:'restart',service:'agent'},
{op:'main_platform_production_activate'}]){
  try{await supervisorRequest(s,req);process.exit(3)}
  catch(e){if(e.code!=='SUPERVISOR_OPERATION_NOT_ALLOWED')process.exit(4)}
}
console.log('MAIL_READONLY_RPC_PASS');
"""
    # Absolute import anchored in verified runtime, not an agent-controlled cwd.
    js = js.replace("'./src/supervisor-client.js'",
                    json.dumps((source / "src/supervisor-client.js").as_uri()))
    result = run(["/usr/sbin/runuser", "-u", user, "-g", group, "--",
                  str(NODE), "--input-type=module", "-e", js], timeout=20)
    need(result == "MAIL_READONLY_RPC_PASS", "MAIL_PRIVATE_RPC_FAILED")


def preflight(source):
    binding = enrollment(source)
    unit, user, group, uid, gid, pid, digest, flags = binding
    need(not flags, "MAIL_BINDING_ALREADY_PRESENT")
    folder = UNIT_DIR / (unit + ".d")
    dropin = folder / "80-kmj-signed-mail-supervisor-binding.conf"
    root_parents(dropin) if folder.exists() else root_parents(folder)
    need(not os.path.lexists(dropin), "MAIL_BINDING_COLLISION")
    for name in (SERVICE_UNIT, SOCKET_UNIT):
        need(not os.path.lexists(UNIT_DIR / name)
             and show(name, ("LoadState",))["LoadState"] == "not-found",
             "MAIL_SUPERVISOR_UNIT_COLLISION")
    need(not os.path.lexists(SOCKET), "MAIL_SOCKET_COLLISION")
    if os.path.lexists(SOCKET.parent):
        p = SOCKET.parent.lstat()
        need(stat.S_ISDIR(p.st_mode) and p.st_uid == 0 and not p.st_mode & 0o022,
             "MAIL_SOCKET_PARENT_UNSAFE_OWNER_REVIEW")
    return binding, folder, dropin


def apply(source, binding, folder, dropin):
    unit, user, group, uid, gid, pid, digest, flags = binding
    units = render(source, user, group)
    created = {}
    started = False
    try:
        for name, raw in units.items():
            path = UNIT_DIR / name
            created[path] = publish(path, raw)
        run(["/usr/bin/systemd-analyze", "verify", *map(str, created)])
        run(["/usr/bin/systemctl", "daemon-reload"])
        for name in units:
            p = show(name, ("LoadState", "FragmentPath", "DropInPaths", "NeedDaemonReload"))
            need(p == {"LoadState": "loaded", "FragmentPath": str(UNIT_DIR / name),
                       "DropInPaths": "", "NeedDaemonReload": "no"},
                 "MAIL_EFFECTIVE_UNIT_DRIFT")
        started = True
        run(["/usr/bin/systemctl", "enable", "--now", SOCKET_UNIT])
        socket_acl(uid, gid)
        probe(user, group, source)
        need(enrollment(source) == binding, "MAIL_AGENT_CHANGED")
        if not os.path.lexists(folder):
            folder.mkdir(mode=0o755)
            sync_dir(UNIT_DIR)
        text = (f"[Unit]\nRequires={SOCKET_UNIT}\nAfter={SOCKET_UNIT}\n\n"
                "[Service]\nEnvironment=KMJ_CODEBRIDGE_ELITE_MAIL_SUPERVISOR_BIND=1\n").encode()
        created[dropin] = publish(dropin, text)
        run(["/usr/bin/systemctl", "daemon-reload"])
        after = enrollment(source)
        need(after[:-1] == binding[:-1]
             and after[-1] == ["KMJ_CODEBRIDGE_ELITE_MAIL_SUPERVISOR_BIND=1"],
             "MAIL_BINDING_STAGE_FAILED")
        for path, receipt in created.items():
            own(path, receipt)
        socket_acl(uid, gid)
        print("MAIL_SUPERVISOR_PRIVATE_RPC=PASS")
        print("MAIL_SUPERVISOR_BINDING=STAGED_DRAINED_RESTART_REQUIRED")
    except BaseException:
        # Never stop another service or remove changed/pre-existing files.
        for path, receipt in created.items():
            own(path, receipt)
        need(enrollment(source)[:-1] == binding[:-1], "MAIL_AGENT_CHANGED_REVIEW")
        # Remove the new dependency before stopping the socket. Otherwise
        # Requires= can propagate deactivation to the still-running Mail agent.
        if dropin in created:
            own(dropin, created[dropin])
            dropin.unlink()
            sync_dir(dropin.parent)
            del created[dropin]
            run(["/usr/bin/systemctl", "daemon-reload"])
            need(enrollment(source) == binding, "MAIL_BINDING_ROLLBACK_UNVERIFIED")
        if started:
            run(["/usr/bin/systemctl", "disable", "--now", SOCKET_UNIT])
            run(["/usr/bin/systemctl", "stop", SERVICE_UNIT])
        for path, receipt in reversed(list(created.items())):
            own(path, receipt)
            path.unlink()
            sync_dir(path.parent)
        run(["/usr/bin/systemctl", "daemon-reload"])
        print("MAIL_SUPERVISOR_ROLLBACK=OWN_FILES_REMOVED")
        raise


# Print only fixed, owner-actionable reason codes. Never expose paths,
# service output, environment, trust material or unexpected exception text.
PUBLIC_BLOCKERS = frozenset({
    "ELITE_ROOT_REQUIRED",
    "EXACT_SOURCE_SHA_REQUIRED",
    "SIGNED_RELEASE_NOT_CURRENT",
    "SIGNED_ARCHIVE_DIGEST_MISMATCH",
    "OWNER_INSTALLER_MUST_RUN_FROM_SIGNED_RELEASE",
    "MAIL_AGENT_NOT_UNIQUE",
    "MAIL_AGENT_IDENTITY_INVALID",
    "MAIL_AGENT_SIGNED_RUNTIME_MISMATCH",
    "MAIL_AGENT_PROCESS_OWNER",
    "MAIL_AGENT_COMMAND_UNEXPECTED",
    "MAIL_AGENT_ENROLLMENT_MISMATCH",
    "MAIL_BINDING_ALREADY_PRESENT",
    "MAIL_BINDING_COLLISION",
    "MAIL_SUPERVISOR_UNIT_COLLISION",
    "MAIL_SOCKET_COLLISION",
    "MAIL_SOCKET_PARENT_UNSAFE_OWNER_REVIEW",
    "MAIL_SOCKET_ACL_INVALID",
    "MAIL_PRIVATE_RPC_FAILED",
    "MAIL_AGENT_CHANGED",
    "MAIL_BINDING_STAGE_FAILED",
})


def public_blocker(error):
    if (type(error) is Blocked and len(error.args) == 1
            and type(error.args[0]) is str
            and error.args[0] in PUBLIC_BLOCKERS):
        return error.args[0]
    return "OWNER_REVIEW_REQUIRED"


def main(argv):
    need(len(argv) in (2, 4) and argv[0] == "--revision"
         and (len(argv) == 2 or argv[2:] == ["--apply", CONFIRM]),
         "MAIL_OWNER_ARGUMENTS_INVALID")
    need(os.geteuid() == 0 and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "ELITE_ROOT_REQUIRED")
    source, version = signed_source(argv[1])
    binding, folder, dropin = preflight(source)
    print("MAIL_SIGNED_SOURCE_AND_ENROLLMENT=PASS")
    if len(argv) == 2:
        print("MAIL_SUPERVISOR_INSTALL=DRY_RUN_NO_CHANGES")
        return 0
    apply(source, binding, folder, dropin)
    print("MAIL_SUPERVISOR_INSTALL=PASS_AGENT_NOT_RESTARTED")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as exc:
        print("MAIL_SUPERVISOR_INSTALL=BLOCKED_" + public_blocker(exc))
        raise SystemExit(2) from None
