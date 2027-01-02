// Scoped interactive browser action guards (navigation, tabs, DOM, click, type,
// scroll, duplicate-submit protection, sandboxed downloads) and pure semantic
// SEO/GEO, JSON-LD, console, network, and Core Web Vitals diagnostics.
import { createHash } from "node:crypto";
import path from "node:path";
import { fail } from "./errors.js";
import {
  BrowserGrantRegistry,
  assertResolvedAddressesPublic,
  authorizeBrowserNavigation,
} from "./browser-grants.js";

export const DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024;
export const SEMANTIC_HTML_MAX_BYTES = 1024 * 1024;

const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const SECRET_INPUT_RE =
  /(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{16,}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/;
const SENSITIVE_FIELD_RE = /(password|passwd|otp|cvv|cardnumber|secret|token)/i;
const SECRET_LINE_RE =
  /(bearer\s+[a-z0-9._-]+|token=[a-z0-9._-]+|cookie:|authorization:|password=)/gi;

const ACTION_SCOPE_MAP = Object.freeze({
  "nav.goto": "read",
  "nav.reload": "read",
  "nav.back": "read",
  "nav.forward": "read",
  "tab.open": "read",
  "tab.list": "read",
  "tab.switch": "read",
  "tab.close": "read",
  "dom.query": "read",
  "dom.query_all": "read",
  "dom.attributes": "read",
  "dom.bounding_box": "read",
  "dom.computed_style": "read",
  "action.hover": "read",
  "action.scroll": "read",
  "action.click": "click",
  "action.double_click": "click",
  "action.focus": "click",
  "action.select_option": "click",
  "action.check": "click",
  "action.type": "type",
  "action.clear": "type",
  "action.submit_form": "click",
  "artifact.download_verify": "read",
});

export class ScopedBrowserActionGuard {
  #grantRegistry;
  #submittedTokens = new Set();
  #now;

  constructor({ grantRegistry, now = Date.now } = {}) {
    if (!(grantRegistry instanceof BrowserGrantRegistry))
      fail("BROWSER_GRANT_REGISTRY_REQUIRED");
    if (typeof now !== "function") fail("BROWSER_ACTION_CLOCK_INVALID");
    this.#grantRegistry = grantRegistry;
    this.#now = now;
  }

  authorizeAction(
    operationId,
    request = {},
    { consentedActionId = null } = {},
  ) {
    const requiredScope = ACTION_SCOPE_MAP[operationId];
    if (!requiredScope) fail("BROWSER_SCOPED_ACTION_UNKNOWN");

    const {
      grantId,
      tenant,
      device,
      project,
      url,
      finalUrl,
      resolvedAddresses,
      selector,
      inputType,
      text,
      idempotencyKey,
      actionId,
    } = request;

    const isWriteSubmit = operationId === "action.submit_form";
    this.#grantRegistry.authorize(
      grantId,
      {
        tenant,
        device,
        project,
        action: requiredScope,
        url,
        sensitive: isWriteSubmit,
        actionId,
      },
      { consentedActionId },
    );

    const origin = new URL(url).origin;
    authorizeBrowserNavigation({ origin }, url, finalUrl ?? url);
    if (resolvedAddresses !== undefined)
      assertResolvedAddressesPublic(resolvedAddresses);

    if (operationId === "action.type") {
      if (typeof text !== "string" || text.length === 0 || text.length > 4096)
        fail("BROWSER_TYPE_TEXT_INVALID");
      if (
        String(inputType ?? "").toLowerCase() === "password" ||
        SENSITIVE_FIELD_RE.test(String(selector ?? ""))
      )
        fail("BROWSER_CREDENTIAL_INPUT_FORBIDDEN");
      if (SECRET_INPUT_RE.test(text)) fail("BROWSER_SECRET_VALUE_FORBIDDEN");
    }

    if (isWriteSubmit) {
      if (
        typeof idempotencyKey !== "string" ||
        idempotencyKey.trim().length < 8
      )
        fail("BROWSER_SUBMIT_IDEMPOTENCY_REQUIRED");
      const token = `${tenant}:${device}:${project}:${origin}:${idempotencyKey.trim()}`;
      if (this.#submittedTokens.has(token))
        fail("BROWSER_DUPLICATE_FORM_SUBMIT_BLOCKED");
      this.#submittedTokens.add(token);
    }

    return Object.freeze({
      authorized: true,
      operationId,
      requiredScope,
      origin,
      url,
      verifiedAt: this.#now(),
    });
  }
}

export function verifySandboxedDownload({
  sandboxRoot,
  filename,
  bytes,
  expectedSha256,
  maxBytes = DOWNLOAD_MAX_BYTES,
} = {}) {
  if (typeof sandboxRoot !== "string" || sandboxRoot.trim().length === 0)
    fail("BROWSER_DOWNLOAD_SANDBOX_REQUIRED");
  if (typeof filename !== "string" || !SAFE_FILENAME_RE.test(filename))
    fail("BROWSER_DOWNLOAD_FILENAME_INVALID");
  if (filename.includes("..") || path.basename(filename) !== filename)
    fail("BROWSER_DOWNLOAD_PATH_TRAVERSAL");
  if (!Buffer.isBuffer(bytes)) fail("BROWSER_DOWNLOAD_BYTES_INVALID");
  if (bytes.length === 0 || bytes.length > maxBytes)
    fail("BROWSER_DOWNLOAD_SIZE_INVALID");
  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  if (expectedSha256 !== undefined) {
    if (typeof expectedSha256 !== "string" || !SHA256_RE.test(expectedSha256))
      fail("BROWSER_DOWNLOAD_SHA_INVALID");
    if (actualSha256 !== expectedSha256) fail("BROWSER_DOWNLOAD_SHA_MISMATCH");
  }
  const resolvedRoot = path.resolve(sandboxRoot);
  const resolvedPath = path.resolve(resolvedRoot, filename);
  if (!resolvedPath.startsWith(resolvedRoot + path.sep))
    fail("BROWSER_DOWNLOAD_PATH_TRAVERSAL");

  return Object.freeze({
    verified: true,
    filename,
    bytes: bytes.length,
    sha256: actualSha256,
  });
}

function decodeHtmlText(raw) {
  return String(raw ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractMetaContent(html, attrName, attrValue) {
  const re = new RegExp(
    `<meta\\b[^>]*\\b${attrName}\\s*=\\s*["']${attrValue}["'][^>]*>`,
    "i",
  );
  const match = html.match(re);
  if (!match) return null;
  const content = match[0].match(/\bcontent\s*=\s*["']([^"']*)["']/i);
  return content ? content[1].trim() : null;
}

export function extractSeoGeoDiagnostics(html, url) {
  if (typeof html !== "string" || html.length === 0)
    fail("BROWSER_SEMANTIC_HTML_INVALID");
  if (Buffer.byteLength(html, "utf8") > SEMANTIC_HTML_MAX_BYTES)
    fail("BROWSER_SEMANTIC_HTML_TOO_LARGE");

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlText(titleMatch[1]) : null;
  const description = extractMetaContent(html, "name", "description");
  const robots = extractMetaContent(html, "name", "robots");
  const ogTitle = extractMetaContent(html, "property", "og:title");
  const ogDescription = extractMetaContent(html, "property", "og:description");

  const canonicalMatch = html.match(
    /<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*>/i,
  );
  const canonicalHref = canonicalMatch
    ? (canonicalMatch[0].match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] ?? null)
    : null;

  const h1Count = (html.match(/<h1\b/gi) ?? []).length;
  const h2Count = (html.match(/<h2\b/gi) ?? []).length;
  const h3Count = (html.match(/<h3\b/gi) ?? []).length;

  const jsonLdTypes = [];
  let invalidJsonLdCount = 0;
  const jsonLdRe =
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = jsonLdRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim());
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (typeof item?.["@type"] === "string")
          jsonLdTypes.push(item["@type"]);
      }
    } catch {
      invalidJsonLdCount++;
    }
  }

  const issues = [];
  if (!title) issues.push("missing_title");
  if (!description) issues.push("missing_meta_description");
  if (!canonicalHref) issues.push("missing_canonical");
  if (h1Count === 0) issues.push("missing_h1");
  if (h1Count > 1) issues.push("multiple_h1");
  if (invalidJsonLdCount > 0) issues.push("invalid_json_ld");

  return Object.freeze({
    url: typeof url === "string" ? url : null,
    title,
    description,
    robots,
    canonical: canonicalHref,
    openGraph: Object.freeze({
      title: ogTitle,
      description: ogDescription,
    }),
    headings: Object.freeze({ h1: h1Count, h2: h2Count, h3: h3Count }),
    jsonLdTypes: Object.freeze(jsonLdTypes),
    invalidJsonLdCount,
    geoCitationReady:
      Boolean(title && description && canonicalHref) &&
      h1Count === 1 &&
      jsonLdTypes.length > 0 &&
      invalidJsonLdCount === 0,
    issues: Object.freeze(issues),
  });
}

