import crypto from "node:crypto";
import { ScopedBrowserActionGuard } from "./browser-actions-and-diagnostics.js";
import { assertBrowserResourceBudget } from "./browser-mission-control.js";

export const BROWSER_DOM_MAX_TEXT_CHARS = 16_384;
export const BROWSER_DOM_MAX_NODES = 100;
export const BROWSER_DOM_MAX_SELECTOR_CHARS = 512;

export const BROWSER_DOM_INTERACTION_OPS = Object.freeze([
  "dom.query",
  "dom.query_all",
  "dom.attributes",
  "dom.bounding_box",
  "action.hover",
  "action.scroll",
  "action.click",
  "action.select_option",
  "action.type",
  "action.submit_form",
]);

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

function validateSelector(selector) {
  if (typeof selector !== "string") {
    fail("BROWSER_DOM_SELECTOR_INVALID");
  }
  const trimmed = selector.trim();
  if (
    !trimmed ||
    trimmed.length > BROWSER_DOM_MAX_SELECTOR_CHARS ||
    /[\r\n\x00-\x1f]/.test(trimmed)
  ) {
    fail("BROWSER_DOM_SELECTOR_INVALID");
  }
  return trimmed;
}

function clampText(value) {
  if (typeof value !== "string") return "";
  if (value.length <= BROWSER_DOM_MAX_TEXT_CHARS) return value;
  return value.slice(0, BROWSER_DOM_MAX_TEXT_CHARS);
}

function hashPayload(payload) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
}

export class UniversalBrowserDomInteractionExecutor {
  constructor({ grantRegistry, transport, now = () => Date.now() } = {}) {
    this._guard = new ScopedBrowserActionGuard({ grantRegistry, now });
    if (!transport || typeof transport !== "object") {
      fail("BROWSER_DOM_TRANSPORT_REQUIRED");
    }
    this._transport = transport;
    this._now = now;
    this._receipts = [];
    this._lastHash = "0".repeat(64);
  }

  _record(sessionId, operationId, meta) {
    const seq = this._receipts.length + 1;
    const timestamp = new Date(this._now()).toISOString();
    const body = {
      seq,
      timestamp,
      sessionId,
      operationId,
      prevHash: this._lastHash,
      meta,
    };
    const hash = hashPayload(body);
    const receipt = Object.freeze({ ...body, hash });
    this._receipts.push(receipt);
    this._lastHash = hash;
    return receipt;
  }

