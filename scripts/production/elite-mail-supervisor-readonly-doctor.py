#!/usr/bin/env python3
"""Read-only, fixed-scope KMJ-elite Mail CodeBridge root socket doctor.

No arbitrary paths, credentials, network, service controls or listener changes.
An apparent PASS is *only* a local structural observation. It cannot attest a
reviewed signed root runtime, issue an owner grant, or authorize mail cutover.
"""
import argparse
import grp
import json
import os
import pwd
import re
import socket
import stat
import subprocess
import sys

HOST = "KMJ-elite"
AGENTS = (
    "kmj-codebridge-kmj-mail-engine.service",
    "kmj-codebridge-mail-engine.service",
)
ROOT_SERVICE = "kmj-codebridge-mail-supervisor.service"
ROOT_SOCKET_UNIT = "kmj-codebridge-mail-supervisor.socket"
PARENT = "/run/kmj-codebridge-mail"
SOCKET = PARENT + "/supervisor.sock"
PROPS = ("LoadState", "ActiveState", "User", "Group", "MainPID", "FragmentPath")
BOOLEAN = (True, False)
class Refused(ValueError):
    pass

def need(condition, reason):
    if not condition:
        raise Refused(reason)

def show(unit):
    need(unit in (*AGENTS, ROOT_SERVICE, ROOT_SOCKET_UNIT), "UNIT_SCOPE")
    args = ["/usr/bin/systemctl", "show", unit, "--no-pager"] + [
        "--property=" + p for p in PROPS
    ]
    proc = subprocess.run(args, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, timeout=6, check=False)
    need(proc.returncode == 0 and len(proc.stdout) <= 8192,
         "SYSTEMD_INSPECTION")
    response = {}
    for line in proc.stdout.decode("utf-8", "strict").splitlines():
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        need(key in PROPS and key not in response and len(value) <= 2048,
             "SYSTEMD_FIELDS")
        response[key] = value
    need("LoadState" in response and "ActiveState" in response,
         "SYSTEMD_FIELDS")
    return response

def metadata(path):
    need(path in (PARENT, SOCKET), "SOCKET_SCOPE")
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return None
    return {
        "uid": st.st_uid,
        "gid": st.st_gid,
        "mode": stat.S_IMODE(st.st_mode),
        "nlink": st.st_nlink,
        "directory": stat.S_ISDIR(st.st_mode),
        "socket": stat.S_ISSOCK(st.st_mode),
    }

def evaluate(observed):
    need(type(observed) is dict and set(observed) == {
        "host", "root", "agents", "supervisor_service",
        "supervisor_socket_unit", "parent", "socket",
    }, "OBSERVATION_SCOPE")
    need(type(observed["agents"]) is list and len(observed["agents"]) == 2,
         "AGENT_INVENTORY")
    for name, unit in zip(AGENTS, observed["agents"]):
        need(type(unit) is dict and unit.get("name") == name,
             "AGENT_SCOPE")
    candidates = []
    for unit in observed["agents"]:
        if unit.get("LoadState") != "loaded" or unit.get("ActiveState") != "active":
            continue
        username = unit.get("User")
        groupname = unit.get("Group") or username
        if not isinstance(username, str) or not re.fullmatch(
            r"[a-z_][a-z0-9_-]{0,31}", username
        ) or username == "root":
            continue
        try:
            user = pwd.getpwnam(username)
            group = grp.getgrnam(groupname)
        except (KeyError, ValueError):
            continue
        if user.pw_uid != 0 and group.gr_gid != 0:
            candidates.append((unit["name"], username, user.pw_uid, group.gr_gid))
    unique_agent = len(candidates) == 1
    uid, gid = (candidates[0][2], candidates[0][3]) if unique_agent else (None, None)
    parent = observed["parent"]
    endpoint = observed["socket"]
    parent_safe = bool(type(parent) is dict and parent.get("directory") is True and
                       parent.get("uid") == 0 and
                       type(parent.get("mode")) is int and
                       parent["mode"] & 0o022 == 0)
    socket_safe = bool(parent_safe and unique_agent and
                       type(endpoint) is dict and endpoint.get("socket") is True and
                       endpoint.get("uid") == uid and
                       endpoint.get("gid") == gid and
                       endpoint.get("mode") == 0o600 and
                       endpoint.get("nlink") == 1)
    rootunit = observed["supervisor_service"]
    sockunit = observed["supervisor_socket_unit"]
    root_service_declared = bool(
        type(rootunit) is dict and rootunit.get("LoadState") == "loaded" and
        rootunit.get("User") == "root" and rootunit.get("Group") == "root")
    socket_unit_active = bool(
        type(sockunit) is dict and sockunit.get("LoadState") == "loaded" and
        sockunit.get("ActiveState") == "active")
    host_root = observed["host"] == HOST and observed["root"] is True
    checks = {
        "elite_root": host_root,
        "sole_active_nonroot_mail_agent": unique_agent,
        "dedicated_supervisor_service_declared": root_service_declared,
        "dedicated_supervisor_socket_unit_active": socket_unit_active,
        "root_owned_safe_socket_parent": parent_safe,
        "socket_0600_owned_by_exact_mail_agent": socket_safe,
    }
    return {
        "schema": "KMJ_MAIL_CODEBRIDGE_SUPERVISOR_READONLY_DOCTOR_V1",
        "scope": "READ_ONLY_LOCAL_STRUCTURAL_OBSERVATION_NOT_OWNER_AUTHORITY",
        "host": HOST,
        "selected_agent_unit": candidates[0][0] if unique_agent else None,
        "checks": checks,
        "blockers": sorted(k for k, ok in checks.items() if not ok),
        "local_structure_observed": all(checks.values()),
        "root_source_exact_sha_and_signature_attested": False,
        "mail_supervisor_rpc_authenticated": False,
        "public_mail_release_approved": False,
        "native_public_certificate_bound": False,
        "external_delivery_proven": False,
        "allows_supervisor_install": False,
        "allows_postfix_stop": False,
        "allows_native_public_cutover": False,
        "host_mutation": False,
    }

def collect():
    need(os.geteuid() == 0 and socket.gethostname().split(".")[0] == HOST,
         "ELITE_ROOT_ONLY")
    agents = [dict(name=name, **show(name)) for name in AGENTS]
    return {
        "host": socket.gethostname().split(".")[0],
        "root": True,
        "agents": agents,
        "supervisor_service": show(ROOT_SERVICE),
        "supervisor_socket_unit": show(ROOT_SOCKET_UNIT),
        "parent": metadata(PARENT),
        "socket": metadata(SOCKET),
    }

def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--read-only", action="store_true")
    args = parser.parse_args(argv)
    need(args.read_only, "READ_ONLY_FLAG_REQUIRED")
    print(json.dumps(evaluate(collect()), sort_keys=True))

if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except BaseException as exc:
        reason = str(exc) if isinstance(exc, Refused) else type(exc).__name__.upper()
        if not re.fullmatch(r"[A-Z0-9_]{1,80}", reason):
            reason = type(exc).__name__.upper()
        print("KMJ_MAIL_SUPERVISOR_DOCTOR=BLOCKED_" + reason, file=sys.stderr)
        raise SystemExit(2)
