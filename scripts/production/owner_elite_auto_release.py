#!/usr/bin/env python3
"""KMJ-elite unattended owner-signed stable release (systemd oneshot, root).

Runs every few minutes from kmj-codebridge-auto-release.timer. It never signs
anything: it only applies a release that is ALREADY owner-signed (Ed25519 against
the root-owned trust file + pinned owner SPKI) and already merged to protected
main through an owner-approved PR. The signature plus that approval are the
release approval; this replaces the manual --manifest-sha256 root block.

Per tick, at most one release is processed: the LOWEST eligible sequence above
the verified live gateway. Failed/uncertain attempted revisions stay quarantined;
a later independently signed revision can proceed from a healthy live baseline:
  publish -> feed -> cutover   (all delegated to the hash-pinned owner_elite_release.py)

Safety rails:
  * kill switch: /etc/kmj-codebridge-release/auto-release.disabled stops everything
  * a release whose gateway cutover failed or rolled back is never retried
    automatically (recorded in root-owned state; the owner clears it)
  * cooldown between successful cutovers; no waiting inside a tick
  * root-only, KMJ-elite-only; no arguments, URLs or paths from outside
"""
import hashlib
import importlib.util
import json
import math
import os
import pathlib
import re
import socket
import stat
import sys
import tempfile
import time

HERE = pathlib.Path(__file__).resolve().parent
RELEASE_FILE = "owner_elite_release.py"
RELEASE_SHA256 = "33bcac569e0a39e13f04949fe1d0f9991c8022e07c939e9478427ac14e189136"
STATE_DIR = pathlib.Path("/var/lib/kmj-codebridge-release")
STATE = STATE_DIR / "auto-release-state.json"
DISABLED = pathlib.Path("/etc/kmj-codebridge-release/auto-release.disabled")
ARTIFACT_V3_POLICY = pathlib.Path("/etc/kmj-codebridge-release/artifact-v3-policy.json")
RUN_DIR = pathlib.Path("/run/kmj-codebridge-release")
API = ("https://api.github.com/repos/kmjtechno/kmj-codebridge/contents/"
       "releases/stable?ref=main")
COOLDOWN_SECONDS = 1800
MAX_STATE_BYTES = 32768
MAX_LISTING = 400
REV_RE = re.compile(r"^[a-f0-9]{40}$")


class Blocked(Exception):
    pass


def need(condition, code):
    if not condition:
        raise Blocked(code)


# ---------------------------------------------------------------- pure logic
def kill_switch_active(path=DISABLED):
    return os.path.lexists(path)


def parse_listing(raw, rev_re):
    """Names of directories that look like a release revision."""
    try:
        items = json.loads(raw)
    except ValueError:
        raise Blocked("LISTING_NOT_JSON") from None
    need(isinstance(items, list) and len(items) <= MAX_LISTING, "LISTING_SHAPE_INVALID")
    names = []
    for item in items:
        if (isinstance(item, dict) and item.get("type") == "dir"
                and isinstance(item.get("name"), str)
                and rev_re.fullmatch(item["name"])):
            names.append(item["name"])
    return sorted(names)


def pick_next(known, live_sequence, state):
    """Lowest sequence above the live one that was not already attempted."""
    attempted = state.get("attempted", {})
    options = [(seq, rev) for rev, seq in known.items()
               if seq > live_sequence and rev not in attempted]
    return min(options)[1] if options else None


def cooldown_ok(state, now, seconds=COOLDOWN_SECONDS):
    last = state.get("lastCutoverAt", 0)
    if not last or not isinstance(last, (int, float)):
        return True  # no earlier automatic cutover recorded
    return now - last >= seconds


def clean_state(raw):
    need(isinstance(raw, dict), "STATE_INVALID")
    seen = raw.get("seen", {})
    attempted = raw.get("attempted", {})
    need(isinstance(seen, dict) and isinstance(attempted, dict)
         and len(seen) <= 1000 and len(attempted) <= 1000, "STATE_INVALID")
    for rev, seq in seen.items():
        need(isinstance(rev, str) and REV_RE.fullmatch(rev)
             and type(seq) is int and 1 <= seq <= 99999,
             "STATE_INVALID")
    for rev, when in attempted.items():
        need(isinstance(rev, str) and REV_RE.fullmatch(rev)
             and type(when) in (int, float) and math.isfinite(when) and when >= 0,
             "STATE_INVALID")
    last = raw.get("lastCutoverAt", 0)
    need(type(last) in (int, float) and math.isfinite(last) and last >= 0, "STATE_INVALID")
    return {"seen": dict(seen), "attempted": dict(attempted), "lastCutoverAt": last}


