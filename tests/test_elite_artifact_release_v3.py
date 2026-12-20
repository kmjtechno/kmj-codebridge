"""Behavioral tests for the local release transaction; no production commands."""
import copy
import hashlib
import importlib.util
import json
import os
import pathlib
import stat
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("artifact_release", ROOT / "scripts/production/owner_elite_artifact_release_v3.py")
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)
binding_spec = importlib.util.spec_from_file_location(
    "supervisor_binding", ROOT / "scripts/production/elite_supervisor_binding_v3.py")
binding = importlib.util.module_from_spec(binding_spec)
binding_spec.loader.exec_module(binding)
REV = "a" * 40
RELEASE = {"sequence": 62, "revision": REV, "manifestSha256": "b" * 64, "archiveSha256": "c" * 64}
FENCE = {"pid": 12, "identity": "a" * 36 + ":1", "device": 1, "inode": 2, "lockSha256": "a" * 64}


class FakeAdapter:
    def __init__(self):
        self.events = []
        self.ready = True
        self.live = False
        self.fail = None
        self.next = RELEASE
        self.drained = True

    def event(self, name):
        self.events.append(name)
        if self.fail == name:
            raise a.Blocked("TEST_FAULT")

    def admit(self): self.event("admit")
    def policy_fingerprint(self): return "e" * 64
    def capture_fence(self): return FENCE
    def recover_live(self, release, fence): return self.is_live(release)
    def next_release(self):
        self.event("sign")
        return self.next
    def publish(self, release): self.event("publish")
    def acknowledge(self, release): self.event("ack")
    def feed(self, release): self.event("feed")
    def runtime_ready(self, release):
        self.event("runtime")
        return self.ready
    def is_live(self, release):
        self.event("health")
        return self.live
    def cutover(self, release, before_mutation):
        self.event("drain")
        if not self.drained:
            return False
        before_mutation()
        self.event("restart")
        self.live = True
        return True


