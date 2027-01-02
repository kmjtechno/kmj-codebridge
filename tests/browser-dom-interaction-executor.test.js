import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserGrantRegistry,
  createBrowserGrant,
} from "../src/browser-grants.js";
import {
  BROWSER_DOM_INTERACTION_OPS,
  UniversalBrowserDomInteractionExecutor,
} from "../src/browser-dom-interaction-executor.js";

const T0 = 1_800_000_000_000;
const PUBLIC_DNS = [{ address: "93.184.216.34", family: 4 }];
const RESOURCES = {
  activeOwnerJobs: 1,
  freeMemoryMb: 2048,
  loadAvg1m: 0.4,
  cpuCount: 4,
};

function makeHarness(scopes = ["read", "click", "type"]) {
  const grants = new BrowserGrantRegistry({ now: () => T0 });
  const grant = createBrowserGrant(
    {
      tenant: "t1",
      device: "dev1",
      project: "proj1",
      origin: "https://kmjtechno.com",
      scopes,
      ttlMs: 120_000,
    },
    { now: () => T0, idFactory: () => "g-dom-1" },
  );
  const grantId = grants.register(grant);
  const request = {
    grantId,
    tenant: "t1",
    device: "dev1",
    project: "proj1",
    url: "https://kmjtechno.com/dashboard",
    resolvedAddresses: PUBLIC_DNS,
  };
  const transport = {
    async querySelector() {
      return { found: true, text: "KMJ Dashboard" };
    },
    async querySelectorAll() {
      return {
        items: [
          { tag: "li", text: "Alpha" },
          { tag: "li", text: "Beta" },
        ],
      };
    },
    async getAttributes() {
      return { attributes: { role: "main", "data-env": "prod" } };
    },
    async click() {
      return { clicked: true };
    },
    async type() {
      return { typed: true };
    },
    async selectOption() {
      return { selected: true };
    },
    async scroll() {
      return { scrolled: true };
    },
    async submitForm() {
      return { submitted: true };
    },
  };
  const executor = new UniversalBrowserDomInteractionExecutor({
    grantRegistry: grants,
    transport,
    now: () => T0,
  });
  return { executor, request };
}

test("UniversalBrowserDomInteractionExecutor executes scoped DOM & interaction ops with valid receipt chain", async () => {
  assert.equal(BROWSER_DOM_INTERACTION_OPS.length, 10);
  const { executor, request } = makeHarness();
  const sessionId = "sess-dom-1";

  const q = await executor.querySelector(
    { sessionId, request, selector: "h1.title" },
    {},
    RESOURCES,
  );
  assert.equal(q.found, true);
  assert.equal(q.text, "KMJ Dashboard");

  const all = await executor.querySelectorAll(
    { sessionId, request, selector: "ul > li", limit: 10 },
    {},
    RESOURCES,
  );
  assert.equal(all.count, 2);

  const attrs = await executor.getAttributes(
    { sessionId, request, selector: "main" },
    {},
    RESOURCES,
  );
  assert.equal(attrs.attributes.role, "main");

  const clicked = await executor.click(
    { sessionId, request, selector: "button.save" },
    {},
    RESOURCES,
  );
  assert.equal(clicked.clicked, true);

  const typed = await executor.type(
    { sessionId, request, selector: "input.search", text: "codebridge" },
    {},
    RESOURCES,
  );
  assert.equal(typed.typed, true);

  const sel = await executor.selectOption(
    { sessionId, request, selector: "select.plan", value: "elite" },
    {},
    RESOURCES,
  );
  assert.equal(sel.selected, true);

  const scrolled = await executor.scroll(
    { sessionId, request, x: 0, y: 400 },
    {},
    RESOURCES,
  );
  assert.equal(scrolled.y, 400);

  const submitted = await executor.submitForm(
    {
      sessionId,
      request,
      selector: "form.feedback",
      idempotencyKey: "sub-tok-001",
      actionId: "act-submit-1",
    },
    { consentedActionId: "act-submit-1" },
    RESOURCES,
  );
  assert.equal(submitted.submitted, true);

  assert.equal(executor.getReceipts().length, 8);
  assert.equal(executor.verifyReceiptChain(), true);
});

test("UniversalBrowserDomInteractionExecutor blocks missing scopes, sensitive fields, duplicate submits, and bad selectors", async () => {
  const readOnly = makeHarness(["read"]);
  const sessionId = "sess-dom-2";

  await assert.rejects(
    () =>
      readOnly.executor.click({
        sessionId,
        request: readOnly.request,
        selector: "button.delete",
      }),
    /BROWSER_GRANT_ACTION_NOT_ALLOWED/,
  );

  const full = makeHarness();
  await assert.rejects(
    () =>
      full.executor.type({
        sessionId,
        request: full.request,
        selector: "input[name=password]",
        text: "hello-world",
      }),
    /BROWSER_CREDENTIAL_INPUT_FORBIDDEN/,
  );

  await full.executor.submitForm(
    {
      sessionId,
      request: full.request,
      selector: "form.order",
      idempotencyKey: "dup-tok-9901",
      actionId: "act-submit-2",
    },
    { consentedActionId: "act-submit-2" },
  );
  await assert.rejects(
    () =>
      full.executor.submitForm(
        {
          sessionId,
          request: full.request,
          selector: "form.order",
          idempotencyKey: "dup-tok-9901",
          actionId: "act-submit-3",
        },
        { consentedActionId: "act-submit-3" },
      ),
    /BROWSER_DUPLICATE_FORM_SUBMIT_BLOCKED/,
  );

  await assert.rejects(
    () =>
      full.executor.querySelector({
        sessionId,
        request: full.request,
        selector: "",
      }),
    /BROWSER_DOM_SELECTOR_INVALID/,
  );
});
