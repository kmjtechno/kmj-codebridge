import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserGrantRegistry,
  createBrowserGrant,
} from "../src/browser-grants.js";
import {
  BROWSER_MAX_CONCURRENT_SESSIONS,
  BROWSER_OPERATION_CATALOG,
  BROWSER_OPERATION_CATEGORIES,
  BrowserSessionManager,
  getBrowserOperation,
  listBrowserOperations,
  summarizeBrowserOperationCatalog,
} from "../src/browser-operation-registry.js";

const T0 = 1_800_000_000_000;
const subject = { tenant: "t1", device: "dev1", project: "proj1" };
const PUBLIC_IPV4 = [{ address: "93.184.216.34", family: 4 }];
const code = (re) => (error) => re.test(error.message ?? String(error));

function setupRegistryAndSession({
  scopes = ["read"],
  ttlMs = 60_000,
  now = () => T0,
} = {}) {
  const grantRegistry = new BrowserGrantRegistry({ now });
  const grant = createBrowserGrant(
    {
      ...subject,
      origin: "https://kmjtechno.com",
      scopes,
      ttlMs,
    },
    { now, idFactory: () => "grant-1" },
  );
  const grantId = grantRegistry.register(grant);
  let seq = 0;
  const manager = new BrowserSessionManager({
    grantRegistry,
    now,
    idFactory: () => `sess-${++seq}`,
  });
  return { grantRegistry, grantId, manager };
}

test("operation catalog documents at least 50 unique granular operations with honest tested vs planned split", () => {
  assert.ok(BROWSER_OPERATION_CATALOG.length >= 50);
  const ids = new Set(BROWSER_OPERATION_CATALOG.map((op) => op.id));
  assert.equal(ids.size, BROWSER_OPERATION_CATALOG.length);

  const summary = summarizeBrowserOperationCatalog();
  assert.equal(summary.total, BROWSER_OPERATION_CATALOG.length);
  assert.equal(summary.tested + summary.planned, summary.total);
  assert.ok(summary.tested >= 10);
  assert.ok(summary.planned >= 30);

  for (const category of BROWSER_OPERATION_CATEGORIES) {
    assert.ok(summary.byCategory[category].total >= 6);
  }
  assert.equal(getBrowserOperation("dom.layout_audit").status, "tested");
  assert.equal(getBrowserOperation("action.submit_form").status, "planned");
  assert.equal(getBrowserOperation("unknown.op"), null);
  assert.equal(
    listBrowserOperations({ status: "tested" }).length,
    summary.tested,
  );
});

