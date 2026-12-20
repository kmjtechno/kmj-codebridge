// Fail-closed Windows NTFS ACL and process-identity correlation verifiers.
// Source-only pure verification logic: never mutates ACLs, reads secrets, or
// restarts services. Native PowerShell / Win32 wrappers supply observed host
// descriptors; any missing, inherited, or foreign-principal entry fails closed.
import path from "node:path";

const SID_RE = /^S-1-5-(?:18|19|20|32-\d+|21-\d+-\d+-\d+-\d+|80(?:-\d+){5})$/;
const SHA40_RE = /^[a-f0-9]{40}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const FORBIDDEN_SIDS = new Set([
  "S-1-1-0", // Everyone
  "S-1-5-7", // Anonymous Logon
  "S-1-5-11", // Authenticated Users
  "S-1-5-32-545", // BUILTIN\Users
  "S-1-5-32-546", // BUILTIN\Guests
]);

const DEFAULT_SYSTEM_SIDS = new Set([
  "S-1-5-18", // NT AUTHORITY\SYSTEM
  "S-1-5-32-544", // BUILTIN\Administrators
]);

function exactWindowsPath(value) {
  if (
    typeof value !== "string" ||
    value.length < 4 ||
    value.length > 260 ||
    !/^[A-Za-z]:\\/.test(value) ||
    value.includes("/") ||
    /[<>:"|?*\u0000-\u001f]/.test(value.slice(2)) ||
    value.split("\\").some((part) => part === "." || part === "..")
  ) {
    return false;
  }
  return path.win32.normalize(value) === value;
}

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

export function verifyWindowsNtfsAclDescriptor(descriptor, options = {}) {
  if (
    !descriptor ||
    typeof descriptor !== "object" ||
    Array.isArray(descriptor)
  ) {
    fail("WINDOWS_ACL_UNVERIFIED");
  }
  const {
    expectedOwnerSid,
    allowServiceSid = null,
    allowAdministrators = true,
  } = options;

  if (typeof expectedOwnerSid !== "string" || !SID_RE.test(expectedOwnerSid)) {
    fail("WINDOWS_ACL_UNVERIFIED");
  }
  if (
    allowServiceSid !== null &&
    (typeof allowServiceSid !== "string" || !SID_RE.test(allowServiceSid))
  ) {
    fail("WINDOWS_ACL_UNVERIFIED");
  }

  if (
    descriptor.isReparsePoint !== false ||
    descriptor.isSymbolicLink !== false ||
    descriptor.areAccessRulesProtected !== true ||
    !Number.isInteger(descriptor.hardLinkCount) ||
    descriptor.hardLinkCount !== 1
  ) {
    fail("WINDOWS_ACL_UNVERIFIED");
  }

  const allowedOwners = new Set([expectedOwnerSid, "S-1-5-18"]);
  if (allowServiceSid) {
    allowedOwners.add(allowServiceSid);
  }
  if (
    typeof descriptor.ownerSid !== "string" ||
    !allowedOwners.has(descriptor.ownerSid)
  ) {
    fail("WINDOWS_ACL_UNVERIFIED");
  }

  if (
    !Array.isArray(descriptor.accessRules) ||
    descriptor.accessRules.length === 0
  ) {
    fail("WINDOWS_ACL_UNVERIFIED");
  }

  const allowedPrincipals = new Set([expectedOwnerSid, "S-1-5-18"]);
  if (allowAdministrators) {
    allowedPrincipals.add("S-1-5-32-544");
  }
  if (allowServiceSid) {
    allowedPrincipals.add(allowServiceSid);
  }

  let ownerRuleSeen = false;
  for (const rule of descriptor.accessRules) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      fail("WINDOWS_ACL_UNVERIFIED");
    }
    const sid = rule.sid;
    if (typeof sid !== "string" || FORBIDDEN_SIDS.has(sid)) {
      fail("WINDOWS_ACL_UNVERIFIED");
    }
    if (rule.isInherited !== false) {
      fail("WINDOWS_ACL_UNVERIFIED");
    }
    const ruleType = String(rule.type ?? "").toLowerCase();
    if (ruleType !== "allow" && ruleType !== "deny") {
      fail("WINDOWS_ACL_UNVERIFIED");
    }
    if (ruleType === "allow" && !allowedPrincipals.has(sid)) {
      fail("WINDOWS_ACL_UNVERIFIED");
    }
    if (ruleType === "allow" && sid === expectedOwnerSid) {
      ownerRuleSeen = true;
    }
  }

  if (!ownerRuleSeen && !DEFAULT_SYSTEM_SIDS.has(expectedOwnerSid)) {
    fail("WINDOWS_ACL_UNVERIFIED");
  }

  return {
    verified: true,
    ownerSid: descriptor.ownerSid,
    ruleCount: descriptor.accessRules.length,
    inheritanceDisabled: true,
  };
}

export function verifyWindowsProcessIdentityCorrelation(observed, expected) {
  if (
    !observed ||
    typeof observed !== "object" ||
    Array.isArray(observed) ||
    !expected ||
    typeof expected !== "object" ||
    Array.isArray(expected)
  ) {
    fail("WINDOWS_PROCESS_IDENTITY_UNVERIFIED");
  }

  if (
    !Number.isInteger(observed.pid) ||
    observed.pid <= 0 ||
    typeof observed.creationTimeIso !== "string" ||
    !ISO_RE.test(observed.creationTimeIso) ||
    typeof observed.ownerSid !== "string" ||
    !SID_RE.test(observed.ownerSid) ||
    !exactWindowsPath(observed.executablePath) ||
    !observed.executablePath.toLowerCase().endsWith(".exe") ||
    !exactWindowsPath(observed.configPath) ||
    !SHA40_RE.test(observed.runningRevision ?? "") ||
    !SHA40_RE.test(expected.supervisorReleaseMarkerRevision ?? "")
  ) {
    fail("WINDOWS_PROCESS_IDENTITY_UNVERIFIED");
  }

  if (
    observed.ownerSid !== expected.ownerSid ||
    observed.executablePath.toLowerCase() !==
      String(expected.executablePath ?? "").toLowerCase() ||
    observed.configPath.toLowerCase() !==
      String(expected.configPath ?? "").toLowerCase()
  ) {
    fail("WINDOWS_PROCESS_IDENTITY_UNVERIFIED");
  }

  if (
    observed.runningRevision !== expected.supervisorReleaseMarkerRevision ||
    (expected.servicePid !== undefined && observed.pid !== expected.servicePid)
  ) {
    fail("WINDOWS_PROCESS_IDENTITY_NOT_CORRELATED");
  }

  return {
    verified: true,
    correlated: true,
    pid: observed.pid,
    revision: observed.runningRevision,
  };
}
