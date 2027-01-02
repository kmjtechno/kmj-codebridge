// Read-only MCP tool handler for the KMJ Universal Agentic Browser Engine
// 56-operation catalog, trusted-host grant counts, and Mission Control limits.
// Never creates, extends, or bypasses browser grants and launches no browser.
import { fail } from "./errors.js";
import { BrowserGrantRegistry } from "./browser-grants.js";
import {
  BROWSER_MAX_CONCURRENT_SESSIONS,
  BROWSER_OPERATION_CATEGORIES,
  listBrowserOperations,
  summarizeBrowserOperationCatalog,
} from "./browser-operation-registry.js";
import {
  BROWSER_MAX_LOAD_PER_CPU,
  BROWSER_MAX_OWNER_JOBS,
  BROWSER_MIN_FREE_MEMORY_MB,
  UniversalBrowserMissionControl,
} from "./browser-mission-control.js";

const ALLOWED_STATUSES = new Set(["tested", "planned"]);

export const BROWSER_CATALOG_TOOL_DEFINITION = Object.freeze({
  name: "browser_operation_catalog",
  title: "Universal browser operation catalog",
  description:
    "Read-only summary of all 56 KMJ Universal Agentic Browser Engine operations (distinguishing tested from planned), local-first resource limits, and active trusted-host grant count. Never issues grants or launches a browser.",
  access: "read",
  risk: "READ",
});

export function handleBrowserCatalogTool({
  config,
  projectId,
  browserGrants,
  category,
  status,
  engine,
  includeOperations = true,
  missionControl = null,
} = {}) {
  if (
    !config ||
    typeof config.tenant !== "string" ||
    typeof config.id !== "string"
  ) {
    fail("BROWSER_CATALOG_CONFIG_INVALID");
  }
  if (typeof projectId !== "string" || projectId.trim().length === 0) {
    fail("BROWSER_CATALOG_PROJECT_INVALID");
  }
  if (!(browserGrants instanceof BrowserGrantRegistry)) {
    fail("BROWSER_GRANT_REGISTRY_REQUIRED");
  }
  if (
    category !== undefined &&
    !BROWSER_OPERATION_CATEGORIES.includes(category)
  ) {
    fail("BROWSER_CATALOG_CATEGORY_INVALID");
  }
  if (status !== undefined && !ALLOWED_STATUSES.has(status)) {
    fail("BROWSER_CATALOG_STATUS_INVALID");
  }
  if (
    missionControl !== null &&
    !(missionControl instanceof UniversalBrowserMissionControl)
  ) {
    fail("BROWSER_MISSION_CONTROL_INVALID");
  }

  const subject = {
    tenant: config.tenant,
    device: config.id,
    project: projectId,
  };
  const grants = browserGrants.list(subject);
  const summary = summarizeBrowserOperationCatalog();
  const filtered = includeOperations
    ? listBrowserOperations({ category, status, engine }).map((op) =>
        Object.freeze({
          id: op.id,
          category: op.category,
          status: op.status,
          engine: op.engine,
          risk: op.risk,
          requiredScope: op.requiredScope,
          requiresTrustedGrant: op.requiresTrustedGrant,
        }),
      )
    : [];

  const snapshot = missionControl
    ? missionControl.getMissionControlSnapshot(subject)
    : null;

  return Object.freeze({
    tool: BROWSER_CATALOG_TOOL_DEFINITION.name,
    device: config.id,
    project: projectId,
    issuance: "TRUSTED_HOST_ONLY",
    browserLaunch: "NOT_EXECUTED",
    grantsActive: grants.length,
    catalog: summary,
    operationsCount: filtered.length,
    operations: Object.freeze(filtered),
    limits: Object.freeze({
      maxConcurrentSessions: BROWSER_MAX_CONCURRENT_SESSIONS,
      maxOwnerJobs: BROWSER_MAX_OWNER_JOBS,
      minFreeMemoryMb: BROWSER_MIN_FREE_MEMORY_MB,
      maxLoadPerCpu: BROWSER_MAX_LOAD_PER_CPU,
    }),
    sessionsActive: snapshot ? snapshot.sessions.activeCount : 0,
    receiptsCount: snapshot ? snapshot.receipts.count : 0,
    receiptChainValid: snapshot ? snapshot.receipts.chainValid : true,
  });
}
