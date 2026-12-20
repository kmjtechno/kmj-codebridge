"""Offline exact-request successor builder for the existing V3 authority.

Does not install, run a signer, change owner policy or grant remote access.
Both installed files and the manifest need an independent atomic migration.
The no-argument autonomous timer retains its original behavior.
"""
import hashlib
import json

SIGNER_OLD = "f2ddf9c7aaa2f87e2a75a86d4c4f146b0cc006caaf26867909f1b55b7c14459f"
CONTROLLER_OLD = "05e21f0d7f141e9471b17d292c57d85c6872b3058250db528fa3a1bd83510412"
SIGNER_NEW = "f32b3a97b6c3d00bb434529b85cd0a5f2f6034c4c32f0aed312b4a1a9b67a5f4"
CONTROLLER_NEW = "7444025fb6b98b459d6d9aa3d6ef4963fb764a2b59a60d129b2f036c74597ec3"
REPOSITORY_CONTROLLER = "cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828"

OBSERVER_PATCHES = (
    ("    def is_live(self, identity):\n        observed = self.r.verified_live_release()\n        return observed[\"sequence\"] == identity[\"sequence\"] and observed[\"revision\"] == identity[\"revision\"]\n",
     "    def is_live(self, identity):\n        self.last_verified_gateway = None\n        observed = self.r.verified_live_release()\n        matched = observed[\"sequence\"] == identity[\"sequence\"] and observed[\"revision\"] == identity[\"revision\"]\n        self.last_verified_gateway = observed if matched else None\n        return matched\n"),
    ("    def recover_live(self, identity, fence):\n        validate_cutover_fence(fence)\n",
     "    def recover_live(self, identity, fence):\n        self.last_verified_gateway = None\n        validate_cutover_fence(fence)\n"),
    ("        sync_directory(self.r.LOCK.parent)\n        return True\n\n\ndef run(argv):",
     "        sync_directory(self.r.LOCK.parent)\n        self.last_verified_gateway = observed\n        return True\n\n\n# Gateway LIVE does not attest the independently pinned Supervisor services.\n# Inspect only these two fixed units. No shell, service mutations or release\n# authorization is derived from this observation.\nSUPERVISOR_UNITS = (\n    (\"PRODUCTION\", \"kmj-codebridge-supervisor.service\"),\n    (\"DEVELOPMENT\", \"kmj-codebridge-dev-supervisor.service\"),\n)\nSUPERVISOR_PROPERTIES = (\n    \"LoadState\", \"NeedDaemonReload\", \"WorkingDirectory\", \"ExecStart\",\n    \"ActiveState\", \"MainPID\",\n)\nSUPERVISOR_RUNTIME = re.compile(\n    r\"/opt/kmj-codebridge-stable/releases/[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}-[a-f0-9]{12}\"\n)\n\n\ndef supervisor_binding_status(raw, expected):\n    \"\"\"Classify fixed effective bindings, not signed process or RPC health.\"\"\"\n    if type(raw) is not str or len(raw) > 16384 or type(expected) is not str:\n        return \"UNVERIFIED\"\n    if SUPERVISOR_RUNTIME.fullmatch(expected) is None:\n        return \"UNVERIFIED\"\n    fields = {}\n    for line in raw.splitlines():\n        name, sep, value = line.partition(\"=\")\n        if not sep or name not in SUPERVISOR_PROPERTIES or name in fields:\n            return \"UNVERIFIED\"\n        fields[name] = value\n    if set(fields) != set(SUPERVISOR_PROPERTIES):\n        return \"UNVERIFIED\"\n    if fields[\"LoadState\"] != \"loaded\" or fields[\"NeedDaemonReload\"] != \"no\":\n        return \"UNVERIFIED\"\n    cwd = fields[\"WorkingDirectory\"]\n    if SUPERVISOR_RUNTIME.fullmatch(cwd) is None:\n        return \"UNVERIFIED\"\n    argv = re.findall(r\"(?:^|[;{])\\s*argv\\[\\]=([^;{}]+);\", fields[\"ExecStart\"])\n    if len(argv) != 1:\n        return \"UNVERIFIED\"\n    words = argv[0].split()\n    if (len(words) < 3 or words[0] not in\n            (\"/opt/kmj-codebridge-node/bin/node\", \"/usr/bin/node\")\n            or words[1] != cwd + \"/src/cli.js\" or words[2] != \"supervisor\"):\n        return \"UNVERIFIED\"\n    if cwd != expected:\n        return \"PINNED_OTHER_RELEASE\"\n    if fields[\"ActiveState\"] == \"inactive\" and fields[\"MainPID\"] == \"0\":\n        return \"CONFIG_MATCH_SOCKET_ACTIVATION_UNVERIFIED\"\n    if (fields[\"ActiveState\"] == \"active\"\n            and re.fullmatch(r\"[1-9][0-9]{0,9}\", fields[\"MainPID\"])\n            and int(fields[\"MainPID\"]) > 1):\n        return \"CONFIG_MATCH_PROCESS_RPC_UNVERIFIED\"\n    return \"UNVERIFIED\"\n\n\ndef report_supervisor_bindings(adapter, identity):\n    # The cycle has already verified the gateway's running release. Use its\n    # independently observed immutable directory, not the mutable current link.\n    observed = getattr(adapter, \"last_verified_gateway\", None)\n    expected = (str(observed[\"runtime_dir\"]) if type(observed) is dict\n                and observed.get(\"revision\") == identity[\"revision\"]\n                and observed.get(\"sequence\") == identity[\"sequence\"]\n                and \"runtime_dir\" in observed else \"\")\n    for role, unit in SUPERVISOR_UNITS:\n        status = \"UNVERIFIED\"\n        try:\n            result = subprocess.run(\n                [\"/usr/bin/systemctl\", \"show\", \"--no-pager\", unit,\n                 *[f\"--property={name}\" for name in SUPERVISOR_PROPERTIES]],\n                capture_output=True, timeout=8, check=False,\n                env={\"PATH\": \"/usr/bin:/bin\", \"LC_ALL\": \"C\", \"SYSTEMD_PAGER\": \"cat\"})\n            if result.returncode == 0 and len(result.stdout) <= 16384:\n                status = supervisor_binding_status(result.stdout.decode(\"utf-8\"), expected)\n        except (OSError, subprocess.SubprocessError, UnicodeError):\n            pass\n        print(f\"V3_{role}_SUPERVISOR_BINDING={status}\")\n    # Config alignment alone cannot attest the signed Supervisor process,\n    # authenticated reconnect, update authority or Windows fleet state.\n    print(\"V3_SUPERVISOR_AUTO_UPDATE=NOT_ATTESTED\")\n    print(\"V3_FLEET_LIVE=NOT_ATTESTED\")\n\n\ndef run(argv):"),
    ("            outcome, _ = cycle(adapter, state, int(time.time()), save_state)\n",
     "            outcome, observed_state = cycle(adapter, state, int(time.time()), save_state)\n            if observed_state[\"phase\"] == \"live\":\n                report_supervisor_bindings(adapter, observed_state[\"release\"])\n"),
)
SIGNER_PATCHES = (
    ("      let state = ledger.snapshot;\n      const predecessor = () => {",
     "      let state = ledger.snapshot;\n      need(expectedRevision === null || !state.pending || state.pending.revision === expectedRevision, \"V3_REQUEST_OTHER_SIGNER_TRANSACTION_ACTIVE\");\n      const predecessor = () => {"),
    ("{ expectedSpki = PIN, now = Date.now } = {},\n) {\n  need(mode === \"--once\" || mode === \"--preflight\", \"V3_SIGNER_MODE_INVALID\");",
     "{ expectedSpki = PIN, now = Date.now, expectedRevision = null } = {},\n) {\n  need(mode === \"--once\" || mode === \"--preflight\", \"V3_SIGNER_MODE_INVALID\");\n  need(expectedRevision === null || (typeof expectedRevision === \"string\" && SHA.test(expectedRevision)), \"V3_REQUEST_SHA_INVALID\");"),
    ("  need(SHA.test(observed?.revision ?? \"\"), \"V3_CURRENT_MAIN_UNVERIFIED\");\n  if (!assessReleaseChecks(observed.checks, observed.revision).ready)",
     "  need(SHA.test(observed?.revision ?? \"\"), \"V3_CURRENT_MAIN_UNVERIFIED\");\n  need(expectedRevision === null || observed.revision === expectedRevision, \"V3_REQUEST_SOURCE_MOVED\");\n  if (!assessReleaseChecks(observed.checks, observed.revision).ready)"),
    ("export async function runEliteArtifactSigner(mode) {\n  const uid = requireOwnerSignerIdentity();\n  return executeArtifactSigningTransaction(mode, productionAdapter(uid));\n}",
     "export async function runEliteArtifactSigner(mode, expectedRevision = null) {\n  const uid = requireOwnerSignerIdentity();\n  return executeArtifactSigningTransaction(mode, productionAdapter(uid), { expectedRevision });\n}"),
    ("      process.argv.length === 3 &&\n        [\"--once\", \"--preflight\"].includes(process.argv[2]),",
     "      (process.argv.length === 3 || (process.argv.length === 4 && SHA.test(process.argv[3]))) &&\n        [\"--once\", \"--preflight\"].includes(process.argv[2]),"),
    ("const outcome = await runEliteArtifactSigner(process.argv[2]);",
     "const outcome = await runEliteArtifactSigner(process.argv[2], process.argv[3] ?? null);"),
)
CONTROLLER_PATCHES = (
    ("        self.r, self.roller, self.tmp = release, roller, temporary\n",
     "        self.r, self.roller, self.tmp = release, roller, temporary\n        self.requested_revision = None\n"),
    ("str(SIGNER), \"--once\"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,",
     "str(SIGNER), \"--once\", *([self.requested_revision] if self.requested_revision else [])], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,"),
    ("        candidate = self.bundle()\n        return candidate[0] if candidate is not None else None",
     "        candidate = self.bundle()\n        need(candidate is None or self.requested_revision is None or\n             candidate[0][\"revision\"] == self.requested_revision, \"V3_REQUEST_BUNDLE_MISMATCH\")\n        return candidate[0] if candidate is not None else None"),
    ("def run(argv):\n    need(argv == [], \"V3_ARGUMENTS_NOT_ALLOWED\")",
     "def run(argv):\n    need(argv == [] or (len(argv) == 2 and argv[0] == \"--request-sha\" and\n         SHA.fullmatch(argv[1])), \"V3_ARGUMENTS_NOT_ALLOWED\")\n    requested = argv[1] if argv else None"),
    ("            adapter = HostAdapter(r, roller, pathlib.Path(directory))\n            outcome, observed_state = cycle(adapter, state, int(time.time()), save_state)",
     "            adapter = HostAdapter(r, roller, pathlib.Path(directory))\n            adapter.requested_revision = requested\n            if requested is not None:\n                need(adapter.current_main() == requested, \"V3_REQUEST_SOURCE_MOVED\")\n                need(state[\"phase\"] in (\"idle\", \"live\") or\n                     (state[\"release\"] is not None and state[\"release\"][\"revision\"] == requested),\n                     \"V3_REQUEST_OTHER_TRANSACTION_ACTIVE\")\n            outcome, observed_state = cycle(adapter, state, int(time.time()), save_state)\n            if requested is not None:\n                print(\"V3_REQUEST_REVISION=\" + requested)\n                print(\"V3_REQUEST_RESULT=\" + (\"EXACT_GATEWAY_LIVE_VERIFIED\" if\n                      observed_state[\"phase\"] == \"live\" and observed_state[\"release\"][\"revision\"] == requested\n                      and adapter.is_live(observed_state[\"release\"]) else \"NOT_LIVE_ATTESTED\"))"),
)


