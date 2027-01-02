import crypto from "node:crypto";
import { UniversalBrowserEngine } from "./universal-browser-engine.js";
import { BrowserCdpTransport, CdpPipeClient } from "./browser-cdp-transport.js";
import { issueTrustedHostBrowserGrant } from "./browser-host-grant-bridge.js";
import { BrowserMcpToolDispatcher } from "./browser-mcp-tools.js";

export const MAX_ORCHESTRATED_SESSIONS = 5;
export const MAX_INTERACTIVE_SEQUENCE_STEPS = 25;

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

export class BrowserCdpSessionOrchestrator {
  constructor({
    config,
    clientFactory = null,
    lookup = undefined,
    now = () => Date.now(),
    idFactory = () => crypto.randomUUID(),
  } = {}) {
    if (!config || !config.tenant || !config.id) {
      fail("BROWSER_MCP_CONFIG_REQUIRED");
    }
    this._config = config;
    this._clientFactory = clientFactory;
    this._lookup = lookup;
    this._now = now;
    this._idFactory = idFactory;
    this._sessions = new Map();
  }

  async startSession({
    source,
    hostVerified = false,
    project,
    origin,
    scopes = ["read"],
    ttlMs = 300_000,
    headless = true,
    binaryPath = null,
    spawnFn = undefined,
  } = {}) {
    await this.pruneExpiredSessions();
    if (this._sessions.size >= MAX_ORCHESTRATED_SESSIONS) {
      fail("BROWSER_SESSION_LIMIT_EXCEEDED");
    }
    const engine = new UniversalBrowserEngine({ now: this._now });
    const grant = issueTrustedHostBrowserGrant({
      grantRegistry: engine.grants,
      source,
      hostVerified,
      tenant: this._config.tenant,
      device: this._config.id,
      project,
      origin,
      scopes,
      ttlMs,
      now: this._now,
    });
    const client = this._clientFactory
      ? await this._clientFactory({ headless, binaryPath, spawnFn })
      : await new CdpPipeClient({
          headless,
          binaryPath,
          ...(spawnFn ? { spawnFn } : {}),
        }).launch();
    const transport = new BrowserCdpTransport({
      cdpSend: (...a) => client.send(...a),
      onEvent: (fn) => client.onEvent(fn),
    });
    const dispatcher = new BrowserMcpToolDispatcher({
      engine,
      cdpTransport: transport,
      config: this._config,
      lookup: this._lookup,
      now: this._now,
    });
    const sessionId = String(this._idFactory());
    const createdAt = this._now();
    const record = {
      sessionId,
      project,
      grantId: grant.grantId,
      origin: grant.origin,
      scopes: grant.scopes,
      createdAt,
      expiresAt: grant.expiresAt,
      engine,
      client,
      transport,
      dispatcher,
      activeTabId: null,
    };
    this._sessions.set(sessionId, record);
    return Object.freeze({
      sessionId,
      project,
      grantId: grant.grantId,
      origin: grant.origin,
      scopes: grant.scopes,
      createdAt,
      expiresAt: grant.expiresAt,
    });
  }

  _requireSession(sessionId) {
    const rec = this._sessions.get(sessionId);
    if (!rec) fail("BROWSER_SESSION_NOT_FOUND");
    return rec;
  }

  listSessions() {
    return Array.from(this._sessions.values()).map((s) =>
      Object.freeze({
        sessionId: s.sessionId,
        project: s.project,
        grantId: s.grantId,
        origin: s.origin,
        scopes: s.scopes,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
      }),
    );
  }

  async pruneExpiredSessions() {
    const now = this._now();
    const expired = [];
    for (const [id, rec] of this._sessions.entries()) {
      if (now >= rec.expiresAt) expired.push(id);
    }
    for (const id of expired) {
      await this.closeSession(id);
    }
    return { pruned: expired.length, active: this._sessions.size };
  }

  async dispatch(sessionId, toolName, args = {}) {
    await this.pruneExpiredSessions();
    const rec = this._requireSession(sessionId);
    const merged = {
      project: rec.project,
      grantId: rec.grantId,
      url: args.url ?? rec.origin,
      ...args,
    };
    if (merged.sessionId === "$activeTab") {
      if (!rec.activeTabId) fail("BROWSER_CDP_TAB_NOT_FOUND");
      merged.sessionId = rec.activeTabId;
    }
    const out = await rec.dispatcher.dispatch(toolName, merged);
    if (toolName === "browser_cdp_tabs") {
      if (args.action === "open" && out?.result?.tabId) {
        rec.activeTabId = out.result.tabId;
      } else if (args.action === "switch" && out?.result?.activeTabId) {
        rec.activeTabId = out.result.activeTabId;
      } else if (args.action === "close") {
        const tabs = rec.transport.listTabs();
        rec.activeTabId = tabs[0]?.tabId ?? null;
      }
    }
    return out;
  }

  async runInteractiveSequence(sessionId, steps = []) {
    if (
      !Array.isArray(steps) ||
      steps.length === 0 ||
      steps.length > MAX_INTERACTIVE_SEQUENCE_STEPS
    ) {
      fail("BROWSER_SEQUENCE_LIMIT_EXCEEDED");
    }
    await this.pruneExpiredSessions();
    const rec = this._requireSession(sessionId);
    const results = [];
    for (const step of steps) {
      if (!step || typeof step.tool !== "string") {
        fail("BROWSER_MCP_TOOL_UNKNOWN");
      }
      const res = await this.dispatch(sessionId, step.tool, step.args ?? {});
      results.push(res);
    }
    return {
      sessionId,
      completedSteps: results.length,
      results,
      receiptChainValid: rec.dispatcher.verifyReceiptChain(),
      receiptCount: rec.dispatcher.getReceipts().length,
    };
  }

  async closeSession(sessionId) {
    const rec = this._sessions.get(sessionId);
    if (!rec) return { closed: false, sessionId };
    this._sessions.delete(sessionId);
    try {
      await rec.client.close();
    } catch {
      // fail-safe teardown
    }
    return { closed: true, sessionId };
  }

  async closeAll() {
    const ids = Array.from(this._sessions.keys());
    for (const id of ids) {
      await this.closeSession(id);
    }
    return { closedCount: ids.length, active: this._sessions.size };
  }
}
