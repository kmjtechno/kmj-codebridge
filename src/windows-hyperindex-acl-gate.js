// Fail-closed Windows HyperIndex persistence admission gate.
// Integrates verifyWindowsNtfsAclDescriptor to resolve WINDOWS_ACL_UNVERIFIED
// only when both the index directory and (if present) SQLite index file pass
// strict owner/SYSTEM-locked NTFS ACL checks without inheritance or symlinks.
import { verifyWindowsNtfsAclDescriptor } from "./windows-ntfs-acl-verify.js";

export function evaluateWindowsHyperIndexAdmission(input = {}) {
  const {
    platform = process.platform,
    directoryDescriptor = null,
    indexFileDescriptor = null,
    expectedOwnerSid = null,
    allowServiceSid = null,
    allowAdministrators = true,
  } = input;

  if (platform !== "win32") {
    return {
      supported: true,
      state: "posix_delegated",
      reason: null,
      aclVerified: false,
    };
  }

  if (!directoryDescriptor || typeof directoryDescriptor !== "object") {
    return {
      supported: false,
      state: "unavailable",
      reason: "WINDOWS_ACL_UNVERIFIED",
      aclVerified: false,
    };
  }

  const verifyOptions = {
    expectedOwnerSid,
    allowServiceSid,
    allowAdministrators,
  };

  let dirResult;
  try {
    dirResult = verifyWindowsNtfsAclDescriptor(
      directoryDescriptor,
      verifyOptions,
    );
  } catch (err) {
    return {
      supported: false,
      state: "unavailable",
      reason: err?.code ?? "WINDOWS_ACL_UNVERIFIED",
      aclVerified: false,
    };
  }

  let fileResult = null;
  if (indexFileDescriptor !== null) {
    try {
      fileResult = verifyWindowsNtfsAclDescriptor(
        indexFileDescriptor,
        verifyOptions,
      );
    } catch (err) {
      return {
        supported: false,
        state: "unavailable",
        reason: err?.code ?? "WINDOWS_ACL_UNVERIFIED",
        aclVerified: false,
      };
    }
  }

  return {
    supported: true,
    state: fileResult ? "ready" : "ready_to_initialize",
    reason: null,
    aclVerified: true,
    ownerSid: dirResult.ownerSid,
    directoryRuleCount: dirResult.ruleCount,
    indexFileRuleCount: fileResult ? fileResult.ruleCount : 0,
  };
}
