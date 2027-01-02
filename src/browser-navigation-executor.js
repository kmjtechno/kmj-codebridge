import crypto from "node:crypto";
import {
  assertResolvedAddressesPublic,
  authorizeBrowserNavigation,
} from "./browser-grants.js";
import { assertBrowserResourceBudget } from "./browser-mission-control.js";

export const BROWSER_NAV_MIN_TIMEOUT_MS = 100;
export const BROWSER_NAV_MAX_TIMEOUT_MS = 30_000;
export const BROWSER_NAV_DEFAULT_TIMEOUT_MS = 10_000;
export const BROWSER_NAV_MAX_HISTORY = 64;
export const BROWSER_NAV_MAX_SELECTOR_CHARS = 512;

export const BROWSER_NAV_OPERATIONS = Object.freeze([
  "goto",
  "reload",
  "go_back",
  "go_forward",
  "wait_for_navigation",
  "wait_for_selector",
  "wait_for_network_idle",
  "get_url_title",
]);

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

function normalizeTimeout(timeoutMs) {
  if (timeoutMs === undefined || timeoutMs === null) {
    return BROWSER_NAV_DEFAULT_TIMEOUT_MS;
  }
  if (
    typeof timeoutMs !== "number" ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < BROWSER_NAV_MIN_TIMEOUT_MS ||
    timeoutMs > BROWSER_NAV_MAX_TIMEOUT_MS
  ) {
    fail("BROWSER_NAV_TIMEOUT_INVALID");
  }
  return timeoutMs;
}

function validateSelector(selector) {
  if (typeof selector !== "string") {
    fail("BROWSER_NAV_SELECTOR_INVALID");
  }
  const trimmed = selector.trim();
  if (
    !trimmed ||
    trimmed.length > BROWSER_NAV_MAX_SELECTOR_CHARS ||
    /[\r\n\x00-\x1f]/.test(trimmed)
  ) {
    fail("BROWSER_NAV_SELECTOR_INVALID");
  }
  return trimmed;
}

function hashPayload(payload) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
}

export class UniversalBrowserNavigationExecutor {
  constructor({ grantRegistry, transport, now = () => Date.now() } = {}) {
    if (!grantRegistry || typeof grantRegistry.authorize !== "function") {
      fail("BROWSER_GRANT_REGISTRY_REQUIRED");
    }
    if (!transport || typeof transport !== "object") {
      fail("BROWSER_NAV_TRANSPORT_REQUIRED");
    }
    this._grants = grantRegistry;
    this._transport = transport;
    this._now = now;
    this._history = new Map();
    this._receipts = [];
    this._lastHash = "0".repeat(64);
  }

  _requireAuthorized(subject, url, resolvedAddresses, resourceSnapshot) {
    if (resourceSnapshot) {
      assertBrowserResourceBudget(resourceSnapshot);
    }
    this._grants.authorize(subject.grantId, {
      tenant: subject.tenant,
      device: subject.device,
      project: subject.project,
      url: url ?? subject.origin,
      action: "read",
    });
    const grantOrigin = { origin: subject.origin };
    if (resolvedAddresses !== undefined) {
      assertResolvedAddressesPublic(resolvedAddresses);
    }
    if (url !== undefined) {
      authorizeBrowserNavigation(grantOrigin, url, url);
    }
    return grantOrigin;
  }

  _record(sessionId, operation, meta) {
    const seq = this._receipts.length + 1;
    const timestamp = new Date(this._now()).toISOString();
    const body = {
      seq,
      timestamp,
      sessionId,
      operation,
      prevHash: this._lastHash,
      meta,
    };
    const hash = hashPayload(body);
    const receipt = Object.freeze({ ...body, hash });
    this._receipts.push(receipt);
    this._lastHash = hash;
    return receipt;
  }

