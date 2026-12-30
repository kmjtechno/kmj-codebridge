"""Unit tests for KMJ-elite read-only full server diagnostic helper."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'production' / 'elite_server_diagnose.py'


def load_module():
    spec = importlib.util.spec_from_file_location('elite_server_diagnose', SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


diag = load_module()


class EliteServerDiagnoseTest(unittest.TestCase):
    def _make_tree(self, root: Path, *, link_storage=True, env_mode=0o600, gnu_test=True):
        shared = root / 'shared' / 'storage'
        shared.mkdir(parents=True)
        rel = root / 'releases' / 'platform-41e8f09cdb33'
        app = rel / 'apps' / 'platform'
        (app / 'public').mkdir(parents=True)
        (app / 'public' / 'index.php').write_text('<?php\n', encoding='utf-8')
        env_file = app / '.env'
        env_file.write_text('APP_ENV=production\n', encoding='utf-8')
        os.chmod(env_file, env_mode)
        if link_storage:
            (app / 'storage').symlink_to(shared)
        else:
            (app / 'storage').mkdir()
        current = root / 'current'
        current.symlink_to(rel)
        real_test = root / ('gnutest' if gnu_test else 'uutils-test')
        real_test.write_text('#!/bin/sh\n', encoding='utf-8')
        test_bin = root / 'test'
        test_bin.symlink_to(real_test)
        return current, shared, test_bin

    def _make_runner(self, *, failed_out='', public_ok=True, env_ok=False):
        def runner(argv, timeout=8):
            if argv[0] == diag.SYSTEMCTL and argv[1] == 'list-units':
                return 0, failed_out
            if argv[0] == diag.SYSTEMCTL and argv[1] == 'show':
                self.assertIn(argv[2], diag.CORE_UNITS.values())
                return 0, (
                    'LoadState=loaded\nActiveState=active\n'
                    'SubState=running\nResult=success\nExecMainStatus=0\n'
                )
            if argv[0] == diag.GETFACL:
                self.assertEqual(argv[1], '-p')
                self.assertEqual(argv[2], '--')
                target = argv[-1]
                if target.endswith('index.php'):
                    return 0, '\n'.join([
                        f'# file: {target}',
                        '# owner: kmjprod',
                        '# group: kmjprod',
                        'user::rw-',
                        'user:www-data:r--' if public_ok else 'user:www-data:---',
                        'group::---',
                        'mask::r--',
                        'other::---',
                    ])
                if target.endswith('.env'):
                    return 0, '\n'.join([
                        f'# file: {target}',
                        '# owner: kmjprod',
                        '# group: kmjprod',
                        'user::rw-',
                        'group::---',
                        'other::r--' if env_ok else 'other::---',
                    ])
            return 1, ''
        return runner

    def test_healthy_snapshot(self):
        if os.name == 'nt':
            self.skipTest('POSIX symlink/mode semantics verified on Linux')
        with tempfile.TemporaryDirectory() as tmp:
            current, shared, test_bin = self._make_tree(Path(tmp))
            snap = diag.collect_snapshot(
                runner=self._make_runner(),
                current_link=current,
                shared_storage=shared,
                test_bin=test_bin,
            )
            self.assertEqual(snap['schema'], 'KMJ_ELITE_SERVER_DIAGNOSE_V1')
            self.assertEqual(snap['mode'], 'READ_ONLY')
            self.assertTrue(snap['secretFree'])
            self.assertFalse(snap['productionReleaseApprovedByThisCheck'])
            self.assertEqual(diag.CORE_UNITS['kristi'], 'kmj-kristi-jarvis.service')
            self.assertEqual(diag.CORE_UNITS['codebridgeGatewayStaging'], 'kmj-codebridge-gateway-stage.service')
            self.assertEqual(snap['failedUnits']['count'], 0)
            self.assertEqual(snap['coreServices']['nginx']['activeState'], 'active')
            cont = snap['productionContinuity']
            self.assertEqual(cont['currentRelease'], 'platform-41e8f09cdb33')
            self.assertTrue(cont['ready'])
            self.assertTrue(cont['posixTestUsesGnu'])
            self.assertEqual(cont['blockers'], [])
            encoded = json.dumps(snap)
            self.assertNotIn('APP_ENV', encoded)

    def test_detects_failed_units_and_continuity_blockers(self):
        if os.name == 'nt':
            self.skipTest('POSIX symlink/mode semantics verified on Linux')
        with tempfile.TemporaryDirectory() as tmp:
            current, shared, test_bin = self._make_tree(
                Path(tmp), link_storage=False, env_mode=0o644, gnu_test=False
            )
            snap = diag.collect_snapshot(
                runner=self._make_runner(
                    failed_out='kmj-freellmapi.service loaded failed failed\n../bad loaded failed\n',
                    public_ok=False,
                    env_ok=True,
                ),
                current_link=current,
                shared_storage=shared,
                test_bin=test_bin,
            )
            self.assertEqual(snap['failedUnits']['count'], 1)
            self.assertEqual(snap['failedUnits']['units'], ['kmj-freellmapi.service'])
            cont = snap['productionContinuity']
            self.assertFalse(cont['ready'])
            self.assertFalse(cont['posixTestUsesGnu'])
            self.assertEqual(
                cont['blockers'],
                [
                    'CONTINUITY_STORAGE_NOT_SHARED',
                    'CONTINUITY_ENV_UNSAFE_MODE',
                    'CONTINUITY_PUBLIC_INDEX_UNREADABLE',
                    'CONTINUITY_ENV_EXPOSED_TO_WWW_DATA',
                ],
            )

    def test_parse_getfacl_respects_mask_and_effective(self):
        masked = '\n'.join([
            '# owner: kmjprod',
            'user::rw-',
            'user:www-data:r-- #effective:---',
            'mask::---',
            'other::---',
        ])
        self.assertFalse(diag.parse_getfacl_www_readable(masked))
        masked_no_comment = '\n'.join([
            '# owner: kmjprod',
            'user::rw-',
            'user:www-data:r--',
            'mask::---',
            'other::---',
        ])
        self.assertFalse(diag.parse_getfacl_www_readable(masked_no_comment))
        self.assertIsNone(diag.parse_getfacl_www_readable(''))


if __name__ == '__main__':
    unittest.main()
