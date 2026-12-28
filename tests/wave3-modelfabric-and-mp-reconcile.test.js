import test from "node:test";
import assert from "node:assert/strict";
import {
  ADMISSION_REASON_CODES,
  buildZeroCostFallbackChain,
  classifyModelFabricAdmission,
} from "../src/modelfabric-admission-diagnostics.js";
import {
  EXPECTED_READBACK_SCHEMA,
  RECONCILE_ACTIONS,
  REQUIRED_RECEIPT_KEYS,
  analyzeMainPlatformReadback,
} from "../src/main-platform-baseline-reconcile.js";

test("classifyModelFabricAdmission rejects non-KMJ origin", () => {
  const res = classifyModelFabricAdmission({
    endpointUrl: "https://evil.example/v1/models",
    tokenPresent: true,
    statusCode: 200,
    bodyText: "{}",
  });
  assert.equal(res.admitted, false);
  assert.equal(res.reasonCode, ADMISSION_REASON_CODES.INVALID_ENDPOINT_ORIGIN);
});

test("classifyModelFabricAdmission reports token and HTTP errors", () => {
  assert.equal(
    classifyModelFabricAdmission({ tokenPresent: false }).reasonCode,
    ADMISSION_REASON_CODES.TOKEN_NOT_CONFIGURED,
  );
  assert.equal(
    classifyModelFabricAdmission({ tokenPresent: true, timedOut: true })
      .reasonCode,
    ADMISSION_REASON_CODES.NETWORK_TIMEOUT,
  );
  assert.equal(
    classifyModelFabricAdmission({ tokenPresent: true, statusCode: 401 })
      .reasonCode,
    ADMISSION_REASON_CODES.HTTP_UNAUTHORIZED,
  );
  assert.equal(
    classifyModelFabricAdmission({ tokenPresent: true, statusCode: 403 })
      .reasonCode,
    ADMISSION_REASON_CODES.HTTP_FORBIDDEN,
  );
  assert.equal(
    classifyModelFabricAdmission({ tokenPresent: true, statusCode: 404 })
      .reasonCode,
    ADMISSION_REASON_CODES.HTTP_NOT_FOUND,
  );
  assert.equal(
    classifyModelFabricAdmission({ tokenPresent: true, statusCode: 502 })
      .reasonCode,
    ADMISSION_REASON_CODES.HTTP_UPSTREAM_ERROR,
  );
});

test("classifyModelFabricAdmission filters strict-free fallback", () => {
  const bodyText = JSON.stringify({
    models: [
      { id: "paid-pro", tier: "paid", paid: true, priority: 1 },
      { id: "free-offline", tier: "free", available: false, priority: 1 },
      { id: "free-beta", tier: "free", priority: 20 },
      { id: "free-alpha", free: true, priority: 10 },
      { id: "free-alpha", free: true, priority: 5 },
      { id: "zero-cost-gamma", cost: 0, priority: 15 },
    ],
  });
  const res = classifyModelFabricAdmission({
    tokenPresent: true,
    statusCode: 200,
    bodyText,
  });
  assert.equal(res.admitted, true);
  assert.equal(res.reasonCode, ADMISSION_REASON_CODES.FREE_ADMISSION_VERIFIED);
  assert.deepEqual(res.freeModelIds, [
    "free-alpha",
    "zero-cost-gamma",
    "free-beta",
  ]);
  assert.equal(res.secretFree, true);
});

test("classifyModelFabricAdmission accepts strict-free modelfabric-auto envelope", () => {
  const bodyText = JSON.stringify({
    object: "list",
    data: [
      {
        id: "modelfabric-auto",
        object: "model",
        owned_by: "kmj-modelfabric",
      },
    ],
    modelfabric: {
      status: "ROUTE_AVAILABLE",
      routes: 2,
      scope: "private-source-coding",
      policy: "default",
      free_routes: 2,
    },
  });
  const res = classifyModelFabricAdmission({
    tokenPresent: true,
    statusCode: 200,
    bodyText,
  });
  assert.equal(res.admitted, true);
  assert.equal(res.reasonCode, ADMISSION_REASON_CODES.FREE_ADMISSION_VERIFIED);
  assert.deepEqual(res.freeModelIds, ["modelfabric-auto"]);
  assert.equal(res.secretFree, true);
});

