"""Default-off dual-signature contract for a single historical prepare disposition.

This module has NO CLI, no key generation, no installation, no journal writes,
and no release authority. An independently reviewed enrolled Elite controller
must supply pinned, distinct owner/reviewer public keys from its trust policy,
recompute the plan under both locks and reserve the nonce durably. A valid
signature pair authorizes ONLY the proposed historical disposition, not a
prepared transaction, backup restore, release admission or production activation.
"""
from dataclasses import dataclass
import hashlib
import json
import os
import re
import subprocess

class Denied(Exception):
    pass

def need(ok, code):
    if not ok:
        raise Denied(code)

HEX = re.compile(r"[0-9a-f]{64}\Z")
SHA = re.compile(r"[0-9a-f]{40}\Z")
DOMAIN = b"KMJ-HISTORICAL-PREPARE-DISPOSITION-V1\x00"
SPKI_PREFIX = bytes.fromhex("302a300506032b6570032100")
MAX_AGE = 600
PLAN_KEYS = frozenset(("schema","disposition","historicalCandidate",
    "historicalJournalSha256","historicalArchiveSha256","historicalWitnessSha256",
    "historicalPredecessor","observedProduction","observedStaging","proposedFreshCandidate",
    "independentApproval","freshRestoreRollback","releaseAdmission"))
AUTH_KEYS = frozenset(("schema","action","planSha256","nonce","issuedAt","expiresAt",
                      "reviewedControllerSha","ownerKeySha256","reviewerKeySha256"))

def digest(data):
    return hashlib.sha256(data).hexdigest()

def canonical(obj):
    return json.dumps(obj,sort_keys=True,separators=(",",":"),ensure_ascii=True,
                      allow_nan=False).encode("ascii")

def unique(pairs):
    out={}
    for k,v in pairs:
        need(k not in out,"DISPOSITION_DUPLICATE_FIELD")
        out[k]=v
    return out

@dataclass(frozen=True)
class Trust:
    # Values must come from a separately enrolled, immutable controller policy.
    controller_sha: str
    owner_spki_sha: str
    reviewer_spki_sha: str
    owner_der: bytes
    reviewer_der: bytes

def validate_plan(plan):
    need(type(plan) is dict and set(plan)==PLAN_KEYS,"DISPOSITION_PLAN_SCHEMA")
    need(plan["schema"]=="kmj.historical-prepare-disposition-plan.v1" and
         plan["disposition"]=="PROPOSE_ABANDONED_NOT_PREPARED" and
         plan["independentApproval"]=="REQUIRED" and
         plan["freshRestoreRollback"]=="REQUIRED" and
         plan["releaseAdmission"]=="NOT_GRANTED","DISPOSITION_PLAN_SCOPE")
    for field in ("historicalCandidate","observedStaging","proposedFreshCandidate"):
        need(type(plan[field]) is str and SHA.fullmatch(plan[field]) is not None,"DISPOSITION_PLAN_SHA")
    for field in ("historicalJournalSha256","historicalArchiveSha256","historicalWitnessSha256"):
        need(type(plan[field]) is str and HEX.fullmatch(plan[field]) is not None,"DISPOSITION_PLAN_DIGEST")
    for field in ("historicalPredecessor","observedProduction"):
        need(type(plan[field]) is str and re.fullmatch(r"platform-[0-9a-f]{12}",plan[field]) is not None,
             "DISPOSITION_PLAN_BASELINE")
    need(plan["historicalCandidate"]!=plan["proposedFreshCandidate"],"DISPOSITION_SAME_CANDIDATE")

