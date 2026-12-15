#!/usr/bin/env python3
"""Read-only exact historical prepare disposition planner for Elite.

A plan is not authorization, a completed prepare, or a fence bypass.
The dispatcher remains unchanged until independent review and signed owner
enrollment of a separate disposition protocol. No journal or backup writes.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

# Fixture imports are unprivileged. CLI must bind the installed dispatcher bytes
# even with Python isolated mode, rather than importing a checkout on sys.path.
if __name__ != "__main__":
    from elite_fast_release_v2 import (Blocked, require, require_elite_root,
        complete_main_prepare_journal, main_prepare_baseline, main_prepare_refs,
        verify_exact_main_ci, PROJECTS, MAIN_PREPARE_STATE)
else:
    import socket
    import types
    if os.geteuid()!=0 or socket.gethostname().split(".")[0].lower()!="kmj-elite":
        sys.exit("ELITE_ROOT_REQUIRED")
    installed=Path("/usr/local/libexec/kmj-fast-release/elite_fast_release_v2.py")
    for p in installed.parents:
        st=p.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=0 or st.st_mode&0o022:
            sys.exit("DISPATCHER_PARENT_UNTRUSTED")
    fd=os.open(installed,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    with os.fdopen(fd,"rb") as stream:
        st=os.fstat(stream.fileno())
        if not (stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1 and
                not st.st_mode&0o022 and 0<st.st_size<=200000):
            sys.exit("DISPATCHER_UNTRUSTED")
        raw=stream.read(200001)
        end=os.fstat(stream.fileno())
        if (len(raw)!=st.st_size or (st.st_dev,st.st_ino,st.st_mtime_ns,st.st_ctime_ns)!=
            (end.st_dev,end.st_ino,end.st_mtime_ns,end.st_ctime_ns) or
            hashlib.sha256(raw).hexdigest()!="ba82d12ce71542d75982ba3e4065f87b24b687ee2c2eab8ff88285a6bfc29fb1"):
            sys.exit("DISPATCHER_PIN_MISMATCH")
    release=types.ModuleType("kmj_pinned_release")
    release.__file__=str(installed)
    exec(compile(raw,str(installed),"exec"),release.__dict__)
    for name in ("Blocked","require","require_elite_root","complete_main_prepare_journal",
                 "main_prepare_baseline","main_prepare_refs","verify_exact_main_ci",
                 "PROJECTS","MAIN_PREPARE_STATE"):
        globals()[name]=getattr(release,name)

OLD = "724fd3dd6681a01bf0af9c92abf8b163b654a406"
NEXT = "31ba7a125731ad3f042ba2b6e180b2ff240cbc6c"
JOURNAL_HASH = "ee772aae14692d8eb4ce9d25effd6f1a995ac5442a7a5011461aa832bcd6b69b"
ARCHIVE_HASH = "d3b36af102642b61a15e6f3d7540a97fe8e9dfe998bf46a7024b689614597095"
PREDECESSOR = "platform-bfb920ecdcfb"
BASELINE = ("platform-9f058af6e697","9f058af6e697b5958859632ed64cff131888c53c")
RELEASE_LOCK = Path("/run/lock/kmj-main-platform-production-release.lock")
BACKUPS = Path("/var/backups/kmj-platform")
OLD_JOURNAL = "universal-prepare-"+OLD+".journal"
BASE = "pre-deploy-"+OLD[:12]
MAX_ARCHIVE = 256*1024*1024

def sha(data):
    return hashlib.sha256(data).hexdigest()

def unique(pairs):
    out = {}
    for k,v in pairs:
        require(k not in out,"RECONCILIATION_DUPLICATE_FIELD")
        out[k]=v
    return out

def bind_plan(journal, witness, archive_hash, baseline, *, journal_hash=JOURNAL_HASH,
              expected_archive=ARCHIVE_HASH):
    require(baseline == BASELINE,"RECONCILIATION_BASELINE_DRIFT")
    require(sha(journal)==journal_hash,"RECONCILIATION_JOURNAL_DIGEST_MISMATCH")
    lines = journal.decode("ascii").splitlines()
    require(journal.endswith(b"\n") and len(lines)==6 and
            lines[:2]==["CANDIDATE="+OLD,"LIVE="+PREDECESSOR] and
            re.fullmatch("STAGE=bfb920ec[a-f0-9]{32}",lines[2]) is not None and
            lines[3:]==["build:STARTED","build:PASS","backup:STARTED"],
            "RECONCILIATION_HISTORICAL_PHASE_DRIFT")
    w=json.loads(witness,object_pairs_hook=unique)
    require(type(w) is dict and w=={"approvedSha":OLD,"currentRelease":PREDECESSOR,
            "backupSha256":expected_archive},"RECONCILIATION_WITNESS_DRIFT")
    require(archive_hash==expected_archive,"RECONCILIATION_ARCHIVE_DIGEST_MISMATCH")
    # This is an unsigned proposal, explicitly never a completed journal.
    return {"schema":"kmj.historical-prepare-disposition-plan.v1",
            "disposition":"PROPOSE_ABANDONED_NOT_PREPARED",
            "historicalCandidate":OLD,"historicalJournalSha256":journal_hash,
            "historicalArchiveSha256":archive_hash,"historicalWitnessSha256":sha(witness),
            "historicalPredecessor":PREDECESSOR,"observedProduction":baseline[0],
            "observedStaging":baseline[1],"proposedFreshCandidate":NEXT,
            "independentApproval":"REQUIRED","freshRestoreRollback":"REQUIRED",
            "releaseAdmission":"NOT_GRANTED"}

def ident(s):
    return (s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)

def checked_dir(path):
    for p in (*path.parents,path):
        st=p.lstat()
        sticky_lock_dir=(p==Path("/run/lock") and stat.S_IMODE(st.st_mode)==0o1777)
        require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and
                (not st.st_mode&0o022 or sticky_lock_dir),
                "RECONCILIATION_DIRECTORY_UNTRUSTED")
    return os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)

def private_fd(d,name,cap):
    fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=d)
    try:
        st=os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1
                and stat.S_IMODE(st.st_mode)==0o600 and 0<st.st_size<=cap,
                "RECONCILIATION_FILE_UNTRUSTED")
        return fd,st
    except BaseException:
        os.close(fd)
        raise

def read(d,name,cap,*,digest_only=False):
    fd,st=private_fd(d,name,cap)
    try:
        h=hashlib.sha256()
        data=bytearray()
        total=0
        while True:
            chunk=os.read(fd,65536)
            if not chunk: break
            total+=len(chunk)
            require(total<=cap,"RECONCILIATION_FILE_LIMIT")
            h.update(chunk)
            if not digest_only: data.extend(chunk)
        require(total==st.st_size and ident(st)==ident(os.fstat(fd))==
                ident(os.stat(name,dir_fd=d,follow_symlinks=False)),
                "RECONCILIATION_FILE_DRIFT")
        return h.hexdigest() if digest_only else bytes(data)
    finally:
        os.close(fd)

def inventory(d):
    result={}
    for name in os.listdir(d):
        if not (name.startswith("universal-prepare-") and name.endswith(".journal")):
            continue
        require(re.fullmatch(r"universal-prepare-[a-f0-9]{40}\.journal",name) is not None,
                "RECONCILIATION_JOURNAL_NAME")
        raw=read(d,name,4096)
        if name!=OLD_JOURNAL:
            require(complete_main_prepare_journal(raw,name[18:-8]),
                    "OTHER_UNFINISHED_PREPARE")
        require(name!="universal-prepare-"+NEXT+".journal","FRESH_CANDIDATE_ALREADY_RECORDED")
        result[name]=sha(raw)
    require(result.get(OLD_JOURNAL)==JOURNAL_HASH,"RECONCILIATION_JOURNAL_DIGEST_MISMATCH")
    return result

def scratch_absent():
    patterns=(("/root","kmj-universal-prepare-*"),("/tmp","kmj-local-recovery.*"),
              ("/tmp","kmj-pg18-rehearsal-*"),("/var/lib","kmj-preapproval-rehearsal.*"),("/home/kmjprod/releases",".kmj-fast-stage-*"),
              ("/home/kmjstage/releases",".kmj-stage-root-*"),
              ("/home/kmjstage/releases",".kmj-stage-views-*"))
    for directory,pattern in patterns:
        require(not any(Path(directory).glob(pattern)),"RECOVERY_WORKSPACE_REQUIRES_REVIEW")

def run():
    require_elite_root()
    d=checked_dir(MAIN_PREPARE_STATE)
    try:
        require(stat.S_IMODE(os.fstat(d).st_mode)==0o700,"RECONCILIATION_STATE_NOT_PRIVATE")
        fcntl.flock(d,fcntl.LOCK_EX|fcntl.LOCK_NB)
        lockdir=checked_dir(RELEASE_LOCK.parent)
        try:
            # Existing production flock file may be empty, unlike evidence.
            l=os.open(RELEASE_LOCK.name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=lockdir)
            try:
                ls=os.fstat(l)
                require(stat.S_ISREG(ls.st_mode) and ls.st_uid==0 and ls.st_nlink==1 and
                        stat.S_IMODE(ls.st_mode)==0o600,"RECONCILIATION_RELEASE_LOCK_UNTRUSTED")
                fcntl.flock(l,fcntl.LOCK_EX|fcntl.LOCK_NB)
                require(ident(ls)==ident(os.stat(RELEASE_LOCK.name,dir_fd=lockdir,follow_symlinks=False)),
                        "RECONCILIATION_RELEASE_LOCK_DRIFT")
                scratch_absent()
                before=inventory(d)
                baseline=main_prepare_baseline()
                b=checked_dir(BACKUPS)
                try:
                    journal=read(d,OLD_JOURNAL,4096)
                    witness=read(b,BASE+".json",4096)
                    digest=read(b,BASE+".tar.gz",MAX_ARCHIVE,digest_only=True)
                    plan=bind_plan(journal,witness,digest,baseline)
                    main_prepare_refs(NEXT)
                    verify_exact_main_ci(PROJECTS["main-platform"]["repo"],NEXT,
                                         PROJECTS["main-platform"]["required_workflows"])
                    scratch_absent()
                    require(before==inventory(d) and baseline==main_prepare_baseline() and
                            journal==read(d,OLD_JOURNAL,4096) and witness==read(b,BASE+".json",4096)
                            and digest==read(b,BASE+".tar.gz",MAX_ARCHIVE,digest_only=True)
                            and ident(ls)==ident(os.stat(RELEASE_LOCK.name,dir_fd=lockdir,follow_symlinks=False)),
                            "RECONCILIATION_EVIDENCE_DRIFT")
                    print(json.dumps(plan,sort_keys=True,separators=(",",":")))
                    print("RECONCILIATION_PLAN_ONLY=PASS")
                finally: os.close(b)
            finally: os.close(l)
        finally: os.close(lockdir)
    finally: os.close(d)

if __name__=="__main__":
    try:
        require(len(sys.argv)==1,"RECONCILIATION_PLAN_NO_ARGUMENTS")
        run()
    except (Blocked,OSError,ValueError) as exc:
        code=str(exc)
        print("BLOCKER="+(code if re.fullmatch("[A-Z0-9_]{3,96}",code) else type(exc).__name__.upper()))
        sys.exit(2)
    finally:
        print("JOURNAL_MUTATION=NO PRODUCTION_MUTATION=NO RELEASE_ADMISSION=NOT_GRANTED")
