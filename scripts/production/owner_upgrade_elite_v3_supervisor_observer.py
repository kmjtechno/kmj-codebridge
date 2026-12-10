#!/usr/bin/env python3
"""Reviewed local owner migration candidate, not a remotely exposed capability.

Migrates ONLY the existing V3 controller to the exact observer successor.
No new publisher, signing, deployment, service replacement, or enrollment.
Default is read-only; application needs a separate explicit owner confirmation.
A retained stage on a later invocation requires deliberate owner reconciliation.
"""
import hashlib
import json
import os
from pathlib import Path
import socket
import stat
import sys
import time
import types

SOURCE = Path(__file__).resolve().parent
CONFIRM = "--confirm-owner-reviewed-v3-supervisor-observer-migration"
RECOVER = "--confirm-owner-reviewed-v3-supervisor-committed-recovery"
PINS = {
    "owner_upgrade_elite_artifact_release_v3.py": "16deaf026e9ecfc20f1fb26fc377e53c331aea55163e48e893e479e24cea6749",
    "owner_upgrade_elite_artifact_ancestry_v3.py": "16c4b7a846b34a02de773a23865c9631f0373b12dbc1f474c8b5c055afbaf066",
    "elite_v3_supervisor_migration_qualification.py": "2b23c7c9064658e0aade8134cb8d531d2de22a79319974125091984c7858a38a",
    "elite_v3_supervisor_controller_transaction.py": "598b9e2d3f5272b5f05b80afa3251587eb61d38ddc42b18431757bac9cc735a6",
    "elite_v3_supervisor_successor_candidate.py": "cdccca8bb70f845d90fb85e66110424aa315ada4495e33c68c4a20958dcad4f2",
    "elite_supervisor_binding_v3.py": "77fbfb9e9e66d416f900eadfe2d7f8b12d28b98b56a86839a803f97468761576",
    "owner_elite_artifact_release_v3.py": "cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828",
}


class Blocked(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Blocked(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def root_source(name):
    need(name in PINS, "V3_SUPERVISOR_SOURCE_UNKNOWN")
    file = SOURCE / name
    for directory in reversed(file.parents):
        s = os.lstat(directory)
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022,
             "V3_SUPERVISOR_SOURCE_PARENT_UNTRUSTED")
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        fields = lambda s: (s.st_dev, s.st_ino, s.st_uid, s.st_mode, s.st_nlink,
                            s.st_size, s.st_mtime_ns, s.st_ctime_ns)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == 0
             and before.st_nlink == 1 and not before.st_mode & 0o6022
             and 0 < before.st_size <= 1048576,
             "V3_SUPERVISOR_SOURCE_UNTRUSTED")
        raw = bytearray()
        while len(raw) < before.st_size:
            part = os.read(fd, before.st_size - len(raw))
            need(part, "V3_SUPERVISOR_SOURCE_CHANGED")
            raw.extend(part)
        need(fields(before) == fields(os.fstat(fd)) == fields(os.lstat(file))
             and digest(raw) == PINS[name], "V3_SUPERVISOR_SOURCE_CHANGED")
        return bytes(raw)
    finally:
        os.close(fd)


def load(name, raw):
    need(digest(raw) == PINS[name], "V3_SUPERVISOR_SOURCE_CHANGED")
    module = types.ModuleType(name.removesuffix(".py"))
    module.__file__ = str(SOURCE / name)
    exec(compile(raw, module.__file__, "exec"), module.__dict__)
    return module


