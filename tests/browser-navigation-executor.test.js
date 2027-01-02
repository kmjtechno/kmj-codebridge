import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserGrantRegistry,
  createBrowserGrant,
} from "../src/browser-grants.js";
import {
  BROWSER_NAV_OPERATIONS,
  UniversalBrowserNavigationExecutor,
} from "../src/browser-navigation-executor.js";

const T0 = 1_800_000_000_000;
const PUBLIC_DNS = [{ address: "93.184.216.34", family: 4 }];
const RESOURCES = {
  activeOwnerJobs: 1,
  freeMemoryMb: 2048,
  loadAvg1m: 0.4,
  cpuCount: 4,
};

function makeHarness(overrides = {}) {
  let nowMs = T0;
  const grants = new BrowserGrantRegistry({ now: () => nowMs });
  const grant = createBrowserGrant(
    {
      tenant: "t1",
      device: "dev1",
      project: "proj1",
      origin: "https://kmjtechno.com",
      scopes: ["read"],
      ttlMs: 120_000,
    },
    { now: () => nowMs, idFactory: () => "g-nav-1" },
  );
  const grantId = grants.register(grant);
  const subject = {
    tenant: "t1",
    device: "dev1",
    project: "proj1",
    origin: "https://kmjtechno.com",
    grantId,
  };
  let currentUrl = "https://kmjtechno.com/";
  const transport = {
    async goto({ url }) {
      currentUrl = overrides.redirectTo ?? url;
      return { finalUrl: currentUrl, title: "KMJ Page", statusCode: 200 };
    },
    async reload() {
      return { finalUrl: currentUrl };
    },
    async goBack() {
      return { finalUrl: "https://kmjtechno.com/" };
    },
    async goForward() {
      return { finalUrl: "https://kmjtechno.com/pricing" };
    },
    async waitForNavigation() {
      return { finalUrl: currentUrl };
    },
    async waitForSelector({ selector }) {
      return { matched: selector === "#app" };
    },
    async waitForNetworkIdle() {
      return { idle: true };
    },
    async getUrlTitle() {
      return { url: currentUrl, title: "KMJ Page" };
    },
  };
  const executor = new UniversalBrowserNavigationExecutor({
    grantRegistry: grants,
    transport,
    now: () => nowMs,
  });
  return {
    executor,
    grants,
    subject,
    advance: (ms) => {
      nowMs += ms;
    },
  };
}

test("UniversalBrowserNavigationExecutor runs all 8 origin-locked navigation ops with valid receipt chain", async () => {
  assert.equal(BROWSER_NAV_OPERATIONS.length, 8);
  const { executor, subject } = makeHarness();
  const sessionId = "sess-nav-1";

  const g1 = await executor.goto(
    {
      sessionId,
      subject,
      url: "https://kmjtechno.com/",
      resolvedAddresses: PUBLIC_DNS,
      timeoutMs: 5000,
    },
    RESOURCES,
  );
  assert.equal(g1.statusCode, 200);

  const g2 = await executor.goto(
    {
      sessionId,
      subject,
      url: "https://kmjtechno.com/pricing",
      resolvedAddresses: PUBLIC_DNS,
    },
    RESOURCES,
  );
  assert.equal(g2.url, "https://kmjtechno.com/pricing");

  const reloaded = await executor.reload({ sessionId, subject }, RESOURCES);
  assert.equal(reloaded.url, "https://kmjtechno.com/pricing");

  const back = await executor.goBack({ sessionId, subject }, RESOURCES);
  assert.equal(back.url, "https://kmjtechno.com/");

  const fwd = await executor.goForward({ sessionId, subject }, RESOURCES);
  assert.equal(fwd.url, "https://kmjtechno.com/pricing");

  const waitedNav = await executor.waitForNavigation(
    { sessionId, subject, timeoutMs: 2000 },
    RESOURCES,
  );
  assert.equal(waitedNav.url, "https://kmjtechno.com/pricing");

  const waitedSel = await executor.waitForSelector(
    { sessionId, subject, selector: "#app", timeoutMs: 2000 },
    RESOURCES,
  );
  assert.equal(waitedSel.matched, true);

  const idle = await executor.waitForNetworkIdle(
    { sessionId, subject, timeoutMs: 2000 },
    RESOURCES,
  );
  assert.equal(idle.idle, true);

  const meta = await executor.getUrlTitle({ sessionId, subject }, RESOURCES);
  assert.equal(meta.title, "KMJ Page");

  assert.equal(executor.getReceipts().length, 9);
  assert.equal(executor.verifyReceiptChain(), true);
});

test("UniversalBrowserNavigationExecutor blocks off-origin redirects, SSRF private IPs, expired grants, and bad inputs", async () => {
  const { executor, subject, advance } = makeHarness();
  const sessionId = "sess-nav-2";

  await assert.rejects(
    () =>
      executor.goto({
        sessionId,
        subject,
        url: "https://evil.example/",
        resolvedAddresses: PUBLIC_DNS,
      }),
    /BROWSER_GRANT_ORIGIN_MISMATCH/,
  );

  await assert.rejects(
    () =>
      executor.goto({
        sessionId,
        subject,
        url: "https://kmjtechno.com/",
        resolvedAddresses: [{ address: "127.0.0.1", family: 4 }],
      }),
    /BROWSER_GRANT_ADDRESS_REJECTED/,
  );

  await assert.rejects(
    () =>
      executor.waitForSelector({
        sessionId,
        subject,
        selector: "  ",
      }),
    /BROWSER_NAV_SELECTOR_INVALID/,
  );

  await assert.rejects(
    () =>
      executor.waitForNetworkIdle({
        sessionId,
        subject,
        timeoutMs: 99_999,
      }),
    /BROWSER_NAV_TIMEOUT_INVALID/,
  );

  const redirHarness = makeHarness({ redirectTo: "https://evil.example/leak" });
  await assert.rejects(
    () =>
      redirHarness.executor.goto({
        sessionId,
        subject: redirHarness.subject,
        url: "https://kmjtechno.com/start",
        resolvedAddresses: PUBLIC_DNS,
      }),
    /BROWSER_GRANT_REDIRECT_OFF_ORIGIN/,
  );

  advance(125_000);
  await assert.rejects(
    () =>
      executor.getUrlTitle({
        sessionId,
        subject,
      }),
    /BROWSER_GRANT_UNKNOWN|BROWSER_GRANT_EXPIRED/,
  );
});