export function summarizeConsoleAndNetworkDiagnostics({
  consoleEvents = [],
  networkRequests = [],
  webVitals = {},
} = {}) {
  if (!Array.isArray(consoleEvents) || !Array.isArray(networkRequests))
    fail("BROWSER_DIAGNOSTICS_INPUT_INVALID");

  let consoleErrors = 0;
  let consoleWarnings = 0;
  const redactedMessages = [];
  for (const ev of consoleEvents) {
    const level = String(ev?.level ?? "").toLowerCase();
    if (level === "error") consoleErrors++;
    else if (level === "warning" || level === "warn") consoleWarnings++;
    if (redactedMessages.length < 20 && typeof ev?.text === "string") {
      redactedMessages.push(
        ev.text.replace(SECRET_LINE_RE, "[REDACTED]").slice(0, 160),
      );
    }
  }

  const statusBuckets = { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, failed: 0 };
  const brokenAssets = [];
  for (const req of networkRequests) {
    const status = Number(req?.status ?? 0);
    if (!Number.isFinite(status) || status <= 0) statusBuckets.failed++;
    else if (status >= 200 && status < 300) statusBuckets["2xx"]++;
    else if (status >= 300 && status < 400) statusBuckets["3xx"]++;
    else if (status >= 400 && status < 500) statusBuckets["4xx"]++;
    else if (status >= 500) statusBuckets["5xx"]++;

    const kind = String(req?.resourceType ?? "other").toLowerCase();
    if (
      (status === 0 || status >= 400) &&
      ["image", "font", "stylesheet", "script"].includes(kind)
    ) {
      brokenAssets.push({ kind, status: status || 0 });
    }
  }

  const lcpMs = Number.isFinite(webVitals?.lcpMs) ? webVitals.lcpMs : null;
  const cls = Number.isFinite(webVitals?.cls) ? webVitals.cls : null;
  const ttfbMs = Number.isFinite(webVitals?.ttfbMs) ? webVitals.ttfbMs : null;
  const vitalsPass =
    (lcpMs === null || lcpMs <= 2500) &&
    (cls === null || cls <= 0.1) &&
    (ttfbMs === null || ttfbMs <= 800);

  return Object.freeze({
    consoleErrors,
    consoleWarnings,
    redactedMessages: Object.freeze(redactedMessages),
    statusBuckets: Object.freeze(statusBuckets),
    brokenAssetCount: brokenAssets.length,
    brokenAssets: Object.freeze(brokenAssets.slice(0, 25)),
    webVitals: Object.freeze({ lcpMs, cls, ttfbMs, pass: vitalsPass }),
    verdict:
      consoleErrors === 0 &&
      statusBuckets["5xx"] === 0 &&
      statusBuckets.failed === 0 &&
      brokenAssets.length === 0 &&
      vitalsPass
        ? "PASS"
        : "WARN",
  });
}
