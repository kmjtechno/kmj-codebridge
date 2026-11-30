// Pure local evidence check. The native updater must supply independently
// observed process identity and protected file evidence; this function does
// not read files, grant restart permission or prove native activation.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function exactKeys(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === keys
  );
}

export function verifyWindowsDrainReceipt(request, receipt, native) {
  const result = (state) => ({
    state,
    cooperativeReceiptVerified: state === "COOPERATIVE_RECEIPT_CORRELATED",
    nativeActivationVerified: false,
    restartAuthorized: false,
  });
  if (
    !exactKeys(request, "phase,schema,token") ||
    request.schema !== 1 ||
    request.phase !== "drain" ||
    typeof request.token !== "string" ||
    !UUID.test(request.token)
  )
    return result("DRAIN_REQUEST_INVALID");
  if (
    native?.processIdentityVerified !== true ||
    native.freshObservationVerified !== true ||
    native.protectedControlFilesVerified !== true ||
    native.agentLockVerified !== true ||
    !Number.isSafeInteger(native.pid) ||
    native.pid <= 4 ||
    typeof native.agentOwner !== "string" ||
    !UUID.test(native.agentOwner)
  )
    return result("NATIVE_DRAIN_EVIDENCE_UNVERIFIED");
  if (
    !exactKeys(
      receipt,
      "agentOwner,cooperativeIdle,nativeActivationVerified,pid,schema,token",
    ) ||
    receipt.schema !== 1 ||
    receipt.token !== request.token ||
    receipt.pid !== native.pid ||
    receipt.agentOwner !== native.agentOwner ||
    receipt.cooperativeIdle !== true ||
    receipt.nativeActivationVerified !== false
  )
    return result("COOPERATIVE_RECEIPT_MISMATCH");
  return result("COOPERATIVE_RECEIPT_CORRELATED");
}
