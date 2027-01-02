import test from "node:test";
import assert from "node:assert/strict";
import { UniversalBrowserEngine } from "../src/universal-browser-engine.js";
import { BrowserCdpTransport } from "../src/browser-cdp-transport.js";
import {
  TRUSTED_HOST_GRANT_SOURCE,
  issueTrustedHostBrowserGrant,
} from "../src/browser-host-grant-bridge.js";
import {
  BROWSER_MCP_TOOL_DEFINITIONS,
  BROWSER_MCP_TOOL_NAMES,
  BrowserMcpToolDispatcher,
  DEFAULT_SCREENSHOT_REDACTION_SELECTORS,
} from "../src/browser-mcp-tools.js";

const CONFIG = { tenant: "kmj-tenant", id: "kmj-codebridge-elite" };
const PROJECT = "kmj-codebridge";
const ORIGIN = "https://app.example.com";

function createPublicLookup(ip = "93.184.216.34") {
  return async () => [{ address: ip, family: 4 }];
}

function createMockCdpTransport({ redirectUrl = null, zeroBox = false } = {}) {
  let targetSeq = 0;
  let currentUrl = `${ORIGIN}/dashboard`;
  const calls = [];

  const cdpSend = async (method, params = {}) => {
    calls.push({ method, params });
    if (method === "Target.createTarget") {
      targetSeq += 1;
      currentUrl = params.url || currentUrl;
      return { targetId: `target-${targetSeq}` };
    }
    if (method === "Target.attachToTarget") {
      return { sessionId: `cdp-session-${params.targetId}` };
    }
    if (
      method === "Page.enable" ||
      method === "DOM.enable" ||
      method === "Target.activateTarget" ||
      method === "Target.closeTarget" ||
      method === "DOM.focus" ||
      method === "Input.insertText" ||
      method === "Input.dispatchMouseEvent"
    ) {
      return {};
    }
    if (method === "Page.navigate") {
      currentUrl = redirectUrl || params.url;
      return { frameId: "frame-1" };
    }
    if (method === "Runtime.evaluate") {
      if (String(params.expression).includes("location.href")) {
        return { result: { value: { url: currentUrl, title: "KMJ Portal" } } };
      }
      return { result: { value: true } };
    }
    if (method === "Accessibility.getFullAXTree") {
      return {
        nodes: [
          {
            ignored: false,
            role: { value: "button" },
            name: { value: "Continue" },
            backendDOMNodeId: 101,
          },
          {
            ignored: false,
            role: { value: "textbox" },
            name: { value: "Customer Name" },
            backendDOMNodeId: 102,
          },
        ],
      };
    }
    if (method === "DOM.pushNodesByBackendIdsToFrontend") {
      return { nodeIds: [params.backendNodeIds[0] + 1000] };
    }
    if (method === "DOM.getDocument") {
      return { root: { nodeId: 1 } };
    }
    if (method === "DOM.querySelector") {
      return { nodeId: 2001 };
    }
    if (method === "DOM.getBoxModel") {
      return {
        model: {
          content: zeroBox
            ? [10, 10, 10, 10, 10, 10, 10, 10]
            : [10, 20, 110, 20, 110, 60, 10, 60],
        },
      };
    }
    if (method === "DOM.resolveNode") {
      return { object: { objectId: "obj-1" } };
    }
    if (method === "Runtime.callFunctionOn") {
      return { result: { value: true } };
    }
    if (method === "Page.captureScreenshot") {
      return { data: Buffer.from("fake-png-bytes").toString("base64") };
    }
    return {};
  };

  return { transport: new BrowserCdpTransport({ cdpSend }), calls };
}

function setupDispatcher({
  scopes = ["read", "click", "type"],
  ip = "93.184.216.34",
  redirectUrl = null,
  zeroBox = false,
} = {}) {
  const engine = new UniversalBrowserEngine();
  const { transport, calls } = createMockCdpTransport({ redirectUrl, zeroBox });
  const grant = issueTrustedHostBrowserGrant({
    grantRegistry: engine.grants,
    source: TRUSTED_HOST_GRANT_SOURCE,
    hostVerified: true,
    tenant: CONFIG.tenant,
    device: CONFIG.id,
    project: PROJECT,
    origin: ORIGIN,
    scopes,
  });
  const dispatcher = new BrowserMcpToolDispatcher({
    engine,
    cdpTransport: transport,
    config: CONFIG,
    lookup: createPublicLookup(ip),
  });
  return { engine, transport, calls, grant, dispatcher };
}

