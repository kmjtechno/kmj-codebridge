import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import unittest

ROOT = Path(__file__).resolve().parents[1]
BROKER = ROOT / "scripts/production/owner_v3_supervisor_idle_broker.py"
CLIENT = ROOT / "scripts/production/owner_v3_supervisor_idle_client.py"


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


broker = load(BROKER, "test_v3_fixed_broker")
client = load(CLIENT, "test_v3_fixed_client")
installer = load(ROOT / "scripts/production/owner_enroll_v3_idle_broker.py",
                 "test_v3_fixed_broker_enrollment")


class FakeModule:
    CONFIRM = "--confirm-owner-reviewed-v3-supervisor-idle-rollover"

    def __init__(self, result=0, emit=True):
        self.calls = []
        self.result = result
        self.emit = emit

    def transaction(self, args):
        self.calls.append(list(args))
        if self.emit:
            print("V3_IDLE_ROLLOVER=OWNER_GUARDED_CONFIG_VERIFIED")
            print("V3_IDLE_ROLLOVER_SUPERVISOR_RESTARTED=NO")
            print("V3_IDLE_ROLLOVER_LIVE_RPC=NOT_CLAIMED")
        return self.result


class FakePeer:
    def __init__(self, uid, messages):
        self.uid = uid
        self.messages = list(messages)

    def getsockopt(self, *args):
        return struct.pack("3i", 1234, self.uid, 1000)

    def settimeout(self, seconds):
        assert seconds == 5

    def recv(self, size):
        if not self.messages:
            return b""
        return self.messages.pop(0)