test("classifyModelFabricAdmission fails closed on partial or unavailable envelope", () => {
  const mixed = classifyModelFabricAdmission({
    tokenPresent: true,
    statusCode: 200,
    bodyText: JSON.stringify({
      data: [{ id: "modelfabric-auto", owned_by: "kmj-modelfabric" }],
      modelfabric: {
        status: "ROUTE_AVAILABLE",
        routes: 2,
        free_routes: 1,
      },
    }),
  });
  assert.equal(mixed.admitted, false);
  assert.equal(
    mixed.reasonCode,
    ADMISSION_REASON_CODES.NO_VERIFIED_FREE_MODELS,
  );

  const unavailable = classifyModelFabricAdmission({
    tokenPresent: true,
    statusCode: 200,
    bodyText: JSON.stringify({
      data: [{ id: "modelfabric-auto", owned_by: "kmj-modelfabric" }],
      modelfabric: {
        status: "NO_ROUTE",
        routes: 2,
        free_routes: 2,
      },
    }),
  });
  assert.equal(unavailable.admitted, false);
  assert.equal(
    unavailable.reasonCode,
    ADMISSION_REASON_CODES.NO_VERIFIED_FREE_MODELS,
  );
});

test("classifyModelFabricAdmission handles bad JSON and empty list", () => {
  assert.equal(
    classifyModelFabricAdmission({
      tokenPresent: true,
      statusCode: 200,
      bodyText: "not-json",
    }).reasonCode,
    ADMISSION_REASON_CODES.INVALID_CATALOG_JSON,
  );
  assert.equal(
    classifyModelFabricAdmission({
      tokenPresent: true,
      statusCode: 200,
      bodyText: JSON.stringify({ models: [{ id: "paid-only", paid: true }] }),
    }).reasonCode,
    ADMISSION_REASON_CODES.NO_VERIFIED_FREE_MODELS,
  );
  assert.deepEqual(buildZeroCostFallbackChain(null), []);
});

test("analyzeMainPlatformReadback detects drift and missing dir", () => {
  const liveSnapshot = {
    schema: EXPECTED_READBACK_SCHEMA,
    activationAuthorized: false,
    approvalStatus: "APPROVED_RELEASE_ALREADY_LIVE",
    approvedSha: "3b0736e621a483ae1d1627bc0ed2357246e3cfdb",
    liveRelease: "platform-3b0736e621a4",
    expectedCurrentRelease: "platform-b5ab4e1f0d03",
    receipts: Object.fromEntries(
      REQUIRED_RECEIPT_KEYS.map((k) => [
        k,
        { status: "MISSING_OR_UNTRUSTED", ageSeconds: null },
      ]),
    ),
  };

  const plan = analyzeMainPlatformReadback(liveSnapshot, {
    publicRefreshActiveState: "failed",
    receiptRefreshVerified: false,
    lastRefreshError:
      "FileNotFoundError: '/opt/kmj-main-platform-receipt-readback'",
  });

  assert.equal(plan.readyForActivation, false);
  assert.equal(plan.securityBypass, false);
  assert.equal(plan.baselineDrift, true);
  assert.equal(plan.alreadyLiveWithDrift, true);
  assert.equal(plan.readbackDirMissing, true);
  assert.equal(plan.missingReceipts.length, 6);
  assert.deepEqual(
    plan.actions.map((a) => a.action),
    [
      RECONCILE_ACTIONS.REPIN_PREDECESSOR_BASELINE,
      RECONCILE_ACTIONS.PROVISION_READBACK_DIR,
      RECONCILE_ACTIONS.REFRESH_PUBLIC_RECEIPTS,
      RECONCILE_ACTIONS.REFRESH_RECOVERY_RECEIPTS,
      RECONCILE_ACTIONS.VERIFY_ADMISSION_READY,
    ],
  );
});

test("analyzeMainPlatformReadback approves clean state", () => {
  assert.throws(
    () => analyzeMainPlatformReadback({ schema: "wrong.v0" }),
    /Unsupported readback schema/,
  );

  const healthy = {
    schema: EXPECTED_READBACK_SCHEMA,
    activationAuthorized: true,
    approvalStatus: "APPROVED",
    approvedSha: "3b0736e621a483ae1d1627bc0ed2357246e3cfdb",
    liveRelease: "platform-3b0736e621a4",
    expectedCurrentRelease: "platform-3b0736e621a4",
    receipts: Object.fromEntries(
      REQUIRED_RECEIPT_KEYS.map((k) => [
        k,
        { status: "FRESH", ageSeconds: 12 },
      ]),
    ),
  };

  const plan = analyzeMainPlatformReadback(healthy, {
    publicRefreshActiveState: "inactive",
    receiptRefreshVerified: true,
  });
  assert.equal(plan.readyForActivation, true);
  assert.equal(plan.actions.length, 0);
});
