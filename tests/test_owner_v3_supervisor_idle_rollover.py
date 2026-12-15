import hashlib
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

FILE = Path(__file__).resolve().parents[1] / "scripts/production/owner_v3_supervisor_idle_rollover.py"
spec = importlib.util.spec_from_file_location("idle_rollover", FILE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Helper:
    CONFIRM = "--confirm-owner-reviewed-v3-supervisor-rollover"

    def __init__(self, preflight_error=None):
        self.calls = []
        self.preflight_error = preflight_error

    def run(self, args):
        self.calls.append(list(args))
        if not args and self.preflight_error:
            raise ValueError(self.preflight_error)
        return 0


def fake_load(helper):
    return lambda: (Path("/trusted-signed-source"), helper)


class IdleRolloverTest(unittest.TestCase):
    def test_no_unreviewed_modes_reach_loader(self):
        for args in (["--apply"], ["--force"], ["--rollback"],
                     ["--apply", "--confirm-fake"]):
            with self.subTest(args=args):
                with self.assertRaisesRegex(ValueError, "EXPLICIT_ARGUMENTS_REQUIRED"):
                    m.transaction(args, load=lambda: self.fail("untrusted loader called"))

    def test_dry_run_never_checks_idle_or_mutates(self):
        helper = Helper()
        result = m.transaction([], load=fake_load(helper),
                               observe=lambda: self.fail("unexpected status"),
                               pause=lambda _: self.fail("unexpected wait"))
        self.assertEqual(result, 0)
        self.assertEqual(helper.calls, [[]])

    def test_busy_supervisors_cannot_apply(self):
        helper = Helper()
        with patch.object(m, "ATTEMPTS", 3), patch.object(m, "CURRENT") as current:
            current.resolve.return_value = Path("/trusted-signed-source")
            pauses = []
            with self.assertRaisesRegex(ValueError, "SUPERVISOR_REMAINS_ACTIVE"):
                m.transaction(["--apply", m.CONFIRM], load=fake_load(helper),
                              observe=lambda: False, pause=pauses.append)
        self.assertEqual(pauses, [m.INTERVAL_SECONDS, m.INTERVAL_SECONDS])
        self.assertEqual(helper.calls, [])

    def test_natural_idle_invokes_only_existing_pinned_helper(self):
        helper = Helper()
        observations = iter([False, True, True])
        with patch.object(m, "CURRENT") as current:
            current.resolve.return_value = Path("/trusted-signed-source")
            outcome = m.transaction(["--apply", m.CONFIRM], load=fake_load(helper),
                                    observe=lambda: next(observations),
                                    pause=lambda _: None)
        self.assertEqual(outcome, 0)
        self.assertEqual(helper.calls, [[], ["--apply", helper.CONFIRM]])

    def test_signed_pointer_change_fails_before_preflight(self):
        helper = Helper()
        with patch.object(m, "CURRENT") as current:
            current.resolve.return_value = Path("/different-signed-release")
            with self.assertRaisesRegex(ValueError, "SIGNED_SOURCE_CHANGED"):
                m.transaction(["--apply", m.CONFIRM], load=fake_load(helper),
                              observe=lambda: True)
        self.assertEqual(helper.calls, [])

    def test_racing_preflight_busy_refuses_apply(self):
        helper = Helper("V3_ROLLOVER_SUPERVISOR_BUSY")
        with patch.object(m, "CURRENT") as current:
            current.resolve.return_value = Path("/trusted-signed-source")
            with self.assertRaisesRegex(ValueError, "SUPERVISOR_BUSY"):
                m.transaction(["--apply", m.CONFIRM], load=fake_load(helper),
                              observe=lambda: True)
        self.assertEqual(helper.calls, [[]])

    def test_apply_denies_nonzero_signed_preflight_return(self):
        helper = Helper()
        helper.run = lambda args: 2 if not args else self.fail(
            "apply called after signed preflight returned nonzero"
        )
        with patch.object(m, "CURRENT") as current:
            current.resolve.return_value = Path("/trusted-signed-source")
            with self.assertRaisesRegex(ValueError, "PREFLIGHT_UNVERIFIED"):
                m.transaction(
                    ["--apply", m.CONFIRM],
                    load=fake_load(helper),
                    observe=lambda: True,
                )

    def test_helper_failure_is_not_success(self):
        helper = Helper()
        def fail_apply(args):
            helper.calls.append(list(args))
            return 2 if args else 0
        helper.run = fail_apply
        with patch.object(m, "CURRENT") as current:
            current.resolve.return_value = Path("/trusted-signed-source")
            with self.assertRaisesRegex(ValueError, "APPLY_UNVERIFIED"):
                m.transaction(["--apply", m.CONFIRM], load=fake_load(helper),
                              observe=lambda: True)
        self.assertEqual(len(helper.calls), 2)

    def test_service_observation_only_fixed_systemctl_units(self):
        from types import SimpleNamespace
        invoked = []
        def runner(argv, **kwargs):
            invoked.append(argv)
            return SimpleNamespace(returncode=0, stdout="ActiveState=inactive\nMainPID=0\n")
        with patch.object(m.subprocess, "run", side_effect=runner):
            self.assertTrue(m.fixed_service_observation())
        self.assertEqual(len(invoked), 2)
        for i, argv in enumerate(invoked):
            self.assertEqual(argv, [
                "/usr/bin/systemctl", "show", "--no-pager", m.SERVICES[i],
                "-p", "ActiveState", "-p", "MainPID",
            ])

    def test_unsafe_or_ambiguous_service_metadata_denied(self):
        from types import SimpleNamespace
        for output in ("ActiveState=active\nMainPID=123\n",
                       "ActiveState=failed\nMainPID=0\n",
                       "ActiveState=inactive\nMainPID=0\nUnknown=yes\n",
                       "ActiveState=inactive\nMainPID=0\nMainPID=0\n"):
            with self.subTest(output=output):
                with patch.object(m.subprocess, "run",
                                  return_value=SimpleNamespace(returncode=0, stdout=output)):
                    if output.startswith("ActiveState=active") or output.startswith("ActiveState=failed"):
                        self.assertFalse(m.fixed_service_observation())
                    else:
                        with self.assertRaisesRegex(ValueError, "SERVICE_UNVERIFIED"):
                            m.fixed_service_observation()

    def test_failed_systemctl_denied(self):
        from types import SimpleNamespace
        with patch.object(m.subprocess, "run",
                          return_value=SimpleNamespace(returncode=1, stdout="")):
            with self.assertRaisesRegex(ValueError, "SERVICE_UNVERIFIED"):
                m.fixed_service_observation()

    def test_actual_reviewed_helper_git_blob_matches_pin(self):
        helper = FILE.parent / "owner_rollover_elite_v3_supervisors.py"
        data = helper.read_bytes()
        digest = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
        self.assertEqual(digest, m.HELPER_GIT_BLOB)

    def test_dry_run_nonzero_is_not_success(self):
        helper = Helper()
        helper.run = lambda args: 2
        with self.assertRaisesRegex(ValueError, "PREFLIGHT_UNVERIFIED"):
            m.transaction([], load=fake_load(helper))

    def test_unit_names_are_immutable(self):
        self.assertEqual(m.SERVICES, (
            "kmj-codebridge-supervisor.service",
            "kmj-codebridge-dev-supervisor.service",
        ))


if __name__ == "__main__":
    unittest.main()
