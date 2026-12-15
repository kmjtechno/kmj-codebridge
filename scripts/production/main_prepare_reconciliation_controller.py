"""Exact historical reconciliation controller. Default-off until reviewed
root enrollment of the dispatcher, this module, auth module and distinct keys.
No signing, key generation, journal writes, preparation or release admission.
"""
from contextlib import contextmanager, ExitStack
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import time

# Explicit dispatcher binding for isolated, hash-pinned production loading.
if "_dispatcher" in globals():
    for _name in ("Blocked", "require", "require_elite_root",
                  "complete_main_prepare_journal", "main_prepare_baseline",
                  "main_prepare_refs", "verify_exact_main_ci", "PROJECTS",
                  "MAIN_PREPARE_STATE", "ROOT"):
        globals()[_name] = getattr(_dispatcher, _name)
else:
    from elite_fast_release_v2 import (Blocked, require, require_elite_root,
        complete_main_prepare_journal, main_prepare_baseline, main_prepare_refs,
        verify_exact_main_ci, PROJECTS, MAIN_PREPARE_STATE, ROOT)

# Exact read-only evidence helpers from reviewed PR1676 planner; no CLI
# or former-dispatcher bootstrap. Both paths use the same fixed evidence.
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


STAGE_LOCK = Path("/run/lock/kmj-stage-root-prepare.lock")
LEDGER = "historical-disposition-" + OLD
REQUEST = "historical-reconciliation-request"

def private_directory(path):
    fd = checked_dir(path)
    try:
        require(stat.S_IMODE(os.fstat(fd).st_mode) == 0o700,
                "DISPOSITION_DIRECTORY_NOT_PRIVATE")
        return fd
    except BaseException:
        os.close(fd)
        raise

def path_identity(fd, path):
    require(ident(os.fstat(fd)) == ident(path.lstat()),
            "DISPOSITION_LOCK_IDENTITY_DRIFT")

@contextmanager
def fixed_lock(path):
    directory = checked_dir(path.parent)
    try:
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK |
                     os.O_CLOEXEC, dir_fd=directory)
        try:
            s = os.fstat(fd)
            require(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and
                    s.st_nlink == 1 and stat.S_IMODE(s.st_mode) == 0o600,
                    "DISPOSITION_RELEASE_LOCK_UNTRUSTED")
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            path_identity(fd, path)
            yield fd
            path_identity(fd, path)
        finally:
            os.close(fd)
    finally:
        os.close(directory)

def collect(state_fd, locks):
    path_identity(state_fd, MAIN_PREPARE_STATE)
    for fd, path in locks:
        path_identity(fd, path)
    scratch_absent()
    before = inventory(state_fd)
    baseline = main_prepare_baseline()
    backups = checked_dir(BACKUPS)
    try:
        journal = read(state_fd, OLD_JOURNAL, 4096)
        witness = read(backups, BASE + ".json", 4096)
        archive = read(backups, BASE + ".tar.gz", MAX_ARCHIVE, digest_only=True)
        plan = bind_plan(journal, witness, archive, baseline)
        main_prepare_refs(NEXT)
        verify_exact_main_ci(PROJECTS["main-platform"]["repo"], NEXT,
                             PROJECTS["main-platform"]["required_workflows"])
        scratch_absent()
        require(before == inventory(state_fd) and baseline == main_prepare_baseline()
                and journal == read(state_fd, OLD_JOURNAL, 4096)
                and witness == read(backups, BASE + ".json", 4096)
                and archive == read(backups, BASE + ".tar.gz", MAX_ARCHIVE,
                                    digest_only=True), "DISPOSITION_EVIDENCE_DRIFT")
        path_identity(state_fd, MAIN_PREPARE_STATE)
        for fd, path in locks:
            path_identity(fd, path)
        return plan
    finally:
        os.close(backups)

@contextmanager
def locked_plan(state_fd, candidate):
    # Dispatcher owns the already acquired state flock; both subordinate
    # locks are acquired nonblocking on their existing protected inodes.
    require_elite_root()
    require(candidate == NEXT, "DISPOSITION_FRESH_CANDIDATE_MISMATCH")
    require(stat.S_IMODE(os.fstat(state_fd).st_mode) == 0o700,
            "DISPOSITION_STATE_NOT_PRIVATE")
    path_identity(state_fd, MAIN_PREPARE_STATE)
    with fixed_lock(RELEASE_LOCK) as production, fixed_lock(STAGE_LOCK) as staging:
        locks = ((production, RELEASE_LOCK), (staging, STAGE_LOCK))
        yield lambda: collect(state_fd, locks)

def trust_from_policy(auth, policy):
    owner = bytes.fromhex(policy["ownerDerHex"])
    reviewer = bytes.fromhex(policy["reviewerDerHex"])
    auth.need(len(owner) == len(reviewer) == 44 and
              owner.startswith(auth.SPKI_PREFIX) and reviewer.startswith(auth.SPKI_PREFIX),
              "DISPOSITION_POLICY_KEY_FORMAT")
    auth.need(auth.digest(owner) == policy["ownerKeySha256"] and
              auth.digest(reviewer) == policy["reviewerKeySha256"] and owner != reviewer,
              "DISPOSITION_POLICY_KEY_PIN")
    return auth.Trust(policy["controllerSha"], policy["ownerKeySha256"],
                      policy["reviewerKeySha256"], owner, reviewer)

