"""Read-only candidate V3 Supervisor binding diagnostics.

Not a release authority, installer or attestation. Historical pinned controller
and upgrade contracts are unchanged. A separate reviewed successor must wire
this observer into the existing V3 tick after verified gateway observation.
"""
import re
import subprocess


# Gateway LIVE does not attest the independently pinned Supervisor services.
# Inspect only these two fixed units. No shell, service mutations or release
# authorization is derived from this observation.
SUPERVISOR_UNITS = (
    ("PRODUCTION", "kmj-codebridge-supervisor.service"),
    ("DEVELOPMENT", "kmj-codebridge-dev-supervisor.service"),
)
SUPERVISOR_PROPERTIES = (
    "LoadState", "NeedDaemonReload", "WorkingDirectory", "ExecStart",
    "ActiveState", "MainPID",
)
SUPERVISOR_RUNTIME = re.compile(
    r"/opt/kmj-codebridge-stable/releases/[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}-[a-f0-9]{12}"
)


def supervisor_binding_status(raw, expected):
    """Classify fixed effective bindings, not signed process or RPC health."""
    if type(raw) is not str or len(raw) > 16384 or type(expected) is not str:
        return "UNVERIFIED"
    if SUPERVISOR_RUNTIME.fullmatch(expected) is None:
        return "UNVERIFIED"
    fields = {}
    for line in raw.splitlines():
        name, sep, value = line.partition("=")
        if not sep or name not in SUPERVISOR_PROPERTIES or name in fields:
            return "UNVERIFIED"
        fields[name] = value
    if set(fields) != set(SUPERVISOR_PROPERTIES):
        return "UNVERIFIED"
    if fields["LoadState"] != "loaded" or fields["NeedDaemonReload"] != "no":
        return "UNVERIFIED"
    cwd = fields["WorkingDirectory"]
    if SUPERVISOR_RUNTIME.fullmatch(cwd) is None:
        return "UNVERIFIED"
    argv = re.findall(r"(?:^|[;{])\s*argv\[\]=([^;{}]+);", fields["ExecStart"])
    if len(argv) != 1:
        return "UNVERIFIED"
    words = argv[0].split()
    if (len(words) < 3 or words[0] not in
            ("/opt/kmj-codebridge-node/bin/node", "/usr/bin/node")
            or words[1] != cwd + "/src/cli.js" or words[2] != "supervisor"):
        return "UNVERIFIED"
    if cwd != expected:
        return "PINNED_OTHER_RELEASE"
    if fields["ActiveState"] == "inactive" and fields["MainPID"] == "0":
        return "CONFIG_MATCH_SOCKET_ACTIVATION_UNVERIFIED"
    if (fields["ActiveState"] == "active"
            and re.fullmatch(r"[1-9][0-9]{0,9}", fields["MainPID"])
            and int(fields["MainPID"]) > 1):
        return "CONFIG_MATCH_PROCESS_RPC_UNVERIFIED"
    return "UNVERIFIED"


def report_supervisor_bindings(adapter, identity):
    # The cycle has already verified the gateway's running release. Use its
    # independently observed immutable directory, not the mutable current link.
    observed = getattr(adapter, "last_verified_gateway", None)
    expected = (str(observed["runtime_dir"]) if type(observed) is dict
                and observed.get("revision") == identity["revision"]
                and observed.get("sequence") == identity["sequence"]
                and "runtime_dir" in observed else "")
    for role, unit in SUPERVISOR_UNITS:
        status = "UNVERIFIED"
        try:
            result = subprocess.run(
                ["/usr/bin/systemctl", "show", "--no-pager", unit,
                 *[f"--property={name}" for name in SUPERVISOR_PROPERTIES]],
                capture_output=True, timeout=8, check=False,
                env={"PATH": "/usr/bin:/bin", "LC_ALL": "C", "SYSTEMD_PAGER": "cat"})
            if result.returncode == 0 and len(result.stdout) <= 16384:
                status = supervisor_binding_status(result.stdout.decode("utf-8"), expected)
        except (OSError, subprocess.SubprocessError, UnicodeError):
            pass
        print(f"V3_{role}_SUPERVISOR_BINDING={status}")
    # Config alignment alone cannot attest the signed Supervisor process,
    # authenticated reconnect, update authority or Windows fleet state.
    print("V3_SUPERVISOR_AUTO_UPDATE=NOT_ATTESTED")
    print("V3_FLEET_LIVE=NOT_ATTESTED")
