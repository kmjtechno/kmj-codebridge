import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserGrantRegistry,
  createBrowserGrant,
} from "../src/browser-grants.js";
import {
  UniversalBrowserMissionControl,
} from "../src/browser-mission-control.js";
import {
  BROWSER_CATALOG_TOOL_DEFINITION,
  handleBrowserCatalogTool,
} from "../src/browser-catalog-tool.js";

const T0 = 1_800_000_000_000;
const config = { tenant: "t1", id: "dev1" };
const projectId = "proj1";
const code = (re) => (err) => re.test(err.message ?? String(err));

test("handleBrowserCatalogTool exposes read-only 56-op catalog, filters cleanly, and reflects grants/sessions", () => {
  assert.equal(BROWSER_CATALOG_TOOL_DEFINITION.access, "read");
  assert.equal(BROWSER_CATALOG_TOOL_DEFINITION.risk, "READ");

  const browserGrants = new BrowserGrantRegistry({ now: () => T0 });
  const initial = handleBrowserCatalogTool({
    config,
    projectId,
    browserGrants,
  });
  assert.equal(initial.grantsActive, 0);
  assert.equal(initial.issuance, "TRUSTED_HOST_ONLY");
  assert.equal(initial.browserLaunch, "NOT_EXECUTED");
  assert.equal(initial.catalog.total, 56);
  assert.equal(initial.catalog.tested, 18);
  assert.equal(initial.catalog.planned, 38);
  assert.equal(initial.operationsCount, 56);
  assert.equal(initial.limits.maxConcurrentSessions, 5);
  assert.equal(initial.limits.maxOwnerJobs, 5);

  const testedOnly = handleBrowserCatalogTool({
    config,
    projectId,
    browserGrants,
    status: "tested",
  });
  assert.equal(testedOnly.operationsCount, 18);
  assert.ok(testedOnly.operations.every((op) => op.status === "tested"));

  const sessionOnly = handleBrowserCatalogTool({
    config,
    projectId,
    browserGrants,
    category: "session",
  });
  assert.equal(sessionOnly.operationsCount, 8);

  const grant = createBrowserGrant(
    {
      tenant: config.tenant,
      device: config.id,
      project: projectId,
      origin: "https://kmjtechno.com",
      scopes: ["read"],
      ttlMs: 120_000,
    },
    { now: () => T0, idFactory: () => "g-cat-1" },
  );
  const grantId = browserGrants.register(grant);
  const missionControl = new UniversalBrowserMissionControl({
    grantRegistry: browserGrants,
    now: () => T0,
    idFactory: () => "sess-cat-1",
  });
  missionControl.openManagedSession(
    {
      tenant: config.tenant,
      device: config.id,
      project: projectId,
      grantId,
      origin: "https://kmjtechno.com",
      resolvedAddresses: [{ address: "93.184.216.34", family: 4 }],
    },
    { activeOwnerJobs: 1, freeMemoryMb: 2048, loadAvg1m: 0.5, cpuCount: 4 },
  );

  const withMc = handleBrowserCatalogTool({
    config,
    projectId,
    browserGrants,
    includeOperations: false,
    missionControl,
  });
  assert.equal(withMc.grantsActive, 1);
  assert.equal(withMc.sessionsActive, 1);
  assert.equal(withMc.receiptsCount, 1);
  assert.equal(withMc.receiptChainValid, true);
  assert.equal(withMc.operationsCount, 0);

  assert.throws(
    () =>
      handleBrowserCatalogTool({
        config,
        projectId,
        browserGrants,
        category: "nonexistent",
      }),
    code(/BROWSER_CATALOG_CATEGORY_INVALID/),
  );
  assert.throws(
    () =>
      handleBrowserCatalogTool({
        config,
        projectId,
        browserGrants,
        status: "unknown",
      }),
    code(/BROWSER_CATALOG_STATUS_INVALID/),
  );
});
