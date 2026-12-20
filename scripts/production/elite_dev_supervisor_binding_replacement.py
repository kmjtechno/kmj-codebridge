"""Offline dev Supervisor runtime replacement plan, never an installer.

Only an exact existing reviewed dev unit pair is eligible. The production
root Supervisor and all other units are deliberately out of scope.
A host adapter must independently verify both signed archive trees, active
job drain, effective unit properties, socket ACL, and fresh authenticated
process identity before and after any actual replacement.
"""
import hashlib
import re

BASE = "/opt/kmj-codebridge-stable/releases"
SERVICE = "kmj-codebridge-dev-supervisor.service"
SOCKET = "kmj-codebridge-dev-supervisor.socket"
NODES = ("/opt/kmj-codebridge-node/bin/node", "/usr/bin/node")


def runtime(version, revision):
    if (type(version) is not str or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
            or type(revision) is not str or not re.fullmatch(r"[a-f0-9]{40}", revision)):
        raise ValueError("DEV_SUPERVISOR_RELEASE_IDENTITY_INVALID")
    return f"{BASE}/{version}-{revision[:12]}"


def plan(renderer, existing, old_version, old_revision, new_version, new_revision, node):
    """Compare exact rendered bytes; produce only a service runtime substitution."""
    if node not in NODES:
        raise ValueError("DEV_SUPERVISOR_NODE_INVALID")
    old = runtime(old_version, old_revision)
    new = runtime(new_version, new_revision)
    if old == new and old_revision != new_revision:
        raise ValueError("DEV_SUPERVISOR_RUNTIME_IDENTITY_COLLISION")
    before = renderer.render_units(old_revision, node, old_version)
    after = renderer.render_units(new_revision, node, new_version)
    if (type(existing) is not dict or set(existing) != {SERVICE, SOCKET}
            or set(before) != {SERVICE, SOCKET} or set(after) != {SERVICE, SOCKET}
            or any(type(existing[name]) is not bytes for name in existing)):
        raise ValueError("DEV_SUPERVISOR_UNIT_SET_INVALID")
    if any(existing[name] != before[name].encode("utf-8") for name in existing):
        raise ValueError("DEV_SUPERVISOR_EXISTING_UNIT_DRIFT")
    if before[SOCKET] != after[SOCKET]:
        raise ValueError("DEV_SUPERVISOR_SOCKET_CHANGED")
    # Independently constrain differences to exactly two full lines.
    old_service = before[SERVICE]
    expected = old_service
    for old_line, new_line in (
        (f"WorkingDirectory={old}\n", f"WorkingDirectory={new}\n"),
        (f"ExecStart={node} {old}/src/cli.js supervisor\n",
         f"ExecStart={node} {new}/src/cli.js supervisor\n"),
    ):
        if expected.count(old_line) != 1:
            raise ValueError("DEV_SUPERVISOR_BINDING_AMBIGUOUS")
        expected = expected.replace(old_line, new_line)
    if expected != after[SERVICE]:
        raise ValueError("DEV_SUPERVISOR_HARDENING_CHANGED")
    replacement = expected.encode("utf-8")
    return {
        "state": "ALREADY_CONFIGURED" if old == new else "REPLACEMENT_CANDIDATE",
        "unit": SERVICE,
        "originalSha256": hashlib.sha256(existing[SERVICE]).hexdigest(),
        "candidateSha256": hashlib.sha256(replacement).hexdigest(),
        "replacement": replacement,
        "protectedRuntimeDirectories": sorted({old, new}),
        "socketChanged": False,
        "changesApplied": False,
        "authorization": "NONE",
        "fleetVerified": False,
    }
