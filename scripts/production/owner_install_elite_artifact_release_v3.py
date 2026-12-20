#!/usr/bin/env python3
"""One-time bounded enrollment for the fixed automatic artifact release service.

No keys or credentials are copied. Known legacy signer/timer sources are upgraded
under their shared fence; unknown installed bytes are never overwritten. Normal
releases subsequently require no root command or second signed-manifest PR.
"""
import argparse
import datetime
import hashlib
import json
import os
import pathlib
import pwd
import re
import socket
import stat
import subprocess
import sys
import time
import types

SOURCE = pathlib.Path(__file__).resolve().parents[2]
INSTALL = pathlib.Path("/usr/local/lib/kmj-codebridge-release-v3")
POLICY = pathlib.Path("/etc/kmj-codebridge-release/artifact-v3-policy.json")
SIGNER_HOME = pathlib.Path("/var/lib/kmj-codebridge-signer")
SIGNER_STATE = SIGNER_HOME / ".local/state/kmj-codebridge/auto-sign"
SERVICE = "kmj-codebridge-artifact-release-v3.service"
TIMER = "kmj-codebridge-artifact-release-v3.timer"
LEGACY_TIMER = "kmj-codebridge-auto-release.timer"
LEGACY_SERVICE = "kmj-codebridge-auto-release.service"
CONFIRM = "OWNER_ENROLLS_AUTOMATIC_SIGNED_ARTIFACT_RELEASES"
# Hashes are updated together with the code; runtime never accepts caller pins.
FILES = {
    "scripts/production/elite-artifact-evidence-v3.mjs": "7536a2b66c0986d42faf5bc7bb82f12eed5fb0b6c542754be601ea6b6f44c96b",
    "scripts/production/elite-artifact-local-ancestry-v3.mjs": "27842d7918853569c10068b20bc94bb1eeb0c32bc7d6447789fa26cc730a729e",
    "scripts/production/elite-artifact-publication-v3.mjs": "aded0134fef489e4ec3fd6f361292737c31ed29bfe3b6a80f32531d72c4049ba",
    "scripts/production/elite-artifact-spool-v3.mjs": "e312f84b842410808d36e351a07bb5e4fedb6e9b1e3fc6cec6b826accc8c8e29",
    "scripts/production/elite-auto-sign-artifact-v3.mjs": "f2ddf9c7aaa2f87e2a75a86d4c4f146b0cc006caaf26867909f1b55b7c14459f",
    "scripts/production/elite-onehost-release-v2.mjs": "3f86748f560427f7d6cc70cc049d1180506d79f0349c2d11e45a3e86535bbec3",
    "scripts/production/elite-onehost-release.mjs": "880a8d807910097f298603b2bb71a62bb72efa2a33c62833812d2c4c85aee59c",
    "scripts/production/elite-release-sequence-ledger-v3.mjs": "00ca33c236035ef36e72f87f8677610be33fefd252e569b9ff7725f67fd52cb8",
    "scripts/production/elite-v2-v3-shared-signer-fence.mjs": "e465f824614c084f4b0d059cd036ecebac70c1f9d005d6876c4a4c58ad219b3f",
    "scripts/production/owner-auto-sign-stable-v2.mjs": "179ede9ecb483ad802fd962d212ced71648b3e3421b7fbc8984148ad77e8aa41",
    "scripts/production/owner-auto-sign-stable.mjs": "3f151c9e1bc51aa337bd8c67f9c82ea6ed1614000264a3d5cd1c8b3a4107eec9",
    "scripts/production/owner_elite_artifact_release_v3.py": "cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828",
    "scripts/production/owner_elite_auto_release.py": "c2d39e7ba7da07ae5b7193165bbf6b4fe937c37a0277cbeca2aa03bc83569eb7",
    "scripts/production/owner_elite_release.py": "33bcac569e0a39e13f04949fe1d0f9991c8022e07c939e9478427ac14e189136",
    "scripts/production/owner_roll_signed_latest_feed_20261115.py": "3e0613f8826589c6b718e97cd227899f0fbc65cb97cd0a5aa5afe5de727aa509",
    "scripts/release-ci-gate.mjs": "74014d9ca667d73997f0286cabf294679906317916892784ce9d9e7da1338bea",
    "src/errors.js": "dbce6a9e97582db31ce0f8df0ab321294a995919784850f3962f6d6773e6b3a5",
    "src/http.js": "b6be6aff7ead424b2151132ed3347399f3d20ae34ae036cee52eacdd26caa037"
}
LEGACY_FILES = {
    "/usr/local/libexec/kmj-codebridge-elite-signer/production/owner-auto-sign-stable.mjs":
        "scripts/production/owner-auto-sign-stable.mjs",
    "/usr/local/libexec/kmj-codebridge-elite-signer/production/owner-auto-sign-stable-v2.mjs":
        "scripts/production/owner-auto-sign-stable-v2.mjs",
    "/usr/local/libexec/kmj-codebridge-elite-signer/production/elite-onehost-release.mjs":
        "scripts/production/elite-onehost-release.mjs",
    "/usr/local/libexec/kmj-codebridge-elite-signer/production/elite-onehost-release-v2.mjs":
        "scripts/production/elite-onehost-release-v2.mjs",
    "/usr/local/lib/kmj-codebridge-release/owner_elite_auto_release.py":
        "scripts/production/owner_elite_auto_release.py",
    "/usr/local/lib/kmj-codebridge-release/owner_elite_release.py":
        "scripts/production/owner_elite_release.py",
}
LEGACY_PINS = {
    "scripts/production/elite-onehost-release-v2.mjs": "14e88fdaa761cad4f1e37db5f543666d10499c45f231ee5960a11d74f7b0d6b6",
    "scripts/production/elite-onehost-release.mjs": "9b291b59d5be85c1b050c89b8ec79b2ca8cb1ccdf59055717ecb54e068bcdc1e",
    "scripts/production/owner-auto-sign-stable-v2.mjs": "86ad48d666eeecbf7cac955011b59397c91cef52f32e3deb80fa321c349b37bf",
    "scripts/production/owner-auto-sign-stable.mjs": "b6cc130f933c29b5f8bbf94dc83742bad53e3fdcbfd20ad43bb941ec8d92d0f1",
    "scripts/production/owner_elite_auto_release.py": "381fd1563b93069b72bfd12fc3c8898849599160d327ba53fc90f218ad861086",
    "scripts/production/owner_elite_release.py": "4e82dadcc9ecb25a3cbf22f748d072735c49e381e876ce4d8e01a548c8e25c06"
}
# Historical helpers on protected-main ancestry. Their bytes are migration
# inputs only; the installer never imports or executes these older versions.
LEGACY_COMPATIBLE_PINS = {
    # a2d811f07306cb8574cd0e33e7302fa96792f99c
    "scripts/production/owner_elite_auto_release.py": (
        "59837def9910937b85790834d22c0f202d13278b59658d32a39ebce29d46d66b",
    ),
    # a97fa7128972d3728c0134a51447fa2973ed4f75
    "scripts/production/owner_elite_release.py": (
        "e11e9d463d432bb0f2fbbc5b0eededbfb554e0f71653dad8d005c3d16f3aafd3",
    ),
}
SERVICE_UNIT = f"""[Unit]
Description=CodeBridge automatic signed artifact release with verified drain and rollback
After=network-online.target
Wants=network-online.target
ConditionPathExists={POLICY}
ConditionPathExists=!/etc/kmj-codebridge-release/artifact-v3.disabled
ConditionPathExists=!/etc/kmj-codebridge-release/auto-release.disabled

[Service]
Type=oneshot
User=root
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
UMask=0077
RuntimeDirectory=kmj-codebridge-release
RuntimeDirectoryMode=0755
RuntimeDirectoryPreserve=yes
TimeoutStartSec=1200
ExecStart=/usr/bin/python3 -I -B {INSTALL}/scripts/production/owner_elite_artifact_release_v3.py
"""
TIMER_UNIT = f"""[Unit]
Description=Check for an eligible automatic CodeBridge artifact release

[Timer]
OnActiveSec=30s
OnUnitInactiveSec=60s
RandomizedDelaySec=10s
AccuracySec=5s
Unit={SERVICE}

[Install]
WantedBy=timers.target
"""


