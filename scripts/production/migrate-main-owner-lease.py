"""One-time KMJ Main Platform lease relocation. Native agent performs renewal."""
import json, os, stat, subprocess, sys, tempfile, time
from pathlib import Path

UNIT = "kmj-codebridge-kmj-main-platform.service"
D = Path("/etc/kmj-codebridge-main-platform")
S = Path("/var/lib/kmj-codebridge-kmj-main-platform")
C = D / "agent.json"
DEST = S / "owner-admin-entitlement.jws"
BACK = D / "agent.json.before-owner-location-29122026.bak"
phase = "INIT"

def require(ok, label):
    if not ok:
        raise RuntimeError(label)

def system(*args):
    return subprocess.check_output(["/usr/bin/systemctl", *args, UNIT], timeout=45,
        stderr=subprocess.DEVNULL, env={"PATH":"/usr/bin:/bin"}).decode().strip()

def pid():
    return int(system("show", "-p", "MainPID", "--value"))

def file_ok(p, size):
    t = p.lstat()
    require(stat.S_ISREG(t.st_mode) and t.st_nlink == 1 and 0 < t.st_size <= size
            and not t.st_mode & 0o022, "FILE_POLICY")
    return t

def create(p, data, uid, gid):
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
        f.flush()
        os.fchown(f.fileno(), uid, gid)
        os.fsync(f.fileno())

def syncdir(p):
    fd = os.open(p, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def swap(data, expected):
    require(C.read_bytes() == expected, "CONFIG_DRIFT")
    with tempfile.TemporaryDirectory(dir=D) as folder:
        t = Path(folder) / "agent.json"
        subprocess.run(["/usr/bin/cp", "-a", "--", str(C), str(t)], check=True,
                       stderr=subprocess.DEVNULL)
        with t.open("wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        require(t.read_bytes() == data and C.read_bytes() == expected, "CONFIG_DRIFT")
        os.replace(t, C)

def main():
    global phase
    phase = "PREFLIGHT"
    require(os.geteuid() == 0 and os.uname().nodename.split(".")[0].lower() == "kmj-elite", "HOST")
    for d in (D,S):
        require(d.resolve(strict=True) == d and d.is_dir() and not d.stat().st_mode & 0o022, "DIR_POLICY")
    require(D.stat().st_uid == 0 and stat.S_IMODE(D.stat().st_mode) == 0o750, "CONFIG_DIR")
    oldpid = pid()
    require(oldpid > 1 and system("is-active") == "active", "AGENT_DOWN")
    proc = Path("/proc") / str(oldpid)
    uid = proc.stat().st_uid
    require(uid == 997 and S.stat().st_uid == uid and S.stat().st_mode & 0o200, "IDENTITY")
    require(str(C).encode() in (proc / "cmdline").read_bytes().split(b"\0"), "UNIT_CONFIG")
    meta = file_ok(C, 1048576)
    require(meta.st_uid in (0,uid) and not meta.st_mode & 7, "CONFIG_OWNER")
    raw = C.read_bytes()
    a = json.loads(raw)
    l = a["license"]
    require(a["id"] == "kmj-elite-main-platform" and a["stateDir"] == str(S)
            and any(p["id"] == "kmj-main-platform" for p in a["projects"])
            and l["mode"] == "signed" and l["renewal"]["endpoint"] ==
            "https://kmjtechno.com/api/v1/codebridge/renew", "SCOPE")
    src = Path(l["tokenFile"])
    if src == DEST:
        print("MIGRATION=ALREADY_CONFIGURED VERIFY_RUNTIME_REQUIRED")
        return
    require(src.parent == D and src != C and src.resolve(strict=True) == src, "OLD_LOCATION")
    st = file_ok(src, 16386)
    require(st.st_uid == uid, "OLD_OWNER")
    token = src.read_bytes()
    require(token.strip().count(b".") == 2, "TOKEN_FORMAT")
    require(not os.path.lexists(DEST) and not os.path.lexists(BACK), "EXISTING_FILES")
    l["tokenFile"] = str(DEST)
    updated = json.dumps(a, ensure_ascii=False, indent=2).encode() + b"\n"
    phase = "BACKUP"
    create(BACK, raw, 0, 0)
    syncdir(D)
    phase = "COPY"
    create(DEST, token, uid, st.st_gid)
    initial_inode = DEST.lstat().st_ino
    syncdir(S)
    phase = "CONFIG"
    require(pid() == oldpid and src.read_bytes() == token, "AGENT_DRIFT")
    swap(updated, raw)
    try:
        syncdir(D)
        phase = "RESTART"
        system("restart")
        time.sleep(9)
        newpid = pid()
        require(newpid > 1 and newpid != oldpid and system("is-active") == "active", "HEALTH")
        time.sleep(2)
        require(pid() == newpid, "UNSTABLE")
    except Exception:
        phase = "ROLLBACK"
        swap(raw, updated)
        syncdir(D)
        system("restart")
        print("MIGRATION=ROLLED_BACK ACTIVE=" + str(system("is-active") == "active"))
        return 1
    phase = "READBACK"
    current = file_ok(DEST, 16386)
    require(current.st_uid == uid, "LEASE_OWNER")
    print("MIGRATION=PASS AGENT=ACTIVE LEASE_REPLACED=" + str(current.st_ino != initial_inode) + " VERIFY_RUNTIME_REQUIRED")

if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        reason = str(exc) if type(exc) is RuntimeError else type(exc).__name__
        print("MIGRATION=BLOCKED PHASE=" + phase + " REASON=" + reason)
        sys.exit(1)