test("BrowserMcpToolDispatcher exposes 5 typed MCP tools and catalog", async () => {
  assert.deepEqual(BROWSER_MCP_TOOL_NAMES, [
    "browser_operation_catalog",
    "browser_cdp_tabs",
    "browser_cdp_snapshot",
    "browser_cdp_interact",
    "browser_cdp_screenshot",
  ]);
  assert.equal(BROWSER_MCP_TOOL_DEFINITIONS.browser_cdp_interact.risk, "WRITE");

  const { dispatcher } = setupDispatcher();
  const cat = await dispatcher.dispatch("browser_operation_catalog", {
    project: PROJECT,
  });
  assert.equal(cat.issuance, "TRUSTED_HOST_ONLY");
  assert.equal(cat.browserLaunch, "NOT_EXECUTED");
  assert.equal(cat.operationsCount, 56);
});

test("Full Chrome CDP MCP flow: tabs, AXTree @eN, click, type, select, scroll, submit, screenshot", async () => {
  const { dispatcher, grant } = setupDispatcher();
  const pageUrl = `${ORIGIN}/dashboard`;

  const opened = await dispatcher.dispatch("browser_cdp_tabs", {
    project: PROJECT,
    grantId: grant.grantId,
    action: "open",
    url: pageUrl,
  });
  const tabId = opened.result.tabId;
  assert.equal(tabId, "target-1");

  const listed = await dispatcher.dispatch("browser_cdp_tabs", {
    project: PROJECT,
    grantId: grant.grantId,
    action: "list",
    url: pageUrl,
  });
  assert.equal(listed.result.tabs.length, 1);

  const switched = await dispatcher.dispatch("browser_cdp_tabs", {
    project: PROJECT,
    grantId: grant.grantId,
    action: "switch",
    url: pageUrl,
    tabId,
  });
  assert.equal(switched.result.activeTabId, tabId);

  const snap = await dispatcher.dispatch("browser_cdp_snapshot", {
    project: PROJECT,
    grantId: grant.grantId,
    sessionId: tabId,
    url: pageUrl,
  });
  assert.equal(snap.snapshot.count, 2);
  assert.equal(snap.snapshot.items[0].ref, "@e1");

  const clicked = await dispatcher.dispatch("browser_cdp_interact", {
    project: PROJECT,
    grantId: grant.grantId,
    sessionId: tabId,
    url: pageUrl,
    action: "click",
    selector: "@e1",
  });
  assert.equal(clicked.result.clicked, true);

  const typed = await dispatcher.dispatch("browser_cdp_interact", {
    project: PROJECT,
    grantId: grant.grantId,
    sessionId: tabId,
    url: pageUrl,
    action: "type",
    selector: "@e2",
    text: "Aarav Sharma",
  });
  assert.equal(typed.result.typed, true);
  assert.equal(typed.result.length, 12);

  const selected = await dispatcher.dispatch("browser_cdp_interact", {
    project: PROJECT,
    grantId: grant.grantId,
    sessionId: tabId,
    url: pageUrl,
    action: "select_option",
    selector: "#plan",
    value: "pro",
  });
  assert.equal(selected.result.selected, true);

  const scrolled = await dispatcher.dispatch("browser_cdp_interact", {
    project: PROJECT,
    grantId: grant.grantId,
    sessionId: tabId,
    url: pageUrl,
    action: "scroll",
    x: 0,
    y: 420,
  });
  assert.equal(scrolled.result.y, 420);

  const submitted = await dispatcher.dispatch("browser_cdp_interact", {
    project: PROJECT,
    grantId: grant.grantId,
    sessionId: tabId,
    url: pageUrl,
    action: "submit_form",
    selector: "#checkout-form",
    idempotencyKey: "submit-001",
    actionId: "act-submit-001",
    consentedActionId: "act-submit-001",
  });
  assert.equal(submitted.result.submitted, true);

  const shot = await dispatcher.dispatch("browser_cdp_screenshot", {
    project: PROJECT,
    grantId: grant.grantId,
    sessionId: tabId,
    url: pageUrl,
    redactSelectors: [".api-key-box"],
  });
  assert.equal(shot.format, "png");
  assert.equal(shot.redaction.applied, true);
  assert.ok(shot.redaction.selectors.includes(".api-key-box"));
  for (const s of DEFAULT_SCREENSHOT_REDACTION_SELECTORS) {
    assert.ok(shot.redaction.selectors.includes(s));
  }
  assert.match(shot.sha256, /^[a-f0-9]{64}$/);

  const closed = await dispatcher.dispatch("browser_cdp_tabs", {
    project: PROJECT,
    grantId: grant.grantId,
    action: "close",
    url: pageUrl,
    tabId,
  });
  assert.equal(closed.result.closed, true);
  assert.equal(dispatcher.verifyReceiptChain(), true);
  assert.equal(dispatcher.getReceipts().length, 11);
});