test("session manager enforces trusted host grants, origin isolation, SSRF prevention, and 5-session cap", () => {
  let clock = T0;
  const { grantRegistry, grantId, manager } = setupRegistryAndSession({
    now: () => clock,
  });

  // Missing or unknown grant fails closed.
  assert.throws(
    () =>
      manager.openSession({
        ...subject,
        grantId: "forged-grant",
        origin: "https://kmjtechno.com",
        resolvedAddresses: PUBLIC_IPV4,
      }),
    code(/BROWSER_GRANT_UNKNOWN/),
  );

  // Private/loopback IPv4 or IPv6 SSRF fails closed.
  assert.throws(
    () =>
      manager.openSession({
        ...subject,
        grantId,
        origin: "https://kmjtechno.com",
        resolvedAddresses: [{ address: "127.0.0.1", family: 4 }],
      }),
    code(/BROWSER_GRANT_ADDRESS_REJECTED/),
  );
  assert.throws(
    () =>
      manager.openSession({
        ...subject,
        grantId,
        origin: "https://kmjtechno.com",
        resolvedAddresses: [{ address: "10.0.0.1", family: 4 }],
      }),
    code(/BROWSER_GRANT_ADDRESS_REJECTED/),
  );

  // Cross-origin open fails closed.
  assert.throws(
    () =>
      manager.openSession({
        ...subject,
        grantId,
        origin: "https://evil.example.com",
        resolvedAddresses: PUBLIC_IPV4,
      }),
    code(/BROWSER_GRANT_ORIGIN_MISMATCH/),
  );

  // Open up to the 5-session local-first cap.
  const opened = [];
  for (let i = 0; i < BROWSER_MAX_CONCURRENT_SESSIONS; i++) {
    opened.push(
      manager.openSession({
        ...subject,
        grantId,
        origin: "https://kmjtechno.com",
        resolvedAddresses: PUBLIC_IPV4,
      }),
    );
  }
  assert.equal(manager.size, BROWSER_MAX_CONCURRENT_SESSIONS);

  // 6th concurrent session fails closed.
  assert.throws(
    () =>
      manager.openSession({
        ...subject,
        grantId,
        origin: "https://kmjtechno.com",
        resolvedAddresses: PUBLIC_IPV4,
      }),
    code(/BROWSER_SESSION_CAPACITY_REACHED/),
  );

  // Cross-tenant close fails closed; owner close frees a slot.
  assert.throws(
    () =>
      manager.closeSession(opened[0].sessionId, {
        ...subject,
        tenant: "other-tenant",
      }),
    code(/BROWSER_SESSION_SUBJECT_MISMATCH/),
  );
  assert.equal(manager.closeSession(opened[0].sessionId, subject), true);
  assert.equal(manager.size, BROWSER_MAX_CONCURRENT_SESSIONS - 1);

  // Revoking the grant immediately blocks operations on existing sessions.
  grantRegistry.revoke(grantId);
  assert.throws(
    () =>
      manager.authorizeOperation(opened[1].sessionId, "dom.layout_audit", {
        ...subject,
        url: "https://kmjtechno.com/products",
      }),
    code(/BROWSER_GRANT_UNKNOWN/),
  );
});

test("authorizeOperation distinguishes tested vs planned operations and enforces redirect and expiry guards", () => {
  let clock = T0;
  const { grantId, manager } = setupRegistryAndSession({
    now: () => clock,
  });
  const session = manager.openSession({
    ...subject,
    grantId,
    origin: "https://kmjtechno.com",
    resolvedAddresses: PUBLIC_IPV4,
  });

  // Tested read operation succeeds on exact granted origin.
  const receipt = manager.authorizeOperation(
    session.sessionId,
    "dom.layout_audit",
    {
      ...subject,
      url: "https://kmjtechno.com/products",
      resolvedAddresses: PUBLIC_IPV4,
    },
  );
  assert.equal(receipt.authorized, true);
  assert.equal(receipt.operationId, "dom.layout_audit");
  assert.equal(receipt.origin, "https://kmjtechno.com");

  // Local metadata operation does not require a session grant.
  const metaReceipt = manager.authorizeOperation(
    null,
    "catalog.list_operations",
    subject,
  );
  assert.equal(metaReceipt.authorized, true);

  // Planned operations fail closed so unimplemented capabilities are never claimed live.
  assert.throws(
    () =>
      manager.authorizeOperation(session.sessionId, "action.click", {
        ...subject,
        url: "https://kmjtechno.com/products",
      }),
    code(/BROWSER_OPERATION_PLANNED_NOT_ENABLED/),
  );

  // Off-origin redirect fails closed.
  assert.throws(
    () =>
      manager.authorizeOperation(session.sessionId, "dom.layout_audit", {
        ...subject,
        url: "https://kmjtechno.com/products",
        finalUrl: "https://attacker.example.com/phish",
      }),
    code(/BROWSER_GRANT_REDIRECT_OFF_ORIGIN/),
  );

  // Cross-project session reuse fails closed.
  assert.throws(
    () =>
      manager.authorizeOperation(session.sessionId, "dom.layout_audit", {
        ...subject,
        project: "other-project",
        url: "https://kmjtechno.com/products",
      }),
    code(/BROWSER_SESSION_SUBJECT_MISMATCH/),
  );

  // Expired grant fails closed.
  clock = T0 + 60_001;
  assert.throws(
    () =>
      manager.authorizeOperation(session.sessionId, "dom.layout_audit", {
        ...subject,
        url: "https://kmjtechno.com/products",
      }),
    code(/BROWSER_GRANT_UNKNOWN/),
  );
});
