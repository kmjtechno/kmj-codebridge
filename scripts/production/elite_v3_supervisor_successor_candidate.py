"""Offline, exact-byte candidate builder for the existing V3 controller.

No host access, file writes, privileged actions, signing, or installation.
The returned bytes are NOT approved for deployment: a separately reviewed
owner migration must check enrolled manifest, policy, timer and recovery fence.
Historical installer and upgrade pins remain unchanged.
"""
import hashlib

PREDECESSOR_SHA256 = "cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828"
OBSERVER_SHA256 = "77fbfb9e9e66d416f900eadfe2d7f8b12d28b98b56a86839a803f97468761576"
SUCCESSOR_SHA256 = "05e21f0d7f141e9471b17d292c57d85c6872b3058250db528fa3a1bd83510412"


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def build_candidate(predecessor, observer):
    if type(predecessor) is not bytes or digest(predecessor) != PREDECESSOR_SHA256:
        raise ValueError("V3_SUPERVISOR_PREDECESSOR_MISMATCH")
    if type(observer) is not bytes or digest(observer) != OBSERVER_SHA256:
        raise ValueError("V3_SUPERVISOR_OBSERVER_MISMATCH")
    patches = (
        ("    def is_live(self, identity):\n        observed = self.r.verified_live_release()\n        return observed[\"sequence\"] == identity[\"sequence\"] and observed[\"revision\"] == identity[\"revision\"]\n",
         "    def is_live(self, identity):\n        self.last_verified_gateway = None\n        observed = self.r.verified_live_release()\n        matched = observed[\"sequence\"] == identity[\"sequence\"] and observed[\"revision\"] == identity[\"revision\"]\n        self.last_verified_gateway = observed if matched else None\n        return matched\n"),
        ("    def recover_live(self, identity, fence):\n        validate_cutover_fence(fence)\n",
         "    def recover_live(self, identity, fence):\n        self.last_verified_gateway = None\n        validate_cutover_fence(fence)\n"),
        ("        sync_directory(self.r.LOCK.parent)\n        return True\n\n\ndef run(argv):",
         "        sync_directory(self.r.LOCK.parent)\n        self.last_verified_gateway = observed\n        return True\n\n\n# Gateway LIVE does not attest the independently pinned Supervisor services.\n# Inspect only these two fixed units. No shell, service mutations or release\n# authorization is derived from this observation.\nSUPERVISOR_UNITS = (\n    (\"PRODUCTION\", \"kmj-codebridge-supervisor.service\"),\n    (\"DEVELOPMENT\", \"kmj-codebridge-dev-supervisor.service\"),\n)\nSUPERVISOR_PROPERTIES = (\n    \"LoadState\", \"NeedDaemonReload\", \"WorkingDirectory\", \"ExecStart\",\n    \"ActiveState\", \"MainPID\",\n)\nSUPERVISOR_RUNTIME = re.compile(\n    r\"/opt/kmj-codebridge-stable/releases/[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}-[a-f0-9]{12}\"\n)\n\n\ndef supervisor_binding_status(raw, expected):\n    \"\"\"Classify fixed effective bindings, not signed process or RPC health.\"\"\"\n    if type(raw) is not str or len(raw) > 16384 or type(expected) is not str:\n        return \"UNVERIFIED\"\n    if SUPERVISOR_RUNTIME.fullmatch(expected) is None:\n        return \"UNVERIFIED\"\n    fields = {}\n    for line in raw.splitlines():\n        name, sep, value = line.partition(\"=\")\n        if not sep or name not in SUPERVISOR_PROPERTIES or name in fields:\n            return \"UNVERIFIED\"\n        fields[name] = value\n    if set(fields) != set(SUPERVISOR_PROPERTIES):\n        return \"UNVERIFIED\"\n    if fields[\"LoadState\"] != \"loaded\" or fields[\"NeedDaemonReload\"] != \"no\":\n        return \"UNVERIFIED\"\n    cwd = fields[\"WorkingDirectory\"]\n    if SUPERVISOR_RUNTIME.fullmatch(cwd) is None:\n        return \"UNVERIFIED\"\n    argv = re.findall(r\"(?:^|[;{])\\s*argv\\[\\]=([^;{}]+);\", fields[\"ExecStart\"])\n    if len(argv) != 1:\n        return \"UNVERIFIED\"\n    words = argv[0].split()\n    if (len(words) < 3 or words[0] not in\n            (\"/opt/kmj-codebridge-node/bin/node\", \"/usr/bin/node\")\n            or words[1] != cwd + \"/src/cli.js\" or words[2] != \"supervisor\"):\n        return \"UNVERIFIED\"\n    if cwd != expected:\n        return \"PINNED_OTHER_RELEASE\"\n    if fields[\"ActiveState\"] == \"inactive\" and fields[\"MainPID\"] == \"0\":\n        return \"CONFIG_MATCH_SOCKET_ACTIVATION_UNVERIFIED\"\n    if (fields[\"ActiveState\"] == \"active\"\n            and re.fullmatch(r\"[1-9][0-9]{0,9}\", fields[\"MainPID\"])\n            and int(fields[\"MainPID\"]) > 1):\n        return \"CONFIG_MATCH_PROCESS_RPC_UNVERIFIED\"\n    return \"UNVERIFIED\"\n\n\ndef report_supervisor_bindings(adapter, identity):\n    # The cycle has already verified the gateway's running release. Use its\n    # independently observed immutable directory, not the mutable current link.\n    observed = getattr(adapter, \"last_verified_gateway\", None)\n    expected = (str(observed[\"runtime_dir\"]) if type(observed) is dict\n                and observed.get(\"revision\") == identity[\"revision\"]\n                and observed.get(\"sequence\") == identity[\"sequence\"]\n                and \"runtime_dir\" in observed else \"\")\n    for role, unit in SUPERVISOR_UNITS:\n        status = \"UNVERIFIED\"\n        try:\n            result = subprocess.run(\n                [\"/usr/bin/systemctl\", \"show\", \"--no-pager\", unit,\n                 *[f\"--property={name}\" for name in SUPERVISOR_PROPERTIES]],\n                capture_output=True, timeout=8, check=False,\n                env={\"PATH\": \"/usr/bin:/bin\", \"LC_ALL\": \"C\", \"SYSTEMD_PAGER\": \"cat\"})\n            if result.returncode == 0 and len(result.stdout) <= 16384:\n                status = supervisor_binding_status(result.stdout.decode(\"utf-8\"), expected)\n        except (OSError, subprocess.SubprocessError, UnicodeError):\n            pass\n        print(f\"V3_{role}_SUPERVISOR_BINDING={status}\")\n    # Config alignment alone cannot attest the signed Supervisor process,\n    # authenticated reconnect, update authority or Windows fleet state.\n    print(\"V3_SUPERVISOR_AUTO_UPDATE=NOT_ATTESTED\")\n    print(\"V3_FLEET_LIVE=NOT_ATTESTED\")\n\n\ndef run(argv):"),
        ("            outcome, _ = cycle(adapter, state, int(time.time()), save_state)\n",
         "            outcome, observed_state = cycle(adapter, state, int(time.time()), save_state)\n            if observed_state[\"phase\"] == \"live\":\n                report_supervisor_bindings(adapter, observed_state[\"release\"])\n"),
    )
    raw = predecessor
    for before, after in patches:
        before, after = before.encode("utf-8"), after.encode("utf-8")
        if raw.count(before) != 1:
            raise ValueError("V3_SUPERVISOR_PATCH_ANCHOR_MISMATCH")
        raw = raw.replace(before, after)
    if digest(raw) != SUCCESSOR_SHA256:
        raise ValueError("V3_SUPERVISOR_SUCCESSOR_MISMATCH")
    return raw
