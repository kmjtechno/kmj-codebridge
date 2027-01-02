import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserGrantRegistry,
  createBrowserGrant,
} from "../src/browser-grants.js";
import {
  UniversalBrowserRuntimeAdapter,
  selectBrowserEngine,
} from "../src/browser-runtime-adapter.js";

const T0 = 1_800_000_000_000;
const subject = { tenant: "t1", device: "dev1", project: "proj1" };
const PUBLIC_IPV4 = [{ address: "93.184.216.34", family: 4 }];
const HEALTHY_RESOURCES = {
  activeOwnerJobs: 1,
  freeMemoryMb: 2048,
  loadAvg1m: 0.8,
  cpuCount: 4,
};
const code = (re) => (err) => re.test(err.message ?? String(err));

function createAdapterFixture() {
  const grantRegistry = new BrowserGrantRegistry({ now: () => T0 });
  const grant = createBrowserGrant(
    {
      ...subject,
      origin: "https://kmjtechno.com",
      scopes: ["read"],
      ttlMs: 120_000,
    },
    { now: () => T0, idFactory: () => "g-adp-1" },
  );
  const grantId = grantRegistry.register(grant);
  const adapter = new UniversalBrowserRuntimeAdapter({
    grantRegistry,
    now: () => T0,
  });
  return { grantRegistry, grantId, adapter };
}

test("selectBrowserEngine prefers Moli for semantic ops and falls back cleanly to Chromium", () => {
  const fast = selectBrowserEngine({
    operationId: "semantic.moli_extract",
    moliAvailable: true,
    chromiumAvailable: true,
  });
  assert.equal(fast.selectedEngine, "moli");
  assert.equal(fast.fallbackAvailable, true);

  const fallback = selectBrowserEngine({
    operationId: "semantic.moli_extract",
    moliAvailable: false,
    chromiumAvailable: true,
  });
  assert.equal(fallback.selectedEngine, "chromium");
  assert.equal(fallback.fallbackReason, "moli_unavailable");

  assert.throws(
    () =>
      selectBrowserEngine({
        operationId: "semantic.moli_extract",
        moliAvailable: false,
        chromiumAvailable: false,
      }),
    code(/BROWSER_ENGINE_UNAVAILABLE/),
  );
});

test("UniversalBrowserRuntimeAdapter enforces grants/SSRF/redirects and falls back Moli to Chromium on error", async () => {
  const { grantId, adapter } = createAdapterFixture();

  const res = await adapter.executeWithFallback({
    operationId: "semantic.moli_extract",
    grantId,
    ...subject,
    url: "https://kmjtechno.com/products",
    resolvedAddresses: PUBLIC_IPV4,
    moliRunner: async () => {
      const err = new Error("moli timeout");
      err.code = "ETIMEDOUT";
      throw err;
    },
    chromiumRunner: async () => ({ title: "KMJ Products", headings: 4 }),
    resourceSnapshot: HEALTHY_RESOURCES,
  });
  assert.equal(res.ok, true);
  assert.equal(res.engineUsed, "chromium");
  assert.equal(res.fallbackUsed, true);
  assert.equal(res.fallbackReason, "moli_error:ETIMEDOUT");
  assert.equal(res.outputSha256.length, 64);

  await assert.rejects(
    () =>
      adapter.executeWithFallback({
        operationId: "semantic.moli_extract",
        grantId,
        ...subject,
        url: "https://kmjtechno.com/go",
        finalUrl: "https://evil.example.com/phish",
        resolvedAddresses: PUBLIC_IPV4,
        chromiumRunner: async () => ({ ok: true }),
        resourceSnapshot: HEALTHY_RESOURCES,
      }),
    code(/BROWSER_GRANT_REDIRECT_OFF_ORIGIN/),
  );

  await assert.rejects(
    () =>
      adapter.executeWithFallback({
        operationId: "semantic.moli_extract",
        grantId,
        ...subject,
        url: "https://kmjtechno.com/private",
        resolvedAddresses: [{ address: "127.0.0.1", family: 4 }],
        chromiumRunner: async () => ({ ok: true }),
        resourceSnapshot: HEALTHY_RESOURCES,
      }),
    code(/BROWSER_GRANT_ADDRESS_REJECTED/),
  );

  const health = adapter.summarizeAdapterHealth({
    moliAvailable: true,
    chromiumAvailable: true,
    browsenticAvailable: false,
  });
  assert.equal(health.semanticFastPathReady, true);
  assert.equal(health.interactiveFallbackReady, true);
  assert.equal(health.browsentic, false);
});