class Blocked(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Blocked(code)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def args_for(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--confirm", choices=(CONFIRM,))
    parser.add_argument("--max-sequence", type=int, required=True)
    parser.add_argument("--valid-hours", type=int, default=168)
    parser.add_argument("--reviewer", action="append", required=True)
    args = parser.parse_args(argv)
    need(args.apply == (args.confirm == CONFIRM), "V3_ENROLLMENT_CONFIRMATION_REQUIRED")
    need(1 <= args.max_sequence <= 99999 and 1 <= args.valid_hours <= 720,
         "V3_ENROLLMENT_BOUNDS_INVALID")
    return args


def command(*argv, timeout=30, required=True):
    p = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                       stderr=subprocess.DEVNULL, timeout=timeout, check=False,
                       env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}, cwd="/")
    need(len(p.stdout) <= 16384 and (not required or p.returncode == 0), "V3_INSTALL_COMMAND_FAILED")
    return p.returncode, p.stdout.decode("utf8", "replace").strip()


def source_bytes():
    need(len(FILES) >= 16 and set(LEGACY_FILES.values()) <= set(FILES), "V3_INSTALL_PINS_MISSING")
    blobs = {}
    for name, expected in FILES.items():
        file = SOURCE / name
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
        try:
            st = os.fstat(fd)
            need(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and 1 <= st.st_size <= 1048576,
                 "V3_INSTALL_SOURCE_INVALID")
            with os.fdopen(fd, "rb", closefd=False) as stream:
                data = stream.read(1048577)
            after = os.fstat(fd)
            need((st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
                 == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)
                 and sha(data) == expected, "V3_INSTALL_SOURCE_PIN_MISMATCH")
            blobs[name] = data
        finally:
            os.close(fd)
    return blobs


