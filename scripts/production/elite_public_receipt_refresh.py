#!/usr/bin/env python3
"""Fixed Elite-only public receipt maintenance. No approval or release mutation."""
import hashlib
from html.parser import HTMLParser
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
    "elite_release_receipt_readback.py": "5ae3e0f778264fc98570aaed880bec9d7805e45c916fae94f5a4f6832dc14efb",
    "elite_collect_staging_origin_receipt.py": "ae4f0639e5c74c4115ce120052d11238a2a0f97e62512c5e62e7c21e566d9080",
    "main_platform_autopublish_gate.py": "b4868a88e7c79f3311c064a7fff2515bc1a9b019b4d1dbc43c727db2c4ebd0ea",
    "release_admission_receipts.py": "43be3adb41b567a1712afa3771ac2fa88268ca3c4ce17d734c6578ac59a48ddc",
    "release_receipt_store.py": "cbcee357b0017926a0be1b6e826d96e52dcc3bd5264bc0a0e8d227dda5608512",
    "check-staging-readback.py": "d0bb11d45997da9eac4cbe58234e48d5e25f246148907e843e30d1d365e5c5c1",
}
SHA = re.compile(r"[a-f0-9]{40}\Z")
RELEASE = re.compile(r"platform-[a-f0-9]{12}\Z")
REMOTE = "https://github.com/kmjtechno/kmj-main-platform.git"
ORIGIN = "https://staging.kmjtechno.com"
ROUTES = ("/", "/products", "/login", "/contact-sales")
STAGE = Path("/home/kmjstage/htdocs/staging.kmjtechno.com")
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


def fixed(argv, limit=65536):
    p = subprocess.run(argv, cwd="/", env=ENV, capture_output=True,
                       timeout=20, check=False)
    require(p.returncode == 0 and 0 < len(p.stdout) <= limit, "FIXED_COMMAND")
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


def staged_candidate():
    require(STAGE.is_symlink(), "STAGE_LINK")
    path = STAGE.resolve(strict=True)
    sha = path.parent.parent.name
    require(SHA.fullmatch(sha) and path == Path("/home/kmjstage/releases") / sha / "apps/platform",
            "STAGE_TARGET")
    return sha


class SalesForm(HTMLParser):
    """Inspect one anonymous GET in memory. Never persist form data or cookies."""
    def __init__(self):
        super().__init__()
        self.fields = None
        self.found = False

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if tag == "form":
            sales = (attr.get("method") == "post" and
                     attr.get("action") in ("/contact-sales", ORIGIN + "/contact-sales"))
            self.fields = set() if sales else None
        elif self.fields is not None and tag in ("input", "select", "textarea") and "disabled" not in attr:
            name = attr.get("name")
            if name not in ("_token", "reference") or attr.get("value"):
                self.fields.add(name)

    def handle_endtag(self, tag):
        if tag == "form" and self.fields is not None:
            if {"_token", "reference", "product", "email", "details", "consent"} <= self.fields:
                self.found = True
            self.fields = None


def probe(route, local):
    require(route in ROUTES and type(local) is bool, "ROUTE_SCOPE")
    sales = route == "/contact-sales"
    # Pin only the address for the local vhost. Keep the hostname, SNI and certificate checks.
    argv = ["/usr/bin/curl", "--disable", "--proto", "=https", "--noproxy", "*",
            "--silent", "--show-error", "--connect-timeout", "4",
            "--max-time", "9", "--max-redirs", "0", "--dump-header", "-"]
    if local:
        argv.extend(["--resolve", "staging.kmjtechno.com:443:127.0.0.1"])
    argv.extend(["--max-filesize", "262144"] if sales else ["--output", "/dev/null"])
    out = fixed(argv + ["--write-out", "KMJ_HTTP_STATUS=%{http_code}", ORIGIN + route], 327680)
    m = re.search(r"KMJ_HTTP_STATUS=(\d{3})\Z", out)
    require(m is not None and m.group(1) == "200", "HTTP_STATUS")
    headers = out[:m.start()]
    if sales:
        # Keep untrusted HTML out of the HTTP identity parser. Refuse interim responses.
        head, sep, body = headers.partition("\r\n\r\n")
        require(sep and len(body.encode()) <= 262144, "HTTP_FRAME")
        headers = head + sep
        form = SalesForm()
        form.feed(body)
        form.close()
        require(form.found, "CONTACT_SALES_FORM")
    return m.group(1), headers


def refresh(remote, live, fetch, validate, write, clock=time.time, *, stage=staged_candidate):
    sha, prev = remote(), live()
    require(isinstance(sha, str) and SHA.fullmatch(sha) and stage() == sha
            and isinstance(prev, str) and RELEASE.fullmatch(prev)
            and prev != "platform-" + sha[:12], "CANDIDATE_IDENTITY")
    digests = []
    for local in (True, False):
        digest = hashlib.sha256()
        for route in ROUTES:
            status, headers = fetch(route, local)
            require(len(headers.encode("utf-8")) <= 65536, "HTTP_HEADERS")
            validate(sha, headers, status)
            digest.update(route.encode() + b"\0" + headers.encode("utf-8") + b"\0")
        digests.append(digest.hexdigest())
    require(remote() == sha and live() == prev and stage() == sha, "RELEASE_IDENTITY_DRIFT")
    now = int(clock())
    for kind, artifact in zip(("staging-origin", "public-qa"), digests):
        require(live() == prev and stage() == sha, "POINTER_DRIFT")
        write({"schema": "kmj.release.evidence-receipt.v1", "kind": kind,
               "host": "kmj-elite", "approvedSha": sha, "expectedCurrentRelease": prev,
               "capturedAt": now, "result": "pass", "artifactSha256": artifact})
    require(live() == prev and stage() == sha, "POINTER_DRIFT")
    return sha


def main():
    try:
        require(len(sys.argv) == 1 and os.geteuid() == 0
                and socket.gethostname().split(".")[0] == "KMJ-elite", "HOST_SCOPE")
        verify_closure()
        sys.path.insert(0, str(ROOT))
        import elite_collect_staging_origin_receipt as common
        import main_platform_autopublish_gate as gate
        import release_receipt_store as store

        def write_verified(receipt):
            path = common.write_receipt(receipt)
            require(store.read_protected(path) == receipt, "RECEIPT_READBACK")

        refresh(remote_candidate, gate.live_release, probe,
                common.readback.check_readback, write_verified)
        print("KMJ_PUBLIC_RECEIPT_REFRESH=PASS")
        print("APPROVAL_MUTATION=NONE PRODUCTION_ACTIVATION=NOT_ATTEMPTED")
        return 0
    except (OSError, ValueError, subprocess.SubprocessError, UnicodeError):
        print("KMJ_PUBLIC_RECEIPT_REFRESH=BLOCKED")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