def verify_ed25519(der,signature,message):
    # memfd files avoid writing key or receipt bytes to a mutable external path.
    need(type(der) is bytes and len(der)==44 and der.startswith(SPKI_PREFIX),
         "DISPOSITION_INVALID_ED25519_SPKI")
    need(type(signature) is bytes and len(signature)==64,"DISPOSITION_SIGNATURE_SIZE")
    fds=[]
    try:
        for name,data in (("key",der),("signature",signature),("message",message)):
            fd=os.memfd_create("kmj-disposition-"+name,os.MFD_CLOEXEC)
            fds.append(fd)
            need(os.write(fd,data)==len(data),"DISPOSITION_FD_SHORT_WRITE")
            os.lseek(fd,0,os.SEEK_SET)
        paths=["/proc/self/fd/"+str(fd) for fd in fds]
        result=subprocess.run(["/usr/bin/openssl","pkeyutl","-verify","-pubin",
            "-keyform","DER","-inkey",paths[0],"-sigfile",paths[1],
            "-rawin","-in",paths[2]],pass_fds=tuple(fds),capture_output=True,
            env={"PATH":"/usr/bin:/bin","LANG":"C","LC_ALL":"C"},timeout=10,check=False)
        need(result.returncode==0,"DISPOSITION_SIGNATURE_INVALID")
    finally:
        for fd in fds: os.close(fd)

def verify_authorization(raw,owner_sig,reviewer_sig,plan,trust,*,now,used_nonces):
    need(type(trust) is Trust,"DISPOSITION_TRUST_NOT_ENROLLED")
    need(type(now) is int and now>0,"DISPOSITION_CLOCK_UNVERIFIED")
    validate_plan(plan)
    need(type(raw) is bytes and 0<len(raw)<=4096,"DISPOSITION_AUTH_SIZE")
    try:
        obj=json.loads(raw.decode("ascii"),object_pairs_hook=unique)
    except (UnicodeError,ValueError) as exc:
        raise Denied("DISPOSITION_AUTH_ENCODING") from exc
    need(type(obj) is dict and set(obj)==AUTH_KEYS and raw==canonical(obj),
         "DISPOSITION_AUTH_SCHEMA")
    need(obj["schema"]=="kmj.historical-prepare-authorization.v1" and
         obj["action"]=="ABANDON_HISTORICAL_NOT_PREPARED",
         "DISPOSITION_AUTH_SCOPE")
    need(obj["planSha256"]==digest(canonical(plan)),"DISPOSITION_PLAN_DRIFT")
    need(type(trust.controller_sha) is str and SHA.fullmatch(trust.controller_sha) is not None and
         obj["reviewedControllerSha"]==trust.controller_sha,"DISPOSITION_CONTROLLER_DRIFT")
    for expected,der,field in ((trust.owner_spki_sha,trust.owner_der,"ownerKeySha256"),
                               (trust.reviewer_spki_sha,trust.reviewer_der,"reviewerKeySha256")):
        need(type(expected) is str and HEX.fullmatch(expected) is not None and
             type(der) is bytes and digest(der)==expected and obj[field]==expected,
             "DISPOSITION_KEY_PIN_MISMATCH")
    need(trust.owner_spki_sha!=trust.reviewer_spki_sha,"DISPOSITION_REVIEWER_NOT_INDEPENDENT")
    issued,expires=obj["issuedAt"],obj["expiresAt"]
    need(type(issued) is int and type(expires) is int and
         0<issued<=now<expires and 0<expires-issued<=MAX_AGE,"DISPOSITION_AUTH_EXPIRED")
    nonce=obj["nonce"]
    need(type(nonce) is str and HEX.fullmatch(nonce) is not None,"DISPOSITION_NONCE_INVALID")
    need(nonce not in used_nonces,"DISPOSITION_REPLAY")
    message=DOMAIN+raw
    verify_ed25519(trust.owner_der,owner_sig,message)
    verify_ed25519(trust.reviewer_der,reviewer_sig,message)
    # A verification result is not a reservation. Caller must reserve under
    # the same release locks and recheck plan, time and nonce before recording.
    return {"authorizationSha256":digest(raw),"planSha256":obj["planSha256"],
            "nonce":nonce,"expiresAt":expires,"scope":"HISTORICAL_DISPOSITION_ONLY",
            "reservation":"NOT_PERFORMED","freshPrepare":"REQUIRED",
            "releaseAdmission":"NOT_GRANTED"}