class TransactionTests(unittest.TestCase):
    def setUp(self):
        self.adapter = FakeAdapter()
        self.saved = []

    def persist(self, value): self.saved.append(copy.deepcopy(value))

    def tick(self, state=None, now=2000):
        return a.cycle(self.adapter, state or a.initial_state(), now, self.persist)

    def test_complete_release_records_every_boundary_and_health(self):
        outcome, state = self.tick()
        self.assertEqual(outcome, "LIVE_VERIFIED")
        self.assertEqual([s["phase"] for s in self.saved],
                         ["prepared", "published", "feed_ready", "cutover_started", "live"])
        self.assertLess(self.adapter.events.index("ack"), self.adapter.events.index("feed"))
        self.assertEqual(self.adapter.events[-1], "health")
        self.assertEqual(state["lastCutoverAt"], 2000)

    def test_no_eligible_source_does_not_create_state_or_publish(self):
        self.adapter.next = None
        self.assertEqual(self.tick()[0], "NO_READY_RELEASE")
        self.assertEqual(self.saved, [])
        self.assertEqual(self.adapter.events, ["admit", "sign"])

    def test_waiting_for_updater_resumes_without_second_sign_or_publication(self):
        self.adapter.ready = False
        outcome, state = self.tick()
        self.assertEqual(outcome, "WAITING_FOR_SIGNED_UPDATER")
        self.assertEqual(state["phase"], "feed_ready")
        self.adapter.ready = True
        self.assertEqual(self.tick(state, 2010)[0], "LIVE_VERIFIED")
        self.assertEqual(self.adapter.events.count("sign"), 1)
        self.assertEqual(self.adapter.events.count("publish"), 1)
        self.assertEqual(self.adapter.events.count("restart"), 1)

    def test_busy_gateway_is_retryable_without_attempt_marker(self):
        self.adapter.drained = False
        outcome, state = self.tick()
        self.assertEqual(outcome, "WAITING_FOR_GATEWAY_DRAIN")
        self.assertEqual(state["phase"], "feed_ready")
        self.assertNotIn("cutover_started", [s["phase"] for s in self.saved])
        self.adapter.drained = True
        self.assertEqual(self.tick(state, 2001)[0], "LIVE_VERIFIED")
        self.assertEqual(self.adapter.events.count("sign"), 1)

    def test_publication_failure_retries_same_exact_candidate(self):
        self.adapter.fail = "publish"
        with self.assertRaisesRegex(a.Blocked, "TEST_FAULT"):
            self.tick()
        state = self.saved[-1]
        self.assertEqual(state["phase"], "prepared")
        self.adapter.fail = None
        self.adapter.next = {**RELEASE, "revision": "d" * 40}
        self.assertEqual(self.tick(state)[1]["release"], RELEASE)
        self.assertEqual(self.adapter.events.count("sign"), 1)

    def test_failed_restart_is_quarantined_and_never_retried(self):
        self.adapter.fail = "restart"
        with self.assertRaises(a.Blocked):
            self.tick()
        self.assertEqual(self.saved[-1]["phase"], "blocked")
        self.adapter.fail = None
        before = list(self.adapter.events)
        self.assertEqual(self.tick(self.saved[-1])[0], "BLOCKED_PREVIOUS_CUTOVER")
        self.assertEqual(self.adapter.events, before + ["admit"])

    def test_crash_after_restart_requires_live_proof_and_does_not_restart_again(self):
        state = {**a.initial_state(), "phase": "cutover_started", "release": RELEASE, "policySha256": "e" * 64, "cutoverFence": FENCE}
        self.adapter.live = True
        self.assertEqual(self.tick(state)[0], "LIVE_RECOVERED")
        self.assertEqual(self.adapter.events, ["admit", "health"])
        self.adapter.live = False
        self.adapter.events.clear()
        outcome, after = self.tick(state)
        self.assertEqual(outcome, "BLOCKED_PREVIOUS_CUTOVER")
        self.assertEqual(after["errorCode"], "V3_CUTOVER_RESULT_UNCERTAIN")
        self.assertNotIn("restart", self.adapter.events)

    def test_failed_attempt_persistence_prevents_the_restart(self):
        def persist(value):
            if value["phase"] == "cutover_started":
                raise OSError("disk full")
            self.persist(value)
        with self.assertRaises(OSError):
            a.cycle(self.adapter, a.initial_state(), 2000, persist)
        self.assertNotIn("restart", self.adapter.events)

    def test_cooldown_blocks_signing_and_clock_rollback(self):
        state = {**a.initial_state(), "phase": "live", "release": RELEASE, "lastCutoverAt": 1000, "policySha256": "e" * 64}
        self.adapter.live = True
        for now in (500, 1500, 2799):
            self.assertEqual(self.tick(state, now)[0], "COOLDOWN")
        self.assertNotIn("sign", self.adapter.events)

    def test_previous_live_status_is_reverified_before_signing_or_cooldown(self):
        state = {**a.initial_state(), "phase": "live", "release": RELEASE, "lastCutoverAt": 1000, "policySha256": "e" * 64}
        with self.assertRaisesRegex(a.Blocked, "V3_LIVE_RUNTIME_DRIFT"):
            self.tick(state, 1500)
        self.assertEqual(self.adapter.events, ["admit", "health"])

    def test_policy_revocation_at_last_boundary_prevents_mutation(self):
        count = 0
        def admit():
            nonlocal count
            count += 1
            if count == 5:
                raise a.Blocked("POLICY_REVOKED")
        self.adapter.admit = admit
        with self.assertRaisesRegex(a.Blocked, "POLICY_REVOKED"):
            self.tick()
        self.assertNotIn("restart", self.adapter.events)
        self.assertEqual(self.saved[-1]["phase"], "feed_ready")

    def test_changed_policy_cannot_resume_prepared_or_published_bytes(self):
        for phase in ("prepared", "published", "feed_ready", "cutover_started"):
            state = {**a.initial_state(), "phase": phase, "release": RELEASE, "policySha256": "d" * 64}
            if phase == "cutover_started":
                state["cutoverFence"] = FENCE
            self.adapter.events.clear()
            with self.subTest(phase=phase), self.assertRaisesRegex(a.Blocked, "V3_POLICY_CHANGED"):
                self.tick(state)
            self.assertEqual(self.adapter.events, ["admit"])


class ShapeTests(unittest.TestCase):
    def test_policy_is_bounded_enabled_exact_and_case_insensitive_unique(self):
        policy = {"schema": 3, "mode": "reviewed-source-artifact-only", "repository": a.REPO,
                  "enabled": True, "approvedAt": 1000, "expiresAt": 5000,
                  "maxSequence": 100, "reviewers": ["owner"]}
        self.assertEqual(a.validate_policy(policy, 2000), policy)
        for change in ({"enabled": False}, {"expiresAt": 2000}, {"approvedAt": 2001},
                       {"expiresAt": 31 * 86400000}, {"maxSequence": True},
                       {"reviewers": ["owner", "OWNER"]}, {"repository": "attacker/repo"},
                       {"unexpected": True}, {"reviewers": ["bad/reviewer"]}):
            with self.subTest(change=change), self.assertRaises(a.Blocked):
                a.validate_policy({**policy, **change}, 2000)

    def test_state_requires_exact_identity_and_consistent_error_phase(self):
        state = {**a.initial_state(), "phase": "prepared", "release": RELEASE, "policySha256": "e" * 64}
        self.assertEqual(a.validate_state(state), state)
        for change in ({"release": None}, {"errorCode": "ERROR"}, {"phase": "blocked"},
                       {"phase": []}, {"schemaVersion": True}, {"lastCutoverAt": float("inf")},
                       {"lastCutoverAt": -1}, {"unexpected": 1}):
            with self.subTest(change=change), self.assertRaises(a.Blocked):
                a.validate_state({**state, **change})
        with self.assertRaises(a.Blocked):
            a.validate_release_id({**RELEASE, "sequence": True})


class FilesystemTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="v3-host-test-")
        self.root = pathlib.Path(self.tmp.name)
        self.original_dir = a.trusted_directory
        self.original_read = a.regular_bytes
        # Keep real O_NOFOLLOW, owner, nlink, mode and read stability checks.
        # Test fixtures belong to this test uid rather than production root.
        self.patches = [patch.object(a, "root_parents", lambda file: None),
                        patch.object(a, "trusted_directory", lambda folder, uid=0, private=False:
                                     self.original_dir(folder, os.getuid() if uid == 0 else uid, private)),
                        patch.object(a, "regular_bytes", lambda file, limit, uid=0, private=False:
                                     self.original_read(file, limit, uid=os.getuid() if uid == 0 else uid, private=private))]
        for p in self.patches: p.start()

    def tearDown(self):
        for p in reversed(self.patches): p.stop()
        self.tmp.cleanup()

    def blobs(self):
        return {"release-manifest.json": b"manifest", "release-manifest.sig": b"signature",
                "kmj-codebridge-0.3.2-" + REV[:12] + ".tar.gz": b"archive bytes"}

    def test_publish_is_atomic_repeatable_and_never_overwrites(self):
        blobs = self.blobs()
        self.assertEqual(a.publish_files(self.root, RELEASE, blobs), "PUBLISHED")
        self.assertEqual(a.publish_files(self.root, RELEASE, blobs), "ALREADY_PUBLISHED")
        with self.assertRaisesRegex(a.Blocked, "CONFLICT"):
            a.publish_files(self.root, RELEASE, {**blobs, "release-manifest.json": b"replacement"})
        self.assertEqual((self.root / REV / "release-manifest.json").read_bytes(), b"manifest")

    def test_partial_private_publication_recovers_without_duplicate_or_overwrite(self):
        stage = self.root / f".v3-publish-62-{REV}"
        stage.mkdir(mode=0o700)
        a.write_exclusive(stage / "release-manifest.json", b"manifest", 0o644)
        self.assertEqual(a.publish_files(self.root, RELEASE, self.blobs()), "PUBLISHED")
        self.assertFalse(stage.exists())
        self.assertEqual(set(os.listdir(self.root)), {REV})

    def test_conflicting_partial_publication_preserves_original_for_recovery(self):
        stage = self.root / f".v3-publish-62-{REV}"
        stage.mkdir(mode=0o700)
        a.write_exclusive(stage / "release-manifest.json", b"wrong", 0o644)
        with self.assertRaises(a.Blocked):
            a.publish_files(self.root, RELEASE, self.blobs())
        self.assertEqual((stage / "release-manifest.json").read_bytes(), b"wrong")
        self.assertFalse((self.root / REV).exists())

    def test_mid_file_crash_resumes_only_verified_private_prefix(self):
        stage = self.root / f".v3-publish-62-{REV}"
        stage.mkdir(mode=0o700)
        (stage / "release-manifest.json").touch(mode=0o644)
        (stage / "release-manifest.json").chmod(0o644)
        archive = next(name for name in self.blobs() if name.endswith(".tar.gz"))
        a.write_exclusive(stage / archive, b"arch", 0o644)
        self.assertEqual(a.publish_files(self.root, RELEASE, self.blobs()), "PUBLISHED")
        self.assertEqual((self.root / REV / archive).read_bytes(), b"archive bytes")
        self.assertEqual((self.root / REV / "release-manifest.json").read_bytes(), b"manifest")

    def test_once_public_private_stage_will_not_be_extended(self):
        stage = self.root / f".v3-publish-62-{REV}"
        stage.mkdir(mode=0o755)
        stage.chmod(0o755)
        a.write_exclusive(stage / "release-manifest.json", b"mani", 0o644)
        with self.assertRaises(a.Blocked):
            a.publish_files(self.root, RELEASE, self.blobs())
        self.assertEqual((stage / "release-manifest.json").read_bytes(), b"mani")

    def test_exposed_stage_with_missing_files_cannot_be_extended(self):
        stage = self.root / f".v3-publish-62-{REV}"
        stage.mkdir(mode=0o755)
        stage.chmod(0o755)
        a.write_exclusive(stage / "release-manifest.json", b"manifest", 0o644)
        with self.assertRaises(a.Blocked):
            a.publish_files(self.root, RELEASE, self.blobs())
        self.assertEqual(os.listdir(stage), ["release-manifest.json"])

    def test_no_replace_publication_refuses_existing_empty_directory(self):
        source, target = self.root / "source", self.root / "target"
        source.mkdir()
        target.mkdir()
        with self.assertRaises(a.Blocked):
            a.rename_no_replace(source, target)
        self.assertTrue(source.is_dir())
        self.assertTrue(target.is_dir())

    def test_regular_file_rejects_symlinks_hardlinks_and_writable_bytes(self):
        file = self.root / "source"
        file.write_bytes(b"value")
        file.chmod(0o600)
        link = self.root / "link"
        link.symlink_to(file)
        with self.assertRaises(OSError):
            a.regular_bytes(link, 16)
        link.unlink()
        os.link(file, link)
        with self.assertRaises(a.Blocked):
            a.regular_bytes(file, 16)
        link.unlink()
        file.chmod(0o666)
        with self.assertRaises(a.Blocked):
            a.regular_bytes(file, 16)

    def test_fifo_is_rejected_without_waiting_for_a_writer(self):
        fifo = self.root / "fifo"
        os.mkfifo(fifo, 0o600)
        with self.assertRaises(a.Blocked):
            a.regular_bytes(fifo, 16)

    def test_state_is_private_durable_and_invalid_update_preserves_good_state(self):
        file = self.root / "state.json"
        calls = []
        fsync = os.fsync
        def record(fd):
            calls.append(stat.S_ISDIR(os.fstat(fd).st_mode))
            fsync(fd)
        with patch.object(os, "fsync", record):
            a.save_state(a.initial_state(), file)
        self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
        self.assertIn(False, calls)
        self.assertIn(True, calls)
        with self.assertRaises(a.Blocked):
            a.save_state({**a.initial_state(), "phase": "made_up"}, file)
        self.assertEqual(a.load_state(file), a.initial_state())

    def test_ack_is_exact_root_metadata_and_cannot_be_replaced(self):
        value = a.acknowledge(RELEASE, self.root)
        file = self.root / f"seq-62-{REV}.json"
        self.assertEqual(file.read_bytes(), a.encode(value))
        self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o644)
        self.assertEqual(a.acknowledge(RELEASE, self.root), value)
        with self.assertRaises(a.Blocked):
            a.acknowledge({**RELEASE, "archiveSha256": "d" * 64}, self.root)

    def test_short_writes_are_completed_before_fsync(self):
        file = self.root / "bytes"
        write = os.write
        with patch.object(os, "write", lambda fd, data: write(fd, data[:3])):
            a.write_exclusive(file, b"some longer bytes")
        self.assertEqual(file.read_bytes(), b"some longer bytes")

    def test_drain_receipt_is_bound_to_nonce_real_pid_and_revision(self):
        file = self.root / "ack.json"
        ack = {"schema": 1, "token": "nonce", "pid": 12, "identity": "boot:1",
               "revision": REV, "activeRequests": 0, "pendingRequests": 0}
        file.write_bytes(a.encode(ack))
        file.chmod(0o600)
        lease = object.__new__(a.GatewayMaintenance)
        lease.held = lambda: None
        lease.request = {"token": "nonce"}
        lease.baseline = {"pid": 12, "revision": REV}
        lease.r = types.SimpleNamespace(show=lambda prop: "12" if prop == "MainPID" else "active")
        with patch.object(a, "DRAIN_ACK", file), patch.object(a.pwd, "getpwnam", lambda name: types.SimpleNamespace(pw_uid=os.getuid())), \
             patch.object(a, "process_identity", lambda pid: {"identity": "boot:1", "uid": os.getuid()}):
            lease.assert_drained()
            for change in ({"token": "old"}, {"pid": 13}, {"identity": "reused:2"},
                           {"revision": "b" * 40}, {"activeRequests": 1}, {"pendingRequests": 1},
                           {"activeRequests": False}):
                file.write_bytes(a.encode({**ack, **change}))
                with self.subTest(change=change), self.assertRaises(a.Blocked):
                    lease.assert_drained()

    def test_stale_drain_intent_is_archived_only_after_exact_owner_is_proved_gone(self):
        folder = self.root / "maintenance"
        folder.mkdir(mode=0o755)
        folder.chmod(0o755)
        request = {"schema": 1, "token": "a" * 36, "pid": os.getpid(),
                   "identity": "b" * 36 + ":1", "phase": "drain"}
        file = folder / "request.json"
        file.write_bytes(a.encode(request))
        file.chmod(0o644)
        lease = object.__new__(a.GatewayMaintenance)
        with patch.object(a, "DRAIN_DIR", folder), \
             patch.object(a, "process_identity", lambda pid: {"identity": request["identity"], "uid": 0}):
            self.assertFalse(lease.reconcile_stale())
            self.assertTrue(folder.exists())
        with patch.object(a, "DRAIN_DIR", folder), \
             patch.object(a, "process_identity", lambda pid: {"identity": "c" * 36 + ":2", "uid": 123}):
            self.assertTrue(lease.reconcile_stale())
        archive = self.root / (".gateway-drain-recovered-" + request["token"])
        self.assertFalse(folder.exists())
        self.assertEqual((archive / "request.json").read_bytes(), a.encode(request))

    def test_malformed_stale_intent_is_not_removed(self):
        folder = self.root / "maintenance"
        folder.mkdir(mode=0o755)
        folder.chmod(0o755)
        (folder / "request.json").write_bytes(b"{}\n")
        (folder / "request.json").chmod(0o644)
        lease = object.__new__(a.GatewayMaintenance)
        with patch.object(a, "DRAIN_DIR", folder), self.assertRaises(a.Blocked):
            lease.reconcile_stale()
        self.assertTrue(folder.exists())

