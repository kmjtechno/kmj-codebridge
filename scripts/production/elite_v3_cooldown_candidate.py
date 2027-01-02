"""Offline-only bounded cooldown change for the exact enrolled V3 controller."""
import hashlib

PREDECESSOR = "7444025fb6b98b459d6d9aa3d6ef4963fb764a2b59a60d129b2f036c74597ec3"
BEFORE = b'''        if state["lastCutoverAt"] and now - state["lastCutoverAt"] < COOLDOWN_SECONDS:
            return "COOLDOWN", state
'''
AFTER = b'''        cooldown = COOLDOWN_SECONDS
        requested = getattr(adapter, "requested_revision", None)
        if (state["phase"] == "live" and state["lastCutoverAt"] > 0
                and type(requested) is str and SHA.fullmatch(requested)
                and requested != state["release"]["revision"]):
            # run() already checked exact main. Keep all signer and cutover gates.
            cooldown = 300
        if state["lastCutoverAt"] and now - state["lastCutoverAt"] < cooldown:
            return "COOLDOWN", state
'''


def build_candidate(source):
    if type(source) is not bytes or hashlib.sha256(source).hexdigest() != PREDECESSOR:
        raise ValueError("V3_COOLDOWN_UNKNOWN_CONTROLLER")
    if source.count(BEFORE) != 1:
        raise ValueError("V3_COOLDOWN_ANCHOR_MISMATCH")
    result = source.replace(BEFORE, AFTER, 1)
    compile(result, "<v3-cooldown-candidate>", "exec")
    return result
