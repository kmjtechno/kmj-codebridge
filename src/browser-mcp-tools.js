import crypto from "node:crypto";
import { UniversalBrowserEngine } from "./universal-browser-engine.js";
import { ScopedBrowserActionGuard } from "./browser-actions-and-diagnostics.js";
import { BROWSER_CATALOG_TOOL_DEFINITION } from "./browser-catalog-tool.js";
import {
  authorizeLiveNavigation,
  resolveAndAssertPublicOrigin,
} from "./browser-host-grant-bridge.js";

export const DEFAULT_SCREENSHOT_REDACTION_SELECTORS = Object.freeze([
  'input[type="password"]',
  "[data-sensitive]",
  '[autocomplete*="cc-"]',
]);

export const BROWSER_MCP_TOOL_DEFINITIONS = Object.freeze({
  browser_operation_catalog: BROWSER_CATALOG_TOOL_DEFINITION,
  browser_cdp_tabs: Object.freeze({
    name: "browser_cdp_tabs",
    title: "Chrome CDP tab manager",
    description:
      "Open, list, switch, or close Chrome tabs over --remote-debugging-pipe. Requires an active trusted-host browser grant; cannot issue grants.",
    access: "read",
    risk: "READ",
    actions: Object.freeze(["open", "list", "switch", "close"]),
  }),
  browser_cdp_snapshot: Object.freeze({
    name: "browser_cdp_snapshot",
    title: "Chrome CDP compact AXTree snapshot",
    description:
      "Capture a compact @eN interactive AXTree snapshot and current URL/title for an authorized Chrome CDP tab.",
    access: "read",
    risk: "READ",
  }),
  browser_cdp_interact: Object.freeze({
    name: "browser_cdp_interact",
    title: "Chrome CDP scoped page interaction",
    description:
      "Execute scope-guarded goto, click, type, select_option, scroll, or submit_form on an authorized Chrome CDP tab with SHA-256 receipt chaining.",
    access: "write",
    risk: "WRITE",
    actions: Object.freeze([
      "goto",
      "click",
      "type",
      "select_option",
      "scroll",
      "submit_form",
    ]),
  }),
  browser_cdp_screenshot: Object.freeze({
    name: "browser_cdp_screenshot",
    title: "Chrome CDP redacted PNG screenshot",
    description:
      "Capture an authorized PNG screenshot with mandatory sensitive-selector redaction metadata and SHA-256 digest.",
    access: "read",
    risk: "READ",
  }),
});

export const BROWSER_MCP_TOOL_NAMES = Object.freeze(
  Object.keys(BROWSER_MCP_TOOL_DEFINITIONS),
);

const INTERACT_ACTION_MAP = Object.freeze({
  goto: "nav.goto",
  click: "action.click",
  type: "action.type",
  select_option: "action.select_option",
  scroll: "action.scroll",
  submit_form: "action.submit_form",
});

const TAB_ACTION_MAP = Object.freeze({
  open: "tab.open",
  list: "tab.list",
  switch: "tab.switch",
  close: "tab.close",
});

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

function hashPayload(payload) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
}

function requireNonEmptyString(value, code) {
  if (typeof value !== "string" || !value.trim()) fail(code);
  return value.trim();
}

export class BrowserMcpToolDispatcher {
  constructor({
    engine,
    cdpTransport,
    config,
    lookup = undefined,
    now = () => Date.now(),
  } = {}) {
    if (!(engine instanceof UniversalBrowserEngine)) {
      fail("BROWSER_ENGINE_REQUIRED");
    }
    if (!cdpTransport || typeof cdpTransport.openTab !== "function") {
      fail("BROWSER_CDP_TRANSPORT_REQUIRED");
    }
    if (!config || !config.tenant || !config.id) {
      fail("BROWSER_MCP_CONFIG_REQUIRED");
    }
    this._engine = engine;
    this._cdp = cdpTransport;
    this._config = config;
    this._lookupOpts = lookup ? { lookup } : {};
    this._now = now;
    this._guard = new ScopedBrowserActionGuard({
      grantRegistry: engine.grants,
      now,
    });
    this._receipts = [];
    this._lastHash = "0".repeat(64);
  }

  _record(tool, project, meta) {
    const seq = this._receipts.length + 1;
    const timestamp = new Date(this._now()).toISOString();
    const body = {
      seq,
      timestamp,
      device: this._config.id,
      project,
      tool,
      prevHash: this._lastHash,
      meta,
    };
    const hash = hashPayload(body);
    const receipt = Object.freeze({ ...body, hash });
    this._receipts.push(receipt);
    this._lastHash = hash;
    return receipt;
  }

  getReceipts() {
    return this._receipts.slice();
  }

