// Pure, fail-closed Universal Agentic Browser Engine operation registry and
// host-scoped session manager. Preserves existing Chromium, Moli, Browsentic,
// and trusted-host BrowserGrantRegistry contracts with zero grant bypass,
// explicit tested-vs-planned separation, SSRF prevention, and a five-session
// local-first cap.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import {
  BROWSER_GRANT_SCOPES,
  BrowserGrantRegistry,
  assertResolvedAddressesPublic,
  authorizeBrowserNavigation,
  validateGrantOrigin,
} from "./browser-grants.js";

export const BROWSER_MAX_CONCURRENT_SESSIONS = 5;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const BROWSER_OPERATION_CATEGORIES = Object.freeze([
  "session",
  "navigation",
  "dom",
  "interaction",
  "visual",
  "semantic",
  "vision_artifacts",
]);

function defineOp(
  id,
  category,
  description,
  {
    requiredScope = "read",
    requiresTrustedGrant = true,
    requiresHostConsent = false,
    engine = "chromium_cdp",
    status = "planned",
    risk = "READ",
  } = {},
) {
  return Object.freeze({
    id,
    category,
    description,
    requiredScope,
    requiresTrustedGrant,
    requiresHostConsent,
    engine,
    status,
    risk,
  });
}

// 56 documented granular operations across 7 categories.
// Every entry explicitly distinguishes "tested" (verified by existing modules
// and unit tests) from "planned" (fail-closed until its scoped implementation
// and security negative tests land).
export const BROWSER_OPERATION_CATALOG = Object.freeze([
  // 1. Session & Grant Governance (8)
  defineOp("session.status", "session", "Read active browser session status.", {
    requiredScope: "none",
    requiresTrustedGrant: false,
    engine: "local_metadata",
    status: "tested",
    risk: "READ",
  }),
  defineOp(
    "session.create",
    "session",
    "Open a host-granted origin-isolated browser session.",
    {
      requiredScope: "read",
      requiresTrustedGrant: true,
      engine: "local_metadata",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "session.close",
    "session",
    "Close an active browser session and release its slot.",
    {
      requiredScope: "none",
      requiresTrustedGrant: false,
      engine: "local_metadata",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "session.list",
    "session",
    "List active browser sessions for this tenant, device, and project.",
    {
      requiredScope: "none",
      requiresTrustedGrant: false,
      engine: "local_metadata",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "grant.status",
    "session",
    "List active in-memory trusted-host browser grants.",
    {
      requiredScope: "none",
      requiresTrustedGrant: false,
      engine: "local_metadata",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "grant.verify",
    "session",
    "Validate grant origin, scope, expiry, and SSRF address safety.",
    {
      requiredScope: "read",
      requiresTrustedGrant: true,
      engine: "local_metadata",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "runtime.status",
    "session",
    "Report local Chromium, Moli, and Browsentic installation readiness.",
    {
      requiredScope: "none",
      requiresTrustedGrant: false,
      engine: "local_metadata",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "runtime.capabilities",
    "session",
    "Summarize tested versus planned browser engine capabilities.",
    {
      requiredScope: "none",
      requiresTrustedGrant: false,
      engine: "local_metadata",
      status: "tested",
      risk: "READ",
    },
  ),

  // 2. Navigation & Tab Control (8)
  defineOp(
    "nav.goto",
    "navigation",
    "Navigate to a same-origin URL within the granted origin.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp("nav.reload", "navigation", "Reload the current same-origin page.", {
    requiredScope: "read",
    engine: "chromium_cdp",
    status: "planned",
    risk: "READ",
  }),
  defineOp(
    "nav.back",
    "navigation",
    "Navigate back within the granted origin.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "nav.forward",
    "navigation",
    "Navigate forward within the granted origin.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "tab.open",
    "navigation",
    "Open an isolated tab bound to the session origin.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "tab.list",
    "navigation",
    "List bounded tab identifiers in the active session.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "tab.switch",
    "navigation",
    "Switch active focus between tabs in the same session.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "tab.close",
    "navigation",
    "Close one tab inside the active session.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),

  // 3. DOM & Element Inspection (8)
  defineOp("dom.query", "dom", "Query a single element metadata summary.", {
    requiredScope: "read",
    engine: "chromium_cdp",
    status: "planned",
    risk: "READ",
  }),
  defineOp(
    "dom.query_all",
    "dom",
    "Query bounded matching element metadata summaries.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "dom.attributes",
    "dom",
    "Read allowlisted non-secret element attributes.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "dom.bounding_box",
    "dom",
    "Measure element viewport geometry and visibility.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "dom.computed_style",
    "dom",
    "Read bounded computed style properties for layout checks.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "dom.accessibility_tree",
    "dom",
    "Collect bounded accessibility role counts and unnamed controls.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "dom.layout_audit",
    "dom",
    "Detect clipped controls, small targets, and obscured centers.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "dom.element_counts",
    "dom",
    "Observe bounded element counts via SHA-pinned Browsentic.",
    {
      requiredScope: "read",
      engine: "browsentic_mcp",
      status: "tested",
      risk: "READ",
    },
  ),

  // 4. Scoped User Interaction & Forms (10)
  defineOp(
    "action.click",
    "interaction",
    "Click an in-origin element under an explicit click grant.",
    {
      requiredScope: "click",
      engine: "chromium_cdp",
      status: "planned",
      risk: "INTERACT",
    },
  ),
  defineOp(
    "action.double_click",
    "interaction",
    "Double-click an in-origin element under a click grant.",
    {
      requiredScope: "click",
      engine: "chromium_cdp",
      status: "planned",
      risk: "INTERACT",
    },
  ),
  defineOp(
    "action.hover",
    "interaction",
    "Hover an in-origin element to inspect interactive states.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "action.focus",
    "interaction",
    "Focus an in-origin control for keyboard accessibility checks.",
    {
      requiredScope: "click",
      engine: "chromium_cdp",
      status: "planned",
      risk: "INTERACT",
    },
  ),
  defineOp(
    "action.type",
    "interaction",
    "Type non-secret text into an input under a type grant.",
    {
      requiredScope: "type",
      engine: "chromium_cdp",
      status: "planned",
      risk: "INTERACT",
    },
  ),
  defineOp(
    "action.clear",
    "interaction",
    "Clear an editable input under a type grant.",
    {
      requiredScope: "type",
      engine: "chromium_cdp",
      status: "planned",
      risk: "INTERACT",
    },
  ),
  defineOp(
    "action.select_option",
    "interaction",
    "Select a dropdown option under a click grant.",
    {
      requiredScope: "click",
      engine: "chromium_cdp",
      status: "planned",
      risk: "INTERACT",
    },
  ),
  defineOp(
    "action.check",
    "interaction",
    "Toggle a checkbox or radio control under a click grant.",
    {
      requiredScope: "click",
      engine: "chromium_cdp",
      status: "planned",
      risk: "INTERACT",
    },
  ),
  defineOp(
    "action.scroll",
    "interaction",
    "Scroll the viewport or container within the active page.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "action.submit_form",
    "interaction",
    "Submit a form with duplicate-submit guard and explicit host consent.",
    {
      requiredScope: "click",
      requiresHostConsent: true,
      engine: "chromium_cdp",
      status: "planned",
      risk: "WRITE",
    },
  ),

  // 5. Visual, Screenshot & Responsive Evidence (8)
  defineOp(
    "visual.screenshot_viewport",
    "visual",
    "Capture an authorized redacted viewport screenshot receipt.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "visual.screenshot_element",
    "visual",
    "Capture an authorized redacted single-element screenshot.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "visual.screenshot_fullpage",
    "visual",
    "Capture an authorized redacted full-page screenshot.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "visual.responsive_matrix",
    "visual",
    "Run fixed-route desktop, tablet, and mobile Chromium QA.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "visual.baseline_compare",
    "visual",
    "Compare verified Chromium PNG baselines and pixel deltas.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "visual.redact_regions",
    "visual",
    "Mask sensitive selectors before returning authorized screenshots.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "visual.style_fingerprint",
    "visual",
    "Verify SHA-256 hashes of root and body computed styles.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "visual.qa_receipt",
    "visual",
    "Read verified private Chromium QA receipt hashes and checks.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "tested",
      risk: "READ",
    },
  ),

  // 6. Semantic, SEO/GEO, Network & Performance Diagnostics (8)
  defineOp(
    "semantic.moli_extract",
    "semantic",
    "Run pinned Moli fast semantic extraction with Chromium fallback.",
    {
      requiredScope: "read",
      engine: "moli",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "semantic.fast_receipt",
    "semantic",
    "Read SHA-bound Moli extraction or Chrome fallback receipt.",
    {
      requiredScope: "read",
      engine: "moli",
      status: "tested",
      risk: "READ",
    },
  ),
  defineOp(
    "semantic.seo_metadata",
    "semantic",
    "Inspect title, canonical, meta robots, OpenGraph, and headings.",
    {
      requiredScope: "read",
      engine: "moli",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "semantic.geo_structured_data",
    "semantic",
    "Validate JSON-LD schema and citation-ready semantic blocks.",
    {
      requiredScope: "read",
      engine: "moli",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "diag.console_errors",
    "semantic",
    "Collect redacted browser console error counts and categories.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "diag.network_summary",
    "semantic",
    "Summarize HTTP status buckets and failed resource requests.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "diag.web_vitals",
    "semantic",
    "Measure LCP, CLS, TTFB, and DOM load timing metrics.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "diag.broken_assets",
    "semantic",
    "Detect broken images, missing fonts, and failed stylesheets.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),

  // 7. ModelFabric Vision, Downloads & Artifact Receipts (6)
  defineOp(
    "vision.analyze_screenshot",
    "vision_artifacts",
    "Analyze a redacted screenshot via ModelFabric verified-free vision.",
    {
      requiredScope: "read",
      requiresHostConsent: true,
      engine: "modelfabric_vision",
      status: "planned",
      risk: "EXTERNAL_INFERENCE",
    },
  ),
  defineOp(
    "vision.propose_ui_fix",
    "vision_artifacts",
    "Draft a bounded UI/CSS fix from verified visual evidence.",
    {
      requiredScope: "read",
      requiresHostConsent: true,
      engine: "modelfabric_vision",
      status: "planned",
      risk: "EXTERNAL_INFERENCE",
    },
  ),
  defineOp(
    "vision.verify_fix_retest",
    "vision_artifacts",
    "Re-run visual regression checks after an isolated UI fix.",
    {
      requiredScope: "read",
      requiresHostConsent: true,
      engine: "modelfabric_vision",
      status: "planned",
      risk: "EXTERNAL_INFERENCE",
    },
  ),
  defineOp(
    "artifact.download_verify",
    "vision_artifacts",
    "Verify downloaded file size and SHA-256 inside an isolated sandbox.",
    {
      requiredScope: "read",
      requiresHostConsent: true,
      engine: "chromium_cdp",
      status: "planned",
      risk: "WRITE",
    },
  ),
  defineOp(
    "artifact.trace_receipt",
    "vision_artifacts",
    "Emit a redacted SHA-256 trace receipt for a browser session.",
    {
      requiredScope: "read",
      engine: "chromium_cdp",
      status: "planned",
      risk: "READ",
    },
  ),
  defineOp(
    "catalog.list_operations",
    "vision_artifacts",
    "Return the typed Universal Browser Engine operation matrix.",
    {
      requiredScope: "none",
      requiresTrustedGrant: false,
      engine: "local_metadata",
      status: "tested",
      risk: "READ",
    },
  ),
]);

const CATALOG_BY_ID = new Map(
  BROWSER_OPERATION_CATALOG.map((entry) => [entry.id, entry]),
);

export function getBrowserOperation(operationId) {
  if (typeof operationId !== "string") return null;
  return CATALOG_BY_ID.get(operationId) ?? null;
}

export function listBrowserOperations({ category, status, engine } = {}) {
  return BROWSER_OPERATION_CATALOG.filter(
    (entry) =>
      (category === undefined || entry.category === category) &&
      (status === undefined || entry.status === status) &&
      (engine === undefined || entry.engine === engine),
  );
}

export function summarizeBrowserOperationCatalog() {
  const byCategory = {};
  const byEngine = {};
  let tested = 0;
  let planned = 0;
  for (const op of BROWSER_OPERATION_CATALOG) {
    if (op.status === "tested") tested++;
    else planned++;
    byCategory[op.category] = byCategory[op.category] ?? {
      total: 0,
      tested: 0,
      planned: 0,
    };
    byCategory[op.category].total++;
    byCategory[op.category][op.status]++;
    byEngine[op.engine] = (byEngine[op.engine] ?? 0) + 1;
  }
  return Object.freeze({
    total: BROWSER_OPERATION_CATALOG.length,
    tested,
    planned,
    byCategory,
    byEngine,
  });
}

function assertSubject({ tenant, device, project } = {}) {
  if (
    ![tenant, device, project].every((v) => typeof v === "string" && ID.test(v))
  )
    fail("BROWSER_SESSION_SUBJECT_INVALID");
}

export class BrowserSessionManager {
  #grantRegistry;
  #maxSessions;
  #now;
  #idFactory;
  #sessions = new Map();

  constructor({
    grantRegistry,
    maxSessions = BROWSER_MAX_CONCURRENT_SESSIONS,
    now = Date.now,
    idFactory = randomUUID,
  } = {}) {
    if (!(grantRegistry instanceof BrowserGrantRegistry))
      fail("BROWSER_SESSION_GRANT_REGISTRY_REQUIRED");
    if (
      !Number.isInteger(maxSessions) ||
      maxSessions < 1 ||
      maxSessions > BROWSER_MAX_CONCURRENT_SESSIONS
    )
      fail("BROWSER_SESSION_LIMIT_INVALID");
    if (typeof now !== "function" || typeof idFactory !== "function")
      fail("BROWSER_SESSION_CLOCK_INVALID");
    this.#grantRegistry = grantRegistry;
    this.#maxSessions = maxSessions;
    this.#now = now;
    this.#idFactory = idFactory;
  }

  get size() {
    return this.#sessions.size;
  }

  openSession({
    tenant,
    device,
    project,
    grantId,
    origin,
    resolvedAddresses,
  } = {}) {
    assertSubject({ tenant, device, project });
    if (typeof grantId !== "string" || grantId.length === 0)
      fail("BROWSER_GRANT_UNKNOWN");
    const validatedOrigin = validateGrantOrigin(origin);
    assertResolvedAddressesPublic(resolvedAddresses);
    // Verify the grant is registered, active, unexpired, and matches subject/origin.
    this.#grantRegistry.authorize(grantId, {
      tenant,
      device,
      project,
      action: "read",
      url: `${validatedOrigin}/`,
    });
    if (this.#sessions.size >= this.#maxSessions)
      fail("BROWSER_SESSION_CAPACITY_REACHED");
    const sessionId = String(this.#idFactory());
    if (this.#sessions.has(sessionId)) fail("BROWSER_SESSION_ID_COLLISION");
    const createdAt = this.#now();
    if (!Number.isSafeInteger(createdAt) || createdAt < 0)
      fail("BROWSER_SESSION_CLOCK_INVALID");
    const session = Object.freeze({
      sessionId,
      tenant,
      device,
      project,
      grantId,
      origin: validatedOrigin,
      createdAt,
      isolationMode: "anonymous_ephemeral_origin_locked",
    });
    this.#sessions.set(sessionId, session);
    return session;
  }

  closeSession(sessionId, { tenant, device, project } = {}) {
    assertSubject({ tenant, device, project });
    const session = this.#sessions.get(sessionId);
    if (!session) return false;
    if (
      session.tenant !== tenant ||
      session.device !== device ||
      session.project !== project
    )
      fail("BROWSER_SESSION_SUBJECT_MISMATCH");
    return this.#sessions.delete(sessionId);
  }

  listSessions({ tenant, device, project } = {}) {
    return [...this.#sessions.values()].filter(
      (s) =>
        (tenant === undefined || s.tenant === tenant) &&
        (device === undefined || s.device === device) &&
        (project === undefined || s.project === project),
    );
  }

  authorizeOperation(
    sessionId,
    operationId,
    request = {},
    { consentedActionId = null, dataConsentVerified = false } = {},
  ) {
    const op = getBrowserOperation(operationId);
    if (!op) fail("BROWSER_OPERATION_UNKNOWN");
    if (op.status !== "tested") fail("BROWSER_OPERATION_PLANNED_NOT_ENABLED");

    assertSubject(request);
    if (!op.requiresTrustedGrant) {
      return Object.freeze({
        authorized: true,
        sessionId: sessionId ?? null,
        operationId: op.id,
        category: op.category,
        engine: op.engine,
        risk: op.risk,
        origin: null,
        verifiedAt: this.#now(),
      });
    }

    const session = this.#sessions.get(sessionId);
    if (!session) fail("BROWSER_SESSION_UNKNOWN");
    if (
      session.tenant !== request.tenant ||
      session.device !== request.device ||
      session.project !== request.project
    )
      fail("BROWSER_SESSION_SUBJECT_MISMATCH");

    const targetUrl = request.url ?? `${session.origin}/`;
    const finalUrl = request.finalUrl ?? targetUrl;
    authorizeBrowserNavigation(
      { origin: session.origin },
      targetUrl,
      finalUrl,
    );
    if (request.resolvedAddresses !== undefined)
      assertResolvedAddressesPublic(request.resolvedAddresses);

    if (!BROWSER_GRANT_SCOPES.includes(op.requiredScope))
      fail("BROWSER_GRANT_ACTION_NOT_ALLOWED");

    const sensitive = op.requiresHostConsent || request.sensitive === true;
    this.#grantRegistry.authorize(
      session.grantId,
      {
        tenant: request.tenant,
        device: request.device,
        project: request.project,
        action: op.requiredScope,
        url: targetUrl,
        sensitive,
        actionId: request.actionId,
      },
      { consentedActionId },
    );

    if (op.engine === "modelfabric_vision" && dataConsentVerified !== true)
      fail("BROWSER_VISION_CONSENT_REQUIRED");

    return Object.freeze({
      authorized: true,
      sessionId: session.sessionId,
      operationId: op.id,
      category: op.category,
      engine: op.engine,
      risk: op.risk,
      origin: session.origin,
      verifiedAt: this.#now(),
    });
  }
}
