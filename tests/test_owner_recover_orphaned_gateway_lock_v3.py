"""No production host changes: negative controls and atomic archive tests."""
import hashlib
import importlib.util
import json
import os
import runpy
from pathlib import Path
import stat
import tempfile
import types
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'scripts/production/owner_recover_orphaned_gateway_lock_v3.py'
spec = importlib.util.spec_from_file_location('owner_lock_recovery', SOURCE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class LockSafetyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='cb-v3-orphan-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.root.chmod(0o700)
        self.lock = self.root / 'gateway.lock'
        self.lock.write_bytes(b'2147483647\n')
        self.lock.chmod(0o600)
        self.ctrl = types.SimpleNamespace(gateway_lock_parents=lambda p: None)
        self.owner_patch = patch.object(m, 'OWNER_LOCK', self.lock)
        self.owner_patch.start()
        self.addCleanup(self.owner_patch.stop)
        # Hosted Linux CI is non-root. Model only this disposable fixture's
        # file owner as root; never weaken the production ownership verifier.
        if os.geteuid() != 0:
            native_fstat, native_lstat = os.fstat, os.lstat

            def role(st):
                if st.st_uid == os.geteuid():
                    return types.SimpleNamespace(**{key: getattr(st, key) for key in m.FIELDS} |
                                                 {'st_uid': 0})
                return st

            def fixture_lstat(path, *args, **kwargs):
                item = native_lstat(path, *args, **kwargs)
                return role(item) if str(path).startswith(str(self.root)) else item

            owner = patch.object(m.os, 'fstat', side_effect=lambda fd: role(native_fstat(fd)))
            lookup = patch.object(m.os, 'lstat', side_effect=fixture_lstat)
            owner.start(); lookup.start()
            self.addCleanup(owner.stop); self.addCleanup(lookup.stop)

    def test_dead_owner_proven_but_live_pid_is_rejected(self):
        row = m.gateway_lock_snapshot(self.ctrl)
        self.assertEqual(row['pid'], 2147483647)
        m.require_dead_owner(row['pid'])
        with self.assertRaisesRegex(m.Blocked, 'OWNER_STILL_EXISTS'):
            m.require_dead_owner(os.getpid())

    def test_foreign_or_loose_or_symlink_lock_is_rejected(self):
        for action in ('writable', 'badformat', 'symlink', 'hardlink'):
            with self.subTest(action=action):
                self.lock.write_bytes(b'2147483647\n')
                self.lock.chmod(0o600)
                peer = self.root / 'peer'
                if peer.exists():
                    peer.unlink()
                if action == 'writable':
                    self.lock.chmod(0o666)
                elif action == 'badformat':
                    self.lock.write_bytes(b'not-a-pid\n')
                elif action == 'symlink':
                    self.lock.unlink()
                    self.lock.symlink_to('/etc/passwd')
                elif action == 'hardlink':
                    os.link(self.lock, peer)
                with self.assertRaises((m.Blocked, OSError)):
                    m.gateway_lock_snapshot(self.ctrl)
                if self.lock.is_symlink():
                    self.lock.unlink()
                if peer.exists():
                    peer.unlink()
                if not self.lock.exists():
                    self.lock.write_bytes(b'2147483647\n')

    def test_no_replace_archive_cannot_overwrite_existing(self):
        destination = self.root / 'archive.lock'
        destination.write_text('already owned')
        with self.assertRaisesRegex(m.Blocked, 'ATOMIC_ARCHIVE_FAILED'):
            m.rename_no_replace(self.lock, destination)
        self.assertEqual(destination.read_text(), 'already owned')
        self.assertEqual(self.lock.read_text(), '2147483647\n')

    def test_verified_orphan_is_archived_as_same_inode_after_durable_receipt(self):
        receipt_dir = self.root / 'receipts'
        receipt_dir.mkdir(mode=0o700)
        with patch.object(m, 'RECEIPT_DIR', receipt_dir), patch.object(m, 'root_parents', lambda _: None):
            original = m.gateway_lock_snapshot(self.ctrl)
            old_inode = original['stat'].st_ino
            receipt, archived = m.archive_exact_lock(self.ctrl, original,
                {'sequence': 80, 'revision': 'a' * 40})
        self.assertFalse(self.lock.exists())
        self.assertTrue(archived.is_file())
        self.assertEqual(os.lstat(archived).st_ino, old_inode)
        self.assertEqual(stat.S_IMODE(archived.stat().st_mode), 0o600)
        evidence = __import__('json').loads(receipt.read_text())
        self.assertEqual(evidence['gatewaySequence'], 80)
        self.assertEqual(evidence['ownerPid'], 2147483647)
        self.assertEqual(stat.S_IMODE(receipt.stat().st_mode), 0o600)

    def test_root_trust_rejects_writable_ancestor(self):
        folder = self.root / 'unsafe'
        folder.mkdir(mode=0o777)
        folder.chmod(0o777)
        file = folder / 'file'
        file.write_text('public')
        with self.assertRaisesRegex(m.Blocked, 'UNTRUSTED_ANCESTOR'):
            m.stable_file(file, 64)


class ControllerSafetyTests(unittest.TestCase):
    def setUp(self):
        self.policy = b'{"schema":3,"enabled":true}'
        self.state = {'phase': 'feed_ready', 'errorCode': None, 'cutoverFence': None,
                      'policySha256': hashlib.sha256(self.policy).hexdigest(),
                      'release': {'sequence': 81, 'revision': 'b'*40}}
        self.lock = {'bytes': b'2147483647\n', 'pid': 2147483647,
                     'stat': types.SimpleNamespace(**{k: (10 if k == 'st_ino' else 0) for k in m.FIELDS})}
        self.gateway = {'sequence': 80, 'revision': 'a' * 40,
                        'runtime_dir': Path('/signed/seq80')}
        self.service = {'ActiveState':'failed','SubState':'failed','MainPID':'0'}
        self.timer = {'ActiveState':'active','SubState':'waiting','UnitFileState':'enabled'}
        self.ctrl = types.SimpleNamespace(
            verified_sources=lambda: None, DISABLED=Path('/nonexistent-disabled'),
            LEGACY_DISABLED=Path('/nonexistent-legacy-disabled'),
            DRAIN_DIR=Path('/nonexistent-drain'), POLICY=Path('/policy'),
            regular_bytes=lambda *args, **kwargs: self.policy,
            validate_policy=lambda *args: None, load_state=lambda: self.state)
        class LegacyBlocked(Exception):
            pass
        self.legacy = types.SimpleNamespace(Blocked=LegacyBlocked,
            verified_live_release=lambda *,attest_recovery_lock: (attest_recovery_lock() and self.gateway))
        self.patches = [
            patch.object(m, 'units', lambda **kw: (self.service,self.timer)),
            patch.object(m, 'gateway_lock_snapshot', lambda *_: self.lock),
            patch.object(m, 'require_dead_owner', lambda *_: None),
            patch.object(m, 'signed_live_proof', lambda *_: True),
        ]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)

    def test_signed_live_predecessor_and_feed_ready_are_required(self):
        self.assertEqual(m.preflight(self.ctrl,self.legacy)['gateway'],self.gateway)
        for change, reason in [({'phase':'cutover_started'}, 'TRANSACTION_NOT_SAFE'),
                               ({'cutoverFence':{}}, 'TRANSACTION_NOT_SAFE'),
                               ({'errorCode':'ERROR'}, 'TRANSACTION_NOT_SAFE'),
                               ({'policySha256':'other'}, 'TRANSACTION_NOT_SAFE')]:
            old = dict(self.state)
            self.state.update(change)
            with self.subTest(change=change), self.assertRaisesRegex(m.Blocked, reason):
                m.preflight(self.ctrl,self.legacy)
            self.state = old
        self.gateway = {'sequence':79, 'revision':'a'*40, 'runtime_dir':Path('/signed/seq79')}
        with self.assertRaisesRegex(m.Blocked, 'EXPECTED_PREDECESSOR'):
            m.preflight(self.ctrl,self.legacy)

    def test_legacy_undecoded_gateway_failure_stays_fail_closed(self):
        def break_baseline(**kw):
            raise self.legacy.Blocked('GATEWAY_OWNER_LOCK_PRESENT')
        self.legacy.verified_live_release=break_baseline
        with self.assertRaisesRegex(m.Blocked, 'HEALTH_NOT_ATTESTED'):
            m.preflight(self.ctrl,self.legacy)

    def test_missing_or_modified_signature_is_not_credited(self):
        with patch.object(m, 'signed_live_proof', side_effect=m.Blocked('BAD_SIGNATURE')):
            with self.assertRaisesRegex(m.Blocked, 'BAD_SIGNATURE'):
                m.preflight(self.ctrl,self.legacy)

    def test_exact_apply_confirmation_is_required(self):
        with self.assertRaisesRegex(m.Blocked,'ARGUMENTS_NOT_ALLOWED'):
            m.run(['--apply'])
        with self.assertRaisesRegex(m.Blocked,'ARGUMENTS_NOT_ALLOWED'):
            m.run(['--apply','OTHER_CONFIRM'])