  _sessionHistory(sessionId) {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      fail("BROWSER_NAV_SESSION_INVALID");
    }
    let state = this._history.get(sessionId);
    if (!state) {
      state = { entries: [], index: -1 };
      this._history.set(sessionId, state);
    }
    return state;
  }

  async goto(
    { sessionId, subject, url, resolvedAddresses, timeoutMs },
    resourceSnapshot,
  ) {
    const timeout = normalizeTimeout(timeoutMs);
    const grant = this._requireAuthorized(
      subject,
      url,
      resolvedAddresses,
      resourceSnapshot,
    );
    const state = this._sessionHistory(sessionId);
    const result = await this._transport.goto({
      sessionId,
      url,
      timeoutMs: timeout,
    });
    const finalUrl = result?.finalUrl ?? url;
    authorizeBrowserNavigation(grant, url, finalUrl);

    const nextEntries = state.entries.slice(0, state.index + 1);
    nextEntries.push(finalUrl);
    if (nextEntries.length > BROWSER_NAV_MAX_HISTORY) {
      nextEntries.shift();
    }
    state.entries = nextEntries;
    state.index = nextEntries.length - 1;

    const title = typeof result?.title === "string" ? result.title : "";
    const statusCode =
      typeof result?.statusCode === "number" ? result.statusCode : 200;
    const receipt = this._record(sessionId, "goto", {
      url: finalUrl,
      statusCode,
      title,
    });
    return {
      operation: "goto",
      sessionId,
      url: finalUrl,
      title,
      statusCode,
      receipt,
    };
  }

  async reload({ sessionId, subject, timeoutMs }, resourceSnapshot) {
    const timeout = normalizeTimeout(timeoutMs);
    const state = this._sessionHistory(sessionId);
    if (state.index < 0) {
      fail("BROWSER_NAV_NO_ACTIVE_PAGE");
    }
    const currentUrl = state.entries[state.index];
    const grant = this._requireAuthorized(
      subject,
      currentUrl,
      undefined,
      resourceSnapshot,
    );
    const result = await this._transport.reload({
      sessionId,
      timeoutMs: timeout,
    });
    const finalUrl = result?.finalUrl ?? currentUrl;
    authorizeBrowserNavigation(grant, currentUrl, finalUrl);
    const receipt = this._record(sessionId, "reload", { url: finalUrl });
    return { operation: "reload", sessionId, url: finalUrl, receipt };
  }

  async goBack({ sessionId, subject, timeoutMs }, resourceSnapshot) {
    const timeout = normalizeTimeout(timeoutMs);
    const state = this._sessionHistory(sessionId);
    if (state.index <= 0) {
      fail("BROWSER_NAV_HISTORY_AT_START");
    }
    const targetUrl = state.entries[state.index - 1];
    const grant = this._requireAuthorized(
      subject,
      targetUrl,
      undefined,
      resourceSnapshot,
    );
    const result = await this._transport.goBack({
      sessionId,
      timeoutMs: timeout,
    });
    const finalUrl = result?.finalUrl ?? targetUrl;
    authorizeBrowserNavigation(grant, targetUrl, finalUrl);
    state.index -= 1;
    const receipt = this._record(sessionId, "go_back", { url: finalUrl });
    return { operation: "go_back", sessionId, url: finalUrl, receipt };
  }

  async goForward({ sessionId, subject, timeoutMs }, resourceSnapshot) {
    const timeout = normalizeTimeout(timeoutMs);
    const state = this._sessionHistory(sessionId);
    if (state.index < 0 || state.index >= state.entries.length - 1) {
      fail("BROWSER_NAV_HISTORY_AT_END");
    }
    const targetUrl = state.entries[state.index + 1];
    const grant = this._requireAuthorized(
      subject,
      targetUrl,
      undefined,
      resourceSnapshot,
    );
    const result = await this._transport.goForward({
      sessionId,
      timeoutMs: timeout,
    });
    const finalUrl = result?.finalUrl ?? targetUrl;
    authorizeBrowserNavigation(grant, targetUrl, finalUrl);
    state.index += 1;
    const receipt = this._record(sessionId, "go_forward", { url: finalUrl });
    return { operation: "go_forward", sessionId, url: finalUrl, receipt };
  }

  async waitForNavigation({ sessionId, subject, timeoutMs }, resourceSnapshot) {
    const timeout = normalizeTimeout(timeoutMs);
    const grant = this._requireAuthorized(
      subject,
      undefined,
      undefined,
      resourceSnapshot,
    );
    const state = this._sessionHistory(sessionId);
    const result = await this._transport.waitForNavigation({
      sessionId,
      timeoutMs: timeout,
    });
    const finalUrl = result?.finalUrl ?? state.entries[state.index] ?? "";
    if (finalUrl) {
      authorizeBrowserNavigation(grant, finalUrl, finalUrl);
    }
    const receipt = this._record(sessionId, "wait_for_navigation", {
      url: finalUrl,
      timeoutMs: timeout,
    });
    return {
      operation: "wait_for_navigation",
      sessionId,
      url: finalUrl,
      receipt,
    };
  }

  async waitForSelector(
    { sessionId, subject, selector, timeoutMs },
    resourceSnapshot,
  ) {
    const timeout = normalizeTimeout(timeoutMs);
    const validSelector = validateSelector(selector);
    this._requireAuthorized(subject, undefined, undefined, resourceSnapshot);
    this._sessionHistory(sessionId);
    const result = await this._transport.waitForSelector({
      sessionId,
      selector: validSelector,
      timeoutMs: timeout,
    });
    const matched = Boolean(result?.matched);
    const receipt = this._record(sessionId, "wait_for_selector", {
      selector: validSelector,
      matched,
    });
    return {
      operation: "wait_for_selector",
      sessionId,
      selector: validSelector,
      matched,
      receipt,
    };
  }

  async waitForNetworkIdle(
    { sessionId, subject, timeoutMs },
    resourceSnapshot,
  ) {
    const timeout = normalizeTimeout(timeoutMs);
    this._requireAuthorized(subject, undefined, undefined, resourceSnapshot);
    this._sessionHistory(sessionId);
    const result = await this._transport.waitForNetworkIdle({
      sessionId,
      timeoutMs: timeout,
    });
    const idle = Boolean(result?.idle ?? true);
    const receipt = this._record(sessionId, "wait_for_network_idle", {
      idle,
      timeoutMs: timeout,
    });
    return { operation: "wait_for_network_idle", sessionId, idle, receipt };
  }

  async getUrlTitle({ sessionId, subject }, resourceSnapshot) {
    const grant = this._requireAuthorized(
      subject,
      undefined,
      undefined,
      resourceSnapshot,
    );
    const state = this._sessionHistory(sessionId);
    const result = await this._transport.getUrlTitle({ sessionId });
    const url = result?.url ?? state.entries[state.index] ?? "";
    if (url) {
      authorizeBrowserNavigation(grant, url, url);
    }
    const title = typeof result?.title === "string" ? result.title : "";
    const receipt = this._record(sessionId, "get_url_title", { url, title });
    return { operation: "get_url_title", sessionId, url, title, receipt };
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
        operation: r.operation,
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