class GatewayLockFilesystemTests(unittest.TestCase):
    def setUp(self):
        # Use a private fixture below the checkout, not the shared /tmp parent.
        # All ancestors, modes, file types, inodes and timestamps are real.
        # Only the fixture uid's role is mapped to production root; neither
        # root_parents nor trusted_directory is bypassed in these tests.
        self.tmp = tempfile.TemporaryDirectory(prefix="v3-gateway-lock-test-", dir=ROOT)
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.run = self.root / "run"
        self.run.mkdir(mode=0o755)
        self.run.chmod(0o755)
        self.directory = self.run / "lock"
        self.directory.mkdir(mode=0o755)
        self.directory.chmod(0o755)
        self.lock = self.directory / "kmj-codebridge-gateway-release.lock"
        self.production_lock = getattr(a, "GATEWAY_LOCK", None)
        self.original_identity = a.process_identity

        def root_owner(st):
            fields = {name: getattr(st, name) for name in dir(st) if name.startswith("st_")}
            if st.st_uid == os.getuid():
                fields["st_uid"] = 0
            return types.SimpleNamespace(**fields)

        fixture_os = types.SimpleNamespace(**vars(os))
        fixture_os.lstat = lambda *args, **kwargs: root_owner(os.lstat(*args, **kwargs))
        fixture_os.fstat = lambda *args, **kwargs: root_owner(os.fstat(*args, **kwargs))

        def root_process(pid):
            result = self.original_identity(pid)
            return {**result, "uid": 0 if result["uid"] == os.getuid() else result["uid"]}

        self.patches = [patch.object(a, "os", fixture_os),
                        patch.object(a, "process_identity", root_process),
                        patch.object(a, "GATEWAY_LOCK", self.lock, create=True)]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)

    def recovery_adapter(self):
        lock = self.lock
        a.write_exclusive(lock, str(os.getpid()).encode() + b"\n", 0o600)
        adapter = object.__new__(a.HostAdapter)
        def live(*, attest_recovery_lock=None):
            if attest_recovery_lock is not None:
                self.assertTrue(attest_recovery_lock())
                self.assertTrue(lock.exists(), "live observation must not remove its lock")
                self.assertTrue(attest_recovery_lock())
            return {"sequence": RELEASE["sequence"], "revision": RELEASE["revision"]}
        adapter.r = types.SimpleNamespace(LOCK=lock, verified_live_release=live)
        fence = adapter.capture_fence()
        return adapter, fence, lock

    def test_sticky_gateway_lock_captures_real_file_and_process_fence(self):
        adapter, _, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        try:
            fence = adapter.capture_fence()
        except a.Blocked as error:
            self.fail(f"root-owned sticky gateway lock directory was rejected: {error}")
        st = lock.lstat()
        self.assertEqual(fence, {"pid": os.getpid(),
                                "identity": self.original_identity(os.getpid())["identity"],
                                "device": st.st_dev, "inode": st.st_ino,
                                "lockSha256": hashlib.sha256(lock.read_bytes()).hexdigest()})
        self.assertEqual(stat.S_IMODE(self.directory.lstat().st_mode), 0o1777)
        self.assertEqual(stat.S_IMODE(st.st_mode), 0o600)

    def test_strict_gateway_lock_parent_modes_still_capture(self):
        adapter, fence, _ = self.recovery_adapter()
        for mode in (0o700, 0o755, 0o1755):
            with self.subTest(mode=oct(mode)):
                self.directory.chmod(mode)
                self.assertEqual(adapter.capture_fence(), fence)

    def test_generic_parent_validation_still_rejects_sticky_shared_directory(self):
        self.directory.chmod(0o1777)
        with self.assertRaisesRegex(a.Blocked, "V3_DIRECTORY_UNTRUSTED"):
            a.root_parents(self.lock)

    def test_foreign_owned_sticky_lock_directory_is_rejected(self):
        adapter, fence, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        observed_lstat = a.os.lstat
        def foreign_owner(file, *args, **kwargs):
            observed = observed_lstat(file, *args, **kwargs)
            # Nonroot tests cannot chown; override only this custody boundary.
            # The directory's type, mode, inode and all other metadata stay real.
            if pathlib.Path(file) == self.directory:
                return types.SimpleNamespace(**{**vars(observed), "st_uid": 65534})
            return observed
        with patch.object(a.os, "lstat", foreign_owner):
            for call in (adapter.capture_fence, lambda: adapter.recover_live(RELEASE, fence)):
                with self.assertRaisesRegex(a.Blocked, "V3_DIRECTORY_UNTRUSTED"):
                    call()
        self.assertTrue(lock.exists())

    def test_nonsticky_or_other_shared_lock_modes_are_rejected(self):
        adapter, fence, lock = self.recovery_adapter()
        def assert_rejected():
            with self.assertRaisesRegex(a.Blocked, "V3_DIRECTORY_UNTRUSTED"):
                adapter.capture_fence()
            with self.assertRaisesRegex(a.Blocked, "V3_DIRECTORY_UNTRUSTED"):
                adapter.recover_live(RELEASE, fence)
            self.assertTrue(lock.exists())

        for mode in (0o777, 0o775, 0o1775):
            with self.subTest(mode=oct(mode)):
                self.directory.chmod(mode)
                self.assertEqual(stat.S_IMODE(self.directory.lstat().st_mode), mode)
                assert_rejected()

        # Restricted filesystems can deny or strip setgid. Retain the real
        # mode test wherever supported; otherwise inject only the setgid bit
        # at the existing fixture metadata boundary, never the policy result.
        self.directory.chmod(0o1777)
        try:
            self.directory.chmod(0o3777)
        except PermissionError:
            pass
        if stat.S_IMODE(self.directory.lstat().st_mode) == 0o3777:
            assert_rejected()
        else:
            self.directory.chmod(0o1777)
            self.assertEqual(stat.S_IMODE(self.directory.lstat().st_mode), 0o1777)
            observed_lstat = a.os.lstat

            def setgid_mode(file, *args, **kwargs):
                observed = observed_lstat(file, *args, **kwargs)
                if pathlib.Path(file) == self.directory:
                    return types.SimpleNamespace(**{
                        **vars(observed), "st_mode": observed.st_mode | stat.S_ISGID})
                return observed

            with patch.object(a.os, "lstat", setgid_mode):
                self.assertEqual(stat.S_IMODE(a.os.lstat(self.directory).st_mode), 0o3777)
                assert_rejected()

    def test_only_fixed_gateway_lock_path_can_be_captured_or_recovered(self):
        adapter, fence, lock = self.recovery_adapter()
        other = self.directory / "unrelated.lock"
        a.write_exclusive(other, lock.read_bytes(), 0o600)
        adapter.r.LOCK = other
        with self.assertRaisesRegex(a.Blocked, "V3_GATEWAY_LOCK_PATH_UNEXPECTED"):
            adapter.capture_fence()
        with self.assertRaisesRegex(a.Blocked, "V3_GATEWAY_LOCK_PATH_UNEXPECTED"):
            adapter.recover_live(RELEASE, fence)
        self.assertTrue(other.exists())
        other.unlink()
        with self.assertRaisesRegex(a.Blocked, "V3_GATEWAY_LOCK_PATH_UNEXPECTED"):
            adapter.recover_live(RELEASE, fence)

    def test_production_path_contract_does_not_adopt_fixture_paths(self):
        self.assertEqual(self.production_lock,
                         pathlib.Path("/run/lock/kmj-codebridge-gateway-release.lock"))
        adapter, _, _ = self.recovery_adapter()
        with patch.object(a, "GATEWAY_LOCK", self.production_lock), \
             self.assertRaisesRegex(a.Blocked, "V3_GATEWAY_LOCK_PATH_UNEXPECTED"):
            adapter.capture_fence()

    def test_symlink_lock_directory_is_rejected_without_touching_target(self):
        adapter, fence, lock = self.recovery_adapter()
        target = self.root / "actual-lock"
        self.directory.rename(target)
        self.directory.symlink_to(target, target_is_directory=True)
        for call in (adapter.capture_fence, lambda: adapter.recover_live(RELEASE, fence)):
            with self.assertRaisesRegex(a.Blocked, "V3_DIRECTORY_UNTRUSTED"):
                call()
        self.assertEqual((target / lock.name).read_bytes(), str(os.getpid()).encode() + b"\n")

    def test_symlink_run_ancestor_is_rejected(self):
        adapter, fence, lock = self.recovery_adapter()
        target = self.root / "actual-run"
        self.run.rename(target)
        self.run.symlink_to(target, target_is_directory=True)
        for call in (adapter.capture_fence, lambda: adapter.recover_live(RELEASE, fence)):
            with self.assertRaisesRegex(a.Blocked, "V3_DIRECTORY_UNTRUSTED"):
                call()
        self.assertTrue(lock.exists())

    def test_writable_ancestors_are_rejected_even_when_sticky(self):
        adapter, fence, lock = self.recovery_adapter()
        for folder in (self.root, self.run):
            original_mode = stat.S_IMODE(folder.lstat().st_mode)
            try:
                for mode in (0o777, 0o1777):
                    with self.subTest(folder=folder.name, mode=oct(mode)):
                        folder.chmod(mode)
                        with self.assertRaisesRegex(a.Blocked, "V3_DIRECTORY_UNTRUSTED"):
                            adapter.capture_fence()
                        with self.assertRaisesRegex(a.Blocked, "V3_DIRECTORY_UNTRUSTED"):
                            adapter.recover_live(RELEASE, fence)
                        self.assertTrue(lock.exists())
            finally:
                folder.chmod(original_mode)

    def test_dead_exact_cutover_fence_is_cleared_only_after_healthy_target_proof(self):
        adapter, fence, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        with patch.object(a, "process_identity", lambda pid: {"identity": "b" * 36 + ":2", "uid": 1000}):
            try:
                recovered = adapter.recover_live(RELEASE, fence)
            except a.Blocked as error:
                self.fail(f"root-owned sticky gateway lock recovery was rejected: {error}")
            self.assertTrue(recovered)
        self.assertFalse(lock.exists())
        # Crash after lock removal but before the LIVE state commit is also repeatable.
        self.assertTrue(adapter.recover_live(RELEASE, fence))

    def test_live_or_unknown_cutover_owner_cannot_be_unlocked(self):
        adapter, fence, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        with self.assertRaisesRegex(a.Blocked, "OWNER_STILL_ACTIVE"):
            adapter.recover_live(RELEASE, fence)
        self.assertTrue(lock.exists())
        with patch.object(a, "process_identity", side_effect=a.Blocked("IDENTITY_UNAVAILABLE")), self.assertRaises(a.Blocked):
            adapter.recover_live(RELEASE, fence)
        self.assertTrue(lock.exists())

    def test_wrong_live_target_preserves_exact_dead_cutover_lock(self):
        adapter, fence, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        adapter.r.verified_live_release = lambda **kw: {"sequence": 61, "revision": "b" * 40}
        with patch.object(a, "process_identity", lambda pid: {"identity": "b" * 36 + ":2", "uid": 1000}):
            self.assertFalse(adapter.recover_live(RELEASE, fence))
        self.assertTrue(lock.exists())

    def test_replaced_cutover_lock_inode_is_never_cleared(self):
        adapter, fence, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        saved = self.root / "original.lock"
        lock.rename(saved)
        a.write_exclusive(lock, saved.read_bytes(), 0o600)
        with self.assertRaisesRegex(a.Blocked, "LOCK_CHANGED"):
            adapter.recover_live(RELEASE, fence)
        self.assertTrue(lock.exists())

    def test_sticky_parent_does_not_relax_private_single_link_file_custody(self):
        adapter, fence, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        lock.chmod(0o644)
        for call in (adapter.capture_fence, lambda: adapter.recover_live(RELEASE, fence)):
            with self.assertRaisesRegex(a.Blocked, "V3_FILE_UNTRUSTED"):
                call()
        lock.chmod(0o600)
        alias = self.root / "lock-alias"
        os.link(lock, alias)
        for call in (adapter.capture_fence, lambda: adapter.recover_live(RELEASE, fence)):
            with self.assertRaisesRegex(a.Blocked, "V3_FILE_UNTRUSTED"):
                call()
        alias.unlink()
        lock.rename(alias)
        lock.symlink_to(alias)
        for call in (adapter.capture_fence, lambda: adapter.recover_live(RELEASE, fence)):
            with self.assertRaises(OSError):
                call()
        self.assertEqual(alias.read_bytes(), str(os.getpid()).encode() + b"\n")

    def test_sticky_lock_with_other_pid_bytes_cannot_be_captured_or_cleared(self):
        adapter, fence, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        other_pid_bytes = str(os.getpid() + 1).encode() + b"\n"
        lock.write_bytes(other_pid_bytes)
        with self.assertRaisesRegex(a.Blocked, "V3_CUTOVER_FENCE_UNVERIFIED"):
            adapter.capture_fence()
        with self.assertRaisesRegex(a.Blocked, "V3_CUTOVER_LOCK_CHANGED"):
            adapter.recover_live(RELEASE, fence)
        self.assertEqual(lock.read_bytes(), other_pid_bytes)

    def test_sticky_recovery_requires_recorded_device_and_digest(self):
        adapter, fence, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        for change in ({"device": fence["device"] + 1}, {"lockSha256": "f" * 64}):
            with self.subTest(change=change), self.assertRaisesRegex(a.Blocked, "V3_CUTOVER_LOCK_CHANGED"):
                adapter.recover_live(RELEASE, {**fence, **change})
            self.assertTrue(lock.exists())

    def test_recovery_rechecks_parent_custody_after_live_proof(self):
        adapter, fence, lock = self.recovery_adapter()
        self.directory.chmod(0o1777)
        def live(*, attest_recovery_lock):
            self.assertTrue(attest_recovery_lock())
            self.directory.chmod(0o777)
            return {"sequence": RELEASE["sequence"], "revision": RELEASE["revision"]}
        adapter.r.verified_live_release = live
        with patch.object(a, "process_identity", lambda pid: {"identity": "b" * 36 + ":2", "uid": 1000}), \
             self.assertRaisesRegex(a.Blocked, "V3_DIRECTORY_UNTRUSTED"):
            adapter.recover_live(RELEASE, fence)
        self.assertTrue(lock.exists())