def verify_receipt(dfd, plan, auth, trust, *, now, uid):
    """Verify an already durable two-signature disposition, not admission.
    Expiry limits commit, not readback of the immutable historical receipt.
    """
    st = os.fstat(dfd)
    auth.need(stat.S_ISDIR(st.st_mode) and st.st_uid == uid and
              stat.S_IMODE(st.st_mode) == 0o700, "DISPOSITION_LEDGER_UNTRUSTED")
    fcntl.flock(dfd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        receipt_raw = auth._trusted_read_at(dfd, "disposition.json", uid, 8192)
        receipt = json.loads(receipt_raw, object_pairs_hook=auth.unique)
        auth.need(type(receipt) is dict and type(receipt.get("nonce")) is str and
                  auth.HEX.fullmatch(receipt["nonce"]) is not None,
                  "DISPOSITION_RECEIPT_SCHEMA")
        name = receipt["nonce"] + ".reservation"
        auth.need(set(os.listdir(dfd)) == {name, "disposition.json"},
                  "DISPOSITION_UNCERTAIN_OR_COMMITTED_LEDGER")
        reservation = auth._trusted_read_at(dfd, name, uid, 8192)
        obj = json.loads(reservation, object_pairs_hook=auth.unique)
        raw = auth.canonical(obj["authorization"])
        owner = bytes.fromhex(obj["ownerSignatureHex"])
        reviewer = bytes.fromhex(obj["reviewerSignatureHex"])
        committed = receipt.get("committedAt")
        auth.need(type(now) is int and type(committed) is int and 0 < committed <= now,
                  "DISPOSITION_COMMITTED_TIME")
        verified = auth.verify_authorization(raw, owner, reviewer, plan, trust,
                                             now=committed, used_nonces=())
        auth.need(reservation == auth._reservation_bytes(raw, owner, reviewer, plan),
                  "DISPOSITION_RESERVATION_MISMATCH")
        expected = {"schema": "kmj.historical-disposition-committed.v1",
            "disposition": "ABANDONED_NOT_PREPARED",
            "reservationSha256": auth.digest(reservation),
            "authorizationSha256": verified["authorizationSha256"],
            "planSha256": verified["planSha256"], "nonce": verified["nonce"],
            "committedAt": committed, "historicalJournalSha256": plan["historicalJournalSha256"],
            "historicalCandidate": plan["historicalCandidate"],
            "proposedFreshCandidate": plan["proposedFreshCandidate"],
            "observedProduction": plan["observedProduction"],
            "observedStaging": plan["observedStaging"],
            "historicalJournalMutation": "NOT_PERFORMED", "freshPrepare": "REQUIRED",
            "freshRestoreRollback": "REQUIRED", "releaseAdmission": "NOT_GRANTED"}
        auth.need(receipt_raw == auth.canonical(expected) + b"\n",
                  "DISPOSITION_COMMITTED_RECEIPT_MISMATCH")
        auth.need(receipt_raw == auth._trusted_read_at(dfd, "disposition.json", uid, 8192)
                  and reservation == auth._trusted_read_at(dfd, name, uid, 8192)
                  and set(os.listdir(dfd)) == {name, "disposition.json"},
                  "DISPOSITION_RECEIPT_DRIFT")
        return auth.digest(receipt_raw)
    finally:
        fcntl.flock(dfd, fcntl.LOCK_UN)

def reconcile(state_fd, candidate, auth, policy):
    with locked_plan(state_fd, candidate) as refresh, ExitStack() as stack:
        plan = refresh()
        trust = trust_from_policy(auth, policy)
        ledger = private_directory(MAIN_PREPARE_STATE / LEDGER)
        stack.callback(os.close, ledger)
        request = private_directory(ROOT / REQUEST)
        stack.callback(os.close, request)
        signed = (read(request, "authorization.json", 4096),
                  read(request, "owner.sig", 64), read(request, "reviewer.sig", 64))
        auth.reserve_authorization_under_release_locks(
            ledger, *signed, plan, trust, now=int(time.time()))
        require(refresh() == plan, "DISPOSITION_PLAN_DRIFT_AFTER_RESERVE")
        path_identity(ledger, MAIN_PREPARE_STATE / LEDGER)
        result = auth.commit_disposition_under_release_locks(
            ledger, *signed, plan, trust, now=int(time.time()))
        require(verify_receipt(ledger, plan, auth, trust, now=int(time.time()), uid=0)
                == result["receiptSha256"], "DISPOSITION_COMMIT_READBACK_FAILED")
        require(refresh() == plan, "DISPOSITION_PLAN_DRIFT_AFTER_COMMIT")
        path_identity(ledger, MAIN_PREPARE_STATE / LEDGER)
        return result

def consume(state_fd, journal_name, raw, candidate, baseline, auth, policy):
    require(journal_name == OLD_JOURNAL and sha(raw) == JOURNAL_HASH and
            candidate == NEXT and baseline == BASELINE, "DISPOSITION_FENCE_SCOPE")
    with locked_plan(state_fd, candidate) as refresh:
        plan = refresh()
        trust = trust_from_policy(auth, policy)
        ledger = private_directory(MAIN_PREPARE_STATE / LEDGER)
        try:
            digest = verify_receipt(ledger, plan, auth, trust, now=int(time.time()), uid=0)
            require(refresh() == plan, "DISPOSITION_CONSUMER_PLAN_DRIFT")
            path_identity(ledger, MAIN_PREPARE_STATE / LEDGER)
            return digest
        finally:
            os.close(ledger)
