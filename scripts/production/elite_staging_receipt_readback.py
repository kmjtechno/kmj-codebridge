#!/usr/bin/env python3
"""Read existing receipts in separate production-approval and staging scopes.

Invoked only by the signed Supervisor. The six installed modules are unchanged.
The staging link is visible under ProtectHome=tmpfs, its target need not be.
No caller inputs, writes, service actions, admissions or authority to activate.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import sys
import time

ROOT = Path("/opt/kmj-main-platform-receipt-readback")
STAGE = Path("/home/kmjstage/htdocs/staging.kmjtechno.com")
APPROVAL = Path("/etc/kmj-codebridge/main-platform-staging-approval.json")
TARGET = re.compile(r"(?:/home/kmjstage|\.\.)/releases/([0-9a-f]{40})/apps/platform")
FLAGS = {"backupVerified", "rollbackVerified", "storageVerified", "zeroAdditionalCostVerified"}
FIELDS = FLAGS | {"schema", "approvedSha", "expectedCurrentSha", "expectedProductionRelease",
                  "runnerSha256", "unitSha256"}
# SHA256 of the sorted filename + NUL + binary SHA256 tuples, also checked
# individually by the Supervisor against RECEIPT_PINS before and after the RPC.
PACKAGE = "2d692871f96d86f85e91c043816619ad916a41f1e117526bba7a89c4fc7c64e8"


def check_package(root, uid):
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != uid or info.st_mode & 0o7077:
        raise ValueError("package directory")
    digest = hashlib.sha256()
    files = sorted(root.iterdir())
    if len(files) != 6:
        raise ValueError("package layout")
    for path in files:
        digest.update(path.name.encode() + b"\0")
        digest.update(hashlib.sha256(protected_bytes(path, uid, 32768)).digest())
    if digest.hexdigest() != PACKAGE:
        raise ValueError("package identity")


def protected_bytes(path, uid, limit):
    parent = path.parent.lstat()
    if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != uid or parent.st_mode & 0o7022:
        raise ValueError("directory")
    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as handle:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != uid or info.st_nlink != 1
                or info.st_mode & 0o7022 or not 0 < info.st_size <= limit):
            raise ValueError("file metadata")
        raw = handle.read(limit + 1)
        if (len(raw) != info.st_size or os.fstat(fd).st_ctime_ns != info.st_ctime_ns
                or not os.path.samestat(info, path.lstat())):
            raise ValueError("file drift")
        return raw


def staging_approval(core, path, uid):
    # The staging manifest can be 0644. Private receipt and production approval
    # reads keep the stricter 0600 checks in the installed package.
    try:
        data = core.gate.parse_protected_json(protected_bytes(path, uid, 4096))
        if (isinstance(data, dict) and set(data) == FIELDS
                and data["schema"] == "kmj.main-platform.staging-approval.v1"
                and core.ra.SHA_RE.fullmatch(data["approvedSha"])
                and core.ra.SHA_RE.fullmatch(data["expectedCurrentSha"])
                and data["approvedSha"] != data["expectedCurrentSha"]
                and core.ra.RELEASE_RE.fullmatch(data["expectedProductionRelease"])
                and all(core.ra.DIGEST_RE.fullmatch(data[k]) for k in ("unitSha256", "runnerSha256"))
                and all(data[k] is True for k in FLAGS)):
            return data
    except (OSError, TypeError, ValueError, RecursionError):
        pass
    return None


def pointer(link):
    try:
        match = TARGET.fullmatch(os.readlink(link))
        return match[1] if match else None
    except OSError:
        return None


def observe(core, approval, admission, live, manifest, link, directory, fetch, uid, clock):
    def identities():
        prod = approval()
        sha = prod.get("approvedSha") if isinstance(prod, dict) else None
        evidence = admission(sha) if isinstance(sha, str) and core.ra.SHA_RE.fullmatch(sha) else None
        return prod, evidence, live(), staging_approval(core, manifest, uid), pointer(link)

    before = identities()
    prod, evidence, current, stage, sha = before
    # An AF_UNIX-only Supervisor may not reach HTTPS. Keep null as explicit
    # evidence of that gap. A pointer never stands in for an HTTPS response.
    result = core.snapshot(prod, current, directory, int(clock()), uid, fetch, evidence)
    https = result["stagingSha"]
    expected = stage["expectedProductionRelease"] if stage else None
    result.update(schema="kmj.elite.release-receipt-readback.v2",
                  approvalReceipts=result.pop("receipts"), stagingSha=sha,
                  stagingHttpsSha=https, stagingApprovedSha=stage["approvedSha"] if stage else None,
                  stagingExpectedProductionRelease=expected, stagingReceipts={})
    if (stage and sha == stage["approvedSha"] and current == expected
            and current != "platform-" + sha[:12] and https in (None, sha)):
        # The prefix is a filename hint only. The protected reader checks
        # inode custody and the validator compares the entire SHA and live predecessor.
        paths = {kind: directory / f"{kind}-{sha[:12]}.json" for kind in core.KINDS}
        receipts = {k: core.store.read_protected(path, uid) for k, path in paths.items()}
        if any(core.store.read_protected(path, uid) != receipts[k] for k, path in paths.items()):
            raise ValueError("receipt drift")
        now = int(clock())
        result["stagingReceipts"] = {
            k: core.receipt_status(k, raw, sha, current, now) for k, raw in receipts.items()
        }
    if before != identities():
        raise ValueError("identity drift")
    return result


def main():
    try:
        if (len(sys.argv) != 1 or os.geteuid() != 0 or not sys.flags.isolated
                or not sys.dont_write_bytecode or socket.gethostname().split(".")[0] != "KMJ-elite"):
            raise ValueError("scope")
        for path in (Path("/"), Path("/opt"), Path("/etc"), Path("/var"), Path("/var/lib")):
            info = path.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o7022:
                raise ValueError("parent")
        check_package(ROOT, 0)
        sys.path.insert(0, str(ROOT))
        import elite_release_receipt_readback as core
        gate = core.gate

        def admission(sha):
            return gate.protected_json(gate.ADMISSION_DIR / f"main-platform-autopublish-{sha[:12]}.json")

        report = observe(core, lambda: gate.protected_json(gate.APPROVAL), admission,
                         gate.live_release, APPROVAL, STAGE, core.staging.RECEIPT_DIR,
                         core.fast_stage_probe, 0, time.time)
        print(json.dumps(report, sort_keys=True, separators=(",", ":")))
        return 0
    except (OSError, ValueError, TypeError, ImportError, RecursionError):
        print("KMJ_RECEIPT_READBACK=BLOCKED")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