class FixedBrokerTests(unittest.TestCase):
    def test_pinned_signed_adaptor_git_blob_exact(self):
        source = ROOT / broker.ENTRY
        raw = source.read_bytes()
        blob = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw)
        self.assertEqual(blob.hexdigest(), broker.ENTRY_BLOB)

    def test_fixed_success_is_config_only_never_live_rpc(self):
        fake = FakeModule()
        receipt = broker.guarded_rollover(load=lambda: fake)
        self.assertEqual(fake.calls, [["--apply", fake.CONFIRM]])
        self.assertEqual(receipt, {
            "status": "SIGNED_CONFIG_ALIGNED",
            "configOnlyVerified": True,
            "supervisorRestarted": False,
            "liveRpcVerified": False,
            "fleetActivationVerified": False,
        })

    def test_nonzero_is_not_success(self):
        fake = FakeModule(result=2)
        with self.assertRaisesRegex(broker.Blocked, "SIGNED_APPLY_UNVERIFIED"):
            broker.guarded_rollover(load=lambda: fake)
        self.assertEqual(len(fake.calls), 1)

    def test_missing_exact_signed_output_is_not_success(self):
        fake = FakeModule(emit=False)
        with self.assertRaisesRegex(broker.Blocked, "COMPLETION_RECEIPT_UNVERIFIED"):
            broker.guarded_rollover(load=lambda: fake)

    def test_busy_adapter_propagates_guard_not_success(self):
        class Busy(FakeModule):
            def transaction(self, args):
                raise ValueError("V3_IDLE_ROLLOVER_SUPERVISOR_REMAINS_ACTIVE")
        with self.assertRaisesRegex(ValueError, "SUPERVISOR_REMAINS_ACTIVE"):
            broker.guarded_rollover(load=lambda: Busy())

    def test_root_process_credential_required(self):
        broker.validate_peer(FakePeer(1002, []), 1002)
        with self.assertRaisesRegex(broker.Blocked, "PEER_NOT_AUTHORIZED"):
            broker.validate_peer(FakePeer(0, []), 1002)
        with self.assertRaisesRegex(broker.Blocked, "PEER_NOT_AUTHORIZED"):
            broker.validate_peer(FakePeer(1002, []), 0)

    def test_exact_request_with_bounded_partial_unix_reads(self):
        pieces = [broker.REQUEST[:10], broker.REQUEST[10:]]
        broker.read_fixed_request(FakePeer(1002, pieces))
        for payload in (b"RUN_ANY_COMMAND\n", b"", broker.REQUEST[:-1],
                        broker.REQUEST + b"extra"):
            with self.subTest(payload=payload):
                with self.assertRaisesRegex(broker.Blocked, "REQUEST_NOT_FIXED"):
                    broker.read_fixed_request(FakePeer(1002, [payload]))

    def test_transport_request_is_single_fixed_opcode(self):
        self.assertEqual(broker.REQUEST, client.REQUEST)
        self.assertEqual(broker.OWNER_USER, "kmjdev")
        self.assertEqual(broker.HOST, "kmj-elite")

    def test_client_success_rejects_fake_live_or_restart(self):
        record = {"status": "SIGNED_CONFIG_ALIGNED",
                  "configOnlyVerified": True,
                  "supervisorRestarted": False,
                  "liveRpcVerified": False,
                  "fleetActivationVerified": False}
        raw = (json.dumps(record) + "\n").encode()
        self.assertEqual(client.validate_receipt(raw), record)
        for key in ("supervisorRestarted", "liveRpcVerified",
                    "fleetActivationVerified"):
            bad = dict(record, **{key: True})
            with self.subTest(key=key), self.assertRaises(ValueError):
                client.validate_receipt((json.dumps(bad) + "\n").encode())

    def test_client_receipt_duplicate_unknown_fields_denied(self):
        good = {"status": "SIGNED_CONFIG_ALIGNED",
                "configOnlyVerified": True,
                "supervisorRestarted": False,
                "liveRpcVerified": False,
                "fleetActivationVerified": False}
        for raw in (
            b'{"status":"SIGNED_CONFIG_ALIGNED","status":"BLOCKED"}\n',
            (json.dumps(dict(good, processArgs="secret")) + "\n").encode(),
            (json.dumps(good) + "\n\n").encode(),
            (json.dumps(good) + "\n").encode() * 100,
        ):
            with self.subTest(raw=raw[:80]), self.assertRaises(ValueError):
                client.validate_receipt(raw)

    def test_installer_requires_literal_owner_confirm(self):
        for argv in (["--apply"], ["--force"], ["--apply", "--fake"],
                     ["--rollback"], ["--apply", installer.CONFIRM, "--force"]):
            with self.subTest(argv=argv):
                with self.assertRaisesRegex(
                        installer.EnrollmentBlocked,
                        "EXPLICIT_OWNER_CONFIRMATION_REQUIRED"):
                    installer.install(argv)

    def test_installer_pins_every_source_and_installed_unit_identity(self):
        for name, (_, expected) in installer.FILES.items():
            raw = (ROOT / "scripts/production" / name).read_bytes()
            actual = hashlib.sha1(
                b"blob " + str(len(raw)).encode() + b"\\0" + raw
            ).hexdigest()
            self.assertEqual(actual, expected, name)
        self.assertEqual(installer.SOCKET,
                         "kmj-v3-idle-rollover-request.socket")
        self.assertEqual(installer.TEMPLATE,
                         "kmj-v3-idle-rollover-request@.service")
        self.assertEqual(installer.SOCKET_PATH,
                         client.SOCKET)
        self.assertEqual(installer.ROLLOVER_BLOB,
                         "66207a2aa64135a0be24104c9603cfd87089a29c")

    def test_client_blocked_receipt_does_not_expose_host_details(self):
        record = {"status": "BLOCKED", "reason": "/private/root/path",
                  "configOnlyVerified": False}
        result = client.validate_receipt((json.dumps(record) + "\n").encode())
        self.assertEqual(result["reason"], "BROKER_OPERATION_UNVERIFIED")
        self.assertFalse(result["configOnlyVerified"])


if __name__ == "__main__":
    unittest.main()
