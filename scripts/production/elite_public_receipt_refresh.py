#!/usr/bin/env python3
"""Fixed Elite-only public receipt maintenance. No approval or release mutation."""
import hashlib
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import time

ROOT = Path("/opt/kmj-main-platform-receipt-readback")
PINS = {
    "elite_release_receipt_readback.py": "81eef94482032b8108a00bd4eebe2dc8137c1314c7038b188c5ecae6c3c4004d",
    "elite_collect_staging_origin_receipt.py": "ae4f0639e5c74c4115ce120052d11238a2a0f97e62512c5e62e7c21e566d9080",
    "main_platform_autopublish_gate.py": "b4868a88e7c79f3311c064a7fff2515bc1a9b019b4d1dbc43c727db2c4ebd0ea",
    "release_admission_receipts.py": "43be3adb41b567a1712afa3771ac2fa88268ca3c4ce17d734c6578ac59a48ddc",
    "release_receipt_store.py": "cbcee357b0017926a0be1b6e826d96e52dcc3bd5264bc0a0e8d227dda5608512",
    "check-staging-readback.py": "d0bb11d45997da9eac4cbe58234e48d5e25f246148907e843e30d1d365e5c1",
}
SHA = re.compile(r"[a-f0-9]{40}\Z")
RELEASE = re.compile(r"platform-[a-f0-9]{12}\Z")
REMOTE = "https://github.com/kmjtechno/kmj-main-platform.git"
ORIGIN = "https://staging.kmjtechno.com"
ROUTES = ("/", "/products", "/login")
ENV = {"PATH": "/usr/bin:/bin", "HOME": "/nonexistent", "LANG": "C",
       "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
       "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_COUNT": "0"}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def verify_closure():
    for directory in (Path("/"), Path("/opt"), ROOT):
        s = directory.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid == 0
                and not s.st_mode & 0o7022, "CLOSURE_DIRECTORY")
    require(not ROOT.lstat().st_mode & 0o077, "CLOSURE_PRIVATE")
    require(set(p.name for p in ROOT.iterdir()) == set(PINS), "CLOSURE_LAYOUT")
    for name, digest in PINS.items():
        fd = os.open(ROOT / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        with os.fdopen(fd, "rb") as f:
            s = os.fstat(f.fileno())
            require(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1
                    and not s.st_mode & 0o7022 and 0 < s.st_size <= 32768, "CLOSURE_FILE")
            raw = f.read(32769)
            t = os.fstat(f.fileno())
            require(len(raw) == s.st_size and s.st_ctime_ns == t.st_ctime_ns
                    and hashlib.sha256(raw).hexdigest() == digest, "CLOSURE_DIGEST")


def fixed(argv):
    p = subprocess.run(argv, cwd="/", env=ENV, capture_output=True,
                       timeout=20, check=False)
    require(p.returncode == 0 and 0 < len(p.stdout) <= 65536, "FIXED_COMMAND")
    return p.stdout.decode("utf-8", "strict")


def parse_refs(text):
    rows = {}
    for line in text.splitlines():
        fields = line.split()
        require(len(fields) == 2 and SHA.fullmatch(fields[0])
                and fields[1] in ("refs/heads/main", "refs/heads/staging-approved")
                and fields[1] not in rows, "REF_FORMAT")
        rows[fields[1]] = fields[0]
    require(len(rows) == 2 and len(set(rows.values())) == 1, "REF_MISMATCH")
    return rows["refs/heads/main"]


def remote_candidate():
    return parse_refs(fixed(["/usr/bin/git", "-c", "credential.helper=",
                             "ls-remote", "--exit-code", REMOTE,
                             "refs/heads/main", "refs/heads/staging-approved"]))


def probe(route):
    require(route in ROUTES, "ROUTE_SCOPE")
    out = fixed(["/usr/bin/curl", "--disable", "--proto", "=https",
                 "--silent", "--show-error", "--connect-timeout", "5",
                 "--max-time", "18", "--max-redirs", "0",
                 "--dump-header", "-", "--output", "/dev/null",
                 "--write-out", "KMJ_HTTP_STATUS=%{http_code}", ORIGIN + route])
    m = re.search(r"KMJ_HTTP_STATUS=(\d{3})\Z", out)
    require(m is not None, "HTTP_STATUS")
    return m.group(1), out[:m.start()]


def refresh(remote, live, fetch, validate, write, clock=time.time):
    sha, prev = remote(), live()
    require(isinstance(sha, str) and SHA.fullmatch(sha)
            and isinstance(prev, str) and RELEASE.fullmatch(prev)
            and prev != "platform-" + sha[:12], "CANDIDATE_IDENTITY")
    evidence = {}
    for route in ROUTES:
        status, headers = fetch(route)
        require(len(headers) <= 65536, "HTTP_HEADERS")
        validate(sha, headers, status)
        evidence[route] = headers.encode("utf-8")
    require(remote() == sha and live() == prev, "RELEASE_IDENTITY_DRIFT")
    now = int(clock())
    digest = hashlib.sha256()
    for route in ROUTES:
        digest.update(route.encode() + b"\0" + evidence[route] + b"\0")
    for kind, artifact in (("staging-origin", hashlib.sha256(evidence["/"]).hexdigest()),
                           ("public-qa", digest.hexdigest())):
        require(live() == prev, "LIVE_DRIFT")
        write({"schema": "kmj.release.evidence-receipt.v1", "kind": kind,
               "host": "kmj-elite", "approvedSha": sha, "expectedCurrentRelease": prev,
               "capturedAt": now, "result": "pass", "artifactSha256": artifact})
    require(live() == prev, "LIVE_DRIFT")
    return sha


def main():
    try:
        require(len(sys.argv) == 1 and os.geteuid() == 0
                and socket.gethostname().split(".")[0] == "KMJ-elite", "HOST_SCOPE")
        verify_closure()
        sys.path.insert(0, str(ROOT))
        import elite_collect_staging_origin_receipt as common
        import main_platform_autopublish_gate as gate
        refresh(remote_candidate, gate.live_release, probe,
                common.readback.check_readback, common.write_receipt)
        print("KMJ_PUBLIC_RECEIPT_REFRESH=PASS")
        print("APPROVAL_MUTATION=NONE PRODUCTION_ACTIVATION=NOT_ATTEMPTED")
        return 0
    except (OSError, ValueError, subprocess.SubprocessError, UnicodeError):
        print("KMJ_PUBLIC_RECEIPT_REFRESH=BLOCKED")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
