import crypto from "node:crypto";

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
  baseUrl = "https://kmjtechno.com",
  version = "0.3.2",
  userCode = "",
  cspNonce = "",
} = {}) {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const mcpCoreUrl = `${cleanBase}/mcp?profile=core`;
  const mcpFullUrl = `${cleanBase}/mcp?profile=full`;
  const winInstallCmd =
    "irm https://raw.githubusercontent.com/kmjtechno/kmj-codebridge/main/scripts/install-oneclick.ps1 | iex";
  const unixInstallCmd =
    "curl -fsSL https://raw.githubusercontent.com/kmjtechno/kmj-codebridge/main/scripts/install-oneclick.sh | sh";
  const safeCore = escapeHtml(mcpCoreUrl);
  const safeFull = escapeHtml(mcpFullUrl);
  const safeWinCmd = escapeHtml(winInstallCmd);
  const safeUnixCmd = escapeHtml(unixInstallCmd);
  const safeVersion = escapeHtml(version);
  const safeCode = escapeHtml(userCode.trim());
  const safeNonce = escapeHtml(cspNonce);
  const scriptTagOpen = safeNonce
    ? `<script nonce="${safeNonce}">`
    : "<script>";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect AI — KMJ CodeBridge</title>
<style>
  :root { color-scheme: light; --bg: #f8fafc; --fg: #0f172a; --muted: #475569; --accent: #0f766e; --accent-hover: #115e59; --border: #cbd5e1; --surface: #ffffff; --code-bg: #f1f5f9; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); line-height: 1.5; }
  main { max-width: 880px; margin: 0 auto; padding: 36px 20px 64px; }
  h1 { font-size: 28px; margin: 10px 0 8px; letter-spacing: -0.02em; }
  .sub { color: var(--muted); margin: 0 0 26px; font-size: 15px; }
  .box { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; margin-bottom: 16px; min-width: 0; }
  .box.highlight { border-color: var(--accent); background: #f0fdfa; }
  .copy-row { display: flex; align-items: center; gap: 10px; background: var(--code-bg); padding: 10px 12px; border-radius: 8px; margin-top: 8px; }
  .copy-row code { flex: 1; min-width: 0; overflow-wrap: anywhere; word-break: break-word; font-size: 13.5px; color: var(--fg); }
  .copy-btn { flex-shrink: 0; border: 1px solid var(--border); background: var(--surface); color: var(--fg); font-size: 12.5px; font-weight: 600; padding: 6px 12px; border-radius: 6px; cursor: pointer; transition: background 0.15s, border-color 0.15s, color 0.15s; }
  .copy-btn:hover { border-color: var(--accent); color: var(--accent); }
  .copy-btn[data-copied="true"] { background: var(--accent); border-color: var(--accent); color: #ffffff; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin-bottom: 16px; }
  @media (max-width: 680px) { .grid { grid-template-columns: 1fr; } }
  h2 { font-size: 16.5px; margin: 0 0 8px; }
  p { margin: 6px 0; color: var(--muted); font-size: 14px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; color: var(--fg); overflow-wrap: anywhere; word-break: break-word; }
  .badge { display: inline-block; font-size: 12px; font-weight: 600; color: var(--accent); background: #ccfbf1; padding: 3px 10px; border-radius: 999px; }
  .pair-form { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 10px; }
  .pair-input { flex: 1; min-width: 200px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 14px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; text-transform: uppercase; letter-spacing: 0.04em; }
  .pair-submit { border: 0; background: var(--accent); color: #ffffff; font-size: 13.5px; font-weight: 600; padding: 8px 16px; border-radius: 8px; cursor: pointer; }
  .pair-submit:hover { background: var(--accent-hover); }
  .meta-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-top: 10px; font-size: 13px; color: var(--muted); }
  .cmd-label { font-size: 12px; font-weight: 600; color: var(--muted); margin-top: 10px; display: block; }
</style>
</head>
<body>
<main>
  <span class="badge">KMJ CodeBridge v${safeVersion}</span>
  <h1>Connect Any Browser AI or IDE</h1>
  <p class="sub">One HTTPS MCP endpoint works with ChatGPT Web, Claude.ai Web, Gemini, Cursor, Windsurf, and Claude Code.</p>
  ${
    safeCode
      ? `<section class="box highlight" id="device-pairing-box">
    <h2>CLI Device Pairing Code</h2>
    <div class="copy-row"><code id="device-user-code">${safeCode}</code><button type="button" class="copy-btn" data-copy="${safeCode}">Copy</button></div>
    <p>Verify this code matches your terminal (<code>codebridge up</code> or <code>codebridge login</code>) before approving device access.</p>
  </section>`
      : `<section class="box" id="device-pairing-box">
    <h2>Pair Local CLI (Device Code)</h2>
    <p>Running <code>codebridge up</code> or <code>codebridge login</code> in your terminal? Enter the code shown in your terminal to verify it here.</p>
    <form class="pair-form" method="GET" action="/connect">
      <input class="pair-input" type="text" name="user_code" placeholder="KMJ-XXXX-XXXX" maxlength="32" autocomplete="off" required>
      <button class="pair-submit" type="submit">Verify Code</button>
    </form>
  </section>`
  }
  <section class="box">
    <h2>Recommended MCP Endpoint (Core Profile)</h2>
    <div class="copy-row">
      <code id="mcp-core-url">${safeCore}</code>
      <button type="button" class="copy-btn" data-copy="${safeCore}">Copy URL</button>
    </div>
    <div class="meta-row">
      <span>Full profile for power users: <code>${safeFull}</code></span>
      <button type="button" class="copy-btn" data-copy="${safeFull}">Copy Full</button>
    </div>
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
      <h2>Gemini</h2>
      <p>Add custom MCP connector with Core MCP URL &rarr; Sign in with OAuth 2.1 &rarr; mention <code>@KMJ CodeBridge</code>.</p>
    </section>
    <section class="box">
      <h2>Local PC (1-Click CLI)</h2>
      <p>Install without Admin/sudo, then run <code>codebridge up</code> in your project folder.</p>
      <span class="cmd-label">Windows PowerShell</span>
      <div class="copy-row">
        <code>${safeWinCmd}</code>
        <button type="button" class="copy-btn" data-copy="${safeWinCmd}">Copy</button>
      </div>
      <span class="cmd-label">Linux / macOS</span>
      <div class="copy-row">
        <code>${safeUnixCmd}</code>
        <button type="button" class="copy-btn" data-copy="${safeUnixCmd}">Copy</button>
      </div>
    </section>
  </div>
</main>
${scriptTagOpen}
(function () {
  document.addEventListener("click", function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest(".copy-btn") : null;
    if (!btn) return;
    var text = btn.getAttribute("data-copy") || "";
    if (!text) return;
    var orig = btn.textContent;
    function markCopied() {
      btn.setAttribute("data-copied", "true");
      btn.textContent = "Copied!";
      setTimeout(function () {
        btn.removeAttribute("data-copied");
        btn.textContent = orig;
      }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(markCopied, function () {});
    }
  });
})();
</script>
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
    baseUrl = "https://kmjtechno.com",
    oauthConfig = null,
    deviceAuthStore = null,
    version = "0.3.2",
  } = {},
) {
  const parsed = new URL(req.url ?? "/", baseUrl);
  const pathname = parsed.pathname;

  if (pathname === "/connect" && req.method === "GET") {
    const userCode = parsed.searchParams.get("user_code") ?? "";
    const cspNonce = crypto.randomBytes(16).toString("hex");
    const html = renderConnectPortalHtml({
      baseUrl,
      version,
      userCode,
      cspNonce,
    });
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${cspNonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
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