def helper(blobs):
    # This local installer helper is imported only after its compiled-in hash was checked.
    name = "scripts/production/owner_elite_artifact_release_v3.py"
    need(name in blobs and sha(blobs[name]) == FILES[name], "V3_INSTALL_HELPER_UNVERIFIED")
    module = types.ModuleType("v3_install_helpers")
    module.__file__ = str(SOURCE / name)
    # Execute the pinned in-memory snapshot, not a second path read that could race.
    exec(compile(blobs[name], module.__file__, "exec"), module.__dict__)
    return module


def bounded_policy(args, private, now, host):
    try:
        approved = int(datetime.datetime.fromisoformat(private["approvedAt"].replace("Z", "+00:00")).timestamp() * 1000)
        expires = int(datetime.datetime.fromisoformat(private["expiresAt"].replace("Z", "+00:00")).timestamp() * 1000)
    except (KeyError, TypeError, ValueError, AttributeError):
        raise Blocked("V3_EXISTING_SIGNER_POLICY_UNVERIFIED") from None
    need(private.get("enabled") is True and private.get("schema") == 1
         and private.get("repo") == host.REPO
         and private.get("profile") == "owner-host-auto-sign-stable-only"
         and private.get("ownerConsent") == "AUTO_SIGN_REVIEWED_MAIN_ONLY"
         and private.get("keyId") == "kmj-release-2026"
         and approved <= now < expires and expires - approved <= 30 * 86400000
         and type(private.get("maxSequence")) is int
         and args.max_sequence <= private["maxSequence"], "V3_EXISTING_SIGNER_POLICY_UNVERIFIED")
    value = {"schema": 3, "mode": "reviewed-source-artifact-only", "repository": host.REPO,
             "enabled": True, "approvedAt": now,
             "expiresAt": min(expires, now + args.valid_hours * 3600000),
             "maxSequence": args.max_sequence, "reviewers": args.reviewer}
    host.validate_policy(value, now)
    return value


