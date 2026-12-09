"""Signed predecessor/candidate runtime admission for the fixed dev Supervisor.

Read-only, no signing, installation, unit changes, or authority. The caller
must supply the already source-attested historical installer and hold the
existing host maintenance fences during admission and any later replacement.
Revalidate identities before every mutation; a receipt is not a live proof.
"""
import hashlib
import json
from pathlib import Path
import re

BASE = Path("/opt/kmj-codebridge-stable/releases")
STATIC = Path("/var/lib/kmj-codebridge-releases/stable")
CURRENT = BASE.parent / "current"


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def signed_runtime(installer, revision):
    need(type(revision) is str and re.fullmatch(r"[a-f0-9]{40}", revision),
         "DEV_SUPERVISOR_EXACT_REVISION_REQUIRED")
    need(installer.STATIC == STATIC and installer.RELEASES == BASE
         and installer.CURRENT == CURRENT, "DEV_SUPERVISOR_FIXED_SCOPE_REQUIRED")
    location = STATIC / revision
    raw = installer.root_file(location / "release-manifest.json", 65536)
    signature = installer.root_file(location / "release-manifest.sig", 4096)
    manifest, stem, archive_name = installer.manifest_identity(raw, revision)
    installer.verify_signature(raw, signature)
    archive = installer.root_file(location / archive_name, 300_000_000)
    need(len(archive) == manifest["bytes"]
         and hashlib.sha256(archive).hexdigest() == manifest["sha256"],
         "DEV_SUPERVISOR_SIGNED_ARCHIVE_MISMATCH")
    version = manifest["version"]
    need(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version) is not None,
         "DEV_SUPERVISOR_VERSION_INVALID")
    source = BASE / f"{version}-{revision[:12]}"
    installer.verify_archive_tree(source, archive, stem)
    marker = json.loads(installer.root_file(source / ".codebridge-release.json", 4096))
    expected = {"schema": 1, "version": version, "revision": revision,
                "sequence": manifest["sequence"], "sha256": manifest["sha256"]}
    need(type(marker) is dict and marker == expected
         and type(marker["schema"]) is int and type(marker["sequence"]) is int,
         "DEV_SUPERVISOR_RELEASE_MARKER_MISMATCH")
    return {"runtime": str(source), **expected,
            "manifestSha256": hashlib.sha256(raw).hexdigest()}


def signed_pair(installer, predecessor, candidate, configured_directory):
    old = signed_runtime(installer, predecessor)
    new = old if predecessor == candidate else signed_runtime(installer, candidate)
    need(configured_directory == old["runtime"], "DEV_SUPERVISOR_PREDECESSOR_NOT_CONFIGURED")
    need(old == new or (old["runtime"] != new["runtime"]
                       and new["sequence"] > old["sequence"]),
         "DEV_SUPERVISOR_SIGNED_SEQUENCE_NOT_ADVANCING")
    # The candidate must be the stable agent's current signed release. A
    # previous Supervisor may legitimately remain pinned to an older release.
    need(CURRENT.is_symlink() and CURRENT.resolve(strict=True) == Path(new["runtime"]),
         "DEV_SUPERVISOR_CANDIDATE_NOT_CURRENT")
    return {"predecessor": old, "candidate": new,
            "protectedRuntimeDirectories": sorted({old["runtime"], new["runtime"]}),
            "authorization": "NONE", "changesApplied": False, "fleetVerified": False}
