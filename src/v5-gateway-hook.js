import { createDeviceAuthStore } from "./v5-device-auth.js";
import { handleV5PortalRequest } from "./v5-connect-portal.js";

export function createV5GatewayHook({
  oauthConfig = null,
  version = "0.3.2",
  ttlSeconds = 600,
  intervalSeconds = 5,
} = {}) {
  const deviceAuthStore = createDeviceAuthStore({
    ttlSeconds,
    intervalSeconds,
  });

  function resolveBaseUrl(hostname) {
    if (oauthConfig?.resource) {
      try {
        return new URL(oauthConfig.resource).origin;
      } catch {
        // Fall back to request hostname below.
      }
    }
    const safeHost = String(hostname || "codebridge.kmjtechno.com");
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
    });
  }

  return {
    deviceAuthStore,
    resolveBaseUrl,
    handleRequest,
  };
}