def digest(raw):
    if type(raw) is not bytes:
        raise ValueError("V3_REQUEST_BYTES_REQUIRED")
    return hashlib.sha256(raw).hexdigest()


def replace_exact(raw, patches):
    for before, after in patches:
        before, after = before.encode("utf-8"), after.encode("utf-8")
        if raw.count(before) != 1:
            raise ValueError("V3_REQUEST_PATCH_ANCHOR_MISMATCH")
        raw = raw.replace(before, after)
    return raw


def build_installed_observer_fixture(repository_controller):
    """Reconstruct the enrolled observer for offline qualification only."""
    if digest(repository_controller) != REPOSITORY_CONTROLLER:
        raise ValueError("V3_REQUEST_REPOSITORY_CONTROLLER_MISMATCH")
    raw = replace_exact(repository_controller, OBSERVER_PATCHES)
    if digest(raw) != CONTROLLER_OLD:
        raise ValueError("V3_REQUEST_OBSERVER_PIN_MISMATCH")
    return raw


def build_exact_request_successor(signer, controller):
    if digest(signer) != SIGNER_OLD or digest(controller) != CONTROLLER_OLD:
        raise ValueError("V3_REQUEST_PREDECESSOR_MISMATCH")
    next_signer = replace_exact(signer, SIGNER_PATCHES)
    next_controller = replace_exact(controller, CONTROLLER_PATCHES)
    if digest(next_signer) != SIGNER_NEW or digest(next_controller) != CONTROLLER_NEW:
        raise ValueError("V3_REQUEST_SUCCESSOR_MISMATCH")
    compile(next_controller, "<v3-exact-request-successor>", "exec")
    return next_signer, next_controller