class OwnerApplySequenceTests(unittest.TestCase):
    def test_apply_archives_before_resuming_timer_and_never_restarts_gateway(self):
        steps=[]
        gate={"ownerLock":{"bytes":b'2147483647\n', "pid":2147483647},
              "gateway":{"sequence":80,"revision":'a'*40},
              "state":{"release":{"sequence":81},"phase":"feed_ready"}}
        fd=os.open('/dev/null', os.O_RDONLY)
        with patch.object(m.os, 'geteuid', return_value=0),\
             patch.object(m.socket, 'gethostname', return_value='kmj-elite'),\
             patch.object(m, 'module_from_pinned', return_value=types.SimpleNamespace()),\
             patch.object(m, 'verified_flock', return_value=fd),\
             patch.object(m, 'assert_timer_resumed', return_value=None),\
             patch.object(m, 'preflight', return_value=gate),\
             patch.object(m, 'resume_proof', return_value=gate),\
             patch.object(m, 'units_after_stop', return_value={'MainPID':'0','ActiveState':'failed'}),\
             patch.object(m, 'archive_exact_lock', side_effect=lambda *_: (steps.append('archive') or (Path('/root/receipt'),Path('/run/lock/archive')))),\
             patch.object(m, 'unit_action', side_effect=lambda action: steps.append(action)):
            self.assertEqual(m.run(['--apply',m.CONFIRM]),0)
        self.assertEqual(steps,['stop','archive','start'])

    def test_apply_failure_before_archive_restores_prior_timer(self):
        actions=[]
        fd=os.open('/dev/null', os.O_RDONLY)
        with patch.object(m.os, 'geteuid', return_value=0),\
             patch.object(m.socket, 'gethostname', return_value='kmj-elite'),\
             patch.object(m, 'module_from_pinned', return_value=types.SimpleNamespace()),\
             patch.object(m, 'verified_flock', return_value=fd),\
             patch.object(m, 'assert_timer_resumed', return_value=None),\
             patch.object(m, 'preflight', return_value={'ownerLock':{},'gateway':{},'state':{}}),\
             patch.object(m, 'resume_proof', side_effect=m.Blocked('BASELINE_CHANGED')),\
             patch.object(m, 'units_after_stop', return_value={'MainPID':'0','ActiveState':'failed'}),\
             patch.object(m, 'unit_action', side_effect=lambda action: actions.append(action)):
            with self.assertRaisesRegex(m.Blocked,'BASELINE_CHANGED'):
                m.run(['--apply',m.CONFIRM])
        self.assertEqual(actions,['stop','start'])

    def test_postarchive_timer_failure_does_not_recreate_stale_lock(self):
        actions=[]
        fd=os.open('/dev/null', os.O_RDONLY)
        with patch.object(m.os, 'geteuid', return_value=0),\
             patch.object(m.socket, 'gethostname', return_value='kmj-elite'),\
             patch.object(m, 'module_from_pinned', return_value=types.SimpleNamespace()),\
             patch.object(m, 'verified_flock', return_value=fd),\
             patch.object(m, 'assert_timer_resumed', return_value=None),\
             patch.object(m, 'preflight', return_value={'ownerLock':{},'gateway':{},'state':{}}),\
             patch.object(m, 'resume_proof', return_value={}),\
             patch.object(m, 'units_after_stop', return_value={'MainPID':'0','ActiveState':'failed'}),\
             patch.object(m, 'archive_exact_lock', return_value=(Path('/root/receipt'),Path('/run/lock/archive'))),\
             patch.object(m, 'unit_action', side_effect=lambda action: (actions.append(action),None)[1] if action!='start' else (_ for _ in ()).throw(m.Blocked('TIMER_FAILED'))):
            with self.assertRaisesRegex(m.Blocked,'TIMER_FAILED'):
                m.run(['--apply',m.CONFIRM])
        self.assertEqual(actions,['stop'])


