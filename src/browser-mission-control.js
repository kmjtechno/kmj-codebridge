// Mission Control coordinator for the KMJ Universal Agentic Browser Engine:
// exposes the 56-operation catalog, enforces local-first resource budgets and
// bounded parallel sessions (max 5), delegates to verified grant/action/visual/
// semantic/vision modules, and maintains a tamper-evident SHA-256 receipt chain.
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { BrowserGrantRegistry } from "./browser-grants.js";
import {
  BROWSER_MAX_CONCURRENT_SESSIONS,
  BROWSER_OPERATION_CATALOG,
  BrowserSessionManager,
  summarizeBrowserOperationCatalog,
} from "./browser-operation-registry.js";
import {
  authorizeScreenshotDelivery,
  buildVisionAnalysisRequest,
  summarizeResponsiveUiEvidence,
} from "./browser-visual-and-vision.js";
import {
  ScopedBrowserActionGuard,
  extractSeoGeoDiagnostics,
  summarizeConsoleAndNetworkDiagnostics,
} from "./browser-actions-and-diagnostics.js";

export const BROWSER_MAX_OWNER_JOBS = 5;
export const BROWSER_MIN_FREE_MEMORY_MB = 256;
export const BROWSER_MAX_LOAD_PER_CPU = 2.0;
export const BROWSER_MAX_RECEIPTS = 200;

const GENESIS_HASH = "0".repeat(64);

function computeReceiptHash(entry) {
  const payload = JSON.stringify({
    seq: entry.seq,
    prevHash: entry.prevHash,
    operationId: entry.operationId,
    category: entry.category,
    sessionId: entry.sessionId,
    origin: entry.origin,
    status: entry.status,
    artifactSha256: entry.artifactSha256,
    timestamp: entry.timestamp,
  });
  return createHash("sha256").update(payload).digest("hex");
}

export function assertBrowserResourceBudget({
  activeOwnerJobs = 0,
  freeMemoryMb = 1024,
  loadAvg1m = 0.5,
  cpuCount = 4,
} = {}) {
  if (
    !Number.isInteger(activeOwnerJobs) ||
    activeOwnerJobs < 0 ||
    activeOwnerJobs > BROWSER_MAX_OWNER_JOBS
  ) {
    fail("BROWSER_OWNER_JOB_LIMIT_EXCEEDED");
  }
  if (
    !Number.isFinite(freeMemoryMb) ||
    freeMemoryMb < BROWSER_MIN_FREE_MEMORY_MB
  ) {
    fail("BROWSER_RESOURCE_MEMORY_LOW");
  }
  if (!Number.isFinite(loadAvg1m) || loadAvg1m < 0) {
    fail("BROWSER_RESOURCE_LOAD_INVALID");
  }
  if (!Number.isInteger(cpuCount) || cpuCount < 1) {
    fail("BROWSER_RESOURCE_CPU_INVALID");
  }
  const loadPerCpu = loadAvg1m / cpuCount;
  if (loadPerCpu > BROWSER_MAX_LOAD_PER_CPU) {
    fail("BROWSER_RESOURCE_CPU_PRESSURE");
  }
  return Object.freeze({
    allowed: true,
    activeOwnerJobs,
    maxOwnerJobs: BROWSER_MAX_OWNER_JOBS,
    freeMemoryMb,
    loadPerCpu: Number(loadPerCpu.toFixed(3)),
  });
}

export class UniversalBrowserMissionControl {
  #grantRegistry;
  #sessionManager;
  #actionGuard;
  #maxSessions;
  #maxReceipts;
  #now;
  #receipts = [];
  #nextSeq = 1;
  #headHash = GENESIS_HASH;

