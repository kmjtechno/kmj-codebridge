// Authorized screenshot delivery with mandatory sensitive-region redaction,
// responsive UI/UX evidence receipts, and ModelFabric-only optional
// verified-free vision and bounded UI auto-fix draft/retest contracts.
import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import {
  BrowserGrantRegistry,
  assertResolvedAddressesPublic,
  authorizeBrowserNavigation,
} from "./browser-grants.js";

export const SCREENSHOT_MAX_BYTES = 4 * 1024 * 1024;
export const RESPONSIVE_VIEWPORTS = Object.freeze([
  "desktop",
  "tablet",
  "mobile",
]);

const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex");
const SHA256_RE = /^[a-f0-9]{64}$/;
const SENSITIVE_SELECTOR_RE =
  /(password|passwd|secret|token|otp|cvv|card|ssn|api[-_]?key|auth)/i;
const ALLOWED_UI_EXT_RE = /\.(css|scss|html|jsx|tsx|vue|svelte|js|mjs)$/i;
const FORBIDDEN_PATH_RE =
  /(^\.env|secret|credential|auth|supervisor|workflow|\.github\/|package-lock|node_modules|\.\.)/i;

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function normalizeRedactionSelectors(selectors = []) {
  if (!Array.isArray(selectors)) fail("BROWSER_REDACTION_SELECTORS_INVALID");
  const clean = [];
  const seen = new Set();
  for (const raw of selectors) {
    if (typeof raw !== "string") fail("BROWSER_REDACTION_SELECTORS_INVALID");
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 160 || /[\r\n\0]/.test(trimmed))
      fail("BROWSER_REDACTION_SELECTORS_INVALID");
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      clean.push(trimmed);
    }
  }
  return Object.freeze(clean);
}

export function verifyPngEvidence(bytes, expectedSha256) {
  if (!Buffer.isBuffer(bytes)) fail("BROWSER_SCREENSHOT_BYTES_INVALID");
  if (bytes.length < 32 || bytes.length > SCREENSHOT_MAX_BYTES)
    fail("BROWSER_SCREENSHOT_SIZE_INVALID");
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC))
    fail("BROWSER_SCREENSHOT_PNG_MAGIC_INVALID");
  const actualSha256 = sha256Hex(bytes);
  if (expectedSha256 !== undefined) {
    if (typeof expectedSha256 !== "string" || !SHA256_RE.test(expectedSha256))
      fail("BROWSER_SCREENSHOT_SHA_INVALID");
    if (actualSha256 !== expectedSha256)
      fail("BROWSER_SCREENSHOT_SHA_MISMATCH");
  }
  return Object.freeze({
    bytes: bytes.length,
    sha256: actualSha256,
    mimeType: "image/png",
  });
}

export function authorizeScreenshotDelivery({
  grantRegistry,
  grantId,
  tenant,
  device,
  project,
  url,
  finalUrl,
  resolvedAddresses,
  viewport = "desktop",
  pngBytes,
  expectedSha256,
  detectedSensitiveSelectors = [],
  redactedSelectors = [],
  redactionApplied = false,
  includeBase64 = false,
  now = Date.now,
} = {}) {
  if (!(grantRegistry instanceof BrowserGrantRegistry))
    fail("BROWSER_GRANT_REGISTRY_REQUIRED");
  if (!RESPONSIVE_VIEWPORTS.includes(viewport))
    fail("BROWSER_VIEWPORT_INVALID");

  grantRegistry.authorize(grantId, {
    tenant,
    device,
    project,
    action: "read",
    url,
  });
  const origin = new URL(url).origin;
  authorizeBrowserNavigation({ origin }, url, finalUrl ?? url);
  if (resolvedAddresses !== undefined)
    assertResolvedAddressesPublic(resolvedAddresses);

  const sensitive = normalizeRedactionSelectors(detectedSensitiveSelectors);
  const redacted = normalizeRedactionSelectors(redactedSelectors);
  const sensitiveRequired = sensitive.filter((sel) =>
    SENSITIVE_SELECTOR_RE.test(sel),
  );
  if (sensitiveRequired.length > 0) {
    const covered = new Set(redacted);
    const missing = sensitiveRequired.filter((sel) => !covered.has(sel));
    if (!redactionApplied || missing.length > 0)
      fail("BROWSER_SCREENSHOT_REDACTION_REQUIRED");
  }

  const verified = verifyPngEvidence(pngBytes, expectedSha256);
  return Object.freeze({
    authorized: true,
    origin,
    url,
    viewport,
    mimeType: verified.mimeType,
    bytes: verified.bytes,
    sha256: verified.sha256,
    redactionApplied: Boolean(redactionApplied),
    redactedCount: redacted.length,
    redactedSelectors: redacted,
    deliveredAt: now(),
    base64: includeBase64 ? pngBytes.toString("base64") : null,
  });
}

