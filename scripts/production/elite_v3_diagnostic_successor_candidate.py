"""Offline diagnostic successor for the enrolled exact-request V3 controller.

The historical repository controller, signer, CI gate, and every installer pin
remain unchanged. This deterministic candidate has no host I/O, installation,
signing, or release authorization. A separate owner-reviewed migration is
required before any installed bytes can change.
"""
import hashlib

PREDECESSOR_SHA256 = "7444025fb6b98b459d6d9aa3d6ef4963fb764a2b59a60d129b2f036c74597ec3"
SUCCESSOR_SHA256 = "fc6299f510da1682607a99658e2700f1ba2fcf74936748fc96b7357256ae37a9"

PATCHES = (
    ("class Blocked(Exception):\n    pass\n\n\ndef need(",
     "class Blocked(Exception):\n    pass\n\n\nclass SignerDeferred(Exception):\n    \"\"\"An exact-source admission gate has not yet passed.\"\"\"\n\n\ndef signer_tick_state(result):\n    # The child receipt is diagnostic evidence only, never release authority.\n    # A deferred result must not allow a retained bundle to look like a new tick.\n    need(result.returncode in (0, 3) and 0 < len(result.stdout) <= 4096,\n         \"V3_SIGNER_NOT_READY\")\n    try:\n        receipt = json.loads(result.stdout)\n    except (ValueError, UnicodeError):\n        raise Blocked(\"V3_SIGNER_RECEIPT_INVALID\") from None\n    need(type(receipt) is dict and receipt.get(\"publicationAttempted\") is False\n         and receipt.get(\"deploymentAttempted\") is False, \"V3_SIGNER_RECEIPT_INVALID\")\n    if receipt.get(\"state\") == \"DEFERRED\":\n        need(receipt.get(\"reason\") == \"V3_EXACT_MAIN_CI_REQUIRED\",\n             \"V3_SIGNER_RECEIPT_INVALID\")\n        raise SignerDeferred()\n    need(result.returncode == 0 and receipt.get(\"state\") in\n         (\"PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED\", \"ALREADY_CURRENT\"),\n         \"V3_SIGNER_RECEIPT_INVALID\")\n    need(type(receipt.get(\"revision\")) is str and SHA.fullmatch(receipt[\"revision\"])\n         and type(receipt.get(\"sequence\")) is int and 1 <= receipt[\"sequence\"] <= 99999,\n         \"V3_SIGNER_RECEIPT_INVALID\")\n    return receipt[\"state\"]\n\n\ndef need("),
    ("        release = adapter.next_release()\n        if release is None:",
     "        try:\n            release = adapter.next_release()\n        except SignerDeferred:\n            return \"DEFERRED_EXACT_MAIN_CI_REQUIRED\", state\n        if release is None:"),
    ("        # Its stdout is never authorization or copied into this process's output.",
     "        # Its bounded receipt selects a diagnostic outcome; it cannot authorize\n        # publication, and it is never copied into the controller's journal."),
    ("str(SIGNER), \"--once\", *([self.requested_revision] if self.requested_revision else [])], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,",
     "str(SIGNER), \"--once\", *([self.requested_revision] if self.requested_revision else [])], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,"),
    ("        need(p.returncode in (0, 3), \"V3_SIGNER_NOT_READY\")\n        candidate = self.bundle()",
     "        signer_tick_state(p)\n        candidate = self.bundle()"),
)


def digest(raw):
    if type(raw) is not bytes:
        raise ValueError("V3_DIAGNOSTIC_BYTES_REQUIRED")
    return hashlib.sha256(raw).hexdigest()


def build_candidate(predecessor):
    if digest(predecessor) != PREDECESSOR_SHA256:
        raise ValueError("V3_DIAGNOSTIC_PREDECESSOR_MISMATCH")
    raw = predecessor
    for before, after in PATCHES:
        before, after = before.encode("utf-8"), after.encode("utf-8")
        if raw.count(before) != 1:
            raise ValueError("V3_DIAGNOSTIC_PATCH_ANCHOR_MISMATCH")
        raw = raw.replace(before, after)
    if digest(raw) != SUCCESSOR_SHA256:
        raise ValueError("V3_DIAGNOSTIC_SUCCESSOR_MISMATCH")
    compile(raw, "<v3-diagnostic-successor>", "exec")
    return raw
