import { VERSION } from "./version.js";
import { createDeviceAuthStore } from "./v5-device-auth.js";
import {
  createPortalOAuthState,
  handleV5PortalRequest,
} from "./v5-connect-portal.js";

export function createV5GatewayHook({
  oauthConfig = null,
  version = VERSION,
  ttlSeconds = 600,
  intervalSeconds = 5,
  fetchImpl = globalThis.fetch,
} = {}) {
  const deviceAuthStore = createDeviceAuthStore({
    ttlSeconds,
    intervalSeconds,
  });
  const portalOAuthState = createPortalOAuthState();

  function resolveBaseUrl(hostname) {
    if (oauthConfig?.resource) {
      try {
        return new URL(oauthConfig.resource).origin;
      } catch {
        // Fall back to request hostname below.
      }
    }
    const safeHost = String(hostname || "kmjtechno.com");
    const proto =
      safeHost === "127.0.0.1" || safeHost === "localhost" ? "http" : "https";
    return `${proto}://${safeHost}`;
  }

  async function handleRequest(req, res, hostname) {
    return handleV5PortalRequest(req, res, {
      baseUrl: resolveBaseUrl(hostname),
      oauthConfig,
      deviceAuthStore,
      version,
      portalOAuthState,
      fetchImpl,
    });
  }

  return {
    deviceAuthStore,
    portalOAuthState,
    resolveBaseUrl,
    handleRequest,
  };
}
