import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { chromeCandidates, selectInstalledBinary } from "./browser-runtime.js";

export const CDP_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
export const CDP_DEFAULT_TIMEOUT_MS = 15_000;
export const CDP_MAX_TABS = 10;
export const CDP_MAX_AX_REFS = 150;

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "checkbox",
  "radio",
  "switch",
  "menuitem",
  "tab",
  "option",
  "slider",
  "spinbutton",
]);

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

export function createIsolatedChromeEnv(
  root,
  baseEnv = process.env,
  platform = process.platform,
) {
  const dirs = ["home", "config", "cache", "tmp"].map((d) =>
    path.join(root, d),
  );
  for (const dir of dirs) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const safe = {};
  for (const k of [
    "PATH",
    "LANG",
    "LC_ALL",
    "TZ",
    "SYSTEMROOT",
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
  ]) {
    if (typeof baseEnv[k] === "string") safe[k] = baseEnv[k];
  }
  const [home, config, cache, temporary] = dirs;
  if (platform === "win32") {
    return {
      ...safe,
      USERPROFILE: home,
      LOCALAPPDATA: config,
      APPDATA: config,
      TEMP: temporary,
      TMP: temporary,
    };
  }
  return {
    ...safe,
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: cache,
    TMPDIR: temporary,
  };
}

export function buildCompactAxSnapshot(nodes, maxRefs = CDP_MAX_AX_REFS) {
  const list = Array.isArray(nodes) ? nodes : [];
  const cap = Math.min(Math.max(1, maxRefs), CDP_MAX_AX_REFS);
  const refs = new Map();
  const items = [];
  for (const node of list) {
    if (items.length >= cap) break;
    if (!node || node.ignored) continue;
    const role = String(node.role?.value ?? "").toLowerCase();
    if (!INTERACTIVE_ROLES.has(role)) continue;
    const backendNodeId = node.backendDOMNodeId;
    if (!Number.isInteger(backendNodeId) || backendNodeId <= 0) continue;
    const name = String(node.name?.value ?? "")
      .trim()
      .slice(0, 120);
    const ref = `@e${items.length + 1}`;
    const entry = Object.freeze({ ref, role, name, backendNodeId });
    refs.set(ref, entry);
    items.push(entry);
  }
  const text = items
    .map((e) => `${e.ref} [${e.role}] ${e.name || "(unnamed)"}`)
    .join("\n");
  return { count: items.length, items, refs, text };
}

export function computeVisibleBoxCenter(quad) {
  if (!Array.isArray(quad) || quad.length < 8) {
    fail("BROWSER_CDP_ELEMENT_NOT_VISIBLE");
  }
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const width = Math.max(...xs) - Math.min(...xs);
  const height = Math.max(...ys) - Math.min(...ys);
  if (!(width > 0 && height > 0)) {
    fail("BROWSER_CDP_ELEMENT_NOT_VISIBLE");
  }
  return {
    x: Math.round((Math.min(...xs) + Math.max(...xs)) / 2),
    y: Math.round((Math.min(...ys) + Math.max(...ys)) / 2),
    width,
    height,
  };
}

export class CdpPipeClient {
  constructor({
    spawnFn = spawn,
    binaryPath = null,
    headless = true,
    timeoutMs = CDP_DEFAULT_TIMEOUT_MS,
    platform = process.platform,
    getuid = process.getuid,
  } = {}) {
    this._spawn = spawnFn;
    this._binaryPath = binaryPath;
    this._headless = headless;
    this._timeoutMs = timeoutMs;
    this._platform = platform;
    this._getuid = getuid;
    this._proc = null;
    this._profileRoot = null;
    this._nextId = 0;
    this._pending = new Map();
    this._listeners = new Set();
    this._buffer = "";
    this._closed = true;
  }

