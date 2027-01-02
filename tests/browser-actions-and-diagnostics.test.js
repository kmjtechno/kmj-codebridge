import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  BrowserGrantRegistry,
  createBrowserGrant,
} from "../src/browser-grants.js";
import {
  ScopedBrowserActionGuard,
  extractSeoGeoDiagnostics,
  summarizeConsoleAndNetworkDiagnostics,
  verifySandboxedDownload,
} from "../src/browser-actions-and-diagnostics.js";

const T0 = 1_800_000_000_000;
const subject = { tenant: "t1", device: "dev1", project: "proj1" };
const PUBLIC_IPV4 = [{ address: "93.184.216.34", family: 4 }];
const code = (re) => (err) => re.test(err.message ?? String(err));

function setupGuard(scopes = ["read", "click", "type"]) {
  const grantRegistry = new BrowserGrantRegistry({ now: () => T0 });
  const grant = createBrowserGrant(
    {
      ...subject,
      origin: "https://kmjtechno.com",
      scopes,
      ttlMs: 60_000,
    },
    { now: () => T0, idFactory: () => "g-act-1" },
  );
  const grantId = grantRegistry.register(grant);
  const guard = new ScopedBrowserActionGuard({
    grantRegistry,
    now: () => T0,
  });
  return { grantRegistry, grantId, guard };
}

test("ScopedBrowserActionGuard enforces explicit scopes, credential refusal, and duplicate submit protection", () => {
  const { grantId, guard } = setupGuard(["read"]);

  assert.throws(
    () =>
      guard.authorizeAction("action.click", {
        grantId,
        ...subject,
        url: "https://kmjtechno.com/products",
      }),
    code(/BROWSER_GRANT_ACTION_NOT_ALLOWED/),
  );

  const full = setupGuard(["read", "click", "type"]);

  assert.throws(
    () =>
      full.guard.authorizeAction("action.type", {
        grantId: full.grantId,
        ...subject,
        url: "https://kmjtechno.com/login",
        selector: "#password",
        inputType: "password",
        text: "hello",
      }),
    code(/BROWSER_CREDENTIAL_INPUT_FORBIDDEN/),
  );

  assert.throws(
    () =>
      full.guard.authorizeAction("action.type", {
        grantId: full.grantId,
        ...subject,
        url: "https://kmjtechno.com/search",
        selector: "#q",
        text: ["Bearer", "synthetic_test_fixture_123456"].join(" "),
      }),
    code(/BROWSER_SECRET_VALUE_FORBIDDEN/),
  );

  assert.throws(
    () =>
      full.guard.authorizeAction("nav.goto", {
        grantId: full.grantId,
        ...subject,
        url: "https://kmjtechno.com/go",
        finalUrl: "https://evil.example.com/phish",
      }),
    code(/BROWSER_GRANT_REDIRECT_OFF_ORIGIN/),
  );

  assert.throws(
    () =>
      full.guard.authorizeAction("action.submit_form", {
        grantId: full.grantId,
        ...subject,
        url: "https://kmjtechno.com/contact",
        actionId: "submit-1",
        idempotencyKey: "contact-req-001",
      }),
    code(/BROWSER_GRANT_CONSENT_REQUIRED/),
  );

  const first = full.guard.authorizeAction(
    "action.submit_form",
    {
      grantId: full.grantId,
      ...subject,
      url: "https://kmjtechno.com/contact",
      resolvedAddresses: PUBLIC_IPV4,
      actionId: "submit-1",
      idempotencyKey: "contact-req-001",
    },
    { consentedActionId: "submit-1" },
  );
  assert.equal(first.authorized, true);

  assert.throws(
    () =>
      full.guard.authorizeAction(
        "action.submit_form",
        {
          grantId: full.grantId,
          ...subject,
          url: "https://kmjtechno.com/contact",
          actionId: "submit-2",
          idempotencyKey: "contact-req-001",
        },
        { consentedActionId: "submit-2" },
      ),
    code(/BROWSER_DUPLICATE_FORM_SUBMIT_BLOCKED/),
  );
});

test("verifySandboxedDownload, extractSeoGeoDiagnostics, and summarizeConsoleAndNetworkDiagnostics work safely", () => {
  const payload = Buffer.from("kmj-report-v1", "utf8");
  const sha = createHash("sha256").update(payload).digest("hex");

  assert.throws(
    () =>
      verifySandboxedDownload({
        sandboxRoot: "/tmp/sandbox",
        filename: "../escape.txt",
        bytes: payload,
      }),
    code(/BROWSER_DOWNLOAD_FILENAME_INVALID/),
  );

  const verified = verifySandboxedDownload({
    sandboxRoot: "/tmp/sandbox",
    filename: "report-02012027.csv",
    bytes: payload,
    expectedSha256: sha,
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.sha256, sha);

  const html = `<!doctype html>
  <html><head>
    <title>KMJ TECHNO Platform</title>
    <meta name="description" content="Precision calibration and AI systems." />
    <meta name="robots" content="index,follow" />
    <meta property="og:title" content="KMJ TECHNO" />
    <link rel="canonical" href="https://kmjtechno.com/" />
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"KMJ TECHNO"}</script>
  </head><body><h1>KMJ TECHNO</h1><h2>Products</h2></body></html>`;

  const seo = extractSeoGeoDiagnostics(html, "https://kmjtechno.com/");
  assert.equal(seo.geoCitationReady, true);
  assert.deepEqual(seo.jsonLdTypes, ["Organization"]);
  assert.deepEqual(seo.issues, []);

  const diag = summarizeConsoleAndNetworkDiagnostics({
    consoleEvents: [
      { level: "error", text: "Failed fetch with Bearer supersecrettoken123" },
      { level: "warning", text: "Deprecated CSS property" },
    ],
    networkRequests: [
      { status: 200, resourceType: "document" },
      { status: 404, resourceType: "image" },
      { status: 500, resourceType: "xhr" },
    ],
    webVitals: { lcpMs: 1800, cls: 0.04, ttfbMs: 320 },
  });
  assert.equal(diag.consoleErrors, 1);
  assert.ok(!diag.redactedMessages[0].includes("supersecrettoken123"));
  assert.equal(diag.brokenAssetCount, 1);
  assert.equal(diag.webVitals.pass, true);
  assert.equal(diag.verdict, "WARN");
});