class Host:
    def __init__(self, helper, qualifier, predecessor, successor):
        self.h = helper
        self.q = qualifier
        self.predecessor = predecessor
        self.successor = successor
        self.target = helper.TARGET
        self.lock = helper.LOCK
        self.systemd = helper.Host()

    def collect(self):
        h, q = self.h, self.q
        guards = {}

        def read(file, private=False, empty=False, limit=1048576):
            h.strict_parents(file)
            value = h.snapshot(file, private=private, empty=empty, limit=limit)
            need(value["mode"] == (0o600 if private else 0o644),
                 "V3_SUPERVISOR_MODE_CHANGED")
            guards[file] = value
            return value["data"]

        controller = read(self.target)
        target = guards.pop(self.target)
        manifest = read(h.MANIFEST, limit=16384)
        installed = {name: read(h.INSTALL / name) for name in q.NEW_PINS}
        qualification = q.qualify(controller, installed, manifest, self.successor)
        old = h.loaded_module(self.predecessor, self.target, "v3_supervisor_old")
        new = h.loaded_module(self.successor, self.target, "v3_supervisor_new")
        need(set(old.SOURCE_FILES) == set(new.SOURCE_FILES) == set(installed),
             "V3_SUPERVISOR_DEPENDENCY_SET_CHANGED")
        state = h.validate_enrollment(
            (old, new), read(h.POLICY, limit=8192),
            read(h.STATE, private=True, limit=4096), int(time.time() * 1000))
        need(state["phase"] in ("idle", "live"), "V3_SUPERVISOR_PENDING_TRANSACTION")
        for file in (old.DISABLED, old.LEGACY_DISABLED, old.DRAIN_DIR, old.GATEWAY_LOCK):
            need(not os.path.lexists(file), "V3_SUPERVISOR_RELEASE_FENCE_PRESENT")
        old.gateway_lock_parents(old.GATEWAY_LOCK)
        read(self.lock, private=True, empty=True, limit=128)
        for name, expected in h.UNIT_PINS.items():
            need(digest(read(h.UNITS / name)) == expected, "V3_SUPERVISOR_UNIT_CHANGED")
        service, timer = self.systemd.unit(h.SERVICE), self.systemd.unit(h.TIMER)
        h.validate_units(service, timer)
        name = "scripts/production/owner_elite_release.py"
        release = h.loaded_module(installed[name], h.INSTALL / name, "v3_supervisor_gateway")
        live = release.verified_live_release()
        gateway = (live["sequence"], live["revision"], live["pid"], str(live["runtime_dir"]))
        if state["phase"] == "live":
            need(gateway[:2] == (state["release"]["sequence"], state["release"]["revision"]),
                 "V3_SUPERVISOR_GATEWAY_DRIFT")
        need(not os.path.lexists(old.DRAIN_DIR) and not os.path.lexists(old.GATEWAY_LOCK),
             "V3_SUPERVISOR_RELEASE_FENCE_PRESENT")
        return {"target": target, "qualification": qualification, "guards": guards,
                "gateway": gateway, "service": service, "timer": timer, "state": state,
                "timerActive": timer["ActiveState"] == "active"}

    def verify(self, baseline, expected, paused):
        fresh = self.collect()
        expected_timer = dict(baseline["timer"])
        if paused:
            expected_timer.update(ActiveState="inactive", SubState="dead")
        identity = lambda value: {k: v for k, v in value.items()
                                  if k not in ("ActiveState", "SubState")}
        need(fresh["target"] == expected and fresh["guards"] == baseline["guards"]
             and fresh["gateway"] == baseline["gateway"] and fresh["state"] == baseline["state"]
             and identity(fresh["service"]) == identity(baseline["service"])
             and fresh["timer"] == expected_timer, "V3_SUPERVISOR_HOST_GUARD_CHANGED")

    def require_no_prior_stage(self):
        # Completed evidence is retained too. Deliberate owner review is
        # required before another migration, never automatic deletion/replay.
        need(not any(self.target.parent.glob(".v3-supervisor-transaction-*")),
             "V3_SUPERVISOR_RETAINED_STAGE_REVIEW_REQUIRED")

    def stop_timer(self):
        self.systemd.stop_timer()

    def restore_timer(self, baseline):
        self.systemd.restore_timer(baseline)


def recheck_idle(helper, check, *, sleep=time.sleep, attempts=20):
    # Restarting an enabled timer can dispatch an immediate tick. The
    # existing release flock excludes cutover; retry ONLY the exact busy
    # observation, never a changed host guard, signature or filesystem error.
    for index in range(attempts):
        try:
            return check()
        except helper.Blocked as error:
            if str(error) != "V3_UPGRADE_SERVICE_BUSY" or index == attempts - 1:
                raise
            sleep(0.25)