  async launch() {
    if (this._platform !== "win32" && this._getuid?.() === 0) {
      fail("BROWSER_ROOT_UNSAFE");
    }
    const binary =
      this._binaryPath ?? selectInstalledBinary(chromeCandidates());
    if (!binary) fail("BROWSER_BINARY_NOT_INSTALLED");
    this._profileRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "kmj-cdp-pipe-"),
    );
    const profile = path.join(this._profileRoot, "profile");
    const env = createIsolatedChromeEnv(
      this._profileRoot,
      process.env,
      this._platform,
    );
    const args = [
      ...(this._headless ? ["--headless=new"] : []),
      "--disable-extensions",
      "--disable-sync",
      "--disable-background-networking",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "about:blank",
    ];
    this._proc = this._spawn(binary, args, {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
      env,
    });
    this._closed = false;
    this._proc.on("error", () => this._failAll("BROWSER_DISCONNECTED"));
    this._proc.on("close", () => this._failAll("BROWSER_DISCONNECTED"));
    this._proc.stdio[3].on("error", () =>
      this._failAll("BROWSER_DISCONNECTED"),
    );
    this._proc.stdio[4].on("data", (chunk) => this._onChunk(chunk));
    return this;
  }

  onEvent(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _onChunk(chunk) {
    this._buffer += chunk.toString("utf8");
    if (this._buffer.length > CDP_MAX_BUFFER_BYTES) {
      this._failAll("BROWSER_CDP_BUFFER_OVERFLOW");
      this._proc?.kill();
      return;
    }
    let idx;
    while ((idx = this._buffer.indexOf("\0")) >= 0) {
      const raw = this._buffer.slice(0, idx);
      this._buffer = this._buffer.slice(idx + 1);
      if (!raw) continue;
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        this._failAll("BROWSER_CDP_PROTOCOL_ERROR");
        return;
      }
      if (msg.id && this._pending.has(msg.id)) {
        const entry = this._pending.get(msg.id);
        clearTimeout(entry.timer);
        this._pending.delete(msg.id);
        if (msg.error) entry.reject(Object.assign(new Error("BROWSER_COMMAND_FAILED"), { code: "BROWSER_COMMAND_FAILED" }));
        else entry.resolve(msg.result ?? {});
      } else if (msg.method) {
        for (const fn of this._listeners) fn(msg);
      }
    }
  }

  _failAll(code) {
    this._closed = true;
    for (const entry of this._pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(Object.assign(new Error(code), { code }));
    }
    this._pending.clear();
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = this._timeoutMs) {
    if (this._closed || !this._proc) {
      return Promise.reject(
        Object.assign(new Error("BROWSER_DISCONNECTED"), {
          code: "BROWSER_DISCONNECTED",
        }),
      );
    }
    const id = ++this._nextId;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(
          Object.assign(new Error("BROWSER_COMMAND_TIMEOUT"), {
            code: "BROWSER_COMMAND_TIMEOUT",
          }),
        );
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer });
      this._proc.stdio[3].write(`${JSON.stringify(payload)}\0`);
    });
  }

  async close() {
    this._failAll("BROWSER_DISCONNECTED");
    try {
      this._proc?.kill();
    } catch {
      // ignore teardown errors
    }
    if (this._profileRoot) {
      fs.rmSync(this._profileRoot, { recursive: true, force: true });
      this._profileRoot = null;
    }
  }
}

export class BrowserCdpTransport {
  constructor({ cdpSend, onEvent = null } = {}) {
    if (typeof cdpSend !== "function") {
      fail("BROWSER_CDP_SEND_REQUIRED");
    }
    this._send = cdpSend;
    this._tabs = new Map();
    this._activeTabId = null;
    this._axRefs = new Map();
    if (typeof onEvent === "function") {
      onEvent((msg) => {
        if (
          msg.method === "Page.frameNavigated" ||
          msg.method === "Page.navigatedWithinDocument"
        ) {
          this.invalidateRefs(msg.sessionId);
        }
      });
    }
  }

  _cdpSessionFor(sessionId) {
    const tab = this._tabs.get(sessionId);
    return tab ? tab.cdpSessionId : sessionId;
  }

  invalidateRefs(sessionId) {
    if (!sessionId) return;
    this._axRefs.delete(sessionId);
    for (const [key, tab] of this._tabs.entries()) {
      if (tab.cdpSessionId === sessionId) this._axRefs.delete(key);
    }
  }

  async openTab({ url = "about:blank" } = {}) {
    if (this._tabs.size >= CDP_MAX_TABS) fail("BROWSER_CDP_MAX_TABS_EXCEEDED");
    const { targetId } = await this._send("Target.createTarget", { url });
    const { sessionId: cdpSessionId } = await this._send(
      "Target.attachToTarget",
      { targetId, flatten: true },
    );
    await this._send("Page.enable", {}, cdpSessionId);
    await this._send("DOM.enable", {}, cdpSessionId);
    const tab = { targetId, cdpSessionId, url };
    this._tabs.set(targetId, tab);
    this._activeTabId = targetId;
    return { tabId: targetId, sessionId: targetId, cdpSessionId, url };
  }

  listTabs() {
    return Array.from(this._tabs.values()).map((t) => ({
      tabId: t.targetId,
      url: t.url,
      active: t.targetId === this._activeTabId,
    }));
  }

  async switchTab({ tabId }) {
    if (!this._tabs.has(tabId)) fail("BROWSER_CDP_TAB_NOT_FOUND");
    await this._send("Target.activateTarget", { targetId: tabId });
    this._activeTabId = tabId;
    return { activeTabId: tabId };
  }