def file_snapshot(host, file, limit):
    """A stable no-follow read, including empty files created by this transaction."""
    host.root_parents(file)
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == os.geteuid()
             and before.st_nlink == 1 and not before.st_mode & 0o022
             and 0 <= before.st_size <= limit, "V3_INSTALL_FILE_UNTRUSTED")
        data = bytearray()
        while len(data) < before.st_size:
            part = os.read(fd, before.st_size - len(data))
            need(part, "V3_INSTALL_FILE_CHANGED")
            data.extend(part)
        after = os.fstat(fd)
        fields = ("st_dev", "st_ino", "st_uid", "st_mode", "st_nlink", "st_size",
                  "st_mtime_ns", "st_ctime_ns")
        need(all(getattr(before, field) == getattr(after, field) for field in fields),
             "V3_INSTALL_FILE_CHANGED")
        return {"identity": (before.st_dev, before.st_ino, before.st_uid),
                "stat": tuple(getattr(before, field) for field in fields),
                "mode": stat.S_IMODE(before.st_mode), "data": bytes(data)}
    finally:
        os.close(fd)


def create_recorded_file(host, file, data, created, mode=0o644, *, backup=False):
    """Record the inode immediately after O_EXCL, before a write or fsync can fail."""
    host.root_parents(file)
    need(type(data) is bytes and 0 < len(data) <= 1048576
         and type(mode) is int and 0 < mode <= 0o777 and mode & 0o400
         and not mode & 0o022, "V3_INSTALL_BYTES_INVALID")
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    try:
        st = os.fstat(fd)
        record = {"file": file, "data": data, "backup": backup, "mode": mode,
                  "initialMode": stat.S_IMODE(st.st_mode),
                  "identity": (st.st_dev, st.st_ino, st.st_uid)}
        created.append(record)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid() and st.st_nlink == 1,
             "V3_CREATED_FILE_CHANGED")
        os.fchmod(fd, mode)
        offset = 0
        while offset < len(data):
            written = os.write(fd, data[offset:])
            need(written > 0, "V3_INSTALL_SHORT_WRITE")
            offset += written
        os.fsync(fd)
    finally:
        os.close(fd)
    host.sync_directory(file.parent)
    after = file_snapshot(host, file, len(data))
    need(after["identity"] == record["identity"] and after["data"] == data
         and after["mode"] == mode,
         "V3_CREATED_FILE_READBACK_CHANGED")
    return record


def install_file(host, file, data, created, mode=0o644, *, backup=False):
    host.root_parents(file)
    if os.path.lexists(file):
        need(host.regular_bytes(file, len(data)) == data, "V3_EXISTING_INSTALL_DIFFERS")
        need(stat.S_IMODE(os.lstat(file).st_mode) == mode, "V3_EXISTING_INSTALL_MODE_UNEXPECTED")
        return
    create_recorded_file(host, file, data, created, mode, backup=backup)


def make_dir(host, folder, uid=0, mode=0o755, *, allow_private_existing=False):
    if not os.path.lexists(folder):
        os.mkdir(folder, mode)
        fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            need(os.fstat(fd).st_uid == os.geteuid(), "V3_CREATED_DIRECTORY_CHANGED")
            os.fchown(fd, uid, -1)
            os.fchmod(fd, mode)
            os.fsync(fd)
        finally:
            os.close(fd)
        host.sync_directory(folder.parent)
    host.trusted_directory(folder, uid=uid, private=mode == 0o700)
    if mode == 0o755:
        actual = stat.S_IMODE(os.lstat(folder).st_mode)
        need(actual & 0o005 == 0o005 or (allow_private_existing and actual == 0o700),
             "V3_DIRECTORY_NOT_READABLE_BY_SIGNER")