  verifyReceiptChain() {
    let prev = "0".repeat(64);
    for (let i = 0; i < this._receipts.length; i++) {
      const r = this._receipts[i];
      if (r.seq !== i + 1 || r.prevHash !== prev) return false;
      const expected = hashPayload({
        seq: r.seq,
        timestamp: r.timestamp,
        device: r.device,
        project: r.project,
        tool: r.tool,
        prevHash: r.prevHash,
        meta: r.meta,
      });
      if (r.hash !== expected) return false;
      prev = r.hash;
    }
    return true;
  }

  async dispatch(toolName, args = {}) {
    if (args && (args.issueGrant || args.createGrant)) {
      fail("BROWSER_GRANT_MCP_ISSUANCE_FORBIDDEN");
    }
    if (toolName === "browser_operation_catalog") {
      return this._handleCatalog(args);
    }
    if (toolName === "browser_cdp_tabs") return this._handleTabs(args);
    if (toolName === "browser_cdp_snapshot") return this._handleSnapshot(args);
    if (toolName === "browser_cdp_interact") return this._handleInteract(args);
    if (toolName === "browser_cdp_screenshot") {
      return this._handleScreenshot(args);
    }
    fail("BROWSER_MCP_TOOL_UNKNOWN");
  }

  _handleCatalog(args) {
    const projectId = requireNonEmptyString(args.project, "PROJECT_REQUIRED");
    return this._engine.getCatalogSnapshot({
      config: this._config,
      projectId,
      category: args.category,
      status: args.status,
      includeOperations: args.includeOperations ?? true,
    });
  }

  async _handleTabs(args) {
    const project = requireNonEmptyString(args.project, "PROJECT_REQUIRED");
    const grantId = requireNonEmptyString(
      args.grantId,
      "BROWSER_GRANT_REQUIRED",
    );
    const opId = TAB_ACTION_MAP[args.action];
    if (!opId) fail("BROWSER_MCP_TAB_ACTION_INVALID");
    const url = requireNonEmptyString(args.url, "BROWSER_GRANT_URL_INVALID");
    const resolved = await resolveAndAssertPublicOrigin(url, this._lookupOpts);
    this._guard.authorizeAction(opId, {
      grantId,
      tenant: this._config.tenant,
      device: this._config.id,
      project,
      url,
      resolvedAddresses: resolved.addresses,
    });
    let result;
    if (args.action === "open") {
      result = await this._cdp.openTab({ url });
      await authorizeLiveNavigation({
        grantOrigin: resolved.origin,
        requestedUrl: url,
        finalUrl: result.url || url,
        ...this._lookupOpts,
      });
    } else if (args.action === "list") {
      result = { tabs: this._cdp.listTabs() };
    } else if (args.action === "switch") {
      const tabId = requireNonEmptyString(
        args.tabId,
        "BROWSER_CDP_TAB_NOT_FOUND",
      );
      result = await this._cdp.switchTab({ tabId });
    } else {
      const tabId = requireNonEmptyString(
        args.tabId,
        "BROWSER_CDP_TAB_NOT_FOUND",
      );
      result = await this._cdp.closeTab({ tabId });
    }
    const receipt = this._record("browser_cdp_tabs", project, {
      action: args.action,
      origin: resolved.origin,
    });
    return { tool: "browser_cdp_tabs", action: args.action, result, receipt };
  }

  async _handleSnapshot(args) {
    const project = requireNonEmptyString(args.project, "PROJECT_REQUIRED");
    const grantId = requireNonEmptyString(
      args.grantId,
      "BROWSER_GRANT_REQUIRED",
    );
    const sessionId = requireNonEmptyString(
      args.sessionId,
      "BROWSER_SESSION_REQUIRED",
    );
    const url = requireNonEmptyString(args.url, "BROWSER_GRANT_URL_INVALID");
    const resolved = await resolveAndAssertPublicOrigin(url, this._lookupOpts);
    this._guard.authorizeAction("dom.query", {
      grantId,
      tenant: this._config.tenant,
      device: this._config.id,
      project,
      url,
      resolvedAddresses: resolved.addresses,
    });
    const meta = await this._cdp.getUrlTitle({ sessionId });
    if (meta.url) {
      await authorizeLiveNavigation({
        grantOrigin: resolved.origin,
        requestedUrl: url,
        finalUrl: meta.url,
        ...this._lookupOpts,
      });
    }
    const snapshot = await this._cdp.snapshotAxTree({
      sessionId,
      maxRefs: args.maxRefs,
    });
    const receipt = this._record("browser_cdp_snapshot", project, {
      sessionId,
      url: meta.url || url,
      refCount: snapshot.count,
    });
    return {
      tool: "browser_cdp_snapshot",
      sessionId,
      url: meta.url || url,
      title: meta.title || "",
      snapshot,
      receipt,
    };
  }

