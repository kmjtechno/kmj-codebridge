#!/usr/bin/env python3
"""Owner-only signed-source enrollment preparation, never installation.

Prepare a private, create-only bundle of exact signed candidate files and
the verified incumbent bytes. No approval, unit, runtime or pointer is
changed. A separate reviewed owner operation is required for activation.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import sys
import types

CURRENT = Path("/opt/kmj-codebridge-stable/current")
RELEASES = CURRENT.parent / "releases"
V3_LOCK = Path("/var/lib/kmj-codebridge-release/artifact-v3.lock")
ALIGN = "scripts/production/owner_align_elite_v3_supervisors_4c7d.py"
ALIGN_BLOB = "5c8b0b386934d54b5d3f97292a35994db157d51a"
SELF = "scripts/production/owner_prepare_fenced_staging_enrollment.py"
ROOT = Path("/var/lib/kmj-main-platform-fenced-enrollment")
RUNNER = Path("/usr/local/libexec/kmj-codebridge/kmj-main-platform-staging-deploy.sh")
UNIT = Path("/etc/systemd/system/kmj-main-platform-staging-deploy.service")
APPROVAL = Path("/etc/kmj-codebridge/main-platform-staging-approval.json")
STAGE = Path("/home/kmjstage/htdocs/staging.kmjtechno.com")
PROD = Path("/home/kmjprod/current")
UNIT_NAME = UNIT.name
CONFIRM = "OWNER_PREPARE_FENCED_STAGING_ENROLLMENT_ONLY"
PINS = {
    "runner.sh": ("elite_main_platform_fenced_staging_runner.sh", "5362a5192fae27dff1e0663a9d0016064797f7fa"),
    "staging.service": ("elite_main_platform_fenced_staging.service", "87481a78fcab73b6b5337a18b4eb675db944f4be"),
    "fence.py": ("elite_main_platform_prepare_fence.py", "2de2813af8a1f13e8c20fdef99ee76e0fe7c3825"),
}
# Only the known reviewed incumbent is an acceptable rollback baseline.
OLD_RUNNER_BLOB = "2fa8ef2631f48b4fd902e644cd2f7948615ffc55"
OLD_UNIT_BLOB = "07d77b4e2ec9b2e3cd73d4a8aa4c4786e5927eb1"


def need(ok, code):
    if not ok:
        raise ValueError(code)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def blob(raw):
    return hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()


def render(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode("ascii")


def strict_json(raw):
    def unique(items):
        result = {}
        for key, value in items:
            need(key not in result, "ENROLLMENT_DUPLICATE_KEY")
            result[key] = value
        return result
    def invalid(_):
        raise ValueError("ENROLLMENT_NONFINITE_JSON")
    return json.loads(raw, object_pairs_hook=unique, parse_constant=invalid)


def trusted_dir(path):
    for part in (*reversed(path.parents), path):
        s = part.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0
             and not s.st_mode & 0o7022, "ENROLLMENT_DIRECTORY_UNTRUSTED")


def identity(s):
    return (s.st_dev, s.st_ino, s.st_uid, s.st_mode,
            s.st_nlink, s.st_size, s.st_ctime_ns, s.st_mtime_ns)


def read_at(fd, name, uid, cap, private=False):
    need(re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", name)
         and name not in (".", ".."), "ENROLLMENT_FILE_NAME")
    inp = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                  | os.O_CLOEXEC, dir_fd=fd)
    with os.fdopen(inp, "rb") as stream:
        first = os.fstat(stream.fileno())
        need(stat.S_ISREG(first.st_mode) and first.st_uid == uid
             and first.st_nlink == 1 and not first.st_mode & (0o7077 if private else 0o7022)
             and 0 < first.st_size <= cap, "ENROLLMENT_FILE_UNTRUSTED")
        raw = stream.read(cap + 1)
        last = os.fstat(stream.fileno())
        current = os.stat(name, dir_fd=fd, follow_symlinks=False)
        need(len(raw) == first.st_size and identity(first) == identity(last)
             == identity(current), "ENROLLMENT_FILE_DRIFT")
        return raw


def protected_read(path, cap=131072):
    trusted_dir(path.parent)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
                 | os.O_CLOEXEC)
    try:
        return read_at(fd, path.name, 0, cap)
    finally:
        os.close(fd)


def lock_v3():
    trusted_dir(V3_LOCK.parent)
    fd = os.open(V3_LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1
             and stat.S_IMODE(s.st_mode) == 0o600, "ENROLLMENT_V3_LOCK_UNTRUSTED")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        t = V3_LOCK.lstat()
        need((s.st_dev, s.st_ino) == (t.st_dev, t.st_ino), "ENROLLMENT_V3_LOCK_DRIFT")
        return fd
    except BaseException:
        os.close(fd)
        raise


def source_identity():
    trusted_dir(CURRENT.parent)
    link = CURRENT.lstat()
    need(stat.S_ISLNK(link.st_mode) and link.st_uid == 0
         and re.fullmatch(r"releases/0\.3\.2-[a-f0-9]{12}", os.readlink(CURRENT)),
         "ENROLLMENT_CURRENT_UNTRUSTED")
    source = CURRENT.resolve(strict=True)
    need(source.parent == RELEASES and Path(__file__).absolute() == source / SELF,
         "ENROLLMENT_EXACT_SIGNED_SOURCE_REQUIRED")
    raw = protected_read(source / ALIGN)
    need(blob(raw) == ALIGN_BLOB, "ENROLLMENT_VERIFIER_PIN")
    verifier = types.ModuleType("pinned_v3_alignment")
    verifier.__file__ = str(source / ALIGN)
    exec(compile(raw, verifier.__file__, "exec"), verifier.__dict__)
    checked, revision = verifier.attest_signed_source()
    need(checked == source and re.fullmatch(r"[a-f0-9]{40}", revision),
         "ENROLLMENT_SIGNED_IDENTITY")
    return verifier, source, revision


def fixed_pointer(path, prefix, suffix, pattern):
    trusted_dir(path.parent)
    s = path.lstat()
    need(stat.S_ISLNK(s.st_mode) and s.st_uid == 0, "ENROLLMENT_POINTER_UNTRUSTED")
    raw = os.readlink(path)
    target = path.resolve(strict=True)
    match = re.fullmatch(re.escape(prefix) + "(" + pattern + ")" + re.escape(suffix), str(target))
    need(match is not None and target.is_dir() and not target.is_symlink(),
         "ENROLLMENT_POINTER_INVALID")
    canonical = prefix + match.group(1) + suffix
    relative = ("../releases/" if path == STAGE else "releases/") + match.group(1) + suffix
    need(raw in (canonical, relative) and os.readlink(path) == raw,
         "ENROLLMENT_POINTER_DRIFT")
    return match.group(1)


def incumbent_file(path, cap=131072):
    before = path.lstat()
    raw = protected_read(path, cap)
    after = path.lstat()
    need(identity(before) == identity(after), "ENROLLMENT_INCUMBENT_FILE_DRIFT")
    return raw, {"uid": before.st_uid, "gid": before.st_gid,
                 "mode": stat.S_IMODE(before.st_mode)}


def snapshot(verifier):
    unit = verifier.show(UNIT_NAME, ("Id", "LoadState", "ActiveState", "MainPID",
                                    "FragmentPath", "DropInPaths", "NeedDaemonReload"))
    need(unit == {"Id": UNIT_NAME, "LoadState": "loaded", "ActiveState": "inactive",
                  "MainPID": "0", "FragmentPath": str(UNIT), "DropInPaths": "",
                  "NeedDaemonReload": "no"}, "ENROLLMENT_INCUMBENT_NOT_QUIESCENT")
    runner, runner_meta = incumbent_file(RUNNER)
    service, unit_meta = incumbent_file(UNIT, 16384)
    approval, approval_meta = incumbent_file(APPROVAL, 4096)
    need(blob(runner) == OLD_RUNNER_BLOB and blob(service) == OLD_UNIT_BLOB,
         "ENROLLMENT_UNKNOWN_INCUMBENT_BYTES")
    parsed = strict_json(approval)
    flags = {"backupVerified", "rollbackVerified", "storageVerified", "zeroAdditionalCostVerified"}
    keys = {"schema", "approvedSha", "expectedCurrentSha", "expectedProductionRelease",
            "runnerSha256", "unitSha256"} | flags
    need(type(parsed) is dict and set(parsed) == keys
         and parsed["schema"] == "kmj.main-platform.staging-approval.v1"
         and all(type(parsed[k]) is str and re.fullmatch(r"[a-f0-9]{40}", parsed[k])
                 for k in ("approvedSha", "expectedCurrentSha"))
         and type(parsed["expectedProductionRelease"]) is str
         and re.fullmatch(r"platform-[a-f0-9]{12}", parsed["expectedProductionRelease"])
         and all(type(parsed[k]) is bool for k in flags)
         and parsed["runnerSha256"] == sha(runner)
         and parsed["unitSha256"] == sha(service),
         "ENROLLMENT_INCUMBENT_APPROVAL_DIGEST_DRIFT")
    staging = fixed_pointer(STAGE, "/home/kmjstage/releases/", "/apps/platform", "[a-f0-9]{40}")
    production = fixed_pointer(PROD, "/home/kmjprod/releases/", "", "platform-[a-f0-9]{12}")
    return {"old-runner.sh": runner, "old-staging.service": service,
            "old-approval.json": approval}, staging, production, {
                "old-runner.sh": runner_meta, "old-staging.service": unit_meta,
                "old-approval.json": approval_meta,
            }


def candidate_files(source):
    out = {}
    for name, (filename, expected) in PINS.items():
        raw = protected_read(source / "scripts/production" / filename)
        need(blob(raw) == expected, "ENROLLMENT_CANDIDATE_PIN_DRIFT")
        out[name] = raw
    need(("FENCE_SHA256=" + sha(out["fence.py"]) + "\n").encode("ascii")
         in out["runner.sh"], "ENROLLMENT_FENCE_PIN_DRIFT")
    return out


def manifest(files, revision, staging, production, metadata):
    need(set(files) == set(PINS) | {"old-runner.sh", "old-staging.service", "old-approval.json"},
         "ENROLLMENT_BUNDLE_FILES")
    need(re.fullmatch(r"[a-f0-9]{40}", revision)
         and re.fullmatch(r"[a-f0-9]{40}", staging)
         and re.fullmatch(r"platform-[a-f0-9]{12}", production), "ENROLLMENT_BUNDLE_IDENTITY")
    need(type(metadata) is dict and set(metadata) == {"old-runner.sh", "old-staging.service", "old-approval.json"}
         and all(type(row) is dict and set(row) == {"uid", "gid", "mode"}
                 and all(type(row[k]) is int for k in row)
                 and row["uid"] == 0 and row["gid"] >= 0
                 and 0 <= row["mode"] <= 0o777 and not row["mode"] & 0o022
                 for row in metadata.values()), "ENROLLMENT_INCUMBENT_METADATA")
    return render({"schema": "KMJ_FENCED_STAGING_ENROLLMENT_BUNDLE_V1",
                   "signedSourceRevision": revision, "expectedStagingSha": staging,
                   "expectedProductionRelease": production,
                   "files": {k: sha(v) for k, v in files.items()},
                   "incumbentMetadata": metadata,
                   "installation": False, "approvalMutation": False,
                   "activation": False})


def write_new(fd, name, raw, uid):
    need(re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", name)
         and name not in (".", ".."), "ENROLLMENT_FILE_NAME")
    out = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL
                  | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=fd)
    with os.fdopen(out, "wb") as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    os.fsync(fd)
    need(read_at(fd, name, uid, len(raw), private=True) == raw,
         "ENROLLMENT_WRITE_READBACK")


def create_bundle(parent_fd, name, files, receipt, uid, recheck):
    need(re.fullmatch(r"[a-f0-9]{40}", name), "ENROLLMENT_BUNDLE_NAME")
    parent = os.fstat(parent_fd)
    need(stat.S_ISDIR(parent.st_mode) and parent.st_uid == uid
         and not parent.st_mode & 0o7022, "ENROLLMENT_BUNDLE_PARENT")
    need(type(files) is dict and set(files) == set(PINS) | {"old-runner.sh", "old-staging.service", "old-approval.json"}
         and all(type(raw) is bytes and 0 < len(raw) <= 131072 for raw in files.values()),
         "ENROLLMENT_BUNDLE_FILES")
    doc = strict_json(receipt)
    need(type(doc) is dict and doc.get("signedSourceRevision") == name
         and manifest(files, name, doc.get("expectedStagingSha"), doc.get("expectedProductionRelease"),
                      doc.get("incumbentMetadata")) == receipt,
         "ENROLLMENT_RECEIPT_MISMATCH")
    # Existing incomplete or complete bundles are never removed or overwritten.
    os.mkdir(name, 0o700, dir_fd=parent_fd)
    os.fsync(parent_fd)
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
                 | os.O_CLOEXEC, dir_fd=parent_fd)
    try:
        s = os.fstat(fd)
        need(s.st_uid == uid and stat.S_IMODE(s.st_mode) == 0o700,
             "ENROLLMENT_BUNDLE_MODE")
        for key, raw in sorted(files.items()):
            write_new(fd, key, raw, uid)
        need(recheck() is True, "ENROLLMENT_HOST_DRIFT")
        # Completion receipt is last; this is NOT install authority.
        write_new(fd, "bundle.json", receipt, uid)
        os.fsync(parent_fd)
        t = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        need((s.st_dev, s.st_ino) == (t.st_dev, t.st_ino), "ENROLLMENT_BUNDLE_DRIFT")
    finally:
        os.close(fd)


def run(argv):
    need(argv in ([], ["--apply", "--confirm", CONFIRM]), "ENROLLMENT_ARGUMENTS")
    need(sys.platform == "linux" and os.geteuid() == 0
         and socket.gethostname().split(".")[0] == "KMJ-elite", "ENROLLMENT_ELITE_ROOT")
    fd = lock_v3()
    try:
        verifier, source, revision = source_identity()
        old, staging, production, metadata = snapshot(verifier)
        new = candidate_files(source)
        files = {**old, **new}
        receipt = manifest(files, revision, staging, production, metadata)

        def recheck():
            checked, rev = verifier.attest_signed_source()
            return (checked == source and rev == revision
                    and snapshot(verifier) == (old, staging, production, metadata)
                    and candidate_files(source) == new)

        need(recheck(), "ENROLLMENT_HOST_DRIFT")
        trusted_dir(ROOT.parent)
        if os.path.lexists(ROOT):
            trusted_dir(ROOT)
            need(stat.S_IMODE(ROOT.lstat().st_mode) == 0o700, "ENROLLMENT_ROOT_MODE")
            need(not os.path.lexists(ROOT / revision), "ENROLLMENT_BUNDLE_EXISTS")
        print("FENCED_ENROLLMENT_SIGNED_SOURCE=" + revision)
        print("FENCED_ENROLLMENT_STAGING_PREDECESSOR=" + staging)
        print("FENCED_ENROLLMENT_PRODUCTION_PREDECESSOR=" + production)
        if not argv:
            print("FENCED_ENROLLMENT=PLAN_ONLY")
            return 0
        os.umask(0o077)
        if not os.path.lexists(ROOT):
            ROOT.mkdir(mode=0o700)
            pfd = os.open(ROOT.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(pfd)
            finally:
                os.close(pfd)
        trusted_dir(ROOT)
        root_fd = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            need(stat.S_IMODE(os.fstat(root_fd).st_mode) == 0o700, "ENROLLMENT_ROOT_MODE")
            create_bundle(root_fd, revision, files, receipt, 0, recheck)
        finally:
            os.close(root_fd)
        print("FENCED_ENROLLMENT=BUNDLE_PREPARED_ONLY")
        print("UNIT_INSTALL=NO APPROVAL_MUTATION=NO ACTIVATION=NO")
        return 0
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        raise SystemExit(run(sys.argv[1:]))
    except Exception as exc:
        code = str(exc)
        if not re.fullmatch(r"ENROLLMENT_[A-Z0-9_]{3,100}", code):
            code = "ENROLLMENT_INSPECTION_OR_WRITE_UNVERIFIED"
        print("FENCED_ENROLLMENT=BLOCKED_" + code)
        raise SystemExit(2) from None
