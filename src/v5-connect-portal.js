function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildOAuthCompatibilityReport(oauthConfig = null) {
  const configured = Boolean(
    oauthConfig && oauthConfig.issuer && oauthConfig.resource,
  );
  const resource = configured ? String(oauthConfig.resource) : null;
  const issuer = configured ? String(oauthConfig.issuer) : null;
  const protectedResourceMetadata = resource
    ? new URL("/.well-known/oauth-protected-resource/mcp", resource).href
    : null;
  const authServerMetadata = issuer
    ? new URL("/.well-known/oauth-authorization-server", issuer).href
    : null;

  return {
    configured,
    standards: {
      rfc9728ProtectedResource: Boolean(protectedResourceMetadata),
      rfc8414AuthServer: Boolean(authServerMetadata),
      pkceS256: configured,
      cimdReady: configured,
      dcrReady: configured,
    },
    endpoints: {
      protectedResourceMetadata,
      authServerMetadata,
    },
    clients: {
      chatgptWeb: configured ? "ready" : "oauth_required",
      claudeWeb: configured ? "ready" : "oauth_required",
      gemini: configured ? "ready" : "oauth_required",
      localIdes: "ready",
    },
  };
}

export function renderConnectPortalHtml({
  baseUrl = "https://codebridge.kmjtechno.com",
  version = "0.3.2",
  userCode = "",
} = {}) {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const mcpCoreUrl = `${cleanBase}/mcp?profile=core`;
  const mcpFullUrl = `${cleanBase}/mcp?profile=full`;
  const safeCore = escapeHtml(mcpCoreUrl);
  const safeFull = escapeHtml(mcpFullUrl);
  const safeVersion = escapeHtml(version);
  const safeCode = escapeHtml(userCode);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect AI — KMJ CodeBridge</title>
<style>
  :root { color-scheme: light; --bg: #f8fafc; --fg: #0f172a; --muted: #475569; --accent: #0f766e; --border: #cbd5e1; }
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); line-height: 1.5; }
  main { max-width: 820px; margin: 0 auto; padding: 36px 20px 64px; }
  h1 { font-size: 28px; margin: 0 0 8px; }
  .sub { color: var(--muted); margin: 0 0 28px; }
  .box { background: #fff; border: 1px solid var(--border); border-radius: 10px; padding: 18px 20px; margin-bottom: 18px; }
  .url { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 14px; background: #f1f5f9; padding: 10px 12px; border-radius: 6px; word-break: break-all; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
  h2 { font-size: 17px; margin: 0 0 8px; }
  p { margin: 6px 0; color: var(--muted); font-size: 14px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; color: var(--fg); }
  .badge { display: inline-block; font-size: 12px; font-weight: 600; color: var(--accent); background: #ccfbf1; padding: 2px 8px; border-radius: 999px; }
</style>
</head>
<body>
<main>
  <span class="badge">KMJ CodeBridge v${safeVersion}</span>
  <h1>Connect Any Browser AI or IDE</h1>
  <p class="sub">One HTTPS MCP endpoint works with ChatGPT Web, Claude.ai Web, Gemini, Cursor, Windsurf, and Claude Code.</p>
  ${
    safeCode
      ? `<section class="box"><h2>CLI Device Pairing Code</h2><div class="url">${safeCode}</div><p>Verify this code matches your terminal before approving device access.</p></section>`
      : ""
  }
  <section class="box">
    <h2>Recommended MCP Endpoint (Core Profile)</h2>
    <div class="url" id="mcp-core-url">${safeCore}</div>
    <p>Full profile for power users: <code>${safeFull}</code></p>
  </section>
  <div class="grid">
    <section class="box">
      <h2>ChatGPT Web</h2>
      <p>Settings &rarr; Apps &amp; Connectors &rarr; Create &rarr; paste Core MCP URL &rarr; Sign in with OAuth 2.1.</p>
    </section>
    <section class="box">
      <h2>Claude.ai Web</h2>
      <p>Settings &rarr; Connectors &rarr; Add Custom Connector &rarr; paste Core MCP URL &rarr; Authorize.</p>
    </section>
    <section class="box">
      <h2>Local PC (1-Click CLI)</h2>
      <p>Run <code>npx @kmjtechno/codebridge up</code> in your project folder to pair and configure local IDEs.</p>
    </section>
  </div>
</main>
</body>
</html>
`;
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req, maxBytes = 8192) {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function handleV5PortalRequest(
  req,
  res,
  {
    baseUrl = "https://codebridge.kmjtechno.com",
    oauthConfig = null,
    deviceAuthStore = null,
    version = "0.3.2",
  } = {},
) {
  const parsed = new URL(req.url ?? "/", baseUrl);
  const pathname = parsed.pathname;

  if (pathname === "/connect" && req.method === "GET") {
    const userCode = parsed.searchParams.get("user_code") ?? "";
    const html = renderConnectPortalHtml({ baseUrl, version, userCode });
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    });
    res.end(html);
    return true;
  }

  if (pathname === "/api/v5/connect-status" && req.method === "GET") {
    const cleanBase = baseUrl.replace(/\/+$/, "");
    sendJson(res, 200, {
      ok: true,
      version,
      endpoints: {
        mcpCore: `${cleanBase}/mcp?profile=core`,
        mcpFull: `${cleanBase}/mcp?profile=full`,
        connectPortal: `${cleanBase}/connect`,
      },
      oauth: buildOAuthCompatibilityReport(oauthConfig),
    });
    return true;
  }

  if (
    pathname === "/oauth/device_authorization" &&
    req.method === "POST" &&
    deviceAuthStore
  ) {
    try {
      const body = await readJsonBody(req);
      const started = deviceAuthStore.startAuthorization({
        clientId:
          typeof body.client_id === "string"
            ? body.client_id
            : "kmj-codebridge-cli",
        scope:
          typeof body.scope === "string"
            ? body.scope
            : "codebridge:read codebridge:write codebridge:execute",
        verificationUri: `${baseUrl.replace(/\/+$/, "")}/connect`,
      });
      sendJson(res, 200, started);
    } catch {
      sendJson(res, 400, { error: "invalid_request" });
    }
    return true;
  }

  if (
    pathname === "/oauth/device_token" &&
    req.method === "POST" &&
    deviceAuthStore
  ) {
    try {
      const body = await readJsonBody(req);
      const polled = deviceAuthStore.pollToken(body.device_code);
      if (polled.ok) {
        sendJson(res, 200, polled.token);
      } else {
        sendJson(res, polled.status ?? 400, {
          error: polled.error,
          ...(polled.interval ? { interval: polled.interval } : {}),
        });
      }
    } catch {
      sendJson(res, 400, { error: "invalid_request" });
    }
    return true;
  }

  return false;
}
