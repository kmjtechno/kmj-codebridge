import assert from "node:assert/strict";
import test from "node:test";
import {
  REQUIRED_WORKER_ROLES,
  evaluateWorkerFleetReadiness,
  selectNonBlockingContinuation,
} from "../src/autonomous-worker-orchestrator.js";
import { evaluateWindowsDesktopQaEvidence } from "../src/windows-desktop-qa-verifier.js";

const NOW_MS = Date.parse("2026-12-19T12:00:00Z");
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function makeHealthyWorkers() {
  const map = {};
  for (const role of REQUIRED_WORKER_ROLES) {
    map[role] = {
      configured: true,
      started: true,
      restartPersisted: true,
      failureRecoveryTested: true,
      lastVerifiedReceipt: {
        taskId: `task-${role}`,
        receiptSha256: SHA_A,
        completedAt: "2026-12-19T11:30:00Z",
        leaseVerified: true,
      },
    };
  }
  return map;
}

test("Worker fleet passes only when all 8 roles have fresh receipts", () => {
  const ok = evaluateWorkerFleetReadiness(makeHealthyWorkers(), {
    nowMs: NOW_MS,
  });
  assert.equal(ok.allWorkersReady, true);
  assert.equal(ok.readyCount, 8);
  assert.deepEqual(ok.blockers, []);

  const missingCoding = makeHealthyWorkers();
  missingCoding.coding.started = false;
  const fail = evaluateWorkerFleetReadiness(missingCoding, { nowMs: NOW_MS });
  assert.equal(fail.allWorkersReady, false);
  assert.ok(fail.blockers.includes("coding:CODING_WORKER_NOT_RUNNING"));
});

test("Non-blocking continuation dispatches work while CI is pending", () => {
  const decision = selectNonBlockingContinuation({
    ciPending: true,
    availableSlots: 2,
    readyIndependentTasks: [{ id: "wave-5a" }, { id: "wave-5b" }, { id: "w3" }],
  });
  assert.equal(decision.action, "CONTINUE_INDEPENDENT_ENGINEERING");
  assert.equal(decision.passiveCiWait, false);
  assert.deepEqual(decision.dispatchedTaskIds, ["wave-5a", "wave-5b"]);
});

test("Windows desktop QA passes with verified window, diff, and consent", () => {
  const res = evaluateWindowsDesktopQaEvidence({
    appName: "KMJ Calibration Studio",
    processIdentityVerified: true,
    windowHandle: 4096,
    windowTitle: "KMJ Calibration Studio",
    crashed: false,
    screenshotSha256: SHA_A,
    referenceScreenshotSha256: SHA_B,
    pixelDiffRatio: 0.005,
    installerSigned: true,
    rollbackVersionReady: true,
    requiresHardwareRig: true,
    rigIdle: true,
    operatorConsentRecorded: true,
  });
  assert.equal(res.passed, true);
  assert.equal(res.visualRegressionPassed, true);
  assert.equal(res.hardwareGateCleared, true);
  assert.deepEqual(res.blockers, []);
});

test("Windows desktop QA fails closed on crash, diff, or busy rig", () => {
  const res = evaluateWindowsDesktopQaEvidence({
    appName: "KMJ Calibration Studio",
    processIdentityVerified: true,
    windowHandle: 4096,
    windowTitle: "KMJ Calibration Studio",
    crashed: true,
    screenshotSha256: SHA_A,
    referenceScreenshotSha256: SHA_B,
    pixelDiffRatio: 0.25,
    installerSigned: false,
    rollbackVersionReady: true,
    requiresHardwareRig: true,
    rigIdle: false,
    operatorConsentRecorded: false,
  });
  assert.equal(res.passed, false);
  assert.ok(res.blockers.includes("DESKTOP_APP_CRASH_DETECTED"));
  assert.ok(res.blockers.includes("VISUAL_REGRESSION_EXCEEDED"));
  assert.ok(res.blockers.includes("INSTALLER_SIGNATURE_UNVERIFIED"));
  assert.ok(res.blockers.includes("HARDWARE_RIG_NOT_IDLE"));
  assert.ok(res.blockers.includes("OPERATOR_CONSENT_REQUIRED"));
});
