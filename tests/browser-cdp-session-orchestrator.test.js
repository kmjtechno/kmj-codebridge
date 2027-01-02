import test from "node:test";
import assert from "node:assert/strict";
import { TRUSTED_HOST_GRANT_SOURCE } from "../src/browser-host-grant-bridge.js";
import {
  BrowserCdpSessionOrchestrator,
  MAX_INTERACTIVE_SEQUENCE_STEPS,
  MAX_ORCHESTRATED_SESSIONS,
} from "../src/browser-cdp-session-orchestrator.js";

const CONFIG = { tenant: "kmj-tenant", id: "kmj-codebridge-elite" };
const PROJECT = "kmj-codebridge";
const ORIGIN = "https://portal.example.com";

function createFakeClient() {
  let targetSeq = 0;
  let currentUrl = `${ORIGIN}/home`;
  let closed = false;

  return {
    get closed() {
      return closed;
    },
    onEvent() {
      return () => {};
    },
    async close() {
      closed = true;
    },
    async send(method, params = {}) {
      if (method === "Target.createTarget") {
        targetSeq += 1;
        currentUrl = params.url || currentUrl;
        return { targetId: `tab-${targetSeq}` };
      }
      if (method === "Target.attachToTarget") {
        return { sessionId: `cdp-${params.targetId}` };
      }
      if (method === "Runtime.evaluate") {
        if (String(params.expression).includes("location.href")) {
          return { result: { value: { url: currentUrl, title: "KMJ" } } };
        }
        return { result: { value: true } };
      }
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            {
              ignored: false,
              role: { value: "button" },
              name: { value: "Save" },
              backendDOMNodeId: 11,
            },
            {
              ignored: false,
              role: { value: "textbox" },
              name: { value: "Email" },
              backendDOMNodeId: 12,
            },
          ],
        };
      }
      if (method === "DOM.pushNodesByBackendIdsToFrontend") {
        return { nodeIds: [params.backendNodeIds[0] + 500] };
      }
      if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
      if (method === "DOM.querySelector") return { nodeId: 901 };
      if (method === "DOM.getBoxModel") {
        return { model: { content: [0, 0, 100, 0, 100, 40, 0, 40] } };
      }
      if (method === "DOM.resolveNode") return { object: { objectId: "o1" } };
      if (method === "Page.captureScreenshot") {
        return { data: Buffer.from("png-ok").toString("base64") };
      }
      return {};
    },
  };
}

function createOrchestrator({ nowRef = { ms: 1_700_000_000_000 } } = {}) {
  const clients = [];
  let seq = 0;
  const orch = new BrowserCdpSessionOrchestrator({
    config: CONFIG,
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    now: () => nowRef.ms,
    idFactory: () => `sess-${++seq}`,
    clientFactory: async () => {
      const c = createFakeClient();
      clients.push(c);
      return c;
    },
  });
  return { orch, clients, nowRef };
}

test("BrowserCdpSessionOrchestrator runs full interactive Chrome CDP workflow and tears down cleanly", async () => {
  const { orch, clients } = createOrchestrator();
  const sess = await orch.startSession({
    source: TRUSTED_HOST_GRANT_SOURCE,
    hostVerified: true,
    project: PROJECT,
    origin: ORIGIN,
    scopes: ["read", "click", "type"],
  });
  assert.equal(sess.sessionId, "sess-1");
  assert.equal(orch.listSessions().length, 1);

  const pageUrl = `${ORIGIN}/home`;
  const seq = await orch.runInteractiveSequence(sess.sessionId, [
    { tool: "browser_cdp_tabs", args: { action: "open", url: pageUrl } },
    {
      tool: "browser_cdp_snapshot",
      args: { sessionId: "$activeTab", url: pageUrl },
    },
    {
      tool: "browser_cdp_interact",
      args: {
        sessionId: "$activeTab",
        url: pageUrl,
        action: "click",
        selector: "@e1",
      },
    },
    {
      tool: "browser_cdp_interact",
      args: {
        sessionId: "$activeTab",
        url: pageUrl,
        action: "type",
        selector: "@e2",
        text: "ops@example.com",
      },
    },
    {
      tool: "browser_cdp_interact",
      args: {
        sessionId: "$activeTab",
        url: pageUrl,
        action: "select_option",
        selector: "#tier",
        value: "enterprise",
      },
    },
    {
      tool: "browser_cdp_interact",
      args: {
        sessionId: "$activeTab",
        url: pageUrl,
        action: "scroll",
        x: 0,
        y: 300,
      },
    },
    {
      tool: "browser_cdp_interact",
      args: {
        sessionId: "$activeTab",
        url: pageUrl,
        action: "submit_form",
        selector: "#profile-form",
        idempotencyKey: "submit-profile-001",
        actionId: "a-1",
        consentedActionId: "a-1",
      },
    },
    {
      tool: "browser_cdp_screenshot",
      args: { sessionId: "$activeTab", url: pageUrl },
    },
  ]);

  assert.equal(seq.completedSteps, 8);
  assert.equal(seq.receiptChainValid, true);
  assert.equal(seq.receiptCount, 8);
  assert.equal(seq.results[7].redaction.applied, true);

  const closed = await orch.closeSession(sess.sessionId);
  assert.equal(closed.closed, true);
  assert.equal(clients[0].closed, true);
  assert.equal(orch.listSessions().length, 0);
});

test("BrowserCdpSessionOrchestrator enforces 5-session cap, TTL pruning, sequence bounds, and trusted-host grants", async () => {
  const { orch, clients, nowRef } = createOrchestrator();

  await assert.rejects(
    () =>
      orch.startSession({
        source: "MCP_TOOL",
        hostVerified: false,
        project: PROJECT,
        origin: ORIGIN,
      }),
    { code: "BROWSER_GRANT_MCP_ISSUANCE_FORBIDDEN" },
  );

  for (let i = 0; i < MAX_ORCHESTRATED_SESSIONS; i++) {
    await orch.startSession({
      source: TRUSTED_HOST_GRANT_SOURCE,
      hostVerified: true,
      project: PROJECT,
      origin: ORIGIN,
      ttlMs: 60_000,
    });
  }
  assert.equal(orch.listSessions().length, MAX_ORCHESTRATED_SESSIONS);

  await assert.rejects(
    () =>
      orch.startSession({
        source: TRUSTED_HOST_GRANT_SOURCE,
        hostVerified: true,
        project: PROJECT,
        origin: ORIGIN,
      }),
    { code: "BROWSER_SESSION_LIMIT_EXCEEDED" },
  );

  const tooMany = Array.from(
    { length: MAX_INTERACTIVE_SEQUENCE_STEPS + 1 },
    () => ({ tool: "browser_operation_catalog", args: {} }),
  );
  await assert.rejects(() => orch.runInteractiveSequence("sess-1", tooMany), {
    code: "BROWSER_SEQUENCE_LIMIT_EXCEEDED",
  });

  nowRef.ms += 61_000;
  const pruned = await orch.pruneExpiredSessions();
  assert.equal(pruned.pruned, MAX_ORCHESTRATED_SESSIONS);
  assert.equal(pruned.active, 0);
  assert.ok(clients.every((c) => c.closed === true));

  const fresh = await orch.startSession({
    source: TRUSTED_HOST_GRANT_SOURCE,
    hostVerified: true,
    project: PROJECT,
    origin: ORIGIN,
  });
  const all = await orch.closeAll();
  assert.equal(all.closedCount, 1);
  assert.equal(all.active, 0);
  assert.ok(fresh.sessionId);
});
