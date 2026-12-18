"""Offline fail-closed contract for the one-case Elite V1 recovery-pin upgrade."""
from __future__ import annotations

import hashlib
import importlib.util
import os
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1] / "scripts" / "production"
SPEC = importlib.util.spec_from_file_location(
    "v1_pin_upgrade", HERE / "owner_upgrade_v1_recovery_pin_20261218.py")
upgrade = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(upgrade)


class OwnerRecoveryPinUpgradeTest(unittest.TestCase):
    @staticmethod
    def sha(raw):
        return hashlib.sha256(raw).hexdigest()

    def test_reviewed_new_dispatcher_digests_and_exact_pin(self):
        source = (HERE / "elite_fast_release.py").read_bytes()
        successor = (HERE / "elite_fast_release_v1_recovery_fixed.py").read_bytes()
        self.assertEqual(self.sha(source), upgrade.OLD_OPERATOR)
        self.assertEqual(self.sha(successor), upgrade.NEW_OPERATOR)
        self.assertEqual(source.count(upgrade.OLD_HELPER.encode()), 1)
        self.assertEqual(successor.count(upgrade.NEW_HELPER.encode()), 1)
        self.assertEqual(successor.count(upgrade.OLD_HELPER.encode()), 0)
        self.assertEqual(upgrade.MAIN_COMMIT, "4df7a16509d1a5107fb23cd47d95b48a18bfebd1")

    def test_installed_pair_only_accepts_three_fail_closed_states(self):
        old_op = b"old-op"
        old_helper = b"old-helper"
        new_op = b"new-op"
        new_helper = b"new-helper"
        originals = (upgrade.OLD_OPERATOR, upgrade.NEW_OPERATOR,
                     upgrade.OLD_HELPER, upgrade.NEW_HELPER)
        try:
            upgrade.OLD_OPERATOR = self.sha(old_op)
            upgrade.NEW_OPERATOR = self.sha(new_op)
            upgrade.OLD_HELPER = self.sha(old_helper)
            upgrade.NEW_HELPER = self.sha(new_helper)
            for op, helper in [(old_op, old_helper),
                               (old_op, new_helper),
                               (new_op, new_helper)]:
                def read(path, *args, **kwargs):
                    return (op if path == upgrade.OPERATOR else helper), 0o644
                with patch.object(upgrade, "read_trusted", side_effect=read):
                    self.assertEqual(upgrade.state()[2:], (self.sha(op), self.sha(helper)))
            with patch.object(upgrade, "read_trusted",
                              side_effect=lambda path, **kwargs:
                              (new_op if path == upgrade.OPERATOR else old_helper, 0o644)):
                with self.assertRaisesRegex(upgrade.Blocked, "PAIR_STATE_UNTRUSTED"):
                    upgrade.state()
        finally:
            (upgrade.OLD_OPERATOR, upgrade.NEW_OPERATOR,
             upgrade.OLD_HELPER, upgrade.NEW_HELPER) = originals

    def test_upgrade_first_switches_helper_then_operator_and_never_deploys(self):
        old_op, old_helper = b"prior-op", b"prior-helper"
        new_op, new_helper = b"next-op", b"next-helper"
        operations = []
        def before_and_after():
            if len(operations) < 4:
                return ((old_op, 0o644), (old_helper, 0o644),
                        upgrade.OLD_OPERATOR, upgrade.OLD_HELPER)
            return ((new_op, 0o644), (new_helper, 0o644),
                    upgrade.NEW_OPERATOR, upgrade.NEW_HELPER)
        def action(path, *args):
            operations.append(("backup" if len(args) == 2 else "replace", path))
        with patch.object(upgrade, "release_lock", side_effect=lambda: os.open(os.devnull, os.O_RDONLY)), \
             patch.object(upgrade, "state", side_effect=before_and_after), \
             patch.object(upgrade, "backup_once", side_effect=action), \
             patch.object(upgrade, "atomic_replace", side_effect=action), \
             patch.object(upgrade.subprocess, "run",
                          return_value=subprocess.CompletedProcess(
                              [], 0, stdout="FAST_RELEASE=MAIN_PLATFORM_ADAPTER_READY_READ_ONLY")):
            upgrade.apply_upgrade(new_op, new_helper)
        self.assertEqual(
            operations,
            [("backup", upgrade.BACKUP_OPERATOR),
             ("backup", upgrade.BACKUP_HELPER),
             ("replace", upgrade.HELPER),
             ("replace", upgrade.OPERATOR)],
        )

    def test_partial_state_requires_verified_backup(self):
        with patch.object(upgrade, "release_lock", side_effect=lambda: os.open(os.devnull, os.O_RDONLY)), \
             patch.object(upgrade, "state",
                          return_value=((b"old", 0o644), (b"new", 0o644),
                                        upgrade.OLD_OPERATOR, upgrade.NEW_HELPER)), \
             patch.object(upgrade, "read_trusted",
                          side_effect=upgrade.Blocked("ROOT_FILE_UNTRUSTED")):
            with self.assertRaisesRegex(upgrade.Blocked, "ROOT_FILE_UNTRUSTED"):
                upgrade.apply_upgrade(b"new-op", b"new-helper")

    def test_existing_root_private_backup_reused_exactly(self):
        with patch.object(upgrade.Path, "exists", return_value=True), \
             patch.object(upgrade.Path, "is_symlink", return_value=False), \
             patch.object(upgrade, "read_trusted", return_value=(b"original", 0o600)):
            upgrade.backup_once(upgrade.BACKUP_HELPER, b"original", 0o644)
            with self.assertRaisesRegex(upgrade.Blocked, "BACKUP_CONFLICT"):
                upgrade.backup_once(upgrade.BACKUP_HELPER, b"unexpected", 0o644)

    def test_owner_confirmation_fails_before_any_host_read(self):
        with patch.object(upgrade, "root_elite", side_effect=AssertionError("host accessed")):
            with self.assertRaisesRegex(upgrade.Blocked, "OWNER_CONFIRMATION_REQUIRED"):
                upgrade.main(["--reviewed-codebridge-sha", "a" * 40, "--apply"])

    def test_no_candidate_control_or_production_mutation_routes(self):
        script = (HERE / "owner_upgrade_v1_recovery_pin_20261218.py").read_text()
        for token in ("OWNER_CONFIRMATION_REQUIRED", "PRODUCTION_RELEASE_CHANGED=NO",
                      "PREPARE_APPROVED=NO", "REVIEWED_MERGE_NOT_CURRENT_MAIN",
                      "EXACT_INSTALLED_PREDECESSOR_MISMATCH", "PRODUCTION_RELEASE_BUSY",
                      "POST_UPGRADE_INSPECT_NOT_READY"):
            self.assertIn(token, script)
        self.assertNotIn("subprocess.run([\"/bin/bash\"", script)


if __name__ == "__main__":
    unittest.main()