export function summarizeResponsiveUiEvidence(samples = []) {
  if (!Array.isArray(samples) || samples.length === 0)
    fail("BROWSER_RESPONSIVE_SAMPLES_REQUIRED");
  const seenViewports = new Set();
  let totalOverflowPx = 0;
  let totalClippedControls = 0;
  let totalUnnamedControls = 0;
  let totalBrokenImages = 0;
  const failures = [];

  for (const s of samples) {
    if (!RESPONSIVE_VIEWPORTS.includes(s?.viewport))
      fail("BROWSER_VIEWPORT_INVALID");
    if (!SHA256_RE.test(String(s?.sha256 ?? "")))
      fail("BROWSER_SCREENSHOT_SHA_INVALID");
    seenViewports.add(s.viewport);
    const overflowPx = Number(s.overflowPx ?? 0);
    const clipped = Number(s.clippedControls ?? 0);
    const unnamed = Number(s.unnamedControls ?? 0);
    const broken = Number(s.brokenImages ?? 0);
    totalOverflowPx += Math.max(0, overflowPx);
    totalClippedControls += Math.max(0, clipped);
    totalUnnamedControls += Math.max(0, unnamed);
    totalBrokenImages += Math.max(0, broken);
    if (overflowPx > 2)
      failures.push(`${s.viewport}:horizontal_overflow_${overflowPx}px`);
    if (clipped > 0) failures.push(`${s.viewport}:clipped_controls_${clipped}`);
    if (unnamed > 0) failures.push(`${s.viewport}:unnamed_controls_${unnamed}`);
    if (broken > 0) failures.push(`${s.viewport}:broken_images_${broken}`);
  }

  const completeMatrix = RESPONSIVE_VIEWPORTS.every((v) =>
    seenViewports.has(v),
  );
  if (!completeMatrix) failures.push("responsive_matrix_incomplete");

  return Object.freeze({
    sampleCount: samples.length,
    completeMatrix,
    verdict: failures.length === 0 ? "PASS" : "FAIL",
    totals: Object.freeze({
      overflowPx: totalOverflowPx,
      clippedControls: totalClippedControls,
      unnamedControls: totalUnnamedControls,
      brokenImages: totalBrokenImages,
    }),
    failures: Object.freeze(failures),
  });
}

export function assertVerifiedFreeModelFabricRoute(route) {
  if (!route || typeof route !== "object")
    fail("BROWSER_VISION_ROUTE_REQUIRED");
  if (route.provider !== "modelfabric")
    fail("BROWSER_VISION_MODELFABRIC_ONLY");
  if (
    route.verifiedFree !== true ||
    route.free !== true ||
    route.costPerMillion !== 0
  )
    fail("BROWSER_VISION_VERIFIED_FREE_REQUIRED");
  if (route.paidFallbackAllowed !== false)
    fail("BROWSER_VISION_PAID_FALLBACK_FORBIDDEN");
  if (route.localFallbackAllowed !== false)
    fail("BROWSER_VISION_LOCAL_FALLBACK_FORBIDDEN");
  if (typeof route.modelId !== "string" || route.modelId.trim().length === 0)
    fail("BROWSER_VISION_MODEL_ID_REQUIRED");
  return Object.freeze({
    provider: "modelfabric",
    modelId: route.modelId.trim(),
    verifiedFree: true,
    costPerMillion: 0,
    paidFallbackAllowed: false,
    localFallbackAllowed: false,
  });
}

export function buildVisionAnalysisRequest({
  route,
  screenshotReceipt,
  hostConsentGranted = false,
  dataConsentVerified = false,
  prompt,
} = {}) {
  const verifiedRoute = assertVerifiedFreeModelFabricRoute(route);
  if (hostConsentGranted !== true || dataConsentVerified !== true)
    fail("BROWSER_VISION_CONSENT_REQUIRED");
  if (!screenshotReceipt || screenshotReceipt.authorized !== true)
    fail("BROWSER_VISION_RECEIPT_UNAUTHORIZED");
  if (screenshotReceipt.redactionApplied !== true)
    fail("BROWSER_VISION_REDACTION_REQUIRED");
  if (!SHA256_RE.test(String(screenshotReceipt.sha256 ?? "")))
    fail("BROWSER_VISION_RECEIPT_SHA_INVALID");
  if (typeof prompt !== "string" || prompt.trim().length < 4)
    fail("BROWSER_VISION_PROMPT_INVALID");

  return Object.freeze({
    route: verifiedRoute,
    origin: screenshotReceipt.origin,
    viewport: screenshotReceipt.viewport,
    screenshotSha256: screenshotReceipt.sha256,
    redactionApplied: true,
    dataConsentVerified: true,
    prompt: prompt.trim().slice(0, 1000),
  });
}

export function validateUiFixDraft({
  targetPath,
  summary,
  maxLines = 120,
} = {}) {
  if (typeof targetPath !== "string" || targetPath.trim().length === 0)
    fail("BROWSER_VISION_FIX_PATH_INVALID");
  const normalized = targetPath.trim().replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    FORBIDDEN_PATH_RE.test(normalized) ||
    !ALLOWED_UI_EXT_RE.test(normalized)
  )
    fail("BROWSER_VISION_FIX_PATH_FORBIDDEN");
  if (typeof summary !== "string" || summary.trim().length < 8)
    fail("BROWSER_VISION_FIX_SUMMARY_INVALID");
  if (!Number.isInteger(maxLines) || maxLines < 1 || maxLines > 400)
    fail("BROWSER_VISION_FIX_LIMIT_INVALID");

  return Object.freeze({
    allowed: true,
    targetPath: normalized,
    summary: summary.trim().slice(0, 300),
    maxLines,
    requiresIsolatedWorktreeAndTests: true,
  });
}

export function verifyFixRetestReceipt({ beforeSummary, afterSummary } = {}) {
  if (!beforeSummary || !afterSummary)
    fail("BROWSER_VISION_RETEST_SUMMARIES_REQUIRED");
  const beforeFailures = Array.isArray(beforeSummary.failures)
    ? beforeSummary.failures.length
    : null;
  const afterFailures = Array.isArray(afterSummary.failures)
    ? afterSummary.failures.length
    : null;
  if (beforeFailures === null || afterFailures === null)
    fail("BROWSER_VISION_RETEST_SUMMARIES_INVALID");

  const improved = afterFailures < beforeFailures;
  const passed = afterSummary.verdict === "PASS" && afterFailures === 0;
  return Object.freeze({
    beforeFailures,
    afterFailures,
    improved,
    passed,
    verdict: passed ? "VERIFIED_FIXED" : improved ? "IMPROVED" : "NOT_FIXED",
  });
}
