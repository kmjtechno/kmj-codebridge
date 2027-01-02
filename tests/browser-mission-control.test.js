import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  BrowserGrantRegistry,
  createBrowserGrant,
} from "../src/browser-grants.js";
import {
  BROWSER_MAX_OWNER_JOBS,
  UniversalBrowserMissionControl,
  assertBrowserResourceBudget,
} from "../src/browser-mission-control.js";

const T0 = 1_800_000_000_000;
const subject = { tenant: "t1", device: "dev1", project: "proj1" };
const PUBLIC_IPV4 = [{ address: "93.184.216.34", family: 4 }];
const HEALTHY_RESOURCES = {
  activeOwnerJobs: 2,
  freeMemoryMb: 2048,
  loadAvg1m: 1.2,
  cpuCount: 4,
};
const VALID_PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.alloc(64, 0x22),
]);
const code = (re) => (err) => re.test(err.message ?? String(err));

function createMissionControlFixture(scopes = ["read", "click", "type"]) {
  let seq = 0;
  const grantRegistry = new BrowserGrantRegistry({ now: () => T0 });
  const grant = createBrowserGrant(
    {
      ...subject,
      origin: "https://kmjtechno.com",
      scopes,
      ttlMs: 120_000,
    },
    { now: () => T0, idFactory: () => "g-mc-1" },
  );
  const grantId = grantRegistry.register(grant);
  const mc = new UniversalBrowserMissionControl({
    grantRegistry,
    now: () => T0,
    idFactory: () => `sess-${++seq}`,
  });
  return { grantRegistry, grantId, mc };
}

test("assertBrowserResourceBudget enforces local-first owner job, memory, and CPU limits", () => {
  const ok = assertBrowserResourceBudget(HEALTHY_RESOURCES);
  assert.equal(ok.allowed, true);
  assert.equal(ok.maxOwnerJobs, BROWSER_MAX_OWNER_JOBS);

  assert.throws(
    () =>
      assertBrowserResourceBudget({ ...HEALTHY_RESOURCES, activeOwnerJobs: 6 }),
    code(/BROWSER_OWNER_JOB_LIMIT_EXCEEDED/),
  );
  assert.throws(
    () =>
      assertBrowserResourceBudget({ ...HEALTHY_RESOURCES, freeMemoryMb: 128 }),
    code(/BROWSER_RESOURCE_MEMORY_LOW/),
  );
  assert.throws(
    () =>
      assertBrowserResourceBudget({
        ...HEALTHY_RESOURCES,
        loadAvg1m: 10,
        cpuCount: 4,
      }),
    code(/BROWSER_RESOURCE_CPU_PRESSURE/),
  );
});

test("UniversalBrowserMissionControl enforces max 5 parallel sessions and fail-closed planned operations", () => {
  const { grantId, mc } = createMissionControlFixture();

  const opened = [];
  for (let i = 0; i < 5; i++) {
    const res = mc.openManagedSession(
      {
        ...subject,
        grantId,
        origin: "https://kmjtechno.com",
        resolvedAddresses: PUBLIC_IPV4,
      },
      HEALTHY_RESOURCES,
    );
    opened.push(res.session.sessionId);
  }

  assert.throws(
    () =>
      mc.openManagedSession(
        {
          ...subject,
          grantId,
          origin: "https://kmjtechno.com",
          resolvedAddresses: PUBLIC_IPV4,
        },
        HEALTHY_RESOURCES,
      ),
    code(/BROWSER_SESSION_CAPACITY_REACHED/),
  );

  assert.throws(
    () =>
      mc.authorizeCatalogOperation(
        opened[0],
        "nav.goto",
        { ...subject, url: "https://kmjtechno.com/" },
        {},
        HEALTHY_RESOURCES,
      ),
    code(/BROWSER_OPERATION_PLANNED_NOT_ENABLED/),
  );

  const auth = mc.authorizeCatalogOperation(
    opened[0],
    "visual.qa_receipt",
    { ...subject, url: "https://kmjtechno.com/" },
    {},
    HEALTHY_RESOURCES,
  );
  assert.equal(auth.authorization.authorized, true);
  assert.equal(auth.receipt.operationId, "visual.qa_receipt");

  const closed = mc.closeManagedSession(opened[0], subject);
  assert.equal(closed.closed, true);

  const reopened = mc.openManagedSession(
    {
      ...subject,
      grantId,
      origin: "https://kmjtechno.com",
      resolvedAddresses: PUBLIC_IPV4,
    },
    HEALTHY_RESOURCES,
  );
  assert.equal(reopened.session.origin, "https://kmjtechno.com");
});

