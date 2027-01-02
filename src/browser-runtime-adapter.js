// Fail-closed runtime engine router and Moli-to-Chromium fallback adapter for
// the KMJ Universal Agentic Browser Engine. Enforces BrowserGrantRegistry,
// same-origin navigation, SSRF public-IP checks, and local-first resource
// budgets before invoking any underlying Moli or Chromium/CDP runner.
import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import {
  BrowserGrantRegistry,
  assertResolvedAddressesPublic,
  authorizeBrowserNavigation,
} from "./browser-grants.js";
import { getBrowserOperation } from "./browser-operation-registry.js";
import { assertBrowserResourceBudget } from "./browser-mission-control.js";

const SEMANTIC_ENGINES = new Set(["moli", "moli_or_chromium"]);

function hashOutput(value) {
  const serialized =
    typeof value === "string" ? value : JSON.stringify(value ?? null);
  return createHash("sha256").update(serialized).digest("hex");
}

export function selectBrowserEngine({
  operationId,
  moliAvailable = false,
  chromiumAvailable = false,
  preferMoli = true,
} = {}) {
  const op = getBrowserOperation(operationId);
  if (!op) fail("BROWSER_OPERATION_UNKNOWN");

  if (op.engine === "local_metadata") {
    return Object.freeze({
      operationId: op.id,
      selectedEngine: "local_metadata",
      fallbackAvailable: false,
      fallbackReason: null,
    });
  }

  const canUseMoli = SEMANTIC_ENGINES.has(op.engine) && moliAvailable === true;
  if (preferMoli && canUseMoli) {
    return Object.freeze({
      operationId: op.id,
      selectedEngine: "moli",
      fallbackAvailable: chromiumAvailable === true,
      fallbackReason: null,
    });
  }

  if (chromiumAvailable === true) {
    return Object.freeze({
      operationId: op.id,
      selectedEngine: "chromium",
      fallbackAvailable: false,
      fallbackReason:
        preferMoli && SEMANTIC_ENGINES.has(op.engine)
          ? "moli_unavailable"
          : null,
    });
  }

  if (canUseMoli) {
    return Object.freeze({
      operationId: op.id,
      selectedEngine: "moli",
      fallbackAvailable: false,
      fallbackReason: "chromium_unavailable",
    });
  }

  fail("BROWSER_ENGINE_UNAVAILABLE");
}

export class UniversalBrowserRuntimeAdapter {
  #grantRegistry;
  #now;

  constructor({ grantRegistry, now = Date.now } = {}) {
    if (!(grantRegistry instanceof BrowserGrantRegistry)) {
      fail("BROWSER_GRANT_REGISTRY_REQUIRED");
    }
    if (typeof now !== "function") fail("BROWSER_ADAPTER_CLOCK_INVALID");
    this.#grantRegistry = grantRegistry;
    this.#now = now;
  }

  async executeWithFallback({
    operationId,
    grantId,
    tenant,
    device,
    project,
    url,
    finalUrl,
    resolvedAddresses,
    moliRunner = null,
    chromiumRunner = null,
    preferMoli = true,
    resourceSnapshot,
  } = {}) {
    assertBrowserResourceBudget(resourceSnapshot);
    const op = getBrowserOperation(operationId);
    if (!op) fail("BROWSER_OPERATION_UNKNOWN");
    if (op.status !== "tested") fail("BROWSER_OPERATION_PLANNED_NOT_ENABLED");

    this.#grantRegistry.authorize(grantId, {
      tenant,
      device,
      project,
      action: op.requiredScope === "none" ? "read" : op.requiredScope,
      url,
    });
    const origin = new URL(url).origin;
    authorizeBrowserNavigation({ origin }, url, finalUrl ?? url);
    assertResolvedAddressesPublic(resolvedAddresses);

    const routing = selectBrowserEngine({
      operationId,
      moliAvailable: typeof moliRunner === "function",
      chromiumAvailable: typeof chromiumRunner === "function",
      preferMoli,
    });

    const startedAt = this.#now();
    let engineUsed = routing.selectedEngine;
    let fallbackUsed = false;
    let fallbackReason = routing.fallbackReason;
    let output = null;

    if (engineUsed === "moli") {
      try {
        output = await moliRunner({ operationId, origin, url });
      } catch (err) {
        if (typeof chromiumRunner !== "function") {
          fail("BROWSER_ENGINE_EXECUTION_FAILED");
        }
        engineUsed = "chromium";
        fallbackUsed = true;
        fallbackReason = `moli_error:${err?.code ?? "runtime_failure"}`;
        output = await chromiumRunner({ operationId, origin, url });
      }
    } else if (engineUsed === "chromium") {
      output = await chromiumRunner({ operationId, origin, url });
      fallbackUsed = routing.fallbackReason !== null;
    }

    const finishedAt = this.#now();
    return Object.freeze({
      ok: true,
      operationId,
      origin,
      engineUsed,
      fallbackUsed,
      fallbackReason,
      durationMs: Math.max(0, finishedAt - startedAt),
      outputSha256: hashOutput(output),
      output,
    });
  }

  summarizeAdapterHealth({
    moliAvailable = false,
    chromiumAvailable = false,
    browsenticAvailable = false,
  } = {}) {
    return Object.freeze({
      moli: Boolean(moliAvailable),
      chromium: Boolean(chromiumAvailable),
      browsentic: Boolean(browsenticAvailable),
      semanticFastPathReady: Boolean(moliAvailable || chromiumAvailable),
      interactiveFallbackReady: Boolean(chromiumAvailable),
      checkedAt: this.#now(),
    });
  }
}