test("Security invariants: blocks MCP grant issuance, wrong scopes, SSRF, redirects, secrets, 0x0 click, and stale @eN refs", async () => {
  const { dispatcher, grant } = setupDispatcher({ scopes: ["read"] });
  const pageUrl = `${ORIGIN}/dashboard`;

  await assert.rejects(
    () =>
      dispatcher.dispatch("browser_cdp_tabs", {
        project: PROJECT,
        issueGrant: true,
        action: "open",
        url: pageUrl,
      }),
    { code: "BROWSER_GRANT_MCP_ISSUANCE_FORBIDDEN" },
  );

  await assert.rejects(
    () =>
      dispatcher.dispatch("browser_cdp_tabs", {
        project: PROJECT,
        action: "open",
        url: pageUrl,
      }),
    { code: "BROWSER_GRANT_REQUIRED" },
  );

  const opened = await dispatcher.dispatch("browser_cdp_tabs", {
    project: PROJECT,
    grantId: grant.grantId,
    action: "open",
    url: pageUrl,
  });
  const tabId = opened.result.tabId;

  await assert.rejects(
    () =>
      dispatcher.dispatch("browser_cdp_interact", {
        project: PROJECT,
        grantId: grant.grantId,
        sessionId: tabId,
        url: pageUrl,
        action: "click",
        selector: "#btn",
      }),
    { code: "BROWSER_GRANT_ACTION_NOT_ALLOWED" },
  );

  const ssrf = setupDispatcher({ ip: "127.0.0.1" });
  await assert.rejects(
    () =>
      ssrf.dispatcher.dispatch("browser_cdp_tabs", {
        project: PROJECT,
        grantId: ssrf.grant.grantId,
        action: "open",
        url: pageUrl,
      }),
    { code: "BROWSER_GRANT_ADDRESS_REJECTED" },
  );

  const redir = setupDispatcher({ redirectUrl: "https://evil.example.net/x" });
  const redirTab = await redir.dispatcher.dispatch("browser_cdp_tabs", {
    project: PROJECT,
    grantId: redir.grant.grantId,
    action: "open",
    url: pageUrl,
  });
  await assert.rejects(
    () =>
      redir.dispatcher.dispatch("browser_cdp_interact", {
        project: PROJECT,
        grantId: redir.grant.grantId,
        sessionId: redirTab.result.tabId,
        url: pageUrl,
        targetUrl: `${ORIGIN}/next`,
        action: "goto",
      }),
    { code: "BROWSER_GRANT_REDIRECT_OFF_ORIGIN" },
  );

  const full = setupDispatcher();
  const fullTab = await full.dispatcher.dispatch("browser_cdp_tabs", {
    project: PROJECT,
    grantId: full.grant.grantId,
    action: "open",
    url: pageUrl,
  });
  await assert.rejects(
    () =>
      full.dispatcher.dispatch("browser_cdp_interact", {
        project: PROJECT,
        grantId: full.grant.grantId,
        sessionId: fullTab.result.tabId,
        url: pageUrl,
        action: "type",
        selector: "#password",
        inputType: "password",
        text: "hunter2",
      }),
    { code: "BROWSER_CREDENTIAL_INPUT_FORBIDDEN" },
  );

  await assert.rejects(
    () =>
      full.dispatcher.dispatch("browser_cdp_interact", {
        project: PROJECT,
        grantId: full.grant.grantId,
        sessionId: fullTab.result.tabId,
        url: pageUrl,
        action: "type",
        selector: "#notes",
        text: "sk-1234567890abcdef123456",
      }),
    { code: "BROWSER_SECRET_VALUE_FORBIDDEN" },
  );

  await full.dispatcher.dispatch("browser_cdp_snapshot", {
    project: PROJECT,
    grantId: full.grant.grantId,
    sessionId: fullTab.result.tabId,
    url: pageUrl,
  });
  await full.dispatcher.dispatch("browser_cdp_interact", {
    project: PROJECT,
    grantId: full.grant.grantId,
    sessionId: fullTab.result.tabId,
    url: pageUrl,
    targetUrl: `${ORIGIN}/step-2`,
    action: "goto",
  });
  await assert.rejects(
    () =>
      full.dispatcher.dispatch("browser_cdp_interact", {
        project: PROJECT,
        grantId: full.grant.grantId,
        sessionId: fullTab.result.tabId,
        url: `${ORIGIN}/step-2`,
        action: "click",
        selector: "@e1",
      }),
    { code: "BROWSER_CDP_STALE_REF" },
  );

  const hidden = setupDispatcher({ zeroBox: true });
  const hiddenTab = await hidden.dispatcher.dispatch("browser_cdp_tabs", {
    project: PROJECT,
    grantId: hidden.grant.grantId,
    action: "open",
    url: pageUrl,
  });
  await assert.rejects(
    () =>
      hidden.dispatcher.dispatch("browser_cdp_interact", {
        project: PROJECT,
        grantId: hidden.grant.grantId,
        sessionId: hiddenTab.result.tabId,
        url: pageUrl,
        action: "click",
        selector: "#hidden-btn",
      }),
    { code: "BROWSER_CDP_ELEMENT_NOT_VISIBLE" },
  );

  await assert.rejects(() => full.dispatcher.dispatch("browser_unknown", {}), {
    code: "BROWSER_MCP_TOOL_UNKNOWN",
  });
});
