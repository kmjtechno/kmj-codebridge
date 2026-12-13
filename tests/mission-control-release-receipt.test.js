import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { KMJ_MISSION_CONTROL_HTML } from "../src/mission-control-ui.js";

function fixture() {
  const elements = new Map();
  const messages = [];
  const element = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        value: "",
        disabled: true,
        textContent: "",
        addEventListener() {},
      });
    }
    return elements.get(id);
  };
  const context = {
    latest: { device: "kmj-codebridge-elite", project: "kmj-codebridge" },
    initialized: true,
    document: { getElementById: element },
    window: { parent: { postMessage: (message) => messages.push(message) } },
    text: (id, value) => {
      element(id).textContent = value;
    },
  };
  const start = KMJ_MISSION_CONTROL_HTML.indexOf(
    "// Release receipt controls:",
  );
  const end = KMJ_MISSION_CONTROL_HTML.indexOf(
    "// End release receipt controls.",
  );
  assert.ok(start >= 0 && end > start);
  runInNewContext(KMJ_MISSION_CONTROL_HTML.slice(start, end), context);
  return { context, element, messages };
}

function recorded(overrides = {}) {
  return {
    state: "REQUEST_RECORDED",
    authorization: "NONE",
    execution: "NOT_PERFORMED",
    liveStatus: "UNVERIFIED",
    intent: {
      projectId: "codebridge",
      requestKey: "release-01",
      revision: "a".repeat(40),
      ...overrides,
    },
  };
}

function reply(f, id, data) {
  return f.context.receiveReleaseReceipt({
    id,
    result: { structuredContent: data },
  });
}

test("receipt lookup uses only a scoped read and displays exact SHA, not LIVE", () => {
  const f = fixture();
  f.element("releaseReceiptKey").value = "release-01";
  f.context.readReleaseReceipt();
  assert.equal(f.messages.length, 1);
  const message = f.messages[0];
  assert.equal(message.params.name, "release_status");
  assert.equal(message.params.arguments.projectId, "codebridge");
  assert.equal(message.params.arguments.requestKey, "release-01");
  assert.equal(f.element("releaseReceiptRead").disabled, true);
  f.context.readReleaseReceipt();
  assert.equal(f.messages.length, 1);
  assert.equal(reply(f, message.id, recorded()), true);
  assert.equal(f.element("releaseReceiptRevision").textContent, "a".repeat(40));
  assert.match(
    f.element("releaseReceiptStatus").textContent,
    /LIVE unverified/,
  );
});

test("invalid scope, key, stale response and mismatched receipt fail closed", () => {
  const f = fixture();
  f.element("releaseReceiptKey").value = "../invalid";
  f.context.readReleaseReceipt();
  assert.equal(f.messages.length, 0);
  f.element("releaseReceiptKey").value = "release-01";
  f.context.latest = { device: "other", project: "kmj-codebridge" };
  f.context.readReleaseReceipt();
  assert.equal(f.messages.length, 0);
  f.context.latest = {
    device: "kmj-codebridge-elite",
    project: "kmj-codebridge",
  };
  f.context.readReleaseReceipt();
  const id = f.messages[0].id;
  assert.equal(reply(f, "wrong-id", recorded()), false);
  assert.equal(reply(f, id, recorded({ requestKey: "different" })), true);
  assert.equal(f.element("releaseReceiptRevision").textContent, "Not verified");
  f.context.readReleaseReceipt();
  const stale = f.messages[1].id;
  f.context.resetReleaseReceipt();
  assert.equal(reply(f, stale, recorded()), false);
  assert.equal(f.element("releaseReceiptRevision").textContent, "Not verified");
});

test("unexpected authorization or live claims are never shown as evidence", () => {
  const f = fixture();
  f.element("releaseReceiptKey").value = "release-01";
  f.context.readReleaseReceipt();
  assert.equal(
    reply(f, f.messages[0].id, { ...recorded(), liveStatus: "LIVE" }),
    true,
  );
  assert.equal(f.element("releaseReceiptRevision").textContent, "Not verified");
  assert.match(f.element("releaseReceiptStatus").textContent, /invalid/);
});
