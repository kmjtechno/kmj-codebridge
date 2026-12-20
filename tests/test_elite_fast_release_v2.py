"""V2 release entrypoint tests: no keys, network, root or service mutation."""
import importlib.util
import hashlib
from pathlib import Path
import unittest
from unittest.mock import patch
from contextlib import redirect_stdout
import io
import json
import tempfile

ROOT = Path(__file__).resolve().parents[1] / 'scripts' / 'production'


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / (name + '.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


release = load('elite_fast_release_v2')
install = load('elite_fast_release_v2_install')
SHA = 'a' * 40


class OneClickTest(unittest.TestCase):
    def test_versioned_pins(self):
        self.assertEqual(hashlib.sha256((ROOT / 'elite_fast_release_v2.py').read_bytes()).hexdigest(),
                         install.CODEBRIDGE_OPERATOR_SHA256)
        self.assertEqual(hashlib.sha256((ROOT / 'elite-onehost-release-v2.mjs').read_bytes()).hexdigest(),
                         release.SIGNER_SHA256)
        for source, digest, _ in install.SIGNER_SOURCES:
            path = ROOT.parent.parent / source
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), digest)

    def test_release_auto_discovers_sha_and_binds_operator(self):
        ready = 'ELITE_ONEHOST_SIGNER=READY_FOR_OWNER_SIGN\nSIGNED_DEPLOY_TIMER=ACTIVE'
        signed = ('ELITE_OWNER_SIGN=REVIEW_GATED\nAUTO_SIGNED_SHA=' + SHA +
                  '\nAUTO_SIGNED_SEQUENCE=44\nAUTO_SIGNED_PR=https://github.com/kmjtechno/kmj-codebridge/pull/999')
        with patch.object(release, 'v3_authority_present', return_value=False), \
             patch.object(release, 'trusted_regular_file'), \
             patch.object(release, 'verified_node24', return_value='/usr/bin/node'), \
             patch.object(release, 'github_json', return_value={'object': {'sha': SHA}}), \
             patch.object(release, 'verify_exact_main_ci') as ci, \
             patch.object(release, 'invoke_fixed', side_effect=[ready, signed]) as invoke, \
             redirect_stdout(io.StringIO()) as out:
            release.run_codebridge('release', None)
            self.assertEqual(ci.call_args.args[1], SHA)
            self.assertEqual(invoke.call_args.args[0][-2:], ['--sign-once', SHA])
            self.assertIn('FAST_RELEASE=SIGNED_PR_REVIEW_REQUIRED_NOT_LIVE', out.getvalue())

    def test_preflight_never_signs(self):
        ready = 'ELITE_ONEHOST_SIGNER=READY_FOR_OWNER_SIGN\nSIGNED_DEPLOY_TIMER=ACTIVE'
        receipt = 'ELITE_OWNER_PREFLIGHT=READY\nAUTO_SIGNED_SHA=' + SHA + '\nAUTO_SIGNED_SEQUENCE=44'
        with patch.object(release, 'v3_authority_present', return_value=False), \
             patch.object(release, 'trusted_regular_file'), \
             patch.object(release, 'verified_node24', return_value='/usr/bin/node'), \
             patch.object(release, 'verify_exact_main_ci'), \
             patch.object(release, 'invoke_fixed', side_effect=[ready, receipt]) as invoke, \
             redirect_stdout(io.StringIO()) as out:
            release.run_codebridge('preflight', SHA)
            self.assertEqual(invoke.call_args.args[0][-2:], ['--preflight', SHA])
            self.assertIn('PREFLIGHT_READY_NOT_SIGNED', out.getvalue())

    def v3_record(self, phase='live', revision=SHA):
        return {
            'schemaVersion': 1, 'phase': phase,
            'release': {'sequence': 76, 'revision': revision,
                        'manifestSha256': 'b' * 64, 'archiveSha256': 'c' * 64},
            'lastCutoverAt': 1, 'errorCode': None,
            'policySha256': 'd' * 64, 'cutoverFence': None,
        }

    def test_v3_marker_prevents_all_legacy_signer_calls(self):
        with tempfile.TemporaryDirectory() as folder:
            marker = Path(folder) / 'policy'
            marker.symlink_to(Path(folder) / 'missing')
            with patch.object(release, 'V3_POLICY', marker), \
                 patch.object(release, 'V3_STATE', Path(folder) / 'state'), \
                 patch.object(release, 'V3_LEDGER', Path(folder) / 'ledger'), \
                 patch.object(release, 'trusted_regular_file') as signer, \
                 patch.object(release, 'invoke_fixed') as invoke, \
                 patch.object(release, 'read_v3_record', return_value=None), \
                 patch.object(release, 'v3_timer_status', return_value='ACTIVE'), \
                 redirect_stdout(io.StringIO()) as out:
                release.run_codebridge('inspect', None)
                with self.assertRaisesRegex(release.Blocked, 'V3_LEGACY_ACTION_DISABLED'):
                    release.run_codebridge('sign', SHA)
                signer.assert_not_called()
                invoke.assert_not_called()
                self.assertIn('V3_INSPECT_READ_ONLY_NOT_LIVE_ATTESTED', out.getvalue())

    def test_v3_exact_record_is_not_a_new_release_or_live_attestation(self):
        with patch.object(release, 'v3_authority_present', return_value=True), \
             patch.object(release, 'github_json', return_value={'object': {'sha': SHA}}), \
             patch.object(release, 'read_v3_record', return_value=self.v3_record()), \
             patch.object(release, 'v3_timer_status', return_value='ACTIVE'), \
             patch.object(release, 'invoke_fixed') as invoke, \
             redirect_stdout(io.StringIO()) as out:
            release.run_codebridge('release', SHA)
            invoke.assert_not_called()
            self.assertIn('V3_RECORDED_CURRENT_NOT_LIVE_ATTESTED', out.getvalue())
            self.assertIn('CODEBRIDGE_V3_LIVE_ATTESTATION=NOT_PERFORMED', out.getvalue())
            with self.assertRaisesRegex(release.Blocked, 'MAIN_HEAD_CHANGED'):
                release.run_codebridge('release', 'e' * 40)

    def test_v3_noncurrent_release_remains_with_controller(self):
        with patch.object(release, 'v3_authority_present', return_value=True), \
             patch.object(release, 'github_json', return_value={'object': {'sha': SHA}}), \
             patch.object(release, 'read_v3_record', return_value=self.v3_record(revision='e' * 40)), \
             patch.object(release, 'v3_timer_status', return_value='ACTIVE'), \
             patch.object(release, 'invoke_fixed') as invoke, \
             redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(release.Blocked, 'V3_AUTOMATIC_CONTROLLER_OWNS_RELEASE'):
                release.run_codebridge('release', None)
            invoke.assert_not_called()

    def test_v3_record_rejects_ambiguous_and_malformed_values(self):
        valid = self.v3_record()
        self.assertEqual(release.parse_v3_record(json.dumps(valid).encode())['release']['sequence'], 76)
        for invalid in [
            dict(valid, schemaVersion=True),
            dict(valid, release=dict(valid['release'], sequence=True)),
            dict(valid, errorCode='unexpected text'),
            dict(valid, phase='cutover_started'),
            dict(valid, extra='unknown'),
        ]:
            with self.assertRaisesRegex(release.Blocked, 'V3_RECORDED_STATE_INVALID'):
                release.parse_v3_record(json.dumps(invalid).encode())
        with self.assertRaisesRegex(release.Blocked, 'V3_RECORDED_STATE_INVALID'):
            release.parse_v3_record(b'{"phase":"live","phase":"idle"}')

    def test_main_prepare_is_one_fixed_chain_not_legacy_approval(self):
        with patch.object(release, 'run_main_prepare') as prepare, \
             patch.object(release, 'invoke_fixed') as invoke:
            release.run_main_platform('prepare', None)
            prepare.assert_called_once_with(None)
            with self.assertRaisesRegex(release.Blocked, 'PROTECTED_ADMISSION_REQUIRED'):
                release.run_main_platform('release', SHA)
            invoke.assert_not_called()

    def test_main_prepare_checks_order_receipts_and_pointer_drift(self):
        live, stage = 'platform-' + 'b' * 12, 'c' * 40
        work = Path('/root/reviewed')
        phases = release.main_prepare_phases(SHA, live, stage, work)
        self.assertEqual([p[0] for p in phases], ['build', 'backup', 'coverage', 'staging', 'rollback'])
        for _, argv, _, _, _ in phases:
            self.assertIn(argv[0], ('/bin/bash', '/usr/bin/python3'))
        self.assertIn('--run-prestage', phases[-1][1])
        outputs = ['\n'.join([*required, *alternatives[:1]])
                   for _, _, _, required, alternatives in phases]
        markers = []
        with patch.object(release, 'main_prepare_refs'), \
             patch.object(release, 'main_prepare_baseline', return_value=(live, stage)), \
             patch.object(release, 'verify_exact_main_ci'), \
             patch.object(release, 'invoke_fixed', side_effect=outputs) as invoke, \
             redirect_stdout(io.StringIO()):
            release.execute_main_prepare(SHA, (live, stage), work, markers.append)
            self.assertEqual(invoke.call_count, 5)
            self.assertEqual(markers[-1], 'PREPARED_NOT_ADMITTED')
        self.assertEqual(markers[:2], ['build:STARTED', 'build:PASS'])
        markers.clear()
        with patch.object(release, 'main_prepare_refs'), \
             patch.object(release, 'main_prepare_baseline', return_value=(live, stage)), \
             patch.object(release, 'invoke_fixed', return_value='UNVERIFIED') as invoke:
            with self.assertRaisesRegex(release.Blocked, 'PHASE_RECEIPT_UNVERIFIED'):
                release.execute_main_prepare(SHA, (live, stage), work, markers.append)
            invoke.assert_called_once()
            self.assertEqual(markers, ['build:STARTED'])
        markers.clear()
        with patch.object(release, 'main_prepare_refs'), \
             patch.object(release, 'main_prepare_baseline', side_effect=[(live, stage), (live, SHA)]), \
             patch.object(release, 'invoke_fixed', return_value=outputs[0]) as invoke:
            with self.assertRaisesRegex(release.Blocked, 'POINTER_DRIFT'):
                release.execute_main_prepare(SHA, (live, stage), work, markers.append)
            invoke.assert_called_once()
            self.assertEqual(markers, ['build:STARTED'])

    def test_main_prepare_journal_requires_every_ordered_phase(self):
        header = ['CANDIDATE=' + SHA, 'LIVE=platform-' + 'b' * 12, 'STAGE=' + 'c' * 40]
        phases = release.main_prepare_phases(SHA, 'platform-' + 'b' * 12, 'c' * 40, Path('/root/reviewed'))
        ordered = [m for phase, *_ in phases for m in (phase + ':STARTED', phase + ':PASS')]
        valid = ('\n'.join(header + ordered + ['PREPARED_NOT_ADMITTED']) + '\n').encode()
        self.assertTrue(release.complete_main_prepare_journal(valid, SHA))
        self.assertFalse(release.complete_main_prepare_journal(valid, 'e' * 40))
        for bad in (b'PREPARED_NOT_ADMITTED\n', valid[:-1],
                    valid.replace(b'backup:PASS\n', b''),
                    valid.replace(b'backup:PASS', b'coverage:PASS')):
            self.assertFalse(release.complete_main_prepare_journal(bad, SHA))

    def test_main_prepare_cannot_promote_without_exact_staging_ref(self):
        with patch.object(release, 'github_json', side_effect=[
                {'object': {'sha': SHA}}, {'object': {'sha': 'b' * 40}}]):
            with self.assertRaisesRegex(release.Blocked, 'EXACT_STAGE_REF_REQUIRED'):
                release.main_prepare_refs(SHA)
        with patch.object(release, 'github_json', return_value={'object': {'sha': SHA}}):
            release.main_prepare_refs(SHA)

    def test_main_prepare_pin_does_not_follow_unknown_source(self):
        with patch.object(release, 'urlopen') as network:
            with self.assertRaisesRegex(release.Blocked, 'SOURCE_NOT_PINNED'):
                release.main_prepare_source('arbitrary.py')
            network.assert_not_called()

    def test_redaction(self):
        self.assertEqual(release.signer_blocker('ELITE_ONEHOST=BLOCKED:SEQUENCE_POLICY_EXHAUSTED'),
                         'SEQUENCE_POLICY_EXHAUSTED')
        self.assertEqual(release.signer_blocker('ELITE_ONEHOST=BLOCKED:PRIVATE_DATA'),
                         'PINNED_OPERATOR_REFUSED_OR_FAILED')

    def test_no_confirmation_no_release(self):
        with patch.object(release, 'require_elite_root'), \
             patch.object(release, 'require_installed_self'), \
             patch.object(release, 'run_codebridge') as run:
            with self.assertRaisesRegex(release.Blocked, 'EXPLICIT_OWNER_APPROVAL_REQUIRED'):
                release.main(['--project', 'codebridge', '--action', 'release'])
            run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