def committed_stage(helper, host, current, fence, marker):
    """Read exact retained commit, not a generic stale-lock cleanup."""
    stages = list(host.target.parent.glob(".v3-supervisor-transaction-*"))
    need(len(stages) == 1, "V3_SUPERVISOR_RECOVERY_STAGE_COUNT")
    stage = stages[0]
    helper.strict_parents(stage / "committed.json")
    identity = os.lstat(stage)
    need(stat.S_ISDIR(identity.st_mode) and identity.st_uid == 0
         and stat.S_IMODE(identity.st_mode) == 0o700,
         "V3_SUPERVISOR_RECOVERY_STAGE_UNTRUSTED")
    names = {"controller.original.py", "prepared.json", "committed.json"}
    need({file.name for file in stage.iterdir()} == names,
         "V3_SUPERVISOR_RECOVERY_STAGE_INCOMPLETE")
    records = {name: helper.snapshot(stage / name, private=True) for name in names}
    need(all(record["mode"] == 0o600 for record in records.values()),
         "V3_SUPERVISOR_RECOVERY_MODE_INVALID")
    backup = records["controller.original.py"]
    prepared = json.loads(records["prepared.json"]["data"])
    committed = json.loads(records["committed.json"]["data"])
    q = host.q
    need(digest(backup["data"]) == q.PREDECESSOR_SHA256
         and digest(current["data"]) == q.SUCCESSOR_SHA256
         and current["mode"] == 0o644,
         "V3_SUPERVISOR_RECOVERY_BYTES_INVALID")
    need(type(prepared) is dict and set(prepared) == {
         "schema", "state", "originalSha256", "candidateSha256",
         "originalIdentity", "backupIdentity", "candidateIdentity"}
         and type(prepared["schema"]) is int and prepared["schema"] == 1
         and prepared["state"] == "PREPARED"
         and prepared["originalSha256"] == q.PREDECESSOR_SHA256
         and prepared["candidateSha256"] == q.SUCCESSOR_SHA256
         and prepared["backupIdentity"] == list(backup["identity"])
         and prepared["candidateIdentity"] == list(current["identity"]),
         "V3_SUPERVISOR_RECOVERY_PREPARED_INVALID")
    prior = prepared["originalIdentity"]
    need(type(prior) is list and len(prior) == 3
         and all(type(value) is int for value in prior)
         and prior[0] == current["identity"][0] == backup["identity"][0]
         and prior[2] == 0
         and len({prior[1], current["identity"][1], backup["identity"][1]}) == 3,
         "V3_SUPERVISOR_RECOVERY_IDENTITIES_INVALID")
    need(committed == {"schema": 1, "state": "REPLACEMENTS_VERIFIED",
                       "sha256": q.SUCCESSOR_SHA256,
                       "identity": list(current["identity"])}
         and type(committed["schema"]) is int,
         "V3_SUPERVISOR_RECOVERY_COMMIT_INVALID")
    # The shared owner marker is also used by ancestry migration. Reject
    # a marker written after this transaction, never clear a newer fence.
    need(fence["data"] == marker and fence["mode"] == 0o600
         and fence["identity"][2] == 0
         and fence["fields"][8] <= backup["fields"][8]
         <= records["prepared.json"]["fields"][8]
         <= records["committed.json"]["fields"][8],
         "V3_SUPERVISOR_RECOVERY_FENCE_UNRELATED")
    end = os.lstat(stage)
    need((identity.st_dev, identity.st_ino, identity.st_mode, identity.st_uid,
          identity.st_mtime_ns, identity.st_ctime_ns)
         == (end.st_dev, end.st_ino, end.st_mode, end.st_uid,
             end.st_mtime_ns, end.st_ctime_ns),
         "V3_SUPERVISOR_RECOVERY_STAGE_CHANGED")
    return (stage, records, identity.st_dev, identity.st_ino,
            identity.st_mtime_ns, identity.st_ctime_ns)


def recover_committed(helper, host, ancestry):
    """Explicit owner-only terminal recovery; no controller rewrite or deploy."""
    with helper.existing_lock(host.lock) as held:
        baseline = recheck_idle(helper, host.collect)
        need(baseline["qualification"]["state"] == "ALREADY_CURRENT"
             and baseline["timerActive"], "V3_SUPERVISOR_RECOVERY_HOST_UNVERIFIED")
        exclusion = ancestry.OwnerSignerExclusion(helper)
        exclusion.directories = exclusion.directory_identity()
        need(not os.path.lexists(ancestry.SIGNER_RECOVERY),
             "V3_SUPERVISOR_RECOVERY_OTHER_FENCE")
        exclusion.record = helper.snapshot(ancestry.SIGNER_LOCK, private=True, limit=128)
        exclusion.verify()
        evidence = committed_stage(helper, host, baseline["target"],
                                   exclusion.record, ancestry.FENCE_MARKER)
        held()
        recheck_idle(helper, lambda: host.verify(baseline, baseline["target"], paused=False))
        held()
        exclusion.verify()
        need(committed_stage(helper, host, baseline["target"], exclusion.record,
                             ancestry.FENCE_MARKER) == evidence,
             "V3_SUPERVISOR_RECOVERY_STAGE_CHANGED")
        exclusion.release()
        held()
        return {"state": "COMMITTED_FENCE_RECONCILED",
                "changesApplied": False, "signerFenceReleased": True,
                "directSigningInvoked": False, "directDeploymentInvoked": False,
                "fleetVerified": False}


