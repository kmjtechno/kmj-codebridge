"""Deterministic offline migration safety tests; no server, key, CI or signing."""
import importlib.util
from pathlib import Path
import hashlib
import json
import os
import stat
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
FILE = ROOT / "scripts/production/owner_upgrade_elite_universal_exact_request.py"
spec = importlib.util.spec_from_file_location("upgrade", FILE)
upgrade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upgrade)


def record(file, private=False):
    st = os.lstat(file)
    raw = file.read_bytes()
    return {
        "data": raw, "mode": stat.S_IMODE(st.st_mode),
        "identity": (st.st_dev, st.st_ino, st.st_uid),
        "fields": (st.st_dev, st.st_ino, st.st_uid, st.st_gid,
                   st.st_mode, st.st_nlink, st.st_size, st.st_mtime_ns, st.st_ctime_ns),
    }


class FakeHelper:
    def sync_directory(self, folder):
        fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def snapshot(self, file, private=False, empty=False, limit=1048576):
        return record(file, private=private)

    def exclusive(self, file, data, mode):
        fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
        try:
            os.write(fd, data)
            os.fsync(fd)
        finally:
            os.close(fd)
        return record(file, private=mode == 0o600)

    def same_replacement(self, a, b):
        return (a["identity"] == b["identity"] and
                a["mode"] == b["mode"] and a["data"] == b["data"])


class MigrationTests(unittest.TestCase):
    def test_owner_confirmation_never_implicit(self):
        for argv in (["--apply"], ["--apply", "wrong"], ["--force"], ["--apply", upgrade.CONFIRM, "--force"]):
            with self.assertRaisesRegex(upgrade.Blocked, "EXPLICIT_LOCAL_OWNER_CONFIRM"):
                upgrade.run(argv)

    def test_fixed_source_blobs_are_exact(self):
        for name, expected in upgrade.SOURCE_BLOBS.items():
            data = (ROOT / name).read_bytes()
            actual = hashlib.sha1(b"blob " + str(len(data)).encode() +
                                  b"\x00" + data).hexdigest()
            self.assertEqual(actual, expected)

    def test_atomic_manifest_last_single_transaction_and_idempotent_restore(self):
        old_install = upgrade.INSTALL
        with tempfile.TemporaryDirectory() as directory:
            upgrade.INSTALL = Path(directory)
            try:
                snapshots = {}
                replacements = {}
                for i, name in enumerate(upgrade.TARGETS):
                    file = upgrade.INSTALL / name
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_bytes(("old" + str(i)).encode())
                    file.chmod(0o644)
                    snapshots[file] = record(file)
                    replacements[name] = ("new" + str(i)).encode()
                helper = FakeHelper()
                baseline = {"guards": snapshots}
                calls = []
                def check(expected):
                    self.assertEqual(set(expected), set(snapshots))
                    for file, wanted in expected.items():
                        self.assertEqual(record(file), wanted)
                    calls.append(tuple(path.read_bytes() for path in snapshots))
                result = upgrade.replace_three(helper, baseline, replacements, check)
                self.assertEqual(result["state"], "REPLACEMENTS_VERIFIED")
                self.assertTrue(calls)
                self.assertEqual(calls[-1], tuple(replacements[name] for name in upgrade.TARGETS))
                for file, wanted in result["expected"].items():
                    self.assertEqual(record(file), wanted)
                journal = json.loads((result["backup"] / "prepared.json").read_bytes())
                self.assertEqual(journal["files"], list(upgrade.TARGETS))
                self.assertEqual(json.loads((result["backup"] / "committed.json").read_bytes())["state"],
                                 "REPLACEMENTS_VERIFIED")
                for i, name in enumerate(upgrade.TARGETS):
                    self.assertEqual((result["backup"] / (str(i) + ".original")).read_bytes(),
                                     ("old" + str(i)).encode())
            finally:
                upgrade.INSTALL = old_install

    def test_known_injected_rename_failure_rolls_back_and_retains_backup(self):
        old_install, old_replace = upgrade.INSTALL, upgrade.os.replace
        with tempfile.TemporaryDirectory() as directory:
            upgrade.INSTALL = Path(directory)
            try:
                snapshots = {}
                replacements = {}
                for i, name in enumerate(upgrade.TARGETS):
                    file = upgrade.INSTALL / name
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_bytes(("old" + str(i)).encode())
                    file.chmod(0o644)
                    snapshots[file] = record(file)
                    replacements[name] = ("new" + str(i)).encode()
                count = 0
                def fault_once(source, dest):
                    nonlocal count
                    count += 1
                    if count == 2:
                        raise OSError("synthetic interrupted second rename")
                    return old_replace(source, dest)
                upgrade.os.replace = fault_once
                def check(expected):
                    for file, wanted in expected.items():
                        self.assertEqual(record(file), wanted)
                result = upgrade.replace_three(FakeHelper(), {"guards": snapshots}, replacements, check)
                self.assertEqual(result["state"], "ROLLED_BACK")
                self.assertEqual(json.loads((result["backup"] / "rolled-back.json").read_bytes())["state"],
                                 "ROLLED_BACK")
                for i, name in enumerate(upgrade.TARGETS):
                    self.assertEqual((upgrade.INSTALL / name).read_bytes(), ("old" + str(i)).encode())
                    self.assertEqual((result["backup"] / (str(i) + ".original")).read_bytes(),
                                     ("old" + str(i)).encode())
            finally:
                upgrade.os.replace = old_replace
                upgrade.INSTALL = old_install


if __name__ == "__main__":
    unittest.main()