  async closeTab({ tabId }) {
    const tab = this._tabs.get(tabId);
    if (!tab) fail("BROWSER_CDP_TAB_NOT_FOUND");
    await this._send("Target.closeTarget", { targetId: tabId });
    this._tabs.delete(tabId);
    this._axRefs.delete(tabId);
    if (this._activeTabId === tabId) {
      this._activeTabId = this._tabs.keys().next().value ?? null;
    }
    return { closed: true, tabId };
  }

  async snapshotAxTree({ sessionId, maxRefs = CDP_MAX_AX_REFS }) {
    const cdpSession = this._cdpSessionFor(sessionId);
    const res = await this._send(
      "Accessibility.getFullAXTree",
      { depth: 10 },
      cdpSession,
    );
    const snap = buildCompactAxSnapshot(res?.nodes, maxRefs);
    this._axRefs.set(sessionId, snap.refs);
    return { count: snap.count, items: snap.items, text: snap.text };
  }

  async _resolveNodeId(sessionId, selector) {
    const cdpSession = this._cdpSessionFor(sessionId);
    if (selector.startsWith("@e")) {
      const refs = this._axRefs.get(sessionId);
      const entry = refs?.get(selector);
      if (!entry) fail("BROWSER_CDP_STALE_REF");
      const pushed = await this._send(
        "DOM.pushNodesByBackendIdsToFrontend",
        { backendNodeIds: [entry.backendNodeId] },
        cdpSession,
      );
      const nodeId = pushed?.nodeIds?.[0];
      if (!nodeId) fail("BROWSER_CDP_STALE_REF");
      return { nodeId, backendNodeId: entry.backendNodeId, cdpSession };
    }
    const doc = await this._send("DOM.getDocument", { depth: 1 }, cdpSession);
    const q = await this._send(
      "DOM.querySelector",
      { nodeId: doc.root.nodeId, selector },
      cdpSession,
    );
    if (!q?.nodeId) fail("BROWSER_CDP_ELEMENT_NOT_FOUND");
    return { nodeId: q.nodeId, backendNodeId: null, cdpSession };
  }

  async goto({ sessionId, url }) {
    const cdpSession = this._cdpSessionFor(sessionId);
    this.invalidateRefs(sessionId);
    const nav = await this._send("Page.navigate", { url }, cdpSession);
    const meta = await this.getUrlTitle({ sessionId });
    if (this._tabs.has(sessionId)) {
      this._tabs.get(sessionId).url = meta.url || url;
    }
    return {
      finalUrl: meta.url || url,
      title: meta.title || "",
      statusCode: nav?.errorText ? 0 : 200,
    };
  }

  async reload({ sessionId }) {
    const cdpSession = this._cdpSessionFor(sessionId);
    this.invalidateRefs(sessionId);
    await this._send("Page.reload", {}, cdpSession);
    const meta = await this.getUrlTitle({ sessionId });
    return { finalUrl: meta.url };
  }

  async goBack({ sessionId }) {
    const cdpSession = this._cdpSessionFor(sessionId);
    const hist = await this._send("Page.getNavigationHistory", {}, cdpSession);
    const idx = (hist?.currentIndex ?? 0) - 1;
    if (idx < 0 || !hist?.entries?.[idx]) fail("BROWSER_NAV_NO_HISTORY");
    this.invalidateRefs(sessionId);
    await this._send(
      "Page.navigateToHistoryEntry",
      { entryId: hist.entries[idx].id },
      cdpSession,
    );
    return { finalUrl: hist.entries[idx].url };
  }

  async goForward({ sessionId }) {
    const cdpSession = this._cdpSessionFor(sessionId);
    const hist = await this._send("Page.getNavigationHistory", {}, cdpSession);
    const idx = (hist?.currentIndex ?? 0) + 1;
    if (!hist?.entries?.[idx]) fail("BROWSER_NAV_NO_HISTORY");
    this.invalidateRefs(sessionId);
    await this._send(
      "Page.navigateToHistoryEntry",
      { entryId: hist.entries[idx].id },
      cdpSession,
    );
    return { finalUrl: hist.entries[idx].url };
  }

  async waitForNavigation({ sessionId }) {
    const meta = await this.getUrlTitle({ sessionId });
    return { finalUrl: meta.url };
  }

  async waitForSelector({ sessionId, selector }) {
    try {
      await this._resolveNodeId(sessionId, selector);
      return { matched: true };
    } catch {
      return { matched: false };
    }
  }

  async waitForNetworkIdle() {
    return { idle: true };
  }

  async getUrlTitle({ sessionId }) {
    const cdpSession = this._cdpSessionFor(sessionId);
    const res = await this._send(
      "Runtime.evaluate",
      {
        expression: "({ url: location.href, title: document.title })",
        returnByValue: true,
      },
      cdpSession,
    );
    return {
      url: String(res?.result?.value?.url ?? ""),
      title: String(res?.result?.value?.title ?? ""),
    };
  }

