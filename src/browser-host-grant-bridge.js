import dns from "node:dns/promises";
import {
  BrowserGrantRegistry,
  assertResolvedAddressesPublic,
  authorizeBrowserNavigation,
  createBrowserGrant,
} from "./browser-grants.js";

export const TRUSTED_HOST_GRANT_SOURCE = "TRUSTED_HOST_IPC";

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

export function issueTrustedHostBrowserGrant({
  grantRegistry,
  source,
  hostVerified = false,
  tenant,
  device,
  project,
  origin,
  scopes = ["read"],
  ttlMs = 300_000,
  now = () => Date.now(),
  idFactory = undefined,
}) {
  if (!(grantRegistry instanceof BrowserGrantRegistry)) {
    fail("BROWSER_GRANT_REGISTRY_REQUIRED");
  }
  if (source !== TRUSTED_HOST_GRANT_SOURCE || hostVerified !== true) {
    fail("BROWSER_GRANT_MCP_ISSUANCE_FORBIDDEN");
  }
  const grant = createBrowserGrant(
    { tenant, device, project, origin, scopes, ttlMs },
    { now, ...(idFactory ? { idFactory } : {}) },
  );
  const grantId = grantRegistry.register(grant);
  return Object.freeze({
    grantId,
    origin: grant.origin,
    scopes: grant.scopes,
    expiresAt: grant.expiresAt,
  });
}

export async function resolveAndAssertPublicOrigin(
  urlString,
  { lookup = dns.lookup } = {},
) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    fail("BROWSER_GRANT_URL_INVALID");
  }
  if (parsed.protocol !== "https:") {
    fail("BROWSER_GRANT_ORIGIN_INSECURE");
  }
  const records = await lookup(parsed.hostname, { family: 4, all: true });
  assertResolvedAddressesPublic(records);
  return {
    origin: parsed.origin,
    hostname: parsed.hostname,
    addresses: records,
  };
}

export async function authorizeLiveNavigation({
  grantOrigin,
  requestedUrl,
  finalUrl = requestedUrl,
  lookup = dns.lookup,
}) {
  const resolved = await resolveAndAssertPublicOrigin(requestedUrl, { lookup });
  authorizeBrowserNavigation({ origin: grantOrigin }, requestedUrl, finalUrl);
  if (finalUrl !== requestedUrl) {
    await resolveAndAssertPublicOrigin(finalUrl, { lookup });
  }
  return resolved;
}
