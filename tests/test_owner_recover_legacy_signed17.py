"""Source-only owner recovery tests: disposable files, no services or network."""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "scripts/production/owner_recover_legacy_signed17.py"
PRODUCER = ROOT / "scripts/production/owner_activate_signed22_gateway_20261112.py"
PRODUCER14 = ROOT / "scripts/production/owner_activate_signed15_gateway_20261103.py"


def module_at(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


recovery = module_at(SOURCE, "owner_legacy17_recovery_test")


def reference_logic():
    # No Git-history/network fixture: only the already-present shared pure logic.
    # Production independently insists on the immutable signed61 source pin.
    module = module_at(ROOT / "scripts/production/owner_elite_release.py", "legacy17_fixture_reference")
    module.pathlib = types.SimpleNamespace(Path=PurePosixPath, PurePosixPath=PurePosixPath)
    module.RELEASES = PurePosixPath("/opt/kmj-codebridge-stable/releases")
    return module


class FixtureHost(recovery.Host):
    """Native temporary paths for I/O; POSIX release paths remain lexical on Windows."""
    def __init__(self, root):
        self.root = root
        self.owner_uid = getattr(os, "getuid", lambda: 0)()
        self.dir = root / "dropins"
        self.lock = root / "locks" / "gateway-release.lock"
        self.dir.mkdir(mode=0o700)
        self.lock.parent.mkdir(mode=0o700)
        self.public = root / "public"
        self.public.mkdir(mode=0o700)
        self.r = reference_logic()
        self.reference_codes = recovery.known_reference_codes((ROOT / "scripts/production/owner_elite_release.py").read_bytes())
        self.r.DIR = self.dir
        self.r.LOCK = self.lock
        self.r.CFG = str(root / "trust.json")
        self.prove_count = self.reload_count = self.move_count = self.signature_count = self.guard_moves = 0
        self.on_prove = self.on_reload = self.on_sync = self.on_move = self.after_move = None
        self.signature_failure = None
        self.identity = "fixture-boot:4242"
        self.pid = 4242
        self.effective = ("fixed-exec", "HIDDEN_TEST_ENV_VALUE", str(self.r.RELEASES / "0.3.2-29564027c732"),
                          "kmjcode", "kmjcode", str(self.pid), "active", "fixed-unit")
        self.sources = {}
        authority = root / "source-reference.py"
        self.put(authority, b"fixture immutable source authority\n")
        self.sources[authority] = self.read(authority)
        self.put(Path(self.r.CFG), b'{"publicKey":"fixture"}\n')
        self.normal = {}
        for sequence in [15, *range(36, 61)]:
            revision = (recovery.ACTIVE_REVISION if sequence == 60 else
                        recovery.PREVIOUS_REVISION if sequence == 59 else f"{sequence:040x}")
            name = ("z" * (4 if sequence == 15 else sequence - 25)) + f"-kmj-signed{sequence}.conf"
            directory = self.r.RELEASES / ("0.3.2-" + revision[:12])
            raw = self.r.override_content(directory, revision, "/opt/kmj-codebridge-node/bin/node", recovery.CONFIG)
            self.put(self.dir / name, raw)
            self.normal[sequence] = name
            archive = "kmj-codebridge-0.3.2-" + revision[:12] + ".tar.gz"
            manifest = {"schema": 1, "product": "KMJ CodeBridge", "channel": "stable",
                        "keyId": "kmj-release-2026", "sequence": sequence, "revision": revision,
                        "version": "0.3.2", "nodeMajor": 24, "sha256": "f" * 64, "bytes": 1234,
                        "archive": "https://kmjtechno.com/codebridge/releases/stable/" + revision + "/" + archive}
            folder = self.public / revision
            folder.mkdir(mode=0o700)
            data = recovery.encode(manifest)
            self.put(folder / "release-manifest.json", data)
            self.put(folder / "release-manifest.sig", b"fixture-signature:" + recovery.digest(data).encode())
        for name, profile in recovery.LEGACIES.items():
            self.put(self.dir / name, profile["data"])
        for name in ("aa-base.conf", "zz-auth.conf", recovery.COMMIT_NAME):
            self.put(self.dir / name, b"[Service]\n# unrelated fixture directive\n")
        self.put(self.dir / "aa-base.conf", b"[Service]\nUnsetEnvironment=BASE_KEEP=HIDDEN_TEST_UNSET_VALUE\n")
        # The actual source-commit file is root-only and not a repository fixture.
        # Production Host fixes its real public digest; this transport uses disposable bytes.
        self.commit_pin = recovery.digest((self.dir / recovery.COMMIT_NAME).read_bytes())
        self.loaded = self.actual_loaded()
        self.unset = self.calculated_unset()
        self.release = {"sequence": 60, "runtime_dir": self.r.RELEASES / "0.3.2-29564027c732"}

    def put(self, path, data):
        path.write_bytes(data)
        path.chmod(0o600)

    def parents(self, file):
        file = Path(file)
        recovery.need(file.is_relative_to(self.root), "FIXTURE_OUTSIDE_ROOT")
        result = []
        for parent in reversed(file.parents):
            if parent == self.root or parent.is_relative_to(self.root):
                st = os.lstat(parent)
                recovery.need(stat.S_ISDIR(st.st_mode), "LEGACY_OVERRIDE_PARENT_UNTRUSTED")
                result.append((str(parent), st.st_dev, st.st_ino, st.st_uid, st.st_mode))
        return tuple(result)

    def read(self, file, limit=16384, private=False):
        # Portable fixture transport, not a replacement for tested Linux custody.
        file = Path(file)
        parents = self.parents(file)
        st = os.lstat(file)
        recovery.need(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and 0 <= st.st_size <= limit,
                      "LEGACY_OVERRIDE_FILE_UNTRUSTED")
        if os.name == "posix":
            recovery.need(st.st_uid == self.owner_uid and not st.st_mode & (0o077 if private else 0o022),
                          "LEGACY_OVERRIDE_FILE_UNTRUSTED")
        fields = ("st_dev", "st_ino", "st_mode", "st_nlink", "st_uid", "st_gid", "st_size", "st_mtime_ns", "st_ctime_ns")
        metadata = tuple(getattr(st, key) for key in fields)
        data = file.read_bytes()
        recovery.need(len(data) == st.st_size, "LEGACY_OVERRIDE_FILE_CHANGED")
        return {"data": data, "metadata": metadata, "parents": parents,
                "identity": metadata[:6], "mtime": st.st_mtime_ns}

    def acquire_release(self):
        self.trust_record = self.read(Path(self.r.CFG), private=True)
        self.key = "fixture public key"

    def signed_manifest(self, revision):
        manifest = self.public / revision / "release-manifest.json"
        signature = manifest.with_suffix(".sig")
        record = self.read(manifest, 4096)
        signed = self.read(signature, 4096)
        self.signature_count += 1
        recovery.need(revision != self.signature_failure
                      and signed["data"] == b"fixture-signature:" + recovery.digest(record["data"]).encode(),
                      "ELITE_ED25519_TRUST_FAILED")
        return self.r.parse_manifest(record["data"], revision), {manifest: record, signature: signed}

    def actual_loaded(self):
        return [str(p) for p in sorted(self.dir.iterdir()) if p.name.endswith(".conf")]

    def calculated_unset(self):
        values = []
        for file in self.loaded:
            for line in Path(file).read_text().splitlines():
                if line.startswith("UnsetEnvironment="):
                    words = line.split("=", 1)[1].split()
                    if not words:
                        values = []
                    for word in words:
                        if word not in values:
                            values.append(word)
        return " ".join(values)

    def prove(self):
        self.prove_count += 1
        if self.on_prove:
            self.on_prove(self)
        return {"pid": self.pid, "paths": list(self.loaded), "effective": self.effective,
                "identity": self.identity, "unsetEnvironment": self.unset}

    def own_identity(self):
        return "fixture-boot:owner"

    def sync(self, directory):
        super().sync(directory)
        if self.on_sync:
            self.on_sync(self, Path(directory))

    def reload(self):
        self.reload_count += 1
        self.loaded = self.actual_loaded()
        self.unset = self.calculated_unset()
        if self.on_reload:
            self.on_reload(self)

    def move(self, source, target):
        if self.on_move:
            self.on_move(self, Path(source), Path(target))
        super().move(source, target)
        if Path(source).name in recovery.LEGACIES:
            self.move_count += 1
        if Path(source).name == recovery.GUARD_PENDING or Path(source).name == recovery.GUARD_NAME:
            self.guard_moves += 1
        if self.after_move:
            self.after_move(self, Path(source), Path(target))


class PortableAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="cb-legacy17-plan-")
        self.addCleanup(self.temporary.cleanup)
        self.host = FixtureHost(Path(self.temporary.name))

    def test_immutable_legacy_fixture_and_active_predecessor_are_exact_public_bytes(self):
        self.assertEqual(len(recovery.LEGACY_BYTES), 328)
        self.assertEqual(recovery.digest(recovery.LEGACY_BYTES), recovery.LEGACY_PIN)
        self.assertEqual(len(recovery.LEGACY14_BYTES), 363)
        self.assertEqual(recovery.digest(recovery.LEGACY14_BYTES), recovery.LEGACY14_PIN)
        self.assertEqual(len(recovery.GUARD_BYTES), 45)
        self.assertEqual(recovery.digest(recovery.GUARD_BYTES), recovery.GUARD_PIN)
        self.assertEqual(recovery.Host.commit_pin, recovery.COMMIT_PIN)
        self.assertEqual(recovery.digest((self.host.dir / self.host.normal[60]).read_bytes()), recovery.ACTIVE_OVERRIDE)
        self.assertEqual(recovery.digest((self.host.dir / self.host.normal[59]).read_bytes()), recovery.PREVIOUS_OVERRIDE)

    def test_current_tree_producer_still_carries_exact_historical_authority(self):
        for name, file in ((recovery.LEGACY_NAME, PRODUCER), (recovery.LEGACY14_NAME, PRODUCER14)):
            raw = file.read_bytes()
            self.assertEqual(recovery.digest(raw), recovery.LEGACIES[name]["producerPin"])
            recovery.producer_authority(raw, name)
            with self.assertRaisesRegex(recovery.Blocked, "PIN_MISMATCH"):
                recovery.producer_authority(raw + b"\n# altered\n", name)

    def test_wrong_reference_helper_bytes_are_rejected_before_any_execution(self):
        with mock.patch.object(recovery.Host, "read", return_value={"data": b"raise RuntimeError('must not execute')\n"}), \
             mock.patch("builtins.exec") as execute:
            with self.assertRaisesRegex(recovery.Blocked, "REFERENCE_SOURCE_PIN_MISMATCH"):
                recovery.Host(self.host.root)
            execute.assert_not_called()

    def test_closed_cli_cannot_select_paths_revisions_or_skip_review(self):
        self.assertFalse(recovery.parse_args([]))
        self.assertTrue(recovery.parse_args(recovery.CONFIRM))
        for args in (["--apply"], ["--apply", "--confirm-no-active-jobs"],
                     ["--path", "/tmp/other"], ["--revision", "a" * 40], ["--force"],
                     recovery.CONFIRM + ["--skip-health"]):
            with self.subTest(args=args), self.assertRaisesRegex(recovery.Blocked, "ARGUMENTS_NOT_ALLOWED"):
                recovery.parse_args(args)

    def test_complete_plan_authenticates_all_26_records_and_moves_nothing(self):
        before = {p.name: p.read_bytes() for p in self.host.dir.iterdir()}
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            plan = recovery.recover(self.host)
        self.assertEqual(self.host.signature_count, 26)
        self.assertEqual(plan["futureRetentionCount"], 24)
        self.assertEqual(len(plan["remaining"]), 30)
        self.assertEqual({p.name: p.read_bytes() for p in self.host.dir.iterdir()}, before)
        self.assertEqual(self.host.move_count, 0)
        self.assertEqual(self.host.guard_moves, 0)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())
        self.assertEqual(self.host.reload_count, 0)
        self.assertFalse(self.host.lock.exists())
        self.assertIn("LEGACY_OVERRIDE_RECOVERY=DRY_RUN", output.getvalue())
        self.assertNotIn("HIDDEN_TEST_ENV_VALUE", output.getvalue())
        self.assertNotIn("HIDDEN_TEST_UNSET_VALUE", output.getvalue())

    def test_another_legacy_byte_or_a_valid_normal_replacement_is_not_authorized(self):
        for name, profile in recovery.LEGACIES.items():
            legacy = self.host.dir / name
            self.host.put(legacy, profile["data"] + b"\n")
            with self.subTest(name=name), self.assertRaisesRegex(recovery.Blocked, "EXACT_BYTES_REQUIRED"):
                recovery.make_plan(self.host)
            self.host.put(legacy, profile["data"])
        legacy = self.host.dir / recovery.LEGACY_NAME
        self.host.put(legacy, recovery.LEGACY_BYTES.replace(b"1d216841f9b2", b"b192a2e57f3c"))
        with self.assertRaisesRegex(recovery.Blocked, "EXACT_BYTES_REQUIRED"):
            recovery.make_plan(self.host)

    def test_surviving_config_hash_and_no_reset_proof_are_both_required(self):
        file = self.host.dir / recovery.COMMIT_NAME
        self.host.put(file, b"[Service]\nUnsetEnvironment=\n")
        with self.assertRaisesRegex(recovery.Blocked, "SURVIVING_CONFIG_PIN_MISMATCH"):
            recovery.make_plan(self.host)
        self.host.commit_pin = recovery.digest(file.read_bytes())
        with self.assertRaisesRegex(recovery.Blocked, "SURVIVING_ENVIRONMENT_PROOF_CHANGED"):
            recovery.make_plan(self.host)

    def test_guard_adjacency_rejects_a_reset_in_either_loaded_scope(self):
        for foreign in (False, True):
            with self.subTest(foreign=foreign), tempfile.TemporaryDirectory(prefix="cb-guard-order-") as folder:
                host = FixtureHost(Path(folder))
                old = host.dir / "zz-auth.conf"
                neighbor = (host.root if foreign else host.dir) / "zzzz-kmj-signed14-env0.conf"
                old.unlink()
                host.put(neighbor, b"[Service]\nUnsetEnvironment=\n")
                host.loaded = sorted(host.actual_loaded() + ([str(neighbor)] if foreign else []), key=lambda p: Path(p).name)
                host.unset = host.calculated_unset()
                self.assertIn("RENDER_GIT_COMMIT", host.unset)
                with self.assertRaisesRegex(recovery.Blocked, "GUARD_POSITION_CHANGED"):
                    recovery.make_plan(host)
                self.assertEqual(host.move_count + host.guard_moves + host.reload_count, 0)

    def test_real_reference_blocked_has_a_safe_code_and_exact_override_context(self):
        file = self.host.dir / self.host.normal[40]
        self.host.put(file, file.read_bytes() + b"\n")
        with self.assertRaises(recovery.Blocked) as caught:
            recovery.make_plan(self.host)
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            recovery.report_failure(caught.exception)
        self.assertIn("REASON=SIGNED_OVERRIDE_EXTRA_DIRECTIVES\n", output.getvalue())
        self.assertIn("OVERRIDE_FILE=" + file.name + "\n", output.getvalue())
        self.assertNotIn("OPERATION_UNVERIFIED", output.getvalue())

    def test_untrusted_exception_and_unknown_reference_message_are_never_exposed(self):
        class Blocked(Exception):
            pass
        for error, expected in ((RuntimeError("PRIVATE_TOKEN_VALUE"), "LEGACY_OVERRIDE_OPERATION_UNVERIFIED"),
                                (Blocked("SIGNED_OVERRIDE_EXTRA_DIRECTIVES"), "LEGACY_OVERRIDE_OPERATION_UNVERIFIED"),
                                (self.host.r.Blocked("PRIVATE_TOKEN_VALUE"), "LEGACY_OVERRIDE_REFERENCE_FAILURE")):
            output = io.StringIO()
            with self.assertRaises(Exception) as caught:
                recovery.reference_call(self.host, lambda: (_ for _ in ()).throw(error), file="../../private.conf")
            with contextlib.redirect_stdout(output):
                recovery.report_failure(caught.exception)
            self.assertEqual(output.getvalue(), "LEGACY_OVERRIDE_RECOVERY=BLOCKED\nREASON=" + expected + "\n")

    def test_unavailable_attested_override_reports_only_its_safe_filename(self):
        file = self.host.dir / self.host.normal[36]
        original = self.host.read
        def unavailable(path, *args, **kwargs):
            if Path(path) == file:
                raise PermissionError("PRIVATE_ERROR_DETAIL")
            return original(path, *args, **kwargs)
        self.host.read = unavailable
        with self.assertRaises(recovery.Blocked) as caught:
            recovery.make_plan(self.host)
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            recovery.report_failure(caught.exception)
        self.assertIn("REASON=LEGACY_OVERRIDE_FILE_UNAVAILABLE", output.getvalue())
        self.assertIn("OVERRIDE_FILE=" + file.name, output.getvalue())
        self.assertNotIn("PRIVATE_ERROR_DETAIL", output.getvalue())

    def test_unloaded_legacy_or_unloaded_normal_override_blocks_without_mutation(self):
        for name in (*recovery.LEGACIES, self.host.normal[36]):
            self.host.loaded = self.host.actual_loaded()
            self.host.loaded.remove(str(self.host.dir / name))
            self.host.loaded.append(str(self.host.dir / "not-present.conf"))
            with self.subTest(name=name), self.assertRaisesRegex(recovery.Blocked, "SIGNED_OVERRIDE_NOT_LOADED"):
                recovery.make_plan(self.host)

    def test_foreign_signed_override_cannot_be_included_in_loaded_scope(self):
        self.host.loaded[-1] = str(self.host.root / "z-kmj-signed10.conf")
        with self.assertRaisesRegex(recovery.Blocked, "FOREIGN_SIGNED_OVERRIDE"):
            recovery.make_plan(self.host)

    def test_bad_public_signature_aborts_before_lock_or_archive(self):
        self.host.signature_failure = f"{40:040x}"
        with self.assertRaisesRegex(recovery.Blocked, "ED25519_TRUST_FAILED"):
            recovery.make_plan(self.host)
        self.assertFalse(self.host.lock.exists())
        self.assertEqual(len(list(self.host.dir.iterdir())), 31)

    def test_missing_public_manifest_is_not_a_legacy_exception(self):
        (self.host.public / f"{40:040x}" / "release-manifest.json").unlink()
        with self.assertRaisesRegex(recovery.Blocked, "REFERENCE_UNAVAILABLE"):
            recovery.make_plan(self.host)
        self.assertTrue((self.host.dir / recovery.LEGACY_NAME).exists())

    def test_wrong_runtime_in_normal_record_is_still_rejected_by_strict_parser(self):
        file = self.host.dir / self.host.normal[40]
        self.host.put(file, file.read_bytes().replace(b"releases/0.3.2-", b"releases/0.9.9-", 1))
        with self.assertRaisesRegex(Exception, "SIGNED_OVERRIDE_EXEC_UNEXPECTED"):
            recovery.make_plan(self.host)

    def test_changed_active_or_predecessor_even_with_valid_template_is_rejected(self):
        file = self.host.dir / self.host.normal[59]
        # A shape-preserving filename change still conflicts with signed sequence identity.
        renamed = file.with_name(file.name.replace("signed59", "signed58"))
        file.rename(renamed)
        self.host.loaded = self.host.actual_loaded()
        with self.assertRaisesRegex(recovery.Blocked, "SIGNED_IDENTITY_MISMATCH"):
            recovery.make_plan(self.host)

    def test_production_health_proof_requires_both_origins(self):
        fake = types.SimpleNamespace(release={}, r=types.SimpleNamespace())
        state = {"pid": 42, "paths": [], "effective": []}
        fake.r.retention_snapshot = mock.Mock(return_value=state)
        fake.r.show = mock.Mock(return_value="RENDER_GIT_COMMIT")
        fake.r.gateway_port = mock.Mock(return_value=8787)
        fake.r.origin_probe = mock.Mock(side_effect=[{"commit": recovery.ACTIVE_REVISION, "names": ["tool"]},
                                                    {"commit": "f" * 40, "names": ["tool"]}])
        with mock.patch.object(recovery, "process_identity", return_value="fixture:42"):
            with self.assertRaisesRegex(recovery.Blocked, "LIVE_HEALTH_MISMATCH"):
                recovery.Host.prove(fake)
        self.assertEqual([call.args[0] for call in fake.r.origin_probe.call_args_list], ["DIRECT", "LOCAL_NGINX"])

    def test_matching_health_cannot_authorize_a_reused_pid_or_changed_effective_unit(self):
        for changed in ("identity", "unit", "unset"):
            fake = types.SimpleNamespace(release={}, r=types.SimpleNamespace())
            state = {"pid": 42, "paths": [], "effective": ["baseline"]}
            after = {**state, "effective": ["changed"]} if changed == "unit" else state
            fake.r.retention_snapshot = mock.Mock(side_effect=[state, after])
            fake.r.show = mock.Mock(side_effect=["RENDER_GIT_COMMIT HIDDEN=PRIVATE", "RENDER_GIT_COMMIT"
                                                if changed == "unset" else "RENDER_GIT_COMMIT HIDDEN=PRIVATE"])
            fake.r.gateway_port = mock.Mock(return_value=8787)
            fake.r.origin_probe = mock.Mock(return_value={"commit": recovery.ACTIVE_REVISION, "names": ["tool"]})
            identities = ["fixture:100", "fixture:200" if changed == "identity" else "fixture:100"]
            with self.subTest(changed=changed), mock.patch.object(recovery, "process_identity", side_effect=identities):
                with self.assertRaisesRegex(recovery.Blocked, "GATEWAY_CHANGED"):
                    recovery.Host.prove(fake)


