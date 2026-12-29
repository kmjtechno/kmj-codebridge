import test from "node:test";
import assert from "node:assert/strict";
import { ELITE_CORE_DIAGNOSTIC_UNITS } from "../src/elite-server-diagnostics.js";
import {
  buildSafeProductDebugResponse,
  validateEliteServerDiagnosticsReceipt,
} from "../src/elite-diagnostics-tool.js";

test("validateEliteServerDiagnosticsReceipt strips unexpected fields and preserves allowed keys", () => {
  const coreServices = {};
  for (const key of Object.keys(ELITE_CORE_DIAGNOSTIC_UNITS)) {
    coreServices[key] = {
      installed: true,
      activeState: "active",
      subState: "running",
      result: "success",
      execMainStatus: "0",
      leakedSecret: "should-be-stripped",
    };
  }
  const clean = validateEliteServerDiagnosticsReceipt({
    schema: "KMJ_ELITE_SERVER_DIAGNOSTICS_V1",
    mode: "READ_ONLY",
    secretFree: true,
    rawEnvDump: "should-be-stripped",
    failedUnits: {
      inspected: true,
      failedUnitsCount: 1,
      failedUnits: ["kmj-freellmapi.service", "../bad/unit"],
      truncated: false,
    },
    coreServices,
    productionContinuity: {
      currentRelease: "platform-41e8f09cdb33",
      storageIsSharedSymlink: true,
      envPresent: true,
      envModeSafe: true,
      publicIndexReadableByWwwData: true,
      envBlockedForWwwData: true,
      posixTestUsesGnu: true,
      ready: true,
      blockers: [],
      extraPath: "/etc/secret",
    },
    productionReleaseApprovedByThisCheck: true,
  });

  assert.equal(clean.schema, "KMJ_ELITE_SERVER_DIAGNOSTICS_V1");
  assert.equal(clean.productionReleaseApprovedByThisCheck, false);
  assert.equal("rawEnvDump" in clean, false);
  assert.equal("extraPath" in clean.productionContinuity, false);
  assert.deepEqual(clean.failedUnits.failedUnits, ["kmj-freellmapi.service"]);
  assert.equal(clean.coreServices.codebridgeDev.activeState, "active");
  assert.equal("leakedSecret" in clean.coreServices.codebridgeDev, false);
});

test("validateEliteServerDiagnosticsReceipt rejects invalid schema or non-read-only receipt", () => {
  assert.throws(
    () =>
      validateEliteServerDiagnosticsReceipt({
        schema: "OTHER",
        mode: "READ_ONLY",
        secretFree: true,
      }),
    /SUPERVISOR_DIAGNOSTICS_RECEIPT_INVALID/,
  );
  assert.throws(
    () =>
      validateEliteServerDiagnosticsReceipt({
        schema: "KMJ_ELITE_SERVER_DIAGNOSTICS_V1",
        mode: "MUTATING",
        secretFree: true,
      }),
    /SUPERVISOR_DIAGNOSTICS_RECEIPT_INVALID/,
  );
});

test("buildSafeProductDebugResponse enforces fail-closed product dev debug invariants", () => {
  const res = buildSafeProductDebugResponse("kmj-main-platform", {
    includeLogs: true,
    isolatedGate: "ui_check",
  });
  assert.equal(res.schema, "KMJ_PRODUCT_DEV_DEBUG_PLAN_V1");
  assert.equal(res.productId, "kmj-main-platform");
  assert.equal(res.mode, "DEV_DIAGNOSTIC_ONLY");
  assert.equal(res.isolatedWorktreeRequired, true);
  assert.equal(res.selectedGate, "ui_check");
  assert.equal(res.productionMutationAllowed, false);
  assert.equal(res.secretAccessAllowed, false);
});