def run_fenced(helper, host, baseline, candidate, exclusion, transaction):
    need(baseline["qualification"]["state"] == "EXACT_PREDECESSOR",
         "V3_SUPERVISOR_PREDECESSOR_REQUIRED")
    before = baseline["target"]
    with helper.existing_lock(host.lock) as held:
        host.verify(baseline, before, paused=False)
        host.require_no_prior_stage()
        exclusion.acquire()

        def check(expected, paused=True):
            held()
            exclusion.verify()
            host.verify(baseline, expected, paused)
            held()
            exclusion.verify()

        check(before, paused=False)
        if baseline["timerActive"]:
            host.stop_timer()
        check(before)
        result = transaction(helper, host.target, before, candidate, check)
        target = result["target"]
        states = {"REPLACEMENTS_VERIFIED": digest(candidate),
                  "ROLLED_BACK": digest(before["data"])}
        need(result["state"] in states and digest(target["data"]) == states[result["state"]],
             "V3_SUPERVISOR_TERMINAL_UNVERIFIED")
        check(target)
        host.restore_timer(baseline)
        recheck_idle(helper, lambda: check(target, paused=False))
        exclusion.release()
        return result


def main(argv):
    need(argv in ([], ["--apply", CONFIRM], ["--recover-committed", RECOVER]),
         "V3_SUPERVISOR_EXPLICIT_OWNER_CONFIRM_REQUIRED")
    need(sys.platform == "linux" and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "V3_SUPERVISOR_OWNER_HOST_REQUIRED")
    raw = {name: root_source(name) for name in PINS}
    helper = load("owner_upgrade_elite_artifact_release_v3.py",
                  raw["owner_upgrade_elite_artifact_release_v3.py"])
    ancestry = load("owner_upgrade_elite_artifact_ancestry_v3.py",
                    raw["owner_upgrade_elite_artifact_ancestry_v3.py"])
    qualifier = load("elite_v3_supervisor_migration_qualification.py",
                     raw["elite_v3_supervisor_migration_qualification.py"])
    core = load("elite_v3_supervisor_controller_transaction.py",
                raw["elite_v3_supervisor_controller_transaction.py"])
    builder = load("elite_v3_supervisor_successor_candidate.py",
                   raw["elite_v3_supervisor_successor_candidate.py"])
    predecessor = raw["owner_elite_artifact_release_v3.py"]
    candidate = builder.build_candidate(predecessor, raw["elite_supervisor_binding_v3.py"])
    host = Host(helper, qualifier, predecessor, candidate)
    if argv == ["--recover-committed", RECOVER]:
        print(json.dumps(recover_committed(helper, host, ancestry), separators=(",", ":")))
        return 0
    baseline = host.collect()
    host.require_no_prior_stage()
    exclusion = ancestry.OwnerSignerExclusion(helper)
    exclusion.directory_identity()
    need(not os.path.lexists(ancestry.SIGNER_LOCK)
         and not os.path.lexists(ancestry.SIGNER_RECOVERY),
         "V3_SUPERVISOR_SIGNER_FENCE_PRESENT")
    output = {"state": baseline["qualification"]["state"], "changesApplied": False,
              "directSigningInvoked": False, "directDeploymentInvoked": False,
              "fleetVerified": False}
    if argv and output["state"] == "EXACT_PREDECESSOR":
        result = run_fenced(helper, host, baseline, candidate, exclusion,
                            core.replace_controller)
        output.update(state=result["state"],
                      changesApplied=result["state"] == "REPLACEMENTS_VERIFIED",
                      backup=result["backup"].name)
    print(json.dumps(output, separators=(",", ":")))
    return 2 if output["state"] == "ROLLED_BACK" else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as error:
        print(json.dumps({"state": "BLOCKED",
                          "reason": str(error) if isinstance(error, Blocked)
                          else "V3_SUPERVISOR_OPERATION_UNVERIFIED",
                          "changesApplied": "UNVERIFIED" if sys.argv[1:] else False,
                          "fleetVerified": False}))
        raise SystemExit(2) from None