@unittest.skipUnless(os.name == "posix" and hasattr(os, "O_NOFOLLOW") and sys.platform == "linux",
                     "Linux root-custody, directory fsync and renameat2 transaction")
class TransactionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="cb-legacy17-transaction-")
        self.addCleanup(self.temporary.cleanup)
        self.host = FixtureHost(Path(self.temporary.name))
        self.original = {p: self.host.read(p) for p in self.host.dir.iterdir()}
        self.output = io.StringIO()
        self.capture = contextlib.redirect_stdout(self.output)
        self.capture.__enter__()
        self.addCleanup(self.capture.__exit__, None, None, None)

    def archives(self):
        return list(self.host.dir.glob(recovery.ARCHIVE_PREFIX + "*"))

    def check_others_unchanged(self):
        for file, expected in self.original.items():
            if file.name not in recovery.LEGACIES:
                self.assertEqual(self.host.read(file), expected)

    def test_success_archives_exact14_and17_and_preserves_the_guard_and_all_other_inodes(self):
        baseline_unset = self.host.unset
        recovery.recover(self.host, apply=True)
        self.check_others_unchanged()
        for name in recovery.LEGACIES:
            self.assertFalse((self.host.dir / name).exists())
        self.assertEqual(self.host.move_count, 2)
        self.assertEqual(self.host.guard_moves, 1)
        self.assertEqual(self.host.reload_count, 1)
        self.assertGreaterEqual(self.host.prove_count, 4)
        self.assertFalse(self.host.lock.exists())
        archive, = self.archives()
        for name, profile in recovery.LEGACIES.items():
            moved = self.host.read(archive / name, private=True)
            self.assertEqual(moved["identity"], self.original[self.host.dir / name]["identity"])
            self.assertEqual((archive / profile["backup"]).read_bytes(), profile["data"])
        self.assertEqual((self.host.dir / recovery.GUARD_NAME).read_bytes(), recovery.GUARD_BYTES)
        self.assertEqual(self.host.unset, baseline_unset)
        self.assertEqual(len(self.host.loaded), 30)
        self.assertEqual(sum(bool(self.host.r.CONF_RE.fullmatch(Path(p).name)) for p in self.host.loaded), 26)
        manifest = (archive / "manifest.json").read_bytes()
        self.assertEqual(json.loads(manifest)["state"], "COMPLETE")
        self.assertNotIn(b"HIDDEN_TEST_ENV_VALUE", manifest)
        self.assertNotIn(b"HIDDEN_TEST_UNSET_VALUE", manifest)
        self.assertNotIn("HIDDEN_TEST_UNSET_VALUE", self.output.getvalue())
        self.assertIn("GATEWAY_RESTARTED=NO", self.output.getvalue())

    def test_racing_foreign_guard_is_never_overwritten_or_removed(self):
        target = self.host.dir / recovery.GUARD_NAME
        def collide(host, source, destination):
            if destination == target:
                host.put(target, b"[Service]\n# foreign guard\n")
        self.host.on_move = collide
        with self.assertRaises(OSError):
            recovery.recover(self.host, apply=True)
        self.assertEqual(target.read_bytes(), b"[Service]\n# foreign guard\n")
        self.assertEqual(self.host.move_count + self.host.reload_count, 0)
        for name, profile in recovery.LEGACIES.items():
            self.assertEqual((self.host.dir / name).read_bytes(), profile["data"])
        self.assertTrue(self.host.lock.exists())

    def test_signal_after_a_successful_rename_before_return_reconciles_actual_locations(self):
        for boundary in (recovery.GUARD_PENDING, recovery.LEGACY14_NAME, recovery.LEGACY_NAME):
            with self.subTest(boundary=boundary), tempfile.TemporaryDirectory(prefix="cb-rename-gap-") as folder:
                host = FixtureHost(Path(folder))
                original = {name: host.read(host.dir / name) for name in recovery.LEGACIES}
                fired = []
                def interrupted(current, source, target):
                    if source.name == boundary and not fired:
                        fired.append(True)
                        raise KeyboardInterrupt("injected signal after atomic rename")
                host.after_move = interrupted
                with self.assertRaises(KeyboardInterrupt):
                    recovery.recover(host, apply=True)
                for name, record in original.items():
                    restored = host.read(host.dir / name)
                    self.assertEqual(restored["identity"], record["identity"])
                    self.assertEqual(restored["data"], record["data"])
                self.assertFalse((host.dir / recovery.GUARD_NAME).exists())
                self.assertFalse(host.lock.exists())
                self.assertIn("RENDER_GIT_COMMIT", host.unset)

    def test_post_reload_unset_reset_cannot_pass_on_matching_health_alone(self):
        def reset(host):
            if host.reload_count == 1:
                host.unset = "RENDER_GIT_COMMIT"
        self.host.on_reload = reset
        with self.assertRaisesRegex(recovery.Blocked, "GATEWAY_CHANGED"):
            recovery.recover(self.host, apply=True)
        self.assertEqual(self.host.reload_count, 2)
        self.assertIn("HIDDEN_TEST_UNSET_VALUE", self.host.unset)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())
        self.assertFalse(self.host.lock.exists())

    def test_existing_lock_is_never_changed_or_removed(self):
        self.host.put(self.host.lock, b"another owner transaction\n")
        old = self.host.read(self.host.lock)
        with self.assertRaises(FileExistsError):
            recovery.recover(self.host, apply=True)
        self.assertEqual(self.host.read(self.host.lock), old)
        self.assertEqual(self.archives(), [])
        self.assertEqual(self.host.move_count, 0)
        self.assertEqual(self.host.guard_moves, 0)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())

    def test_changed_file_during_last_health_probe_never_reaches_move(self):
        file = self.host.dir / self.host.normal[36]
        def change(host):
            if host.prove_count == 3:
                host.put(file, file.read_bytes() + b"# owner edit\n")
        self.host.on_prove = change
        with self.assertRaisesRegex(recovery.Blocked, "ATTESTED_FILE_CHANGED"):
            recovery.recover(self.host, apply=True)
        self.assertEqual(self.host.move_count, 0)
        self.assertEqual(self.host.guard_moves, 0)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())
        self.assertEqual(self.host.reload_count, 0)
        self.assertTrue(file.read_bytes().endswith(b"# owner edit\n"))
        self.assertTrue(self.host.lock.exists())

    def test_new_nonsigned_dropin_during_last_health_probe_is_preserved_without_move(self):
        extra = self.host.dir / "new-owner-directive.conf"
        def change(host):
            if host.prove_count == 3:
                host.put(extra, b"[Service]\n# independent owner change\n")
        self.host.on_prove = change
        with self.assertRaisesRegex(recovery.Blocked, "DIRECTORY_CHANGED"):
            recovery.recover(self.host, apply=True)
        self.assertEqual(self.host.move_count, 0)
        self.assertEqual(self.host.guard_moves, 0)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())
        self.assertEqual(self.host.reload_count, 0)
        self.assertTrue(extra.exists())
        self.assertTrue((self.host.dir / recovery.LEGACY_NAME).exists())
        self.assertTrue(self.host.lock.exists())

    def test_lock_replacement_during_last_health_probe_is_preserved_without_move(self):
        def change(host):
            if host.prove_count == 3:
                host.lock.unlink()
                host.put(host.lock, b"foreign owner lock\n")
        self.host.on_prove = change
        with self.assertRaisesRegex(recovery.Blocked, "LOCK_CHANGED"):
            recovery.recover(self.host, apply=True)
        self.assertEqual(self.host.move_count, 0)
        self.assertEqual(self.host.guard_moves, 0)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())
        self.assertEqual(self.host.reload_count, 0)
        self.assertEqual(self.host.lock.read_bytes(), b"foreign owner lock\n")

    def test_journal_replacement_during_last_health_probe_does_not_move17(self):
        def change(host):
            if host.prove_count == 3:
                manifest = self.archives()[0] / "manifest.json"
                manifest.unlink()
                host.put(manifest, b'{"foreignOwner":true}\n')
        self.host.on_prove = change
        with self.assertRaisesRegex(recovery.Blocked, "JOURNAL_CHANGED"):
            recovery.recover(self.host, apply=True)
        self.assertEqual(self.host.move_count, 0)
        self.assertEqual(self.host.guard_moves, 0)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())
        self.assertEqual(self.host.reload_count, 0)
        self.assertTrue(self.host.lock.exists())
        self.assertEqual((self.archives()[0] / "manifest.json").read_bytes(), b'{"foreignOwner":true}\n')

    def test_initial_journal_creation_cannot_overwrite_a_racing_foreign_file(self):
        changed = []
        def collide(host, directory):
            if (directory / ".manifest-next").exists() and not (directory / "manifest.json").exists() and not changed:
                changed.append(True)
                host.put(directory / "manifest.json", b'{"foreignOwner":true}\n')
        self.host.on_sync = collide
        with self.assertRaises(FileExistsError):
            recovery.recover(self.host, apply=True)
        self.assertEqual(self.host.move_count, 0)
        self.assertEqual(self.host.guard_moves, 0)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())
        self.assertEqual(self.host.reload_count, 0)
        self.assertEqual((self.archives()[0] / "manifest.json").read_bytes(), b'{"foreignOwner":true}\n')
        self.assertEqual((self.host.dir / recovery.LEGACY_NAME).read_bytes(), recovery.LEGACY_BYTES)

    def test_source_replacement_after_lock_never_reaches_mutation(self):
        file = next(iter(self.host.sources))
        def change(host):
            if host.prove_count == 2:
                original = file.read_bytes()
                file.unlink()
                host.put(file, original)
        self.host.on_prove = change
        with self.assertRaisesRegex(recovery.Blocked, "ATTESTED_FILE_CHANGED"):
            recovery.recover(self.host, apply=True)
        self.assertEqual(self.host.move_count, 0)
        self.assertEqual(self.host.guard_moves, 0)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())
        self.assertEqual(self.archives(), [])

    def test_post_rename_fsync_failure_restores_original_and_reconciles_lock(self):
        fired = []
        def fail(host, directory):
            if host.move_count == 1 and not fired:
                fired.append(True)
                raise OSError("injected fsync failure")
        self.host.on_sync = fail
        with self.assertRaisesRegex(OSError, "injected fsync"):
            recovery.recover(self.host, apply=True)
        self.assertEqual((self.host.dir / recovery.LEGACY_NAME).read_bytes(), recovery.LEGACY_BYTES)
        self.assertEqual(self.host.move_count, 2)
        self.assertEqual((self.host.dir / recovery.LEGACY14_NAME).read_bytes(), recovery.LEGACY14_BYTES)
        self.assertFalse((self.host.dir / recovery.GUARD_NAME).exists())
        self.assertFalse(self.host.lock.exists())
        self.check_others_unchanged()
        self.assertEqual(json.loads((self.archives()[0] / "manifest.json").read_bytes())["state"], "ROLLED_BACK")

    def test_failed_reload_restores_original_and_reloads_baseline_without_restart(self):
        def fail(host):
            if host.reload_count == 1:
                raise OSError("injected reload failure")
        self.host.on_reload = fail
        def check_guard_removal(host, source, target):
            if source.name == recovery.GUARD_NAME:
                for name, profile in recovery.LEGACIES.items():
                    self.assertEqual((host.dir / name).read_bytes(), profile["data"])
        self.host.on_move = check_guard_removal
        with self.assertRaisesRegex(OSError, "reload failure"):
            recovery.recover(self.host, apply=True)
        self.assertEqual(self.host.reload_count, 2)
        self.assertEqual(self.host.move_count, 4)
        self.assertEqual(self.host.guard_moves, 2)
        self.assertEqual(self.host.actual_loaded(), self.host.loaded)
        self.assertFalse(self.host.lock.exists())
        self.check_others_unchanged()

    def test_rollback_failure_retains_durable_journal_backup_and_exact_fence(self):
        self.host.on_reload = lambda _host: (_ for _ in ()).throw(OSError("reload unavailable"))
        with self.assertRaisesRegex(OSError, "reload unavailable"):
            recovery.recover(self.host, apply=True)
        self.assertTrue(self.host.lock.exists())
        archive, = self.archives()
        self.assertEqual((archive / "legacy17.original").read_bytes(), recovery.LEGACY_BYTES)
        self.assertEqual(json.loads((archive / "manifest.json").read_bytes())["state"], "PLANNED")
        self.assertIn("RETAINED_OWNER_RECONCILIATION_REQUIRED", self.output.getvalue())
        with self.assertRaises(FileExistsError):
            recovery.recover(self.host, apply=True)

    def test_abrupt_process_exit_after_move_retains_durable_planned_evidence_and_fence(self):
        child = """
import importlib.util, os, pathlib, sys
spec = importlib.util.spec_from_file_location('legacy17_crash_test', sys.argv[1])
tests = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tests)
host = tests.FixtureHost(pathlib.Path(sys.argv[2]))
boundary = int(sys.argv[3])
def crash_after_move(current, directory):
    if directory == current.dir and current.guard_moves == 1 and current.move_count == boundary:
        os._exit(71)
host.on_sync = crash_after_move
tests.recovery.recover(host, apply=True)
raise RuntimeError('crash boundary was not reached')
"""
        for boundary in (0, 1, 2):
            with self.subTest(archived=boundary):
                crashed = self.host.root / ("crash-fixture-" + str(boundary))
                crashed.mkdir(mode=0o700)
                result = subprocess.run([sys.executable, "-I", "-B", "-c", child, str(Path(__file__).resolve()),
                                         str(crashed), str(boundary)], stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, timeout=30, check=False)
                self.assertEqual(result.returncode, 71, result.stderr.decode("utf8", "replace"))
                archive, = (crashed / "dropins").glob(recovery.ARCHIVE_PREFIX + "*")
                for index, (name, profile) in enumerate(recovery.LEGACIES.items()):
                    archived = index < boundary
                    self.assertEqual((crashed / "dropins" / name).exists(), not archived)
                    path = archive / name if archived else crashed / "dropins" / name
                    self.assertEqual(path.read_bytes(), profile["data"])
                    self.assertEqual((archive / profile["backup"]).read_bytes(), profile["data"])
                self.assertEqual((crashed / "dropins" / recovery.GUARD_NAME).read_bytes(), recovery.GUARD_BYTES)
                self.assertEqual((archive / recovery.GUARD_BACKUP).read_bytes(), recovery.GUARD_BYTES)
                self.assertEqual(json.loads((archive / "manifest.json").read_bytes())["state"], "PLANNED")
                lock = crashed / "locks" / "gateway-release.lock"
                original = lock.read_bytes()
                self.assertEqual(json.loads(original)["profile"], recovery.PROFILE)
                observer = FixtureHost.__new__(FixtureHost)
                observer.root, observer.lock, observer.owner_uid = crashed, lock, self.host.owner_uid
                fence = recovery.Fence(observer)
                with self.assertRaises(FileExistsError):
                    fence.acquire()
                fence.close()
                self.assertEqual(lock.read_bytes(), original)

    def test_foreign_replacement_at_original_path_prevents_rollback_overwrite(self):
        original = self.host.dir / recovery.LEGACY_NAME
        def fail(host):
            if host.reload_count == 1:
                host.put(original, b"foreign replacement\n")
                raise OSError("owner changed source path")
        self.host.on_reload = fail
        with self.assertRaisesRegex(OSError, "source path"):
            recovery.recover(self.host, apply=True)
        self.assertEqual(original.read_bytes(), b"foreign replacement\n")
        self.assertEqual((self.archives()[0] / recovery.LEGACY_NAME).read_bytes(), recovery.LEGACY_BYTES)
        self.assertEqual((self.host.dir / recovery.LEGACY14_NAME).read_bytes(), recovery.LEGACY14_BYTES)
        self.assertEqual((self.host.dir / recovery.GUARD_NAME).read_bytes(), recovery.GUARD_BYTES)
        self.assertTrue(self.host.lock.exists())

    def test_foreign_replacement_guard_survives_rollback_and_retains_fence(self):
        guard = self.host.dir / recovery.GUARD_NAME
        def fail(host):
            if host.reload_count == 1:
                guard.unlink()
                host.put(guard, b"[Service]\n# another owner guard\n")
                raise OSError("guard replaced by another owner")
        self.host.on_reload = fail
        with self.assertRaisesRegex(OSError, "guard replaced"):
            recovery.recover(self.host, apply=True)
        self.assertEqual(guard.read_bytes(), b"[Service]\n# another owner guard\n")
        for name, profile in recovery.LEGACIES.items():
            self.assertEqual((self.host.dir / name).read_bytes(), profile["data"])
        self.assertTrue(self.host.lock.exists())

    def test_private_file_symlink_hardlink_and_writable_mode_are_rejected(self):
        leaf = self.host.root / "custody.dat"
        target = self.host.root / "target.dat"
        self.host.put(target, b"custody fixture")
        leaf.symlink_to(target)
        with self.assertRaises(OSError):
            recovery.Host.read(self.host, leaf)
        leaf.unlink()
        os.link(target, leaf)
        with self.assertRaisesRegex(recovery.Blocked, "FILE_UNTRUSTED"):
            recovery.Host.read(self.host, leaf)
        leaf.unlink()
        target.chmod(0o666)
        with self.assertRaisesRegex(recovery.Blocked, "FILE_UNTRUSTED"):
            recovery.Host.read(self.host, target)

    def test_parent_symlink_is_rejected_by_real_custody_reader(self):
        target = self.host.root / "real"
        target.mkdir(mode=0o700)
        self.host.put(target / "data", b"fixture")
        link = self.host.root / "redirect"
        link.symlink_to(target, target_is_directory=True)
        with self.assertRaisesRegex(recovery.Blocked, "PARENT_UNTRUSTED"):
            recovery.Host.read(self.host, link / "data")


if __name__ == "__main__":
    unittest.main()
