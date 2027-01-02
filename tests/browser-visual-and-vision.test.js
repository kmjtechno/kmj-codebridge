import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  BrowserGrantRegistry,
  createBrowserGrant,
} from "../src/browser-grants.js";
import {
  assertVerifiedFreeModelFabricRoute,
  authorizeScreenshotDelivery,
  buildVisionAnalysisRequest,
  summarizeResponsiveUiEvidence,
  validateUiFixDraft,
  verifyFixRetestReceipt,
  verifyPngEvidence,
} from "../src/browser-visual-and-vision.js";

const T0 = 1_800_000_000_000;
const subject = { tenant: "t1", device: "dev1", project: "proj1" };
const PUBLIC_IPV4 = [{ address: "93.184.216.34", family: 4 }];
const VALID_PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.alloc(48, 0x42),
]);
const VALID_SHA = createHash("sha256").update(VALID_PNG).digest("hex");
const FREE_ROUTE = {
  provider: "modelfabric",
  modelId: "google/gemini-2.0-flash-exp:free",
  verifiedFree: true,
  free: true,
  costPerMillion: 0,
  paidFallbackAllowed: false,
  localFallbackAllowed: false,
};
const code = (re) => (err) => re.test(err.message ?? String(err));

function setupGrant() {
  const grantRegistry = new BrowserGrantRegistry({ now: () => T0 });
  const grant = createBrowserGrant(
    {
      ...subject,
      origin: "https://kmjtechno.com",
      scopes: ["read"],
      ttlMs: 60_000,
    },
    { now: () => T0, idFactory: () => "g-shot-1" },
  );
  const grantId = grantRegistry.register(grant);
  return { grantRegistry, grantId };
}

test("authorizeScreenshotDelivery enforces trusted grants, sensitive redaction, SSRF, and PNG integrity", () => {
  const { grantRegistry, grantId } = setupGrant();

  assert.throws(
    () =>
      authorizeScreenshotDelivery({
        grantRegistry,
        grantId,
        ...subject,
        url: "https://kmjtechno.com/login",
        resolvedAddresses: PUBLIC_IPV4,
        viewport: "desktop",
        pngBytes: VALID_PNG,
        detectedSensitiveSelectors: ["input[type=password]"],
        redactedSelectors: [],
        redactionApplied: false,
      }),
    code(/BROWSER_SCREENSHOT_REDACTION_REQUIRED/),
  );

  assert.throws(
    () => verifyPngEvidence(Buffer.alloc(64, 0x00)),
    code(/BROWSER_SCREENSHOT_PNG_MAGIC_INVALID/),
  );

  assert.throws(
    () =>
      authorizeScreenshotDelivery({
        grantRegistry,
        grantId,
        ...subject,
        url: "https://kmjtechno.com/",
        resolvedAddresses: [{ address: "127.0.0.1", family: 4 }],
        pngBytes: VALID_PNG,
      }),
    code(/BROWSER_GRANT_ADDRESS_REJECTED/),
  );

  const receipt = authorizeScreenshotDelivery({
    grantRegistry,
    grantId,
    ...subject,
    url: "https://kmjtechno.com/login",
    resolvedAddresses: PUBLIC_IPV4,
    viewport: "mobile",
    pngBytes: VALID_PNG,
    expectedSha256: VALID_SHA,
    detectedSensitiveSelectors: ["input[type=password]"],
    redactedSelectors: ["input[type=password]"],
    redactionApplied: true,
    now: () => T0,
  });
  assert.equal(receipt.authorized, true);
  assert.equal(receipt.sha256, VALID_SHA);
  assert.equal(receipt.redactionApplied, true);
  assert.equal(receipt.base64, null);

  // ModelFabric vision requires verified-free route, explicit consent, and redacted receipt.
  assert.throws(
    () =>
      assertVerifiedFreeModelFabricRoute({ ...FREE_ROUTE, provider: "openai" }),
    code(/BROWSER_VISION_MODELFABRIC_ONLY/),
  );
  assert.throws(
    () =>
      assertVerifiedFreeModelFabricRoute({
        ...FREE_ROUTE,
        paidFallbackAllowed: true,
      }),
    code(/BROWSER_VISION_PAID_FALLBACK_FORBIDDEN/),
  );
  assert.throws(
    () =>
      buildVisionAnalysisRequest({
        route: FREE_ROUTE,
        screenshotReceipt: receipt,
        hostConsentGranted: true,
        dataConsentVerified: false,
        prompt: "Check mobile alignment",
      }),
    code(/BROWSER_VISION_CONSENT_REQUIRED/),
  );

  const req = buildVisionAnalysisRequest({
    route: FREE_ROUTE,
    screenshotReceipt: receipt,
    hostConsentGranted: true,
    dataConsentVerified: true,
    prompt: "Check mobile alignment",
  });
  assert.equal(req.route.provider, "modelfabric");
  assert.equal(req.dataConsentVerified, true);
});

test("summarizeResponsiveUiEvidence, validateUiFixDraft, and verifyFixRetestReceipt enforce safe UI repair", () => {
  const passSummary = summarizeResponsiveUiEvidence([
    { viewport: "desktop", sha256: VALID_SHA, overflowPx: 0 },
    { viewport: "tablet", sha256: VALID_SHA, overflowPx: 1 },
    { viewport: "mobile", sha256: VALID_SHA, overflowPx: 0 },
  ]);
  assert.equal(passSummary.verdict, "PASS");
  assert.equal(passSummary.completeMatrix, true);

  const failSummary = summarizeResponsiveUiEvidence([
    {
      viewport: "mobile",
      sha256: VALID_SHA,
      overflowPx: 24,
      clippedControls: 2,
    },
  ]);
  assert.equal(failSummary.verdict, "FAIL");
  assert.ok(failSummary.failures.includes("mobile:horizontal_overflow_24px"));

  assert.throws(
    () =>
      validateUiFixDraft({
        targetPath: ".github/workflows/ci.yml",
        summary: "Attempt workflow edit",
      }),
    code(/BROWSER_VISION_FIX_PATH_FORBIDDEN/),
  );
  const draft = validateUiFixDraft({
    targetPath: "public/css/hero.css",
    summary: "Fix mobile horizontal overflow on hero CTA container",
  });
  assert.equal(draft.allowed, true);

  const retest = verifyFixRetestReceipt({
    beforeSummary: failSummary,
    afterSummary: passSummary,
  });
  assert.equal(retest.verdict, "VERIFIED_FIXED");
  assert.equal(retest.passed, true);
});