class SupervisorBindingTests(unittest.TestCase):
    expected = "/opt/kmj-codebridge-stable/releases/0.3.2-" + REV[:12]
    old = "/opt/kmj-codebridge-stable/releases/0.3.2-" + "b" * 12

    def raw(self, cwd=None, *, active="inactive", pid="0", reload="no"):
        cwd = cwd or self.expected
        return (
            "LoadState=loaded\n"
            f"NeedDaemonReload={reload}\n"
            f"WorkingDirectory={cwd}\n"
            "ExecStart={ path=/opt/kmj-codebridge-node/bin/node ; "
            f"argv[]=/opt/kmj-codebridge-node/bin/node {cwd}/src/cli.js supervisor ; "
            "ignore_errors=no ; }\n"
            f"ActiveState={active}\nMainPID={pid}\n"
        )

    def test_old_immutable_supervisor_detected_even_when_gateway_live(self):
        self.assertEqual(binding.supervisor_binding_status(self.raw(self.old), self.expected),
                         "PINNED_OTHER_RELEASE")

    def test_matching_config_never_grants_live_attestation(self):
        self.assertEqual(binding.supervisor_binding_status(self.raw(), self.expected),
                         "CONFIG_MATCH_SOCKET_ACTIVATION_UNVERIFIED")
        self.assertEqual(binding.supervisor_binding_status(
            self.raw(active="active", pid="123"), self.expected),
            "CONFIG_MATCH_PROCESS_RPC_UNVERIFIED")

    def test_ambiguous_or_untrusted_configuration_refused(self):
        for raw in (
            self.raw(reload="yes"),
            self.raw() + "MainPID=123\n",
            self.raw().replace(self.expected + "/src/cli.js", self.old + "/src/cli.js"),
            self.raw().replace("/opt/kmj-codebridge-node/bin/node", "/tmp/node"),
            self.raw(cwd="/opt/kmj-codebridge-stable/current"),
            self.raw(active="active", pid="0"),
            self.raw().replace("supervisor ;", "gateway ;"),
            self.raw().replace("LoadState=loaded", "LoadState=not-found"),
        ):
            with self.subTest(raw=raw):
                self.assertEqual(binding.supervisor_binding_status(raw, self.expected), "UNVERIFIED")
        self.assertEqual(binding.supervisor_binding_status(self.raw(), ""), "UNVERIFIED")

    def test_automatic_report_queries_fixed_units_and_never_claims_fleet_live(self):
        import contextlib
        import io
        adapter = types.SimpleNamespace(last_verified_gateway={
            "sequence": RELEASE["sequence"], "revision": REV,
            "runtime_dir": pathlib.Path(self.expected),
        })
        responses = [
            types.SimpleNamespace(returncode=0, stdout=self.raw(self.old).encode()),
            types.SimpleNamespace(returncode=0, stdout=self.raw().encode()),
        ]
        out = io.StringIO()
        with patch.object(binding.subprocess, "run", side_effect=responses) as run, contextlib.redirect_stdout(out):
            binding.report_supervisor_bindings(adapter, RELEASE)
        self.assertEqual(run.call_count, 2)
        for call, (_, unit) in zip(run.call_args_list, binding.SUPERVISOR_UNITS):
            self.assertEqual(call.args[0][:4],
                             ["/usr/bin/systemctl", "show", "--no-pager", unit])
        self.assertIn("V3_PRODUCTION_SUPERVISOR_BINDING=PINNED_OTHER_RELEASE", out.getvalue())
        self.assertIn("V3_DEVELOPMENT_SUPERVISOR_BINDING=CONFIG_MATCH_SOCKET_ACTIVATION_UNVERIFIED",
                      out.getvalue())
        self.assertIn("V3_FLEET_LIVE=NOT_ATTESTED", out.getvalue())


if __name__ == "__main__":
    unittest.main()