class FailClosedAfterUncertainArchiveTests(unittest.TestCase):
    def test_failed_archive_keeps_timer_stopped(self):
        actions=[]
        fd=os.open('/dev/null',os.O_RDONLY)
        with patch.object(m.os,'geteuid',return_value=0),\
             patch.object(m.socket,'gethostname',return_value='kmj-elite'),\
             patch.object(m,'module_from_pinned',return_value=types.SimpleNamespace()),\
             patch.object(m,'verified_flock',return_value=fd),\
             patch.object(m,'assert_timer_resumed',return_value=None),\
             patch.object(m,'preflight',return_value={'ownerLock':{},'gateway':{},'state':{}}),\
             patch.object(m,'resume_proof',return_value={}),\
             patch.object(m,'units_after_stop',return_value={'MainPID':'0','ActiveState':'failed'}),\
             patch.object(m,'archive_exact_lock',side_effect=m.Blocked('ARCHIVE_UNCERTAIN')),\
             patch.object(m,'unit_action',side_effect=lambda action: actions.append(action)):
            with self.assertRaisesRegex(m.Blocked,'ARCHIVE_UNCERTAIN'):
                m.run(['--apply',m.CONFIRM])
        self.assertEqual(actions,['stop'])


class UniversalControllerPinTests(unittest.TestCase):
    def test_exact_source_derived_successor_is_pinned(self):
        root = Path(__file__).resolve().parents[1]
        candidate = runpy.run_path(str(root / 'scripts/production/elite_universal_exact_request_candidate.py'))
        repository = (root / 'scripts/production/owner_elite_artifact_release_v3.py').read_bytes()
        observer = candidate['build_installed_observer_fixture'](repository)
        expected = candidate['replace_exact'](observer, candidate['CONTROLLER_PATCHES'])
        self.assertEqual(hashlib.sha256(expected).hexdigest(), candidate['CONTROLLER_NEW'])
        self.assertEqual(m.CONTROLLER_SHA, candidate['CONTROLLER_NEW'])
        signer = (root / candidate['SIGNER_PATH']).read_bytes()
        self.assertEqual(hashlib.sha256(signer).hexdigest(), candidate['SIGNER_OLD'])
        successor_signer = candidate['replace_exact'](signer, candidate['SIGNER_PATCHES'])
        self.assertEqual(hashlib.sha256(successor_signer).hexdigest(), candidate['SIGNER_NEW'])
        self.assertEqual(m.RELEASE_SHA, hashlib.sha256(
            (root / 'scripts/production/owner_elite_release.py').read_bytes()).hexdigest())

    def test_only_exact_installed_controller_bytes_are_admitted(self):
        with patch.object(m, 'stable_file', return_value=(b'altered-controller', None)):
            with self.assertRaisesRegex(m.Blocked, 'RECOVERY_INSTALLED_SOURCE_MISMATCH'):
                m.module_from_pinned(m.CONTROLLER, m.CONTROLLER_SHA)


if __name__ == '__main__':
    unittest.main()
