import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserCdpTransport,
  CdpPipeClient,
  buildCompactAxSnapshot,
  computeVisibleBoxCenter,
} from "../src/browser-cdp-transport.js";

function createFakeCdp({ hiddenBox = false } = {}) {
  const calls = [];
  let eventListener = null;
  let targetSeq = 0;
  let currentUrl = "https://kmjtechno.com/";
  const cdpSend = async (method, params = {}, sessionId = undefined) => {
    calls.push({ method, params, sessionId });
    if (method === "Target.createTarget") {
      targetSeq += 1;
      currentUrl = params.url || "about:blank";
      return { targetId: `t-${targetSeq}` };
    }
    if (method === "Target.attachToTarget") {
      return { sessionId: `cdp-${params.targetId}` };
    }
    if (method === "Accessibility.getFullAXTree") {
      return {
        nodes: [
          {
            role: { value: "button" },
            name: { value: "Submit Order" },
            backendDOMNodeId: 101,
          },
          {
            role: { value: "textbox" },
            name: { value: "Search" },
            backendDOMNodeId: 102,
          },
          {
            role: { value: "generic" },
            name: { value: "Ignored container" },
            backendDOMNodeId: 103,
          },
        ],
      };
    }
    if (method === "DOM.pushNodesByBackendIdsToFrontend") {
      return { nodeIds: [params.backendNodeIds[0] + 1000] };
    }
    if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
    if (method === "DOM.querySelector") return { nodeId: 55 };
    if (method === "DOM.getBoxModel") {
      const quad = hiddenBox
        ? [0, 0, 0, 0, 0, 0, 0, 0]
        : [10, 20, 110, 20, 110, 60, 10, 60];
      return { model: { content: quad } };
    }
    if (method === "DOM.resolveNode") return { object: { objectId: "obj-1" } };
    if (method === "Page.navigate") {
      currentUrl = params.url;
      return {};
    }
    if (method === "Runtime.evaluate") {
      return { result: { value: { url: currentUrl, title: "KMJ" } } };
    }
    if (method === "Page.captureScreenshot") return { data: "iVBORw0KGgo=" };
    return {};
  };
  const onEvent = (fn) => {
    eventListener = fn;
  };
  return {
    calls,
    cdpSend,
    onEvent,
    emit: (msg) => eventListener?.(msg),
  };
}

test("BrowserCdpTransport handles tabs, AXTree @eN refs, click & fill", async () => {
  const fake = createFakeCdp();
  const transport = new BrowserCdpTransport({
    cdpSend: fake.cdpSend,
    onEvent: fake.onEvent,
  });

  const t1 = await transport.openTab({ url: "https://kmjtechno.com/" });
  const t2 = await transport.openTab({ url: "https://kmjtechno.com/products" });
  assert.equal(transport.listTabs().length, 2);
  await transport.switchTab({ tabId: t1.tabId });
  assert.equal(transport.listTabs()[0].active, true);

  const snap = await transport.snapshotAxTree({ sessionId: t1.sessionId });
  assert.equal(snap.count, 2);
  assert.equal(snap.items[0].ref, "@e1");
  assert.match(snap.text, /@e1 \[button\] Submit Order/);

  const clicked = await transport.click({
    sessionId: t1.sessionId,
    selector: "@e1",
  });
  assert.equal(clicked.clicked, true);
  assert.equal(clicked.x, 60);
  assert.equal(clicked.y, 40);

  const typed = await transport.type({
    sessionId: t1.sessionId,
    selector: "@e2",
    text: "KMJ CodeBridge",
  });
  assert.equal(typed.typed, true);
  assert.ok(fake.calls.some((c) => c.method === "DOM.focus"));
  assert.ok(fake.calls.some((c) => c.method === "Input.insertText"));

  await transport.selectOption({
    sessionId: t1.sessionId,
    selector: "select#plan",
    value: "pro",
  });
  await transport.scroll({ sessionId: t1.sessionId, x: 0, y: 400 });
  await transport.submitForm({
    sessionId: t1.sessionId,
    selector: "form#checkout",
  });
  const shot = await transport.captureScreenshot({ sessionId: t1.sessionId });
  assert.equal(shot.format, "png");

  // Navigation invalidates stale @eN refs
  await transport.goto({
    sessionId: t1.sessionId,
    url: "https://kmjtechno.com/login",
  });
  await assert.rejects(
    () => transport.click({ sessionId: t1.sessionId, selector: "@e1" }),
    (err) => err.code === "BROWSER_CDP_STALE_REF",
  );

  await transport.closeTab({ tabId: t2.tabId });
  assert.equal(transport.listTabs().length, 1);
});

test("BrowserCdpTransport rejects 0x0 hidden elements and root launch", async () => {
  const fake = createFakeCdp({ hiddenBox: true });
  const transport = new BrowserCdpTransport({ cdpSend: fake.cdpSend });
  const tab = await transport.openTab({ url: "https://kmjtechno.com/" });
  await assert.rejects(
    () => transport.click({ sessionId: tab.sessionId, selector: "#hidden" }),
    (err) => err.code === "BROWSER_CDP_ELEMENT_NOT_VISIBLE",
  );

  assert.throws(
    () => computeVisibleBoxCenter([0, 0, 0, 0, 0, 0, 0, 0]),
    (err) => err.code === "BROWSER_CDP_ELEMENT_NOT_VISIBLE",
  );

  const rootClient = new CdpPipeClient({
    platform: "linux",
    getuid: () => 0,
  });
  await assert.rejects(
    () => rootClient.launch(),
    (err) => err.code === "BROWSER_ROOT_UNSAFE",
  );

  const compact = buildCompactAxSnapshot([{ role: { value: "button" } }]);
  assert.equal(compact.count, 0);
});