def prepare_source_repository(host, folder, signer_uid):
    """Retry only an empty private repository; never repair unknown Git metadata."""
    host.root_parents(folder)
    make_dir(host, folder, signer_uid, 0o700)
    initial = os.lstat(folder)
    git = ("/usr/sbin/runuser", "-u", "kmjsigner", "--", "/usr/bin/env", "-i",
           "PATH=/usr/bin:/bin", "HOME=" + str(SIGNER_HOME), "LC_ALL=C",
           "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null",
           "GIT_OPTIONAL_LOCKS=0", "GIT_NO_REPLACE_OBJECTS=1",
           "/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false",
           "-c", "core.hooksPath=/dev/null")
    # mkdir can survive a failed/interrupted git init. Existence alone is not
    # initialization, and a later retry must not enroll an unusable signer.
    if not os.listdir(folder):
        previous_mask = os.umask(0o077)
        try:
            command(*git, "init", "--bare", "--template=", str(folder))
        finally:
            os.umask(previous_mask)

    def verify_files():
        host.root_parents(folder)
        current = host.trusted_directory(folder, signer_uid, private=True)
        need((initial.st_dev, initial.st_ino) == (current.st_dev, current.st_ino),
             "V3_SOURCE_GIT_DIRECTORY_CHANGED")
        # Match the signer's closed config policy before invoking Git on an
        # existing directory. Includes, filters and local code stay unavailable.
        config = host.regular_bytes(folder / "config", 4096, uid=signer_uid)
        need(re.fullmatch(r"\[core\]\n\s*repositoryformatversion = 0\n"
                          r"\s*filemode = true\n\s*bare = true",
                          config.decode("utf8").replace("\r\n", "\n").strip()),
             "V3_SOURCE_GIT_CONFIG_UNTRUSTED")
        head = host.regular_bytes(folder / "HEAD", 1024, uid=signer_uid)
        for name in ("objects", "refs"):
            host.trusted_directory(folder / name, signer_uid)
        for name in ("info", "objects/info", "objects/pack", "refs/heads", "refs/tags"):
            if os.path.lexists(folder / name):
                host.trusted_directory(folder / name, signer_uid)
        for name in ("hooks", "commondir", "gitdir", "shallow", "info/grafts",
                     "objects/info/alternates", "objects/info/http-alternates"):
            need(not os.path.lexists(folder / name), "V3_SOURCE_GIT_LOCAL_OVERRIDE")
        return config, head

    before = verify_files()
    need(command(*git, "--git-dir=" + str(folder), "rev-parse", "--is-bare-repository")[1]
         == "true", "V3_SOURCE_GIT_NOT_BARE")
    need(verify_files() == before, "V3_SOURCE_GIT_METADATA_CHANGED")


def migration_plan(host, blobs):
    changes = []
    for destination, source in LEGACY_FILES.items():
        file = pathlib.Path(destination)
        if not os.path.lexists(file):
            continue
        host.root_parents(file)
        old = host.regular_bytes(file, 1048576)
        new = blobs[source]
        allowed = (LEGACY_PINS.get(source), *LEGACY_COMPATIBLE_PINS.get(source, ()), sha(new))
        need(sha(old) in allowed, "V3_UNKNOWN_LEGACY_SOURCE")
        if old != new:
            changes.append((file, old, new))
    return changes


def replace_known(host, file, old, new, migrated, created):
    before = file_snapshot(host, file, 1048576)
    need(before["data"] == old, "V3_LEGACY_CHANGED_DURING_INSTALL")
    temp = file.with_name(file.name + ".artifact-v3-migration")
    intent = {"file": file, "old": old, "new": new, "before": before,
              "temporary": [], "rollback": []}
    migrated.append(intent)
    try:
        create_recorded_file(host, temp, new, intent["temporary"])
    finally:
        # Also track a partially written temp. O_EXCL failure creates no record
        # and therefore can never authorize deleting another transaction's file.
        created.extend(intent["temporary"])
    need(file_snapshot(host, file, 1048576) == before, "V3_LEGACY_CHANGED_DURING_INSTALL")
    os.replace(temp, file)
    # The intent and replacement inode are already known if this fsync fails.
    host.sync_directory(file.parent)
    after = file_snapshot(host, file, 1048576)
    need(after["identity"] == intent["temporary"][0]["identity"] and after["data"] == new,
         "V3_LEGACY_REPLACEMENT_READBACK_CHANGED")


def migration_snapshot(host, intent):
    current = file_snapshot(host, intent["file"], 1048576)
    old_identities = [intent["before"]["identity"]]
    old_identities.extend(record["identity"] for record in intent["rollback"])
    if (current["identity"] in old_identities and current["data"] == intent["old"]
            and current["mode"] == intent["before"]["mode"]):
        return "original", current
    if (len(intent["temporary"]) == 1
            and current["identity"] == intent["temporary"][0]["identity"]
            and current["data"] == intent["new"]
            and current["mode"] == intent["temporary"][0]["mode"]):
        return "replacement", current
    raise Blocked("V3_INSTALL_ROLLBACK_TARGET_CHANGED")