test("UniversalBrowserMissionControl end-to-end screenshot, diagnostics, vision, and tamper-evident catalog snapshot", () => {
  const { grantId, mc } = createMissionControlFixture();
  const pngSha = createHash("sha256").update(VALID_PNG).digest("hex");

  const action = mc.recordActionGuardCheck(
    "action.submit_form",
    {
      grantId,
      ...subject,
      url: "https://kmjtechno.com/contact",
      resolvedAddresses: PUBLIC_IPV4,
      actionId: "sub-mc-1",
      idempotencyKey: "mc-key-1",
    },
    { consentedActionId: "sub-mc-1" },
    HEALTHY_RESOURCES,
  );
  assert.equal(action.authorization.authorized, true);

  const shot = mc.recordScreenshotEvidence(
    {
      grantId,
      ...subject,
      url: "https://kmjtechno.com/dashboard",
      resolvedAddresses: PUBLIC_IPV4,
      viewport: "desktop",
      pngBytes: VALID_PNG,
      expectedSha256: pngSha,
      detectedSensitiveSelectors: ["input[name=api_key]"],
      redactedSelectors: ["input[name=api_key]"],
      redactionApplied: true,
    },
    HEALTHY_RESOURCES,
  );
  assert.equal(shot.screenshot.sha256, pngSha);
  assert.equal(shot.receipt.artifactSha256, pngSha);

  const ui = mc.recordResponsiveUiAudit(
    [
      { viewport: "desktop", sha256: pngSha, overflowPx: 0 },
      { viewport: "tablet", sha256: pngSha, overflowPx: 0 },
      { viewport: "mobile", sha256: pngSha, overflowPx: 0 },
    ],
    HEALTHY_RESOURCES,
  );
  assert.equal(ui.summary.verdict, "PASS");

  const diag = mc.recordSeoAndDiagnostics(
    {
      html: `<!doctype html><html><head><title>KMJ</title><meta name="description" content="KMJ Platform" /><meta name="robots" content="index,follow" /><meta property="og:title" content="KMJ" /><link rel="canonical" href="https://kmjtechno.com/" /><script type="application/ld+json">{"@type":"Organization"}</script></head><body><h1>KMJ</h1></body></html>`,
      pageUrl: "https://kmjtechno.com/",
      consoleEvents: [{ level: "info", text: "ready" }],
      networkRequests: [{ status: 200, resourceType: "document" }],
      webVitals: { lcpMs: 1200, cls: 0.02, ttfbMs: 180 },
    },
    HEALTHY_RESOURCES,
  );
  assert.equal(diag.seo.geoCitationReady, true);
  assert.equal(diag.diagnostics.verdict, "PASS");

  const vision = mc.prepareVisionAnalysis(
    {
      route: {
        provider: "modelfabric",
        modelId: "free-vision-v1",
        verifiedFree: true,
        free: true,
        costPerMillion: 0,
        paidFallbackAllowed: false,
        localFallbackAllowed: false,
      },
      screenshotReceipt: shot.screenshot,
      hostConsentGranted: true,
      dataConsentVerified: true,
      prompt: "Audit layout spacing and button contrast.",
    },
    HEALTHY_RESOURCES,
  );
  assert.equal(vision.request.route.provider, "modelfabric");
  assert.equal(vision.receipt.artifactSha256, pngSha);

  const snapshot = mc.getMissionControlSnapshot(subject);
  assert.equal(snapshot.catalog.total, 56);
  assert.equal(snapshot.catalog.tested, 18);
  assert.equal(snapshot.catalog.planned, 38);
  assert.equal(snapshot.grants.activeCount, 1);
  assert.equal(snapshot.receipts.chainValid, true);
  assert.equal(snapshot.receipts.count, 5);
  assert.equal(snapshot.limits.maxConcurrentSessions, 5);
  assert.equal(snapshot.limits.maxOwnerJobs, 5);
});