  _authorize(operationId, sessionId, request, options, resourceSnapshot) {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      fail("BROWSER_DOM_SESSION_INVALID");
    }
    if (resourceSnapshot) {
      assertBrowserResourceBudget(resourceSnapshot);
    }
    return this._guard.authorizeAction(operationId, request, options);
  }

  async querySelector(
    { sessionId, request, selector },
    options,
    resourceSnapshot,
  ) {
    const sel = validateSelector(selector);
    this._authorize(
      "dom.query",
      sessionId,
      { ...request, selector: sel },
      options,
      resourceSnapshot,
    );
    const raw = await this._transport.querySelector({
      sessionId,
      selector: sel,
    });
    const found = Boolean(raw?.found);
    const text = clampText(raw?.text);
    const receipt = this._record(sessionId, "dom.query", {
      selector: sel,
      found,
      textChars: text.length,
    });
    return { operationId: "dom.query", sessionId, found, text, receipt };
  }

  async querySelectorAll(
    { sessionId, request, selector, limit = 50 },
    options,
    resourceSnapshot,
  ) {
    const sel = validateSelector(selector);
    const maxNodes = Math.min(
      Math.max(1, Number.isInteger(limit) ? limit : 50),
      BROWSER_DOM_MAX_NODES,
    );
    this._authorize(
      "dom.query_all",
      sessionId,
      { ...request, selector: sel },
      options,
      resourceSnapshot,
    );
    const raw = await this._transport.querySelectorAll({
      sessionId,
      selector: sel,
      limit: maxNodes,
    });
    const items = Array.isArray(raw?.items)
      ? raw.items.slice(0, maxNodes).map((item) => ({
          tag: typeof item?.tag === "string" ? item.tag : "",
          text: clampText(item?.text),
        }))
      : [];
    const receipt = this._record(sessionId, "dom.query_all", {
      selector: sel,
      count: items.length,
    });
    return {
      operationId: "dom.query_all",
      sessionId,
      count: items.length,
      items,
      receipt,
    };
  }

  async getAttributes(
    { sessionId, request, selector },
    options,
    resourceSnapshot,
  ) {
    const sel = validateSelector(selector);
    this._authorize(
      "dom.attributes",
      sessionId,
      { ...request, selector: sel },
      options,
      resourceSnapshot,
    );
    const raw = await this._transport.getAttributes({
      sessionId,
      selector: sel,
    });
    const attributes =
      raw?.attributes && typeof raw.attributes === "object"
        ? { ...raw.attributes }
        : {};
    const receipt = this._record(sessionId, "dom.attributes", {
      selector: sel,
      keys: Object.keys(attributes).length,
    });
    return {
      operationId: "dom.attributes",
      sessionId,
      attributes,
      receipt,
    };
  }

  async click({ sessionId, request, selector }, options, resourceSnapshot) {
    const sel = validateSelector(selector);
    this._authorize(
      "action.click",
      sessionId,
      { ...request, selector: sel },
      options,
      resourceSnapshot,
    );
    const raw = await this._transport.click({ sessionId, selector: sel });
    const clicked = Boolean(raw?.clicked ?? true);
    const receipt = this._record(sessionId, "action.click", {
      selector: sel,
      clicked,
    });
    return { operationId: "action.click", sessionId, clicked, receipt };
  }

  async type(
    { sessionId, request, selector, text, inputType },
    options,
    resourceSnapshot,
  ) {
    const sel = validateSelector(selector);
    if (typeof text !== "string") {
      fail("BROWSER_DOM_INPUT_INVALID");
    }
    this._authorize(
      "action.type",
      sessionId,
      { ...request, selector: sel, text, inputType },
      options,
      resourceSnapshot,
    );
    const raw = await this._transport.type({
      sessionId,
      selector: sel,
      text,
    });
    const typed = Boolean(raw?.typed ?? true);
    const receipt = this._record(sessionId, "action.type", {
      selector: sel,
      typed,
      chars: text.length,
    });
    return { operationId: "action.type", sessionId, typed, receipt };
  }

  async selectOption(
    { sessionId, request, selector, value },
    options,
    resourceSnapshot,
  ) {
    const sel = validateSelector(selector);
    if (typeof value !== "string" || !value.length) {
      fail("BROWSER_DOM_OPTION_INVALID");
    }
    this._authorize(
      "action.select_option",
      sessionId,
      { ...request, selector: sel },
      options,
      resourceSnapshot,
    );
    const raw = await this._transport.selectOption({
      sessionId,
      selector: sel,
      value,
    });
    const selected = Boolean(raw?.selected ?? true);
    const receipt = this._record(sessionId, "action.select_option", {
      selector: sel,
      selected,
    });
    return {
      operationId: "action.select_option",
      sessionId,
      selected,
      receipt,
    };
  }

  async scroll(
    { sessionId, request, x = 0, y = 0 },
    options,
    resourceSnapshot,
  ) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      fail("BROWSER_DOM_SCROLL_INVALID");
    }
    this._authorize(
      "action.scroll",
      sessionId,
      request,
      options,
      resourceSnapshot,
    );
    await this._transport.scroll({ sessionId, x, y });
    const receipt = this._record(sessionId, "action.scroll", { x, y });
    return { operationId: "action.scroll", sessionId, x, y, receipt };
  }

  async submitForm(
    { sessionId, request, selector, idempotencyKey, actionId },
    options,
    resourceSnapshot,
  ) {
    const sel = validateSelector(selector);
    this._authorize(
      "action.submit_form",
      sessionId,
      { ...request, selector: sel, idempotencyKey, actionId },
      options,
      resourceSnapshot,
    );
    const raw = await this._transport.submitForm({
      sessionId,
      selector: sel,
    });
    const submitted = Boolean(raw?.submitted ?? true);
    const receipt = this._record(sessionId, "action.submit_form", {
      selector: sel,
      submitted,
    });
    return {
      operationId: "action.submit_form",
      sessionId,
      submitted,
      receipt,
    };
  }

  verifyReceiptChain() {
    let prev = "0".repeat(64);
    for (let i = 0; i < this._receipts.length; i += 1) {
      const r = this._receipts[i];
      if (r.seq !== i + 1 || r.prevHash !== prev) {
        return false;
      }
      const expected = hashPayload({
        seq: r.seq,
        timestamp: r.timestamp,
        sessionId: r.sessionId,
        operationId: r.operationId,
        prevHash: r.prevHash,
        meta: r.meta,
      });
      if (r.hash !== expected) {
        return false;
      }
      prev = r.hash;
    }
    return true;
  }

  getReceipts() {
    return this._receipts.slice();
  }
}