def creation_snapshot(host, record):
    file = record["file"]
    if not os.path.lexists(file):
        return None
    current = file_snapshot(host, file, len(record["data"]))
    # A failed write may leave an empty file or an exact prefix. Only the inode
    # we created can be removed; even identical bytes in a replacement are not ours.
    need(current["identity"] == record["identity"]
         and current["mode"] in (record["mode"], record["initialMode"])
         and record["data"].startswith(current["data"]),
         "V3_INSTALL_ROLLBACK_FILE_CHANGED")
    return current


def rollback_installation(host, migrated, created):
    # Validate the whole rollback plan before touching originals or backups.
    # An unexpected inode/content/link preserves all evidence for reconciliation.
    for intent in migrated:
        migration_snapshot(host, intent)
    for record in created:
        creation_snapshot(host, record)
    for intent in reversed(migrated):
        state, expected = migration_snapshot(host, intent)
        if state == "original":
            continue
        file = intent["file"]
        temp = file.with_name(file.name + ".artifact-v3-rollback")
        create_recorded_file(host, temp, intent["old"], intent["rollback"],
                             intent["before"]["mode"])
        need(file_snapshot(host, file, 1048576) == expected,
             "V3_INSTALL_ROLLBACK_TARGET_CHANGED")
        os.replace(temp, file)
        host.sync_directory(file.parent)
        state, restored = migration_snapshot(host, intent)
        need(state == "original" and restored["data"] == intent["old"],
             "V3_INSTALL_ROLLBACK_READBACK_CHANGED")
    # Backups are last. A failed restoration or unknown new artifact leaves
    # every original backup in place, never erasing the only recovery copy.
    backups_checked = False
    for record in sorted(reversed(created), key=lambda item: item["backup"]):
        if record["backup"] and not backups_checked:
            for backup in created:
                if backup["backup"]:
                    creation_snapshot(host, backup)
            backups_checked = True
        expected = creation_snapshot(host, record)
        if expected is None:
            continue
        need(file_snapshot(host, record["file"], len(record["data"])) == expected,
             "V3_INSTALL_ROLLBACK_FILE_CHANGED")
        os.unlink(record["file"])
        host.sync_directory(record["file"].parent)


def require_gateway_drain_capability(host):
    """A running capability, not source on disk, is required for initial handoff."""
    host.verified_sources()
    runtime = host.load_module("v3_install_runtime", "scripts/production/owner_elite_release.py")
    live = runtime.verified_live_release()
    _, _, name = runtime.newest_conf(os.listdir(runtime.DIR))
    _, revision, config = runtime.parse_override(runtime.regular_owner_file(
        runtime.DIR / name, max_size=16384).decode("utf8"))
    need(revision == live["revision"], "V3_GATEWAY_CHANGED_DURING_INSTALL")
    port = runtime.gateway_port(config)
    _, data = command("/usr/bin/curl", "-fsS", "--noproxy", "*", "--max-time", "5",
                      "-H", "Host: " + runtime.PUBLIC_HOST,
                      f"http://127.0.0.1:{port}/healthz", timeout=10)
    health = json.loads(data)
    need(health.get("commit") == live["revision"]
         and health.get("capabilities", {}).get("releaseDrain") is True,
         "V3_RUNNING_GATEWAY_DRAIN_BOOTSTRAP_REQUIRED")


