#!/usr/bin/env python3
"""Pinned, create-only install of the independently reviewed Elite activation issuer.

Run only as root on KMJ-elite. Dry-run is the default and never signs
anything. No source checkout, script, public request or task runner may
replace the pinned production code, private signer or owner approval.
"""
from __future__ import annotations
import hashlib
import os
from pathlib import Path
import pwd
import socket
import stat
import sys

REPO=Path(__file__).resolve().parents[2]
ROOT=Path("/usr/local/libexec/kmj-codebridge-elite-signer")
CONFIRM="--confirm-owner-reviewed-native-activation-issuer"
SOURCES=(
    ("scripts/production/elite-native-activation-grant-issue.mjs",
     "production/elite-native-activation-grant-issue.mjs",
     "820eb044babf1a297d52628d197e145db8d009ac91f40cba776d3d7e767bfb9f"),
    ("src/windows-native-activation-grant.js",
     "src/windows-native-activation-grant.js",
     "a04b9448d610a8ef11a7dc3a78671bbd6b1601d4516f84a0d39bb8e745ad49c5"),
    ("src/windows-native-activation-approval.js",
     "src/windows-native-activation-approval.js",
     "fcefa6d0d3c7edc1b8f22f25a7642295f2925dd6f637a84025c958245e985976"),
    ("src/windows-native-signed-pair.js",
     "src/windows-native-signed-pair.js",
     "3c87a8f9b132b2d82555f5fb2d0808362c28545771c378c0c076ea362cd97c1d"),
)

class Blocked(Exception):
    pass

def require(condition: bool, why: str) -> None:
    if not condition: raise Blocked(why)

def check_dir(p: Path) -> None:
    st=os.lstat(p)
    require(stat.S_ISDIR(st.st_mode) and
        st.st_uid==0 and not st.st_mode&0o022,
        "TRUST_ROOT_DIRECTORY_UNVERIFIED")

def source_bytes(p: Path, expected: str, installed=False) -> bytes:
    fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        before=os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_nlink==1 and
            100<=before.st_size<=65536,"REVIEWED_SOURCE_UNVERIFIED")
        if installed:
            require(before.st_uid==0 and not before.st_mode&0o022,
                    "INSTALLED_ROOT_SOURCE_CHANGED")
        data=bytearray()
        while len(data)<before.st_size:
            chunk=os.read(fd,before.st_size-len(data))
            require(bool(chunk),"SHORT_SOURCE_READ")
            data.extend(chunk)
        after=os.fstat(fd)
        require((before.st_dev,before.st_ino,before.st_size,
                 before.st_mtime_ns,before.st_ctime_ns)==
                (after.st_dev,after.st_ino,after.st_size,
                 after.st_mtime_ns,after.st_ctime_ns),
                "FILE_ID_CHANGED_DURING_READ")
        require(hashlib.sha256(data).hexdigest()==expected,
                "PINNED_SHA256_MISMATCH")
        return bytes(data)
    finally:os.close(fd)

def sync_dir(p: Path) -> None:
    fd=os.open(p,os.O_DIRECTORY|os.O_RDONLY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

def install_one(p: Path, payload: bytes, pin: str) -> None:
    if os.path.lexists(p):
        require(source_bytes(p,pin,installed=True)==payload,
                "PRESENT_SOURCE_HAS_DIFFERENT_BYTES")
        return
    fd=os.open(p,os.O_CREAT|os.O_EXCL|os.O_WRONLY|
                os.O_NOFOLLOW|os.O_CLOEXEC,0o644)
    try:
        os.fchmod(fd,0o644)
        position=0
        while position<len(payload):
            written=os.write(fd,payload[position:])
            require(written>0,"INSTALL_SHORT_WRITE")
            position+=written
        os.fsync(fd)
    finally:os.close(fd)
    require(source_bytes(p,pin,installed=True)==payload,
            "INSTALL_READBACK_MISMATCH")
    sync_dir(p.parent)

def main(args:list[str]) -> None:
    require(args==[] or args==["--apply",CONFIRM],
            "OWNER_INSTALL_ARGUMENTS_INVALID")
    apply=bool(args)
    require(os.geteuid()==0 and socket.gethostname().split(".")[0].lower()
            =="kmj-elite","ELITE_OWNER_ROOT_ONLY")
    owner=pwd.getpwnam("kmjsigner")
    require(owner.pw_uid!=0 and owner.pw_shell=="/usr/sbin/nologin" and
            owner.pw_dir in {"/home/kmjsigner","/var/lib/kmj-codebridge-signer"},
            "PINNED_NONROOT_SIGNER_MISMATCH")
    for p in (Path("/"),Path("/usr"),Path("/usr/local"),
              Path("/usr/local/libexec"),ROOT,ROOT/"production",ROOT/"src"):
        check_dir(p)
    files=[(ROOT/dst,source_bytes(REPO/src,expected),expected)
           for src,dst,expected in SOURCES]
    for target,buffer,sha in files:
        if os.path.lexists(target):
            require(source_bytes(target,sha,installed=True)==buffer,
                    "EXISTING_INSTALL_DIFFERS")
    print("ELITE_NATIVE_ACTIVATION_ISSUER_REVIEW_PIN=PASS",flush=True)
    if not apply:
        print("ELITE_NATIVE_ACTIVATION_ISSUER=DRY_RUN",flush=True)
        return
    for path,data,sha in files:
        install_one(path,data,sha)
    print("ELITE_NATIVE_ACTIVATION_ISSUER=ROOT_OWNED_SOURCE_ONLY",flush=True)
    print("OWNER_GRANT=NOT_ISSUED",flush=True)
    print("P520_SERVICE_START=NOT_ATTEMPTED",flush=True)

if __name__=="__main__":
    try:main(sys.argv[1:])
    except (Blocked,OSError,KeyError,ValueError):
        print("ELITE_NATIVE_ACTIVATION_ISSUER=BLOCKED",flush=True)
        sys.exit(2)
