// Fail-closed Windows Desktop Automation and Visual QA verifier (P0 #8).
// Validates process identity, approved desktop window bounds, SHA-pinned
// screenshot regression diff, crash absence, signed installer rollback
// readiness, and strict idle-rig + operator-consent gating for hardware QA.

const SHA64_RE = /^[a-f0-9]{64}$/;
const DEFAULT_MAX_DIFF_RATIO = 0.02;

export function evaluateWindowsDesktopQaEvidence(input = {}) {
  const {
    appName = "",
    processIdentityVerified = false,
    windowHandle = null,
    windowTitle = "",
    crashed = false,
    screenshotSha256 = "",
    referenceScreenshotSha256 = "",
    pixelDiffRatio = 1,
    maxAllowedDiffRatio = DEFAULT_MAX_DIFF_RATIO,
    installerSigned = false,
    rollbackVersionReady = false,
    requiresHardwareRig = false,
    rigIdle = false,
    operatorConsentRecorded = false,
  } = input;

  const blockers = [];

  if (typeof appName !== "string" || !appName.trim()) {
    blockers.push("DESKTOP_APP_UNSPECIFIED");
  }
  if (processIdentityVerified !== true) {
    blockers.push("WINDOWS_PROCESS_IDENTITY_UNVERIFIED");
  }
  if (
    !Number.isInteger(windowHandle) ||
    windowHandle <= 0 ||
    typeof windowTitle !== "string" ||
    !windowTitle.trim()
  ) {
    blockers.push("DESKTOP_WINDOW_NOT_INSPECTED");
  }
  if (crashed === true) {
    blockers.push("DESKTOP_APP_CRASH_DETECTED");
  }
  if (
    typeof screenshotSha256 !== "string" ||
    !SHA64_RE.test(screenshotSha256) ||
    typeof referenceScreenshotSha256 !== "string" ||
    !SHA64_RE.test(referenceScreenshotSha256)
  ) {
    blockers.push("SCREENSHOT_EVIDENCE_UNVERIFIED");
  } else if (
    typeof pixelDiffRatio !== "number" ||
    Number.isNaN(pixelDiffRatio) ||
    pixelDiffRatio < 0 ||
    pixelDiffRatio > maxAllowedDiffRatio
  ) {
    blockers.push("VISUAL_REGRESSION_EXCEEDED");
  }

  if (installerSigned !== true) {
    blockers.push("INSTALLER_SIGNATURE_UNVERIFIED");
  }
  if (rollbackVersionReady !== true) {
    blockers.push("INSTALLER_ROLLBACK_UNAVAILABLE");
  }

  if (requiresHardwareRig === true) {
    if (rigIdle !== true) {
      blockers.push("HARDWARE_RIG_NOT_IDLE");
    }
    if (operatorConsentRecorded !== true) {
      blockers.push("OPERATOR_CONSENT_REQUIRED");
    }
  }

  return {
    passed: blockers.length === 0,
    appName: String(appName),
    visualRegressionPassed:
      !blockers.includes("SCREENSHOT_EVIDENCE_UNVERIFIED") &&
      !blockers.includes("VISUAL_REGRESSION_EXCEEDED"),
    hardwareGateCleared:
      !requiresHardwareRig || (rigIdle === true && operatorConsentRecorded),
    blockers,
  };
}
