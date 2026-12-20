#!/usr/bin/env python3
"""Reviewed stale signed-candidate reconciliation core for KMJ-elite V3 ledger.

Safely transitions an unreleased, stale `prepared` V3 release candidate (such as
sequence 150 at b43ff8b4739bce90fdeb9dbd48c9812c8123ac23 when protected main has
advanced to 0d0c1de75dc38b59b0c27f88cb605732f0621369) into an immutable terminal
`superseded_unreleased` disposition and reserves the strictly monotonic next
sequence (N + 1) without resetting the ledger, reusing sequence numbers,
deleting signed bytes, or mutating the existing live release pointer.

Source-only contract: never executes signing, publication, deployment, or
service restarts. Requires held shared signer fence, exact predecessor readback,
valid non-expired policy, and explicit owner confirmation.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

ALLOWED_REPO = "kmjtechno/kmj-codebridge"
DISPOSITION_STATE = "superseded_unreleased"
HEX40 = re.compile(r"^[0-9a-f]{40}$")
HEX64 = re.compile(r"^[0-9a-f]{64}$")
CONFIRM_FLAG = "--confirm-owner-reviewed-v3-stale-candidate-reconciliation"
LEGACY_PHASES = ("idle", "reserved", "prepared", "staged", "published", "live")
MAX_LEDGER_BYTES = 262144


class Blocked(Exception):
    pass


def need(ok: bool, code: str) -> None:
    if not ok:
        raise Blocked(code)


def digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def encode_canonical(record: dict) -> bytes:
    return (json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def parse_json_bytes(raw: bytes, code: str) -> dict:
    need(isinstance(raw, (bytes, bytearray)) and 2 <= len(raw) <= MAX_LEDGER_BYTES, code)
    try:
        parsed = json.loads(bytes(raw).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise Blocked(code) from None
    need(isinstance(parsed, dict), code)
    return parsed


def validate_policy(policy: dict, now_ms: int) -> None:
    need(isinstance(policy, dict), "V3_POLICY_INVALID")
    need(policy.get("schema") == 3, "V3_POLICY_SCHEMA_UNSUPPORTED")
    expires_at = policy.get("expiresAt")
    need(isinstance(expires_at, int) and not isinstance(expires_at, bool), "V3_POLICY_EXPIRY_INVALID")
    need(isinstance(now_ms, int) and not isinstance(now_ms, bool) and now_ms > 0, "V3_CLOCK_INVALID")
    need(now_ms < expires_at, "V3_POLICY_EXPIRED")
    repo = policy.get("repository", ALLOWED_REPO)
    need(repo == ALLOWED_REPO, "V3_POLICY_REPOSITORY_MISMATCH")


def validate_request(request: dict) -> None:
    need(isinstance(request, dict), "V3_RECONCILE_REQUEST_INVALID")
    need(request.get("repository") == ALLOWED_REPO, "V3_RECONCILE_REPO_MISMATCH")
    need(request.get("confirm") == CONFIRM_FLAG, "V3_RECONCILE_OWNER_CONFIRM_REQUIRED")
    for key in ("staleSourceSha", "targetMainSha", "preservedLiveRevision"):
        val = request.get(key)
        need(isinstance(val, str) and bool(HEX40.fullmatch(val)), f"V3_RECONCILE_{key.upper()}_INVALID")
    need(request["staleSourceSha"] != request["targetMainSha"], "V3_RECONCILE_SOURCE_NOT_STALE")
    for key in ("ownerApprovalDigest", "reviewerApprovalDigest"):
        val = request.get(key)
        need(isinstance(val, str) and bool(HEX64.fullmatch(val)), f"V3_RECONCILE_{key.upper()}_INVALID")
    need(request["ownerApprovalDigest"] != request["reviewerApprovalDigest"],
         "V3_RECONCILE_INDEPENDENT_REVIEW_REQUIRED")
    stale_seq = request.get("staleSequence")
    next_seq = request.get("successorSequence")
    need(isinstance(stale_seq, int) and not isinstance(stale_seq, bool) and stale_seq >= 1,
         "V3_RECONCILE_STALE_SEQUENCE_INVALID")
    need(isinstance(next_seq, int) and not isinstance(next_seq, bool) and next_seq == stale_seq + 1,
         "V3_RECONCILE_SEQUENCE_NOT_MONOTONIC")


def collect_used_sequences(ledger: dict) -> set[int]:
    used: set[int] = set()
    for key in ("sequence", "lastPublishedSequence", "nextSequence"):
        val = ledger.get(key)
        if isinstance(val, int) and not isinstance(val, bool) and val >= 1:
            if key != "nextSequence":
                used.add(val)
    release = ledger.get("release")
    if isinstance(release, dict):
        seq = release.get("sequence")
        if isinstance(seq, int) and not isinstance(seq, bool) and seq >= 1:
            used.add(seq)
    for collection_key in ("history", "dispositions"):
        items = ledger.get(collection_key, [])
        if items is not None:
            need(isinstance(items, list), "V3_LEDGER_HISTORY_INVALID")
            for item in items:
                need(isinstance(item, dict), "V3_LEDGER_HISTORY_ENTRY_INVALID")
                seq = item.get("sequence")
                if isinstance(seq, int) and not isinstance(seq, bool) and seq >= 1:
                    used.add(seq)
    return used


def build_reconciled_ledger(
    ledger_raw: bytes,
    policy: dict,
    request: dict,
    *,
    ack_present: bool,
    now_ms: int,
) -> tuple[str, dict, bytes]:
    """Compute the exact reconciled ledger bytes or report idempotent completion.

    Returns (status, reconciled_dict, canonical_bytes):
      - status == "ALREADY_RECONCILED" when the exact stale sequence was already
        disposed with matching immutable metadata (safe replay).
      - status == "RECONCILE_READY" when a fresh transition is valid.
    """
    validate_policy(policy, now_ms)
    validate_request(request)
    ledger = parse_json_bytes(ledger_raw, "V3_LEDGER_JSON_INVALID")

    stale_seq = request["staleSequence"]
    next_seq = request["successorSequence"]
    stale_sha = request["staleSourceSha"]
    target_sha = request["targetMainSha"]
    live_rev = request["preservedLiveRevision"]

    # Check idempotent replay first: if this exact stale sequence is already
    # recorded as superseded_unreleased and the live pointer is untouched.
    dispositions = ledger.get("dispositions", [])
    need(isinstance(dispositions, list), "V3_LEDGER_DISPOSITIONS_INVALID")
    for entry in dispositions:
        if entry.get("sequence") == stale_seq:
            need(
                entry.get("disposition") == DISPOSITION_STATE
                and entry.get("sourceSha") == stale_sha
                and entry.get("successorSequence") == next_seq
                and entry.get("targetMainSha") == target_sha
                and entry.get("preservedLiveRevision") == live_rev,
                "V3_RECONCILE_DISPOSITION_CONFLICT",
            )
            live = ledger.get("release", {})
            need(isinstance(live, dict) and live.get("revision") == live_rev,
                 "V3_LIVE_POINTER_MISMATCH")
            return "ALREADY_RECONCILED", ledger, encode_canonical(ledger)

    # Never reconcile an already acknowledged or published release.
    need(not ack_present, "V3_STALE_CANDIDATE_ALREADY_ACKNOWLEDGED")
    phase = ledger.get("phase")
    need(phase == "prepared", "V3_LEDGER_PHASE_NOT_PREPARED")

    prepared = ledger.get("prepared")
    need(isinstance(prepared, dict), "V3_PREPARED_CANDIDATE_MISSING")
    need(prepared.get("sequence") == stale_seq, "V3_PREPARED_SEQUENCE_MISMATCH")
    need(prepared.get("sourceSha") == stale_sha, "V3_PREPARED_SOURCE_MISMATCH")

    # Preserve immutable published predecessor / live release pointer.
    live = ledger.get("release")
    need(isinstance(live, dict), "V3_LIVE_RELEASE_PREDECESSOR_MISSING")
    need(live.get("revision") == live_rev, "V3_LIVE_POINTER_MISMATCH")
    live_seq = live.get("sequence")
    need(isinstance(live_seq, int) and not isinstance(live_seq, bool) and live_seq < stale_seq,
         "V3_LIVE_SEQUENCE_ORDER_INVALID")

    # Sequence uniqueness: successor sequence MUST NOT already exist anywhere.
    used = collect_used_sequences(ledger)
    need(next_seq not in used, "V3_SUCCESSOR_SEQUENCE_ALREADY_USED")

    disposition_record = {
        "schema": 1,
        "sequence": stale_seq,
        "sourceSha": stale_sha,
        "disposition": DISPOSITION_STATE,
        "preservedSignatureDigest": prepared.get("signatureDigest"),
        "preservedArtifactDigest": prepared.get("artifactDigest"),
        "preservedLiveRevision": live_rev,
        "successorSequence": next_seq,
        "targetMainSha": target_sha,
        "ownerApprovalDigest": request["ownerApprovalDigest"],
        "reviewerApprovalDigest": request["reviewerApprovalDigest"],
        "reconciledAtMs": now_ms,
    }

    reconciled = json.loads(json.dumps(ledger))
    # Consumer-compatible phase transition: return to "live" (existing consumer
    # enum) while preserving the exact live release pointer and advancing
    # nextSequence monotonically to N + 1 so no sequence is ever reused.
    reconciled["phase"] = "live"
    reconciled["prepared"] = None
    reconciled["lastDisposedSequence"] = stale_seq
    reconciled["nextSequence"] = next_seq
    reconciled["dispositions"] = [*dispositions, disposition_record]
    reconciled["release"] = dict(live)
    return "RECONCILE_READY", reconciled, encode_canonical(reconciled)


def fsync_dir(directory: Path) -> None:
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_exclusive_synced(path: Path, data: bytes, mode: int = 0o600) -> str:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(os.dup(fd), "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
    finally:
        os.close(fd)
    fsync_dir(path.parent)
    return digest(data)


def read_regular_exact(path: Path, max_bytes: int = MAX_LEDGER_BYTES) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        st = os.fstat(fd)
        need(0 < st.st_size <= max_bytes, "V3_LEDGER_SIZE_INVALID")
        with os.fdopen(os.dup(fd), "rb") as handle:
            raw = handle.read(max_bytes + 1)
        need(len(raw) == st.st_size, "V3_LEDGER_SHORT_READ")
        return raw
    finally:
        os.close(fd)


def apply_fenced_reconciliation(
    ledger_path: Path,
    policy: dict,
    request: dict,
    *,
    ack_present: bool,
    now_ms: int,
    fence_check,
) -> dict:
    """Atomically apply a fenced stale-candidate reconciliation with rollback.

    `fence_check(expected_bytes)` must assert that the shared signer lock and
    release fence are still held and no concurrent writer mutated the ledger.
    """
    ledger_path = Path(ledger_path)
    need(callable(fence_check), "V3_SHARED_SIGNER_FENCE_REQUIRED")

    before_bytes = read_regular_exact(ledger_path)
    before_sha = digest(before_bytes)
    fence_check(before_bytes)

    status, _, after_bytes = build_reconciled_ledger(
        before_bytes, policy, request, ack_present=ack_present, now_ms=now_ms
    )
    if status == "ALREADY_RECONCILED":
        return {
            "state": "ALREADY_RECONCILED",
            "ledgerSha256": before_sha,
            "livePointerUnchanged": True,
            "sequenceReused": False,
        }

    after_sha = digest(after_bytes)
    stage_dir = Path(tempfile.mkdtemp(prefix=".v3-reconcile-", dir=ledger_path.parent))
    os.chmod(stage_dir, 0o700)
    fsync_dir(ledger_path.parent)

    backup_file = stage_dir / "ledger.original.json"
    pending_file = stage_dir / "ledger.pending.json"
    write_exclusive_synced(backup_file, before_bytes, 0o600)
    write_exclusive_synced(pending_file, after_bytes, 0o600)
    write_exclusive_synced(
        stage_dir / "reconciliation-prepared.json",
        encode_canonical({
            "schema": 1,
            "state": "PREPARED",
            "beforeSha256": before_sha,
            "afterSha256": after_sha,
            "staleSequence": request["staleSequence"],
            "successorSequence": request["successorSequence"],
        }),
        0o600,
    )

    fence_check(before_bytes)
    need(read_regular_exact(ledger_path) == before_bytes, "V3_LEDGER_CONCURRENT_MUTATION")

    try:
        os.replace(pending_file, ledger_path)
        fsync_dir(ledger_path.parent)
        observed = read_regular_exact(ledger_path)
        need(observed == after_bytes, "V3_LEDGER_REPLACEMENT_UNVERIFIED")
        fence_check(observed)
    except Exception:
        # Roll back ONLY if the ledger holds either our exact replacement or
        # the unchanged original; never overwrite an unknown concurrent write.
        current = read_regular_exact(ledger_path)
        need(current in (before_bytes, after_bytes), "V3_ROLLBACK_CONCURRENT_MUTATION")
        if current != before_bytes:
            restore_file = stage_dir / "ledger.rollback.json"
            write_exclusive_synced(restore_file, before_bytes, 0o600)
            os.replace(restore_file, ledger_path)
            fsync_dir(ledger_path.parent)
            need(read_regular_exact(ledger_path) == before_bytes, "V3_ROLLBACK_UNVERIFIED")
        write_exclusive_synced(
            stage_dir / "reconciliation-rolled-back.json",
            encode_canonical({"schema": 1, "state": "ROLLED_BACK", "restoredSha256": before_sha}),
            0o600,
        )
        return {
            "state": "ROLLED_BACK",
            "ledgerSha256": before_sha,
            "stageDir": stage_dir.name,
            "livePointerUnchanged": True,
            "sequenceReused": False,
        }

    write_exclusive_synced(
        stage_dir / "reconciliation-committed.json",
        encode_canonical({
            "schema": 1,
            "state": "RECONCILED",
            "beforeSha256": before_sha,
            "afterSha256": after_sha,
            "disposedSequence": request["staleSequence"],
            "successorSequence": request["successorSequence"],
        }),
        0o600,
    )
    return {
        "state": "RECONCILED",
        "beforeSha256": before_sha,
        "ledgerSha256": after_sha,
        "disposedSequence": request["staleSequence"],
        "successorSequence": request["successorSequence"],
        "stageDir": stage_dir.name,
        "livePointerUnchanged": True,
        "sequenceReused": False,
    }