# Only the two historically enrolled exact manifests are recognized.
SIGNER_PATH = "scripts/production/elite-auto-sign-artifact-v3.mjs"
CONTROLLER_PATH = "scripts/production/owner_elite_artifact_release_v3.py"
MANIFEST_PATH = "installed-sources.json"
OLD_PINS = {
    "scripts/production/owner_elite_release.py": "33bcac569e0a39e13f04949fe1d0f9991c8022e07c939e9478427ac14e189136",
    "scripts/production/owner_roll_signed_latest_feed_20261115.py": "3e0613f8826589c6b718e97cd227899f0fbc65cb97cd0a5aa5afe5de727aa509",
    "scripts/production/elite-auto-sign-artifact-v3.mjs": "f2ddf9c7aaa2f87e2a75a86d4c4f146b0cc006caaf26867909f1b55b7c14459f",
    "scripts/production/owner-auto-sign-stable-v2.mjs": "179ede9ecb483ad802fd962d212ced71648b3e3421b7fbc8984148ad77e8aa41",
    "scripts/release-ci-gate.mjs": "74014d9ca667d73997f0286cabf294679906317916892784ce9d9e7da1338bea",
    "scripts/production/elite-artifact-evidence-v3.mjs": "a1184b3787766d8da262ec977cc12f81184a82eb46e0b24265a2a7b66be15905",
    "scripts/production/elite-artifact-publication-v3.mjs": "aded0134fef489e4ec3fd6f361292737c31ed29bfe3b6a80f32531d72c4049ba",
    "scripts/production/elite-artifact-local-ancestry-v3.mjs": "7fd0c550790e3aebd48e7bb2adeb71995db7c1ecc16ec12c4ad54e0267ba4a67",
    "scripts/production/elite-artifact-spool-v3.mjs": "e312f84b842410808d36e351a07bb5e4fedb6e9b1e3fc6cec6b826accc8c8e29",
    "scripts/production/elite-v2-v3-shared-signer-fence.mjs": "e465f824614c084f4b0d059cd036ecebac70c1f9d005d6876c4a4c58ad219b3f",
    "scripts/production/elite-release-sequence-ledger-v3.mjs": "00ca33c236035ef36e72f87f8677610be33fefd252e569b9ff7725f67fd52cb8",
    "src/http.js": "b6be6aff7ead424b2151132ed3347399f3d20ae34ae036cee52eacdd26caa037",
    "src/errors.js": "dbce6a9e97582db31ce0f8df0ab321294a995919784850f3962f6d6773e6b3a5"
}
ANCESTRY_PINS = {
    "scripts/production/owner_elite_release.py": "33bcac569e0a39e13f04949fe1d0f9991c8022e07c939e9478427ac14e189136",
    "scripts/production/owner_roll_signed_latest_feed_20261115.py": "3e0613f8826589c6b718e97cd227899f0fbc65cb97cd0a5aa5afe5de727aa509",
    "scripts/production/elite-auto-sign-artifact-v3.mjs": "f2ddf9c7aaa2f87e2a75a86d4c4f146b0cc006caaf26867909f1b55b7c14459f",
    "scripts/production/owner-auto-sign-stable-v2.mjs": "179ede9ecb483ad802fd962d212ced71648b3e3421b7fbc8984148ad77e8aa41",
    "scripts/release-ci-gate.mjs": "74014d9ca667d73997f0286cabf294679906317916892784ce9d9e7da1338bea",
    "scripts/production/elite-artifact-evidence-v3.mjs": "7536a2b66c0986d42faf5bc7bb82f12eed5fb0b6c542754be601ea6b6f44c96b",
    "scripts/production/elite-artifact-publication-v3.mjs": "aded0134fef489e4ec3fd6f361292737c31ed29bfe3b6a80f32531d72c4049ba",
    "scripts/production/elite-artifact-local-ancestry-v3.mjs": "27842d7918853569c10068b20bc94bb1eeb0c32bc7d6447789fa26cc730a729e",
    "scripts/production/elite-artifact-spool-v3.mjs": "e312f84b842410808d36e351a07bb5e4fedb6e9b1e3fc6cec6b826accc8c8e29",
    "scripts/production/elite-v2-v3-shared-signer-fence.mjs": "e465f824614c084f4b0d059cd036ecebac70c1f9d005d6876c4a4c58ad219b3f",
    "scripts/production/elite-release-sequence-ledger-v3.mjs": "00ca33c236035ef36e72f87f8677610be33fefd252e569b9ff7725f67fd52cb8",
    "src/http.js": "b6be6aff7ead424b2151132ed3347399f3d20ae34ae036cee52eacdd26caa037",
    "src/errors.js": "dbce6a9e97582db31ce0f8df0ab321294a995919784850f3962f6d6773e6b3a5"
}
MANIFEST_SUCCESSORS = {
    "c557cf94a2aa22818a38d13224da58fea977ece234db83a36c5f2ae5287b0e19": "c4e4649cdb9f45dcaa91d32a1df057b55919188f78e0c578f35fc1d273c89ce1",
    "edb4b62f95a699ae30764a9a9e1df77232b23243bc40953c28578efe23304e83": "57b4b631755f0d937fadad32e432d2c11c3a1adcb105b6c66ab4e8a41a83f9f0",
}


