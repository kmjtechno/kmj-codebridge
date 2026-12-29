import importlib.util
import json
import pathlib
import unittest
import tempfile
import os
from unittest.mock import patch
from types import SimpleNamespace

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE = ROOT / 'scripts/production/owner_reconcile_elite_v3_seq175.py'
OLD = dict(sequence=174, revision='d698f7b5e408e732e79fd02fc445c3a5fd00ddfe', manifestSha256='a'*64, archiveSha256='b'*64)
NEW = dict(sequence=175, revision='345f69c84a65b83c82fe3bb51c10aff776d61066', manifestSha256='e2a3399e10d32afd49ef5fb98d301538b9f7045abdac26feea8ba7da22f5bc28', archiveSha256='768e58fdc18c168c0ed9af43813aa52fbd844c6a8993e2684553ff5e94a10b84')
POLICY = 'c'*64

class ReconcileTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(MODULE.is_file(), 'reviewed recovery planner must exist')
        spec = importlib.util.spec_from_file_location('repair', MODULE)
        self.m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.m)
        self.state = dict(schemaVersion=1, phase='live', release=OLD.copy(), lastCutoverAt=123, errorCode=None, policySha256=POLICY, cutoverFence=None)
        self.ledger = dict(schemaVersion=1, channel='v3', baseline=OLD.copy(), entries=[])

    def test_manual_successor_advances_exact_state_and_ledger(self):
        old = json.dumps(self.ledger)
        state, ledger = self.m.plan(self.state, self.ledger, NEW, POLICY, 456)
        self.assertEqual(state['release'], NEW)
        self.assertEqual(state['lastCutoverAt'], 456)
        self.assertEqual(ledger, dict(schemaVersion=1, channel='v3', baseline=NEW, entries=[]))
        self.assertEqual(json.dumps(self.ledger), old)

    def test_pending_ledger_is_not_rebased(self):
        self.ledger['entries'] = [dict(state='reserved', sequence=175, revision='1'*40, manifestSha256=None, archiveSha256=None)]
        with self.assertRaises(self.m.Blocked):
            self.m.plan(self.state, self.ledger, NEW, POLICY, 456)

    def test_wrong_policy_or_target_or_fence_refuses(self):
        for state, target, policy in [(self.state, {**NEW, 'sequence':176}, POLICY), (self.state, NEW, 'd'*64), ({**self.state, 'cutoverFence':{}}, NEW, POLICY)]:
            with self.subTest(state=state, target=target, policy=policy), self.assertRaises(self.m.Blocked):
                self.m.plan(state, self.ledger, target, policy, 456)

    def test_idempotent_when_already_reconciled(self):
        state, ledger = self.m.plan(self.state, self.ledger, NEW, POLICY, 456)
        self.assertEqual(self.m.plan(state, ledger, NEW, POLICY, 999), (state, ledger))

    def test_partial_ledger_advance_reconciles_without_rewriting_ledger(self):
        ledger = dict(schemaVersion=1, channel='v3', baseline=NEW.copy(), entries=[])
        state, result = self.m.plan(self.state, ledger, NEW, POLICY, 456)
        self.assertEqual(result, ledger)
        self.assertEqual(state['release'], NEW)

    def test_wrong_predecessor_hash_or_noncontiguous_history_refuses(self):
        for ledger in [dict(self.ledger, baseline={**OLD, 'manifestSha256':'d'*64}), dict(self.ledger, entries=[dict(state='published', **{**NEW,'sequence':176})])]:
            with self.subTest(ledger=ledger), self.assertRaises(self.m.Blocked):
                self.m.plan(self.state, ledger, NEW, POLICY, 456)

    def test_complete_observed_history_is_preserved_in_input(self):
        base = {**OLD, 'sequence':62, 'revision': self.m.BASELINE_REV}
        entries = [dict(state='published', sequence=n, revision=f'{n:040x}', manifestSha256='a'*64, archiveSha256='b'*64) for n in range(63,174)]
        entries.append(dict(state='published', **OLD))
        ledger = dict(schemaVersion=1, channel='v3', baseline=base, entries=entries)
        original = json.dumps(ledger)
        state, new = self.m.plan(self.state, ledger, NEW, POLICY, 456)
        self.assertEqual(len(entries), 112)
        self.assertEqual(json.dumps(ledger), original)
        self.assertEqual(new['baseline'], NEW)
        self.assertEqual(new['entries'], [])
        self.assertEqual(state['release'], NEW)

    def test_compare_and_swap_preserves_full_old_bytes_and_refuses_changed_input(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            file = root / 'ledger.json'
            saved = root / 'saved.json'
            raw = (json.dumps(self.ledger) + '\n').encode()
            file.write_bytes(raw)
            file.chmod(0o600)
            uid = os.getuid()
            with patch.object(self.m, 'parents', lambda *args: None), patch.object(self.m, 'backup', lambda f,b: saved.write_bytes(b)):
                old = self.m.snapshot(file, uid)
                file.write_bytes(b'{"external":true}\n')
                with self.assertRaisesRegex(self.m.Blocked, 'V3_RECONCILE_CAS_CHANGED'):
                    self.m.cas_replace(file, old, {'new':True}, uid)
                self.assertEqual(file.read_bytes(), b'{"external":true}\n')
                self.assertEqual(saved.read_bytes(), raw)
                file.write_bytes(raw)
                old = self.m.snapshot(file, uid)
                self.m.cas_replace(file, old, {'new':True}, uid)
                self.assertEqual(json.loads(file.read_bytes()), {'new':True})
                self.assertEqual(saved.read_bytes(), raw)
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)

    def test_compatibility_rollback_removes_only_our_override(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            release = SimpleNamespace(DIR=root)
            proof = {'raw': b'exact canonical override', 'binding': {'pid': 42, 'effective': ('fixed',)}}
            calls = []
            def create(path, raw):
                path.write_bytes(raw)
            def snapshot(path, *args, **kwargs):
                return path.read_bytes(), (path.stat().st_ino,)
            def bind(_):
                if (root / self.m.COMPAT).exists():
                    raise self.m.Blocked('LIVE_CHECK_FAILED')
                return proof['raw'], proof['binding']
            with patch.object(self.m, 'create_exclusive', create), patch.object(self.m, 'snapshot', snapshot), patch.object(self.m, 'sync', lambda _: None), patch.object(self.m, 'run_systemctl', lambda *a: calls.append(a)), patch.object(self.m, 'binding', bind):
                with self.assertRaisesRegex(self.m.Blocked, 'LIVE_CHECK_FAILED'):
                    self.m.install_compatibility(release, proof)
            self.assertFalse((root / self.m.COMPAT).exists())
            self.assertEqual(calls, [('daemon-reload',), ('daemon-reload',)])

    def test_compatibility_does_not_delete_independent_replacement(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            path = root / self.m.COMPAT
            release = SimpleNamespace(DIR=root)
            proof = {'raw': b'exact canonical override', 'binding': {'pid': 42, 'effective': ('fixed',)}}
            def snapshot(path, *args, **kwargs):
                return path.read_bytes(), (path.stat().st_ino,)
            def bind(_):
                path.write_bytes(b'independent owner change')
                raise self.m.Blocked('LIVE_CHECK_FAILED')
            with patch.object(self.m, 'create_exclusive', lambda p,r: p.write_bytes(r)), patch.object(self.m, 'snapshot', snapshot), patch.object(self.m, 'sync', lambda _: None), patch.object(self.m, 'run_systemctl', lambda *a: None), patch.object(self.m, 'binding', bind):
                with self.assertRaisesRegex(self.m.Blocked, 'V3_RECONCILE_COMPAT_ROLLBACK_UNVERIFIED'):
                    self.m.install_compatibility(release, proof)
            self.assertEqual(path.read_bytes(), b'independent owner change')

if __name__=='__main__':
    unittest.main()
