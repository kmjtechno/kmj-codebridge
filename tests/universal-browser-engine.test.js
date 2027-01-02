import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserGrant } from "../src/browser-grants.js";
import { UniversalBrowserEngine } from "../src/universal-browser-engine.js";

const T0 = 1_800_000_000_000;
const PUBLIC_DNS = [{ address: "93.184.216.34", family: 4 }];
const RESOURCES = {
  activeOwnerJobs: 1,
  freeMemoryMb: 2048,
  loadAvg1m: 0.4,
  cpuCount: 4,
};

test("UniversalBrowserEngine unifies grants, nav, DOM & chains", async () => {
  const navTransport = {
    async goto({ url }) {
      return { finalUrl: url, title: "KMJ Home", statusCode: 200 };
    },
    async getUrlTitle() {
      return { url: "https://kmjtechno.com/", title: "KMJ Home" };
    },
  };
  const domTransport = {
    async querySelector() {
      return { found: true, text: "Welcome to KMJ" };
    },
    async click() {
      return { clicked: true };
    },
  };

  const engine = new UniversalBrowserEngine({
    navTransport,
    domTransport,
    now: () => T0,
    idFactory: () => "sess-eng-1",
  });

  const grant = createBrowserGrant(
    {
      tenant: "t1",
      device: "dev1",
      project: "proj1",
      origin: "https://kmjtechno.com",
      scopes: ["read", "click"],
      ttlMs: 120_000,
    },
    { now: () => T0, idFactory: () => "g-eng-1" },
  );
  const grantId = engine.grants.register(grant);

  const session = engine.missionControl.openManagedSession(
    {
      tenant: "t1",
      device: "dev1",
      project: "proj1",
      grantId,
      origin: "https://kmjtechno.com",
      resolvedAddresses: PUBLIC_DNS,
    },
    RESOURCES,
  );
  const sessionId = session.session.sessionId;
  assert.equal(sessionId, "sess-eng-1");

  const navRes = await engine.navigation.goto(
    {
      sessionId,
      subject: {
        tenant: "t1",
        device: "dev1",
        project: "proj1",
        origin: "https://kmjtechno.com",
        grantId,
      },
      url: "https://kmjtechno.com/",
      resolvedAddresses: PUBLIC_DNS,
    },
    RESOURCES,
  );
  assert.equal(navRes.statusCode, 200);

  const domRes = await engine.dom.querySelector(
    {
      sessionId,
      request: {
        grantId,
        tenant: "t1",
        device: "dev1",
        project: "proj1",
        url: "https://kmjtechno.com/",
        resolvedAddresses: PUBLIC_DNS,
      },
      selector: "h1",
    },
    {},
    RESOURCES,
  );
  assert.equal(domRes.found, true);

  const catalog = engine.getCatalogSnapshot({
    config: { tenant: "t1", id: "dev1" },
    projectId: "proj1",
    includeOperations: false,
  });
  assert.equal(catalog.grantsActive, 1);
  assert.equal(catalog.sessionsActive, 1);
  assert.equal(catalog.catalog.total, 56);

  const chain = engine.verifyAllReceiptChains();
  assert.equal(chain.valid, true);
  assert.equal(chain.missionControl, true);
  assert.equal(chain.navigation, true);
  assert.equal(chain.dom, true);
});