  async _handleInteract(args) {
    const project = requireNonEmptyString(args.project, "PROJECT_REQUIRED");
    const grantId = requireNonEmptyString(
      args.grantId,
      "BROWSER_GRANT_REQUIRED",
    );
    const sessionId = requireNonEmptyString(
      args.sessionId,
      "BROWSER_SESSION_REQUIRED",
    );
    const opId = INTERACT_ACTION_MAP[args.action];
    if (!opId) fail("BROWSER_MCP_INTERACT_ACTION_INVALID");
    const url = requireNonEmptyString(args.url, "BROWSER_GRANT_URL_INVALID");
    const targetUrl = args.action === "goto" ? (args.targetUrl ?? url) : url;
    const resolved = await resolveAndAssertPublicOrigin(
      targetUrl,
      this._lookupOpts,
    );
    this._guard.authorizeAction(
      opId,
      {
        grantId,
        tenant: this._config.tenant,
        device: this._config.id,
        project,
        url: targetUrl,
        resolvedAddresses: resolved.addresses,
        selector: args.selector,
        inputType: args.inputType,
        text: args.text,
        idempotencyKey: args.idempotencyKey,
        actionId: args.actionId,
      },
      { consentedActionId: args.consentedActionId ?? null },
    );
    let result;
    if (args.action === "goto") {
      result = await this._cdp.goto({ sessionId, url: targetUrl });
      await authorizeLiveNavigation({
        grantOrigin: resolved.origin,
        requestedUrl: targetUrl,
        finalUrl: result.finalUrl || targetUrl,
        ...this._lookupOpts,
      });
    } else if (args.action === "click") {
      const selector = requireNonEmptyString(
        args.selector,
        "BROWSER_DOM_SELECTOR_INVALID",
      );
      result = await this._cdp.click({ sessionId, selector });
    } else if (args.action === "type") {
      const selector = requireNonEmptyString(
        args.selector,
        "BROWSER_DOM_SELECTOR_INVALID",
      );
      result = await this._cdp.type({ sessionId, selector, text: args.text });
    } else if (args.action === "select_option") {
      const selector = requireNonEmptyString(
        args.selector,
        "BROWSER_DOM_SELECTOR_INVALID",
      );
      result = await this._cdp.selectOption({
        sessionId,
        selector,
        value: args.value,
      });
    } else if (args.action === "scroll") {
      result = await this._cdp.scroll({ sessionId, x: args.x, y: args.y });
    } else {
      const selector = requireNonEmptyString(
        args.selector,
        "BROWSER_DOM_SELECTOR_INVALID",
      );
      result = await this._cdp.submitForm({ sessionId, selector });
    }
    const receipt = this._record("browser_cdp_interact", project, {
      sessionId,
      action: args.action,
      selector: args.selector ?? null,
      origin: resolved.origin,
    });
    return {
      tool: "browser_cdp_interact",
      action: args.action,
      sessionId,
      result,
      receipt,
    };
  }

  async _handleScreenshot(args) {
    const project = requireNonEmptyString(args.project, "PROJECT_REQUIRED");
    const grantId = requireNonEmptyString(
      args.grantId,
      "BROWSER_GRANT_REQUIRED",
    );
    const sessionId = requireNonEmptyString(
      args.sessionId,
      "BROWSER_SESSION_REQUIRED",
    );
    const url = requireNonEmptyString(args.url, "BROWSER_GRANT_URL_INVALID");
    const resolved = await resolveAndAssertPublicOrigin(url, this._lookupOpts);
    this._guard.authorizeAction("dom.query", {
      grantId,
      tenant: this._config.tenant,
      device: this._config.id,
      project,
      url,
      resolvedAddresses: resolved.addresses,
    });
    const extraSelectors = Array.isArray(args.redactSelectors)
      ? args.redactSelectors.filter((s) => typeof s === "string" && s.trim())
      : [];
    const selectors = Object.freeze([
      ...new Set([
        ...DEFAULT_SCREENSHOT_REDACTION_SELECTORS,
        ...extraSelectors,
      ]),
    ]);
    const shot = await this._cdp.captureScreenshot({
      sessionId,
      format: "png",
    });
    const sha256 = crypto
      .createHash("sha256")
      .update(shot.data, "utf8")
      .digest("hex");
    const receipt = this._record("browser_cdp_screenshot", project, {
      sessionId,
      origin: resolved.origin,
      sha256,
      redactedSelectorCount: selectors.length,
    });
    return {
      tool: "browser_cdp_screenshot",
      sessionId,
      format: shot.format,
      data: shot.data,
      sha256,
      redaction: { applied: true, selectors },
      receipt,
    };
  }
}