def encode_manifest(pins):
    return (json.dumps(pins, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


def plan_exact_request_migration(controller, dependencies, manifest):
    """Pure exact-file replacement plan; not authorization or host admission."""
    old, ancestry = encode_manifest(OLD_PINS), encode_manifest(ANCESTRY_PINS)
    if manifest not in (old, ancestry):
        raise ValueError("V3_REQUEST_MANIFEST_UNKNOWN")
    pins = OLD_PINS if manifest == old else ANCESTRY_PINS
    if type(dependencies) is not dict or set(dependencies) != set(pins):
        raise ValueError("V3_REQUEST_DEPENDENCY_SET_INVALID")
    if any(digest(dependencies[name]) != pin for name, pin in pins.items()):
        raise ValueError("V3_REQUEST_DEPENDENCY_CHANGED")
    signer, next_controller = build_exact_request_successor(dependencies[SIGNER_PATH], controller)
    new_manifest = encode_manifest({**pins, SIGNER_PATH: SIGNER_NEW})
    if digest(new_manifest) != MANIFEST_SUCCESSORS.get(digest(manifest)):
        raise ValueError("V3_REQUEST_MANIFEST_SUCCESSOR_MISMATCH")
    # Manifest last; the host transaction must hold both existing fences.
    return {
        "state": "EXACT_PREDECESSOR",
        "replacements": {SIGNER_PATH: signer, CONTROLLER_PATH: next_controller,
                         MANIFEST_PATH: new_manifest},
        "authorization": "NONE",
        "changesApplied": False,
    }