  constructor({
    grantRegistry,
    maxSessions = BROWSER_MAX_CONCURRENT_SESSIONS,
    maxReceipts = BROWSER_MAX_RECEIPTS,
    now = Date.now,
    idFactory = randomUUID,
  } = {}) {
    if (!(grantRegistry instanceof BrowserGrantRegistry)) {
      fail("BROWSER_GRANT_REGISTRY_REQUIRED");
    }
    if (
      !Number.isInteger(maxReceipts) ||
      maxReceipts < 1 ||
      maxReceipts > 1000
    ) {
      fail("BROWSER_RECEIPT_LIMIT_INVALID");
    }
    this.#grantRegistry = grantRegistry;
    this.#maxSessions = maxSessions;
    this.#maxReceipts = maxReceipts;
    this.#now = now;
    this.#sessionManager = new BrowserSessionManager({
      grantRegistry,
      maxSessions,
      now,
      idFactory,
    });
    this.#actionGuard = new ScopedBrowserActionGuard({
      grantRegistry,
      now,
    });
  }

  #appendReceipt({
    operationId,
    category,
    sessionId = null,
    origin = null,
    status = "ok",
    artifactSha256 = null,
  }) {
    const seq = this.#nextSeq++;
    const prevHash = this.#headHash;
    const timestamp = this.#now();
    const base = {
      seq,
      prevHash,
      operationId,
      category,
      sessionId,
      origin,
      status,
      artifactSha256,
      timestamp,
    };
    const receiptHash = computeReceiptHash(base);
    const receipt = Object.freeze({ ...base, receiptHash });
    this.#receipts.push(receipt);
    this.#headHash = receiptHash;
    if (this.#receipts.length > this.#maxReceipts) {
      this.#receipts.shift();
    }
    return receipt;
  }

  verifyReceiptChain() {
    if (this.#receipts.length === 0) {
      return Object.freeze({
        valid: true,
        count: 0,
        headHash: GENESIS_HASH,
      });
    }
    let expectedPrev = this.#receipts[0].prevHash;
    for (const r of this.#receipts) {
      if (r.prevHash !== expectedPrev) fail("BROWSER_RECEIPT_CHAIN_TAMPERED");
      const recomputed = computeReceiptHash(r);
      if (recomputed !== r.receiptHash) fail("BROWSER_RECEIPT_CHAIN_TAMPERED");
      expectedPrev = r.receiptHash;
    }
    return Object.freeze({
      valid: true,
      count: this.#receipts.length,
      headHash: expectedPrev,
    });
  }

  openManagedSession(params, resourceSnapshot) {
    assertBrowserResourceBudget(resourceSnapshot);
    const session = this.#sessionManager.openSession(params);
    const receipt = this.#appendReceipt({
      operationId: "session.create",
      category: "session",
      sessionId: session.sessionId,
      origin: session.origin,
      status: "opened",
    });
    return Object.freeze({ session, receipt });
  }

  closeManagedSession(sessionId, subject) {
    const closed = this.#sessionManager.closeSession(sessionId, subject);
    const receipt = this.#appendReceipt({
      operationId: "session.close",
      category: "session",
      sessionId,
      status: closed ? "closed" : "not_found",
    });
    return Object.freeze({ closed, receipt });
  }

  authorizeCatalogOperation(
    sessionId,
    operationId,
    request,
    options,
    resourceSnapshot,
  ) {
    assertBrowserResourceBudget(resourceSnapshot);
    const authorization = this.#sessionManager.authorizeOperation(
      sessionId,
      operationId,
      request,
      options,
    );
    const receipt = this.#appendReceipt({
      operationId: authorization.operationId,
      category: authorization.category,
      sessionId: authorization.sessionId,
      origin: authorization.origin,
      status: "authorized",
    });
    return Object.freeze({ authorization, receipt });
  }

  recordActionGuardCheck(actionId, request, options, resourceSnapshot) {
    assertBrowserResourceBudget(resourceSnapshot);
    const authorization = this.#actionGuard.authorizeAction(
      actionId,
      request,
      options,
    );
    const receipt = this.#appendReceipt({
      operationId: actionId,
      category: "interaction",
      origin: authorization.origin,
      status: "authorized",
    });
    return Object.freeze({ authorization, receipt });
  }

  recordScreenshotEvidence(params, resourceSnapshot) {
    assertBrowserResourceBudget(resourceSnapshot);
    const screenshot = authorizeScreenshotDelivery({
      ...params,
      grantRegistry: this.#grantRegistry,
      now: this.#now,
    });
    const receipt = this.#appendReceipt({
      operationId: "visual.qa_receipt",
      category: "visual",
      origin: screenshot.origin,
      status: "verified",
      artifactSha256: screenshot.sha256,
    });
    return Object.freeze({ screenshot, receipt });
  }

  recordResponsiveUiAudit(samples, resourceSnapshot) {
    assertBrowserResourceBudget(resourceSnapshot);
    const summary = summarizeResponsiveUiEvidence(samples);
    const receipt = this.#appendReceipt({
      operationId: "visual.responsive_matrix",
      category: "visual",
      status: summary.verdict.toLowerCase(),
    });
    return Object.freeze({ summary, receipt });
  }

  recordSeoAndDiagnostics(
    { html, pageUrl, consoleEvents = [], networkRequests = [], webVitals = {} },
    resourceSnapshot,
  ) {
    assertBrowserResourceBudget(resourceSnapshot);
    const seo = extractSeoGeoDiagnostics(html, pageUrl);
    const diagnostics = summarizeConsoleAndNetworkDiagnostics({
      consoleEvents,
      networkRequests,
      webVitals,
    });
    const receipt = this.#appendReceipt({
      operationId: "semantic.fast_receipt",
      category: "semantic",
      origin: new URL(pageUrl).origin,
      status: diagnostics.verdict.toLowerCase(),
    });
    return Object.freeze({ seo, diagnostics, receipt });
  }

  prepareVisionAnalysis(params, resourceSnapshot) {
    assertBrowserResourceBudget(resourceSnapshot);
    const request = buildVisionAnalysisRequest(params);
    const receipt = this.#appendReceipt({
      operationId: "vision.modelfabric_analyze",
      category: "vision",
      origin: request.origin,
      status: "prepared",
      artifactSha256: request.screenshotSha256,
    });
    return Object.freeze({ request, receipt });
  }

  getMissionControlSnapshot({ tenant, device, project } = {}) {
    const catalogSummary = summarizeBrowserOperationCatalog();
    const operations = BROWSER_OPERATION_CATALOG.map((op) =>
      Object.freeze({
        id: op.id,
        category: op.category,
        status: op.status,
        engine: op.engine,
        risk: op.risk,
        requiresTrustedGrant: op.requiresTrustedGrant,
      }),
    );
    const sessions = this.#sessionManager.listSessions({
      tenant,
      device,
      project,
    });
    const grants = this.#grantRegistry.list({ tenant, device, project });
    const chain = this.verifyReceiptChain();
    return Object.freeze({
      catalog: Object.freeze({
        ...catalogSummary,
        operations: Object.freeze(operations),
      }),
      sessions: Object.freeze({
        activeCount: sessions.length,
        maxSessions: this.#maxSessions,
        items: Object.freeze(sessions),
      }),
      grants: Object.freeze({
        activeCount: grants.length,
        items: Object.freeze(grants),
      }),
      receipts: Object.freeze({
        count: chain.count,
        chainValid: chain.valid,
        headHash: chain.headHash,
        recent: Object.freeze(this.#receipts.slice(-20)),
      }),
      limits: Object.freeze({
        maxConcurrentSessions: this.#maxSessions,
        maxOwnerJobs: BROWSER_MAX_OWNER_JOBS,
        minFreeMemoryMb: BROWSER_MIN_FREE_MEMORY_MB,
        maxLoadPerCpu: BROWSER_MAX_LOAD_PER_CPU,
      }),
    });
  }
}
