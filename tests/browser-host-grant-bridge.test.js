import test from "node:test";
import assert from "node:assert/strict";
import { BrowserGrantRegistry } from "../src/browser-grants.js";
import { BrowserCdpTransport } from "../src/browser-cdp-transport.js";
import { UniversalBrowserEngine } from "../src/universal-browser-engine.js";
import {
  TRUSTED_HOST_GRANT_SOURCE,
  authorizeLiveNavigation,
  issueTrustedHostBrowserGrant,
} from "../src/browser-host-grant-bridge.js";

const T0 = 1_800_000_000_000;
const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];
const PRIVATE_DNS = async () => [{ address: "127.0.0.1", family: 4 }];

test("trusted-host grant bridge blocks MCP callers and private SSRF", async () => {
  const grants = new BrowserGrantRegistry({ now: () => T0 });

  assert.throws(
    () =>
      issueTrustedHostBrowserGrant({
        grantRegistry: grants,
        source: "MCP_TOOL",
        hostVerified: true,
        tenant: "t1",
        device: "d1",
        project: "p1",
        origin: "https://kmjtechno.com",
        scopes: ["read", "click"],
        now: () => T0,
      }),
    (err) => err.code === "BROWSER_GRANT_MCP_ISSUANCE_FORBIDDEN",
  );

  const issued = issueTrustedHostBrowserGrant({
    grantRegistry: grants,
    source: TRUSTED_HOST_GRANT_SOURCE,
    hostVerified: true,
    tenant: "t1",
    device: "d1",
    project: "p1",
    origin: "https://kmjtechno.com",
    scopes: ["read", "click", "type"],
    now: () => T0,
    idFactory: () => "g-host-1",
  });
  assert.equal(issued.grantId, "g-host-1");

  await assert.rejects(
    () =>
      authorizeLiveNavigation({
        grantOrigin: "https://kmjtechno.com",
        requestedUrl: "https://kmjtechno.com/",
        lookup: PRIVATE_DNS,
      }),
    (err) => err.code === "BROWSER_GRANT_ADDRESS_REJECTED",
  );

  await assert.rejects(
    () =>
      authorizeLiveNavigation({
        grantOrigin: "https://kmjtechno.com",
        requestedUrl: "https://kmjtechno.com/",
        finalUrl: "https://evil.example.com/",
        lookup: PUBLIC_DNS,
      }),
    (err) => err.code === "BROWSER_GRANT_REDIRECT_OFF_ORIGIN",
  );

  const ok = await authorizeLiveNavigation({
    grantOrigin: "https://kmjtechno.com",
    requestedUrl: "https://kmjtechno.com/products",
    lookup: PUBLIC_DNS,
  });
  assert.equal(ok.origin, "https://kmjtechno.com");
});

test("UniversalBrowserEngine wires BrowserCdpTransport end-to-end", async () => {
  const cdpSend = async (method, params = {}) => {
    if (method === "Target.createTarget") return { targetId: "tab-1" };
    if (method === "Target.attachToTarget") return { sessionId: "cdp-1" };
    if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
    if (method === "DOM.querySelector") return { nodeId: 9 };
    if (method === "DOM.getBoxModel") {
      return { model: { content: [0, 0, 40, 0, 40, 20, 0, 20] } };
    }
    if (method === "Runtime.evaluate") {
      return {
        result: { value: { url: "https://kmjtechno.com/", title: "KMJ" } },
      };
    }
    if (method === "Page.navigate") return { frameId: params.url };
    return {};
  };

  const cdp = new BrowserCdpTransport({ cdpSend });
  const engine = new UniversalBrowserEngine({
    navTransport: cdp,
    domTransport: cdp,
    now: () => T0,
    idFactory: () => "sess-cdp-1",
  });

  const issued = issueTrustedHostBrowserGrant({
    grantRegistry: engine.grants,
    source: TRUSTED_HOST_GRANT_SOURCE,
    hostVerified: true,
    tenant: "t1",
    device: "d1",
    project: "p1",
    origin: "https://kmjtechno.com",
    scopes: ["read", "click", "type"],
    now: () => T0,
    idFactory: () => "g-e2e-1",
  });

  const resolved = await authorizeLiveNavigation({
    grantOrigin: issued.origin,
    requestedUrl: "https://kmjtechno.com/",
    lookup: PUBLIC_DNS,
  });
  const tab = await cdp.openTab({ url: "https://kmjtechno.com/" });
  const resources = {
    activeOwnerJobs: 1,
    freeMemoryMb: 2048,
    loadAvg1m: 0.4,
    cpuCount: 4,
  };

  const nav = await engine.navigation.goto(
    {
      sessionId: tab.sessionId,
      subject: {
        tenant: "t1",
        device: "d1",
        project: "p1",
        origin: issued.origin,
        grantId: issued.grantId,
      },
      url: "https://kmjtechno.com/",
      resolvedAddresses: resolved.addresses,
    },
    resources,
  );
  assert.equal(nav.statusCode, 200);

  const clickRes = await engine.dom.click(
    {
      sessionId: tab.sessionId,
      request: {
        grantId: issued.grantId,
        tenant: "t1",
        device: "d1",
        project: "p1",
        url: "https://kmjtechno.com/",
        resolvedAddresses: resolved.addresses,
      },
      selector: "#cta",
    },
    {},
    resources,
  );
  assert.equal(clickRes.clicked, true);
  assert.equal(engine.verifyAllReceiptChains().valid, true);
});