  async querySelector({ sessionId, selector }) {
    try {
      const { nodeId, cdpSession } = await this._resolveNodeId(
        sessionId,
        selector,
      );
      const html = await this._send("DOM.getOuterHTML", { nodeId }, cdpSession);
      const text = String(html?.outerHTML ?? "").replace(/<[^>]+>/g, "").trim();
      return { found: true, text };
    } catch {
      return { found: false, text: "" };
    }
  }

  async querySelectorAll({ sessionId, selector, limit = 50 }) {
    const cdpSession = this._cdpSessionFor(sessionId);
    const doc = await this._send("DOM.getDocument", { depth: 1 }, cdpSession);
    const q = await this._send(
      "DOM.querySelectorAll",
      { nodeId: doc.root.nodeId, selector },
      cdpSession,
    );
    const ids = Array.isArray(q?.nodeIds) ? q.nodeIds.slice(0, limit) : [];
    const items = [];
    for (const nodeId of ids) {
      const desc = await this._send("DOM.describeNode", { nodeId }, cdpSession);
      items.push({
        tag: String(desc?.node?.nodeName ?? "").toLowerCase(),
        text: String(desc?.node?.nodeValue ?? ""),
      });
    }
    return { items };
  }

  async getAttributes({ sessionId, selector }) {
    const { nodeId, cdpSession } = await this._resolveNodeId(
      sessionId,
      selector,
    );
    const res = await this._send("DOM.getAttributes", { nodeId }, cdpSession);
    const pairs = Array.isArray(res?.attributes) ? res.attributes : [];
    const attributes = {};
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      attributes[pairs[i]] = pairs[i + 1];
    }
    return { attributes };
  }

  async click({ sessionId, selector }) {
    const { nodeId, cdpSession } = await this._resolveNodeId(
      sessionId,
      selector,
    );
    await this._send("DOM.scrollIntoViewIfNeeded", { nodeId }, cdpSession);
    const box = await this._send("DOM.getBoxModel", { nodeId }, cdpSession);
    const pt = computeVisibleBoxCenter(box?.model?.content);
    await this._send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 },
      cdpSession,
    );
    await this._send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseReleased",
        x: pt.x,
        y: pt.y,
        button: "left",
        clickCount: 1,
      },
      cdpSession,
    );
    return { clicked: true, x: pt.x, y: pt.y };
  }

  async type({ sessionId, selector, text }) {
    const { nodeId, cdpSession } = await this._resolveNodeId(
      sessionId,
      selector,
    );
    await this._send("DOM.scrollIntoViewIfNeeded", { nodeId }, cdpSession);
    await this._send("DOM.focus", { nodeId }, cdpSession);
    await this._send("Input.insertText", { text }, cdpSession);
    return { typed: true };
  }

  async selectOption({ sessionId, selector, value }) {
    const { nodeId, cdpSession } = await this._resolveNodeId(
      sessionId,
      selector,
    );
    const resolved = await this._send("DOM.resolveNode", { nodeId }, cdpSession);
    const objectId = resolved?.object?.objectId;
    if (!objectId) fail("BROWSER_CDP_ELEMENT_NOT_FOUND");
    await this._send(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration:
          "function(v){this.value=v;this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));return true;}",
        arguments: [{ value }],
        returnByValue: true,
      },
      cdpSession,
    );
    return { selected: true };
  }

  async scroll({ sessionId, x = 0, y = 0 }) {
    const cdpSession = this._cdpSessionFor(sessionId);
    await this._send(
      "Input.dispatchMouseEvent",
      { type: "mouseWheel", x: 10, y: 10, deltaX: x, deltaY: y },
      cdpSession,
    );
    return { scrolled: true };
  }

  async submitForm({ sessionId, selector }) {
    const { nodeId, cdpSession } = await this._resolveNodeId(
      sessionId,
      selector,
    );
    const resolved = await this._send("DOM.resolveNode", { nodeId }, cdpSession);
    const objectId = resolved?.object?.objectId;
    if (!objectId) fail("BROWSER_CDP_ELEMENT_NOT_FOUND");
    await this._send(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration:
          "function(){if(typeof this.requestSubmit==='function'){this.requestSubmit();}else if(typeof this.submit==='function'){this.submit();}return true;}",
        returnByValue: true,
      },
      cdpSession,
    );
    return { submitted: true };
  }

  async captureScreenshot({ sessionId, fullPage = false } = {}) {
    const cdpSession = this._cdpSessionFor(sessionId);
    const res = await this._send(
      "Page.captureScreenshot",
      { format: "png", captureBeyondViewport: Boolean(fullPage) },
      cdpSession,
    );
    return { format: "png", dataBase64: String(res?.data ?? "") };
  }
}
