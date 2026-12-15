"""Disposable Linux integration fixture. Never run the installed Elite runner.

Only copies inside a private temporary tree are executed. Fixed production
paths and root/hostname identity are replaced in those copies, not in the
repository source. No real release directory, systemd unit or service is used.
"""
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "scripts/production"
RUNNER = SOURCE / "elite_main_platform_fenced_staging_runner.sh"
UNIT = SOURCE / "elite_main_platform_fenced_staging.service"
HELPER = SOURCE / "elite_main_platform_prepare_fence.py"
LIVE = "platform-123456789abc"


def replace_exact(text, old, new, count=None):
    found = text.count(old)
    if not found or (count is not None and found != count):
        raise AssertionError("fixture source shape changed: " + old[:60])
    return text.replace(old, new)


class FencedRunnerFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="kmj-fenced-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.uid = os.getuid()
        self.user = subprocess.check_output(["id", "-un"], text=True).strip()
        self.host = subprocess.check_output(["hostname", "-s"], text=True).strip()
        self.releases = self.root / "stage/releases"
        self.site = self.root / "stage/htdocs/site"
        self.prod = self.root / "prod/current"
        self.prod_target = self.root / "prod/releases" / LIVE
        self.locks = self.root / "locks"
        self.fence = self.root / "fence"
        self.approval = self.root / "etc/approval.json"
        self.runner = self.root / "runner.sh"
        self.unit = self.root / "etc/staging.service"
        self.helper = self.root / "helper.py"
        for directory in (self.releases, self.site.parent, self.prod_target,
                          self.locks, self.fence, self.approval.parent):
            directory.mkdir(parents=True, exist_ok=True)
        self.fence.chmod(0o700)
        self.production_lock = self.locks / "production.lock"
        self.staging_lock = self.locks / "stage.lock"
        self.production_lock.touch(mode=0o600)
        self.prod.symlink_to(self.prod_target)
        self.old = self.make_release("old")
        self.new = self.make_release("new")
        self.old_target = self.releases / self.old / "apps/platform"
        self.new_target = self.releases / self.new / "apps/platform"
        self.site.symlink_to(self.old_target)
        self.record = {"project": "kmj-main-platform", "action": "fixed-staging-deploy",
                       "candidateSha": self.new, "expectedStagingSha": self.old,
                       "expectedLiveRelease": LIVE}
        self.build_copies()
        self.seal()
        self.write_approval()

    def make_release(self, marker):
        repo = self.releases / marker
        app = repo / "apps/platform"
        views = app / "storage/framework/views"
        views.mkdir(parents=True)
        (app / "public/build").mkdir(parents=True)
        for d in (app / "storage", app / "storage/framework", views):
            d.chmod(0o755)
        compiled = views / "compiled.php"
        compiled.write_text("<?php echo 'fixture';")
        compiled.chmod(0o644)
        (app / "artisan").write_text(marker)
        (app / "public/build/manifest.json").write_text("{}")
        env = app / ".env"
        env.write_text("APP_ENV=staging\nAPP_URL=https://staging.kmjtechno.com\n")
        env.chmod(0o640)
        def git(*args):
            return subprocess.check_output(["git", "-C", str(repo), *args],
                                           text=True, stderr=subprocess.DEVNULL).strip()
        git("init", "-q")
        git("add", "apps/platform/artisan", "apps/platform/public")
        git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
            "commit", "-qm", marker)
        sha = git("rev-parse", "HEAD")
        repo.rename(self.releases / sha)
        return sha

    def build_copies(self):
        helper = HELPER.read_text()
        start = helper.index("def _open_root_directory():")
        end = helper.index("\ndef _exists(", start)
        helper = helper[:start] + (
            "def _open_root_directory():\n"
            "    fd = os.open(" + repr(str(self.fence)) + ", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)\n"
            "    _trusted_directory(fd, os.geteuid(), True)\n"
            "    return fd\n\n"
        ) + helper[end:]
        helper = replace_exact(helper, '"/run/lock/kmj-main-platform-production-release.lock"',
                               repr(str(self.production_lock)), 1)
        helper = replace_exact(helper, '"/run/kmj-main-platform-staging/deploy.lock"',
                               repr(str(self.staging_lock)), 1)
        helper = replace_exact(helper, "_claim_locked(fd, record, 0, 8, 9,",
                               "_claim_locked(fd, record, os.geteuid(), 8, 9,", 1)
        self.helper.write_text(helper)
        self.helper.chmod(0o600)
        raw = RUNNER.read_text()
        substitutions = {
            "APPROVAL=/etc/kmj-codebridge/main-platform-staging-approval.json": "APPROVAL=" + str(self.approval),
            "SITE=/home/kmjstage/htdocs/staging.kmjtechno.com": "SITE=" + str(self.site),
            "PROD=/home/kmjprod/current": "PROD=" + str(self.prod),
            "RELEASES=/home/kmjstage/releases": "RELEASES=" + str(self.releases),
            "LOCKFILE=/run/kmj-main-platform-staging/deploy.lock": "LOCKFILE=" + str(self.staging_lock),
            "PRODUCTION_LOCK=/run/lock/kmj-main-platform-production-release.lock": "PRODUCTION_LOCK=" + str(self.production_lock),
            "FENCE_MODULE=/usr/local/libexec/kmj-codebridge/elite_main_platform_prepare_fence.py": "FENCE_MODULE=" + str(self.helper),
            "SEAL_DIR=/etc/kmj-codebridge": "SEAL_DIR=" + str(self.approval.parent),
            "UNIT_FILE=/etc/systemd/system/kmj-main-platform-staging-deploy.service": "UNIT_FILE=" + str(self.unit),
            "REQUIRE_UID=0": "REQUIRE_UID=" + str(self.uid),
            "ANCHOR=/\n": "ANCHOR=" + str(self.root) + "\n",
            "STAGE_USER=kmjstage": "STAGE_USER=" + self.user,
            "EXPECTED_HOST=KMJ-elite": "EXPECTED_HOST=" + self.host,
            '"/home/kmjprod/releases/': '"' + str(self.prod_target.parent) + "/",
            "/usr/local/libexec/kmj-codebridge/kmj-main-platform-staging-deploy.sh": str(self.runner),
            'for p in ("/", "/run", "/run/lock"):': "for p in (" + repr(str(self.root)) + ", " + repr(str(self.locks)) + "):",
            "st.st_uid != 0": "st.st_uid != os.geteuid()",
            "s.st_uid != 0": "s.st_uid != os.geteuid()",
            '*:0:1:600': '*:"$REQUIRE_UID":1:600',
        }
        for old, new in substitutions.items():
            raw = replace_exact(raw, old, new)
        raw, n = re.subn(r"(?m)^FENCE_SHA256=[a-f0-9]{64}$",
                        "FENCE_SHA256=" + hashlib.sha256(self.helper.read_bytes()).hexdigest(), raw)
        self.assertEqual(n, 1)
        # Fail closed if any real activation path survived the fixture rewrite.
        for forbidden in ("/home/kmjprod", "/home/kmjstage", "/etc/kmj-codebridge/",
                          "/usr/local/libexec/kmj-codebridge/", "/run/kmj-main-platform-staging/",
                          "/run/lock/kmj-main-platform-production-release.lock"):
            self.assertNotIn(forbidden, raw)
        self.runner.write_text(raw)
        self.runner.chmod(0o700)
        unit = replace_exact(UNIT.read_text(),
                             "/usr/local/libexec/kmj-codebridge/kmj-main-platform-staging-deploy.sh",
                             str(self.runner), 1)
        self.unit.write_text(unit)
        self.unit.chmod(0o644)

    def seal(self):
        source = self.runner.read_text()
        code = source.split("<<'DIGEST_PY'\n", 1)[1].split("\nDIGEST_PY\n", 1)[0]
        output = subprocess.check_output(["python3", "-I", "-c", code, str(self.new_target)], text=True)
        self.assertRegex(output, r"^OK [a-f0-9]{64}\n$")
        seal = self.approval.parent / ("main-platform-staging-seal-" + self.new + ".sha256")
        seal.write_text(output[3:])

    def write_approval(self):
        data = {"schema": "kmj.main-platform.staging-approval.v1",
                "approvedSha": self.new, "expectedCurrentSha": self.old,
                "expectedProductionRelease": LIVE,
                "runnerSha256": hashlib.sha256(self.runner.read_bytes()).hexdigest(),
                "unitSha256": hashlib.sha256(self.unit.read_bytes()).hexdigest(),
                "backupVerified": True, "rollbackVerified": True,
                "storageVerified": True, "zeroAdditionalCostVerified": True}
        self.approval.write_text(json.dumps(data))
        self.approval.chmod(0o600)

    def reserve(self, record=None):
        spec = importlib.util.spec_from_file_location("fence_fixture", self.helper)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        fd = os.open(self.fence, os.O_RDONLY | os.O_DIRECTORY)
        try:
            self.assertTrue(mod._reserve(fd, record or self.record, self.uid))
        finally:
            os.close(fd)

    def run_runner(self):
        result = subprocess.run(["bash", str(self.runner)], text=True, capture_output=True,
                                timeout=30, env={"PATH": "/usr/bin:/bin", "HOME": str(self.root)})
        self.assertEqual(os.readlink(self.prod), str(self.prod_target))
        return result

    def blocked(self, reason):
        result = self.run_runner()
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("KMJ_STAGE_ACTIVATE=BLOCKED_" + reason, result.stdout)
        self.assertEqual(os.readlink(self.site), str(self.old_target))
        return result

    def inject_after_swap(self, command):
        # Only in disposable fixture: force a failure at the real rollback boundary.
        marker = '# Post-swap: pointer, the whole chain it resolves through, the candidate itself,'
        source = replace_exact(self.runner.read_text(), marker, command + "\n" + marker, 1)
        self.runner.write_text(source)
        self.write_approval()

    def test_missing_reservation_refuses_activation(self):
        self.blocked("FENCE_CONSUMPTION")
        self.assertFalse((self.fence / "dispatch-consumed.json").exists())

    def test_wrong_candidate_reservation_refuses_activation(self):
        self.reserve(dict(self.record, candidateSha="f" * 40))
        self.blocked("FENCE_CONSUMPTION")
        self.assertFalse((self.fence / "dispatch-consumed.json").exists())

    def test_success_is_single_use_and_production_unchanged(self):
        self.reserve()
        result = self.run_runner()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("KMJ_STAGE_ACTIVATE=ACTIVATED sha=" + self.new, result.stdout)
        self.assertEqual(os.readlink(self.site), str(self.new_target))
        self.assertTrue((self.fence / "dispatch-consumed.json").is_file())
        # Even if an operator restores the previous pointer, no second dispatch.
        self.site.unlink()
        self.site.symlink_to(self.old_target)
        self.blocked("FENCE_CONSUMPTION")

    def test_busy_production_lock_prevents_consumption(self):
        self.reserve()
        with self.production_lock.open("rb") as locked:
            fcntl.flock(locked, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.blocked("DUAL_LOCK")
        self.assertFalse((self.fence / "dispatch-consumed.json").exists())

    def test_candidate_drift_after_swap_restores_old_pointer(self):
        self.reserve()
        self.inject_after_swap('printf tampered > "$new_target/artisan"')
        result = self.blocked("CANDIDATE_CHANGED")
        self.assertIn("KMJ_STAGE_ROLLBACK=VERIFIED", result.stdout)
        self.assertTrue((self.fence / "dispatch-consumed.json").is_file())

    def test_unknown_pointer_is_not_overwritten_by_rollback(self):
        self.reserve()
        self.inject_after_swap('ln -sfn "$RELEASES/unknown" "$SITE"')
        result = self.run_runner()
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("KMJ_STAGE_ACTIVATE=BLOCKED_ROLLBACK_POINTER_UNEXPECTED", result.stdout)
        self.assertNotIn("KMJ_STAGE_ROLLBACK=VERIFIED", result.stdout)
        self.assertEqual(os.readlink(self.site), str(self.releases / "unknown"))


    def test_missing_rollback_target_preserves_current_pointer(self):
        self.reserve()
        self.inject_after_swap('mv -- "$old_target" "$old_target.missing"; printf tampered > "$new_target/artisan"')
        result = self.run_runner()
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("KMJ_STAGE_ACTIVATE=BLOCKED_ROLLBACK_TARGET_UNVERIFIED", result.stdout)
        self.assertNotIn("KMJ_STAGE_ROLLBACK=VERIFIED", result.stdout)
        self.assertEqual(os.readlink(self.site), str(self.new_target))


if __name__ == "__main__":
    unittest.main()