def process(r, key, names, now, state, tmp, persist=None):
    """One tick. Returns (outcome, state); raises Blocked for hard failures.

    `r` is the pinned owner_elite_release module (or a stand-in in tests)."""
    live_sequence = r.verified_live_release()["sequence"]
    known = dict(state["seen"])
    for rev in names:
        if rev in known:
            continue
        raw = r.fetch(f"{r.RAW}/{rev}/release-manifest.json", tmp / f"m-{rev[:8]}")
        try:
            known[rev] = r.parse_manifest(raw, rev)["sequence"]
        except r.Blocked:
            continue
    # Completed older releases cannot be retried once a newer healthy runtime
    # is proved. Retain every failed/uncertain attempt still ahead of it.
    attempted = {rev: when for rev, when in state["attempted"].items()
                 if known.get(rev, live_sequence + 1) > live_sequence}
    state = {**state, "seen": known, "attempted": attempted}
    rev = pick_next(known, live_sequence, state)
    if rev is None:
        return "NOTHING_TO_DO", state
    manifest = r.fetch(f"{r.RAW}/{rev}/release-manifest.json", tmp / "manifest-approve")
    args = {"rev": rev, "manifest_sha256": hashlib.sha256(manifest).hexdigest(),
            "step": "all", "apply": True}
    try:
        release = r.step_publish(args, key, tmp)
    except r.Blocked as error:
        # The GitHub release archive appears only after the publish workflow ran.
        if error.args and error.args[0] == "HTTPS_DOWNLOAD_FAILED":
            return "NOT_READY_ARCHIVE_MISSING", state
        raise
    r.step_feed(args)
    if not cooldown_ok(state, now):
        return "COOLDOWN_CUTOVER_DEFERRED", state
    attempt_recorded = False

    def before_mutation():
        nonlocal state, attempt_recorded
        attempted[rev] = now
        state = {**state, "attempted": dict(attempted)}
        if persist:
            persist(state)
        attempt_recorded = True

    r.UPDATER_WAIT_SECONDS = 0
    try:
        # The pinned adapter invokes this fence under its cutover lock, after
        # preflight and immediately before its first drop-in write. Waiting
        # for an updater or a preflight outage never becomes a sticky attempt.
        r.step_cutover(args, tmp, before_mutation=before_mutation)
        after = r.verified_live_release()
        if after["sequence"] == release["sequence"] and after["revision"] == rev:
            return "CUTOVER_DONE", {**state, "lastCutoverAt": now}
        if attempt_recorded:
            raise r.Blocked("CUTOVER_OUTCOME_UNVERIFIED")
    except r.Blocked as error:
        error.auto_release_attempted = attempt_recorded
        raise
    # Runtime not installed by the signed updater yet: retry on the next tick.
    return "WAITING_FOR_UPDATER", state


# ------------------------------------------------------------------ real host
def load_release():
    path = HERE / RELEASE_FILE
    need(path.is_file() and not path.is_symlink()
         and hashlib.sha256(path.read_bytes()).hexdigest() == RELEASE_SHA256,
         "RELEASE_SCRIPT_MISSING_OR_CHANGED")
    spec = importlib.util.spec_from_file_location("kmj_elite_release", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_state(strict=True, path=STATE):
    if not os.path.lexists(path):
        return {"seen": {}, "attempted": {}, "lastCutoverAt": 0}
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0))
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_nlink == 1
             and st.st_size <= MAX_STATE_BYTES and (st.st_mode & 0o077) == 0
             and (not strict or st.st_uid == 0), "STATE_UNTRUSTED")
        raw = os.read(fd, MAX_STATE_BYTES + 1)
    finally:
        os.close(fd)
    try:
        return clean_state(json.loads(raw))
    except ValueError:
        raise Blocked("STATE_INVALID") from None


def save_state(state, path=STATE):
    data = json.dumps(clean_state(state), sort_keys=True, allow_nan=False).encode()
    need(len(data) <= MAX_STATE_BYTES, "STATE_TOO_LARGE")
    try:
        path.parent.mkdir(mode=0o700)
        created = True
    except FileExistsError:
        created = False
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    temp = None
    try:
        info = os.fstat(directory)
        need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
             and (info.st_mode & 0o022) == 0, "STATE_DIR_UNTRUSTED")
        if created:
            parent = os.open(path.parent.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(parent)
            finally:
                os.close(parent)
        fd, temp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "wb", closefd=False) as out:
                out.write(data)
                out.flush()
                os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(temp, path)
        temp = None
        # The attempt fence must survive a power loss as well as a process
        # restart. Sync the directory entry before any cutover may begin.
        os.fsync(directory)
    finally:
        if temp is not None:
            os.unlink(temp)
        os.close(directory)


def run():
    need(getattr(os, "geteuid", lambda: 1)() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite", "WRONG_ROOT_OR_HOST")
    if kill_switch_active():
        print("AUTO_RELEASE=DISABLED_BY_OWNER")
        return 0
    # Any V3 enrollment marker hands off authority, including malformed files
    # or dangling links. Presence never proves V3 approval; it only prevents
    # the legacy publisher/feed timer racing an enrolled V3 transaction.
    if os.path.lexists(ARTIFACT_V3_POLICY):
        print("AUTO_RELEASE=DEFERRED_TO_ARTIFACT_V3")
        return 0
    r = load_release()
    key = r.trust_key()
    state = load_state()
    RUN_DIR.mkdir(mode=0o700, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="tick-", dir=RUN_DIR) as directory:
        tmp = pathlib.Path(directory)
        listing = r.fetch(API, tmp / "listing")
        names = parse_listing(listing, r.REV_RE)
        try:
            outcome, state = process(r, key, names, time.time(), state, tmp, save_state)
        except r.Blocked as error:
            # Hard failure after the cutover was attempted stays recorded: no auto retry.
            reason = error.args[0] if error.args else "UNCLASSIFIED"
            print("AUTO_RELEASE=" + ("BLOCKED_NO_AUTO_RETRY"
                  if getattr(error, "auto_release_attempted", False)
                  else "BLOCKED_BEFORE_CUTOVER"))
            print("REASON=" + str(reason))
            return 2
        save_state(state)
    print("AUTO_RELEASE=" + outcome)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(run())
    except Blocked as error:
        print("AUTO_RELEASE=BLOCKED")
        print("REASON=" + (str(error.args[0]) if error.args else "UNCLASSIFIED"))
        sys.exit(2)
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError):
        print("AUTO_RELEASE=BLOCKED")
        print("REASON=UNCLASSIFIED")
        sys.exit(2)