def main(argv):
    args = args_for(argv)
    need(os.geteuid() == 0 and sys.platform == "linux"
         and socket.gethostname().split(".")[0].lower() == "kmj-elite", "V3_OWNER_HOST_REQUIRED")
    blobs = source_bytes()
    host = helper(blobs)
    signer = pwd.getpwnam("kmjsigner")
    gateway = pwd.getpwnam("kmjcode")
    need(signer.pw_uid > 0 and signer.pw_dir == str(SIGNER_HOME) and gateway.pw_uid > 0,
         "V3_EXISTING_ACCOUNTS_REQUIRED")
    for folder in (pathlib.Path("/"), pathlib.Path("/var"), pathlib.Path("/var/lib")):
        host.trusted_directory(folder)
    host.trusted_directory(SIGNER_HOME, signer.pw_uid, private=True)
    policy_path = SIGNER_HOME / ".config/kmj-codebridge/auto-sign-policy.json"
    for folder in (SIGNER_HOME / ".config", policy_path.parent):
        host.trusted_directory(folder, signer.pw_uid, private=True)
    private = json.loads(host.regular_bytes(policy_path, 8192, uid=signer.pw_uid, private=True))
    now = int(time.time() * 1000)
    policy = bounded_policy(args, private, now, host)
    need(not os.path.lexists(POLICY), "V3_ALREADY_ENROLLED_POLICY_NOT_REPLACED")
    for unit in (SERVICE, TIMER):
        need(not os.path.lexists(pathlib.Path("/etc/systemd/system") / unit), "V3_UNIT_ALREADY_EXISTS")
    changes = migration_plan(host, blobs)
    node = pathlib.Path("/opt/kmj-codebridge-node/bin/node")
    host.root_parents(node)
    st = os.lstat(node)
    need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
         "V3_PINNED_NODE_UNTRUSTED")
    need(command(str(node), "-p", "process.versions.node.split('.')[0]")[1] == "24", "V3_NODE24_REQUIRED")
    # Existing services/keys/source bootstrap stay mandatory and are never synthesized.
    need(pathlib.Path("/etc/kmj-codebridge-update/stable-update.json").is_file()
         and pathlib.Path("/etc/systemd/system/kmj-codebridge-gateway-stage.service").is_file(),
         "V3_EXISTING_SIGNED_RUNTIME_REQUIRED")
    need(command("/usr/bin/systemctl", "show", LEGACY_SERVICE, "-P", "ActiveState", required=False)[1]
         in ("", "inactive", "failed"), "V3_LEGACY_RELEASE_ACTIVE")
    print("ARTIFACT_RELEASE_V3_SOURCE_POLICY_PREFLIGHT=PASS")
    if not args.apply:
        print("ARTIFACT_RELEASE_V3_INSTALL=DRY_RUN")
        return 0

    created, migrated = [], []
    lock_fd = None
    reconciled = False
    old_state_mode = None
    old_run_mode = None
    legacy_enabled = command("/usr/bin/systemctl", "is-enabled", LEGACY_TIMER, required=False)[1] == "enabled"
    legacy_stopped = False
    lock = SIGNER_STATE / "single-flight.lock"
    try:
        # A pre-existing signer lease is never cleared by installation.
        for folder in (SIGNER_HOME / ".local", SIGNER_HOME / ".local/state",
                       SIGNER_HOME / ".local/state/kmj-codebridge", SIGNER_STATE):
            make_dir(host, folder, signer.pw_uid, 0o700)
        lock_fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        os.write(lock_fd, b"V3_OWNER_INSTALLATION\n")
        os.fsync(lock_fd)
        host.sync_directory(lock.parent)
        command("/usr/bin/systemctl", "stop", LEGACY_TIMER, required=False)
        legacy_stopped = True
        need(command("/usr/bin/systemctl", "show", LEGACY_SERVICE, "-P", "ActiveState", required=False)[1]
             in ("", "inactive", "failed"), "V3_LEGACY_RELEASE_ACTIVE")
        for folder in (pathlib.Path("/usr/local/lib"), INSTALL, INSTALL / "scripts",
                       INSTALL / "scripts/production", INSTALL / "src", INSTALL / "migration-backups",
                       POLICY.parent, host.STATE_DIR):
            host.root_parents(folder)
            make_dir(host, folder, allow_private_existing=folder == host.STATE_DIR)
        # Read-only acknowledgement metadata is traversable; all journal data remains0600.
        need(stat.S_IMODE(host.STATE_DIR.stat().st_mode) in (0o700, 0o755), "V3_STATE_DIRECTORY_MODE_UNEXPECTED")
        old_state_mode = stat.S_IMODE(host.STATE_DIR.stat().st_mode)
        os.chmod(host.STATE_DIR, 0o755)
        make_dir(host, host.ACKS)
        make_dir(host, host.DRAIN_ACK.parent, gateway.pw_uid, 0o700)
        make_dir(host, host.SPOOL, signer.pw_uid, 0o700)
        make_dir(host, host.DRAIN_DIR.parent, allow_private_existing=True)
        old_run_mode = stat.S_IMODE(host.DRAIN_DIR.parent.stat().st_mode)
        need(old_run_mode in (0o700, 0o755), "V3_RUNTIME_DIRECTORY_MODE_UNEXPECTED")
        os.chmod(host.DRAIN_DIR.parent, 0o755)
        source_git = pathlib.Path("/var/lib/kmj-codebridge-v3-source")
        prepare_source_repository(host, source_git, signer.pw_uid)
        for name, data in blobs.items():
            install_file(host, INSTALL / name, data, created)
        pins = {name: FILES[name] for name in host.SOURCE_FILES}
        install_file(host, INSTALL / "installed-sources.json", host.encode(pins), created)
        require_gateway_drain_capability(host)
        for file, old, new in changes:
            backup = INSTALL / "migration-backups" / (sha(str(file).encode()) + ".original")
            install_file(host, backup, old, created, mode=0o600, backup=True)
            replace_known(host, file, old, new, migrated, created)
        units = pathlib.Path("/etc/systemd/system")
        install_file(host, units / SERVICE, SERVICE_UNIT.encode(), created)
        install_file(host, units / TIMER, TIMER_UNIT.encode(), created)
        command("/usr/bin/systemd-analyze", "verify", str(units / SERVICE), str(units / TIMER))
        # The policy marker is last: from this point all installed legacy paths defer.
        host.validate_policy(policy, int(time.time() * 1000))
        install_file(host, POLICY, host.encode(policy), created)
        command("/usr/bin/systemctl", "daemon-reload")
        if legacy_enabled:
            command("/usr/bin/systemctl", "disable", LEGACY_TIMER)
        os.close(lock_fd)
        lock_fd = None
        need(host.regular_bytes(lock, 256, private=True) == b"V3_OWNER_INSTALLATION\n", "V3_INSTALL_LOCK_CHANGED")
        os.unlink(lock)
        host.sync_directory(lock.parent)
        # OnActiveSec leaves installation verification separate from the first release tick.
        command("/usr/bin/systemctl", "enable", "--now", TIMER)
        reconciled = True
        print("ARTIFACT_RELEASE_V3_INSTALL=ENROLLED_TIMER_STARTED")
        print("LIVE_RELEASE=NOT_CLAIMED")
        return 0
    except BaseException:
        # Stop only our newly installed timer; never terminate an in-progress release.
        command("/usr/bin/systemctl", "disable", "--now", TIMER, required=False)
        active = command("/usr/bin/systemctl", "show", SERVICE, "-P", "ActiveState", required=False)[1]
        need(active in ("", "inactive", "failed"), "V3_INSTALL_RECOVERY_RELEASE_ACTIVE")
        rollback_installation(host, migrated, created)
        if old_state_mode is not None:
            os.chmod(host.STATE_DIR, old_state_mode)
            host.sync_directory(host.STATE_DIR)
        if old_run_mode is not None:
            os.chmod(host.DRAIN_DIR.parent, old_run_mode)
            host.sync_directory(host.DRAIN_DIR.parent)
        command("/usr/bin/systemctl", "daemon-reload", required=False)
        if legacy_stopped and legacy_enabled:
            command("/usr/bin/systemctl", "enable", "--now", LEGACY_TIMER, required=False)
        reconciled = True
        raise
    finally:
        if lock_fd is not None:
            os.close(lock_fd)
            # Retain an uncertain migration fence if recovery itself failed.
            if reconciled or (not migrated and not created):
                if host.regular_bytes(lock, 256, private=True) == b"V3_OWNER_INSTALLATION\n":
                    os.unlink(lock)
                    host.sync_directory(lock.parent)


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as error:
        print("ARTIFACT_RELEASE_V3_INSTALL=BLOCKED")
        print("REASON=" + (str(error) if isinstance(error, Blocked) else "V3_INSTALL_UNVERIFIED"))
        raise SystemExit(2) from None
