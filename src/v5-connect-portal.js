import { VERSION } from "./version.js";
import crypto from "node:crypto";

const STATE_COOKIE_NAME = "kmj_cb_dev_state";
const APPROVAL_TTL_MS = 600_000;
const MAX_PENDING_APPROVALS = 256;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== "string" || !cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a ?? ""), "utf8");
  const bufB = Buffer.from(String(b ?? ""), "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createPkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function createPortalOAuthState() {
  return {
    metadata: null,
    clientIdByRedirect: new Map(),
    pendingApprovals: new Map(),
  };
}

function prunePendingApprovals(state, now = Date.now()) {
  for (const [key, entry] of state.pendingApprovals.entries()) {
    if (entry.expiresAt <= now) {
      state.pendingApprovals.delete(key);
    }
  }
}

async function resolveOAuthMetadata(oauthConfig, portalState, fetchImpl) {
  if (portalState.metadata) return portalState.metadata;
  const issuer = String(oauthConfig.issuer).replace(/\/+$/, "");
  const metaUrl = new URL(
    "/.well-known/oauth-authorization-server",
    `${issuer}/`,
  ).href;
  const res = await fetchImpl(metaUrl, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`OAUTH_METADATA_FAILED:${res.status}`);
  }
  const meta = await res.json();
  if (!meta.authorization_endpoint || !meta.token_endpoint) {
    throw new Error("OAUTH_METADATA_INCOMPLETE");
  }
  portalState.metadata = meta;
  return meta;
}

async function ensurePortalClientId(meta, redirectUri, portalState, fetchImpl) {
  if (portalState.clientIdByRedirect.has(redirectUri)) {
    return portalState.clientIdByRedirect.get(redirectUri);
  }
  if (!meta.registration_endpoint) {
    throw new Error("OAUTH_REGISTRATION_UNAVAILABLE");
  }
  const res = await fetchImpl(meta.registration_endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      client_name: "KMJ CodeBridge Device Portal",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!res.ok) {
    throw new Error(`OAUTH_DCR_FAILED:${res.status}`);
  }
  const body = await res.json();
  if (!body.client_id) {
    throw new Error("OAUTH_DCR_NO_CLIENT_ID");
  }
  portalState.clientIdByRedirect.set(redirectUri, body.client_id);
  return body.client_id;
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
  version = VERSION,
  userCode = "",
  cspNonce = "",
  canApproveDevice = false,
  deviceNotice = null,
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
  const claudeCodeCmd = `claude mcp add --transport http kmj-codebridge ${mcpCoreUrl}`;
  const codexCmd = `codex mcp add kmj-codebridge --url ${mcpCoreUrl}`;
  const safeWinCmd = escapeHtml(winInstallCmd);
  const safeUnixCmd = escapeHtml(unixInstallCmd);
  const safeClaudeCodeCmd = escapeHtml(claudeCodeCmd);
  const safeCodexCmd = escapeHtml(codexCmd);
  const safeVersion = escapeHtml(version);
  const normalizedCode = String(userCode ?? "")
    .trim()
    .toUpperCase();
  const safeCode = escapeHtml(normalizedCode);
  const safeNonce = escapeHtml(cspNonce);
  const scriptTagOpen = safeNonce
    ? `<script nonce="${safeNonce}">`
    : "<script>";

  const noticeHtml = deviceNotice
    ? `<section class="box ${deviceNotice.kind === "error" ? "warn" : "highlight"}" id="device-status-banner">
    <h2>${escapeHtml(deviceNotice.title)}</h2>
    <p>${escapeHtml(deviceNotice.message)}</p>
  </section>`
    : "";

  const approveHref = `/connect?action=start_approve&user_code=${encodeURIComponent(normalizedCode)}`;
  const deviceCardHtml = safeCode
    ? `<section class="box highlight" id="device-pairing-box">
    <h2>CLI Device Pairing Code</h2>
    <div class="copy-row"><code id="device-user-code">${safeCode}</code><button type="button" class="copy-btn" data-copy="${safeCode}">Copy</button></div>
    <p>Verify this code matches your terminal (<code>codebridge up</code> or <code>codebridge login</code>) before approving device access.</p>
    ${
      canApproveDevice
        ? `<div class="pair-form"><a class="pair-submit" id="approve-device-btn" href="${escapeHtml(approveHref)}">Sign in with KMJ &amp; Approve Device</a></div>`
        : ""
    }
  </section>`
    : `<section class="box" id="device-pairing-box">
    <h2>Pair Local CLI (Device Code)</h2>
    <p>Running <code>codebridge up</code> or <code>codebridge login</code> in your terminal? Enter the code shown in your terminal to verify and approve it here.</p>
    <form class="pair-form" method="GET" action="/connect">
      <input class="pair-input" type="text" name="user_code" placeholder="KMJ-XXXX-XXXX" maxlength="32" autocomplete="off" required>
      <button class="pair-submit" type="submit">Verify Code</button>
    </form>
  </section>`;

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
  .box.warn { border-color: #d97706; background: #fffbeb; }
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
  .pair-form { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
  .pair-input { flex: 1; min-width: 200px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 14px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; text-transform: uppercase; letter-spacing: 0.04em; }
  .pair-submit { display: inline-block; text-decoration: none; border: 0; background: var(--accent); color: #ffffff; font-size: 13.5px; font-weight: 600; padding: 9px 16px; border-radius: 8px; cursor: pointer; }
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
  ${noticeHtml}
  ${deviceCardHtml}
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
  <section class="box" id="ide-cli-box">
    <h2>IDEs &amp; Coding CLIs (Cursor, Windsurf, Claude Code, Codex)</h2>
    <p>Run <code>codebridge up</code> to auto-configure Cursor &amp; Windsurf, or copy a 1-line CLI setup below:</p>
    <span class="cmd-label">Claude Code</span>
    <div class="copy-row">
      <code>${safeClaudeCodeCmd}</code>
      <button type="button" class="copy-btn" data-copy="${safeClaudeCodeCmd}">Copy</button>
    </div>
    <span class="cmd-label">Codex CLI</span>
    <div class="copy-row">
      <code>${safeCodexCmd}</code>
      <button type="button" class="copy-btn" data-copy="${safeCodexCmd}">Copy</button>
    </div>
  </section>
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

function sendPortalHtml(
  res,
  status,
  {
    baseUrl,
    version,
    userCode = "",
    canApproveDevice = false,
    deviceNotice = null,
    extraHeaders = {},
  },
) {
  const cspNonce = crypto.randomBytes(16).toString("hex");
  const html = renderConnectPortalHtml({
    baseUrl,
    version,
    userCode,
    cspNonce,
    canApproveDevice,
    deviceNotice,
  });
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${cspNonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
    ...extraHeaders,
  });
  res.end(html);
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
    version = VERSION,
    portalOAuthState = null,
    fetchImpl = globalThis.fetch,
  } = {},
) {
  const parsed = new URL(req.url ?? "/", baseUrl);
  const pathname = parsed.pathname;
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const isHttps = cleanBase.startsWith("https://");
  const clearStateCookie = `${STATE_COOKIE_NAME}=; Path=/connect; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? "; Secure" : ""}`;

  if (pathname === "/connect" && req.method === "GET") {
    const action = parsed.searchParams.get("action") ?? "";
    const oauthCode = parsed.searchParams.get("code") ?? "";
    const oauthState = parsed.searchParams.get("state") ?? "";
    const oauthError = parsed.searchParams.get("error") ?? "";
    const userCode = (parsed.searchParams.get("user_code") ?? "").trim();

    if (
      action === "start_approve" &&
      userCode &&
      deviceAuthStore &&
      oauthConfig?.issuer &&
      portalOAuthState
    ) {
      const session = deviceAuthStore.getSessionByUserCode?.(userCode);
      if (!session || session.status !== "pending") {
        sendPortalHtml(res, 400, {
          baseUrl,
          version,
          deviceNotice: {
            kind: "error",
            title: "Device Code Expired or Invalid",
            message:
              "This pairing code is no longer pending. Run `codebridge login` in your terminal to generate a fresh code.",
          },
        });
        return true;
      }

      try {
        prunePendingApprovals(portalOAuthState);
        if (portalOAuthState.pendingApprovals.size >= MAX_PENDING_APPROVALS) {
          const oldest = portalOAuthState.pendingApprovals.keys().next().value;
          if (oldest) portalOAuthState.pendingApprovals.delete(oldest);
        }
        const redirectUri = `${cleanBase}/connect`;
        const meta = await resolveOAuthMetadata(
          oauthConfig,
          portalOAuthState,
          fetchImpl,
        );
        const clientId = await ensurePortalClientId(
          meta,
          redirectUri,
          portalOAuthState,
          fetchImpl,
        );
        const { codeVerifier, codeChallenge } = createPkcePair();
        const stateToken = crypto.randomBytes(24).toString("base64url");
        const cookieToken = crypto.randomBytes(24).toString("base64url");
        portalOAuthState.pendingApprovals.set(stateToken, {
          userCode: session.userCode,
          codeVerifier,
          clientId,
          redirectUri,
          cookieToken,
          tokenEndpoint: meta.token_endpoint,
          expiresAt: Date.now() + APPROVAL_TTL_MS,
        });

        const scopeList = Array.from(
          new Set([
            "openid",
            ...String(session.scope || "")
              .split(/\s+/)
              .filter(Boolean),
            "offline_access",
          ]),
        ).join(" ");
        const authUrl = new URL(meta.authorization_endpoint);
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("client_id", clientId);
        authUrl.searchParams.set("redirect_uri", redirectUri);
        authUrl.searchParams.set("scope", scopeList);
        authUrl.searchParams.set("code_challenge", codeChallenge);
        authUrl.searchParams.set("code_challenge_method", "S256");
        authUrl.searchParams.set("state", stateToken);
        if (oauthConfig.resource) {
          authUrl.searchParams.set("resource", String(oauthConfig.resource));
        }

        const setCookie = `${STATE_COOKIE_NAME}=${cookieToken}; Path=/connect; HttpOnly; SameSite=Lax; Max-Age=600${isHttps ? "; Secure" : ""}`;
        res.writeHead(302, {
          location: authUrl.href,
          "set-cookie": setCookie,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        res.end();
        return true;
      } catch {
        sendPortalHtml(res, 502, {
          baseUrl,
          version,
          userCode: session.userCode,
          canApproveDevice: true,
          deviceNotice: {
            kind: "error",
            title: "OAuth Sign-In Unavailable",
            message:
              "Could not start OAuth sign-in right now. Please try clicking Approve again in a moment.",
          },
        });
        return true;
      }
    }

    if (
      (oauthCode || oauthError) &&
      oauthState &&
      deviceAuthStore &&
      portalOAuthState
    ) {
      prunePendingApprovals(portalOAuthState);
      const pending = portalOAuthState.pendingApprovals.get(oauthState);
      portalOAuthState.pendingApprovals.delete(oauthState);
      const cookies = parseCookies(req.headers?.cookie);
      const cookieOk =
        pending &&
        timingSafeEqualString(cookies[STATE_COOKIE_NAME], pending.cookieToken);

      if (!pending || !cookieOk) {
        sendPortalHtml(res, 400, {
          baseUrl,
          version,
          extraHeaders: { "set-cookie": clearStateCookie },
          deviceNotice: {
            kind: "error",
            title: "Approval Session Invalid or Expired",
            message:
              "Please open the pairing link from your terminal again and click Approve in the same browser tab.",
          },
        });
        return true;
      }

      if (oauthError) {
        deviceAuthStore.denyByUserCode(pending.userCode);
        sendPortalHtml(res, 200, {
          baseUrl,
          version,
          extraHeaders: { "set-cookie": clearStateCookie },
          deviceNotice: {
            kind: "error",
            title: "Device Authorization Cancelled",
            message: `Pairing request ${pending.userCode} was cancelled.`,
          },
        });
        return true;
      }

      try {
        const form = new URLSearchParams({
          grant_type: "authorization_code",
          code: oauthCode,
          redirect_uri: pending.redirectUri,
          client_id: pending.clientId,
          code_verifier: pending.codeVerifier,
        });
        const tokenRes = await fetchImpl(pending.tokenEndpoint, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
          },
          body: form.toString(),
        });
        const tokenJson = await tokenRes.json();
        if (!tokenRes.ok || !tokenJson?.access_token) {
          throw new Error(`OAUTH_TOKEN_EXCHANGE_FAILED:${tokenRes.status}`);
        }
        const approved = deviceAuthStore.approveByUserCode(
          pending.userCode,
          tokenJson,
        );
        if (!approved.ok) {
          throw new Error(`DEVICE_APPROVE_FAILED:${approved.error}`);
        }
        sendPortalHtml(res, 200, {
          baseUrl,
          version,
          extraHeaders: { "set-cookie": clearStateCookie },
          deviceNotice: {
            kind: "success",
            title: "Device Approved!",
            message: `CLI device ${pending.userCode} is now signed in. You can close this tab and return to your terminal.`,
          },
        });
        return true;
      } catch {
        sendPortalHtml(res, 502, {
          baseUrl,
          version,
          extraHeaders: { "set-cookie": clearStateCookie },
          deviceNotice: {
            kind: "error",
            title: "Device Approval Failed",
            message:
              "Could not complete OAuth token exchange. Run `codebridge login` again for a fresh code.",
          },
        });
        return true;
      }
    }

    let canApproveDevice = false;
    let deviceNotice = null;
    if (
      userCode &&
      deviceAuthStore &&
      typeof deviceAuthStore.getSessionByUserCode === "function"
    ) {
      const session = deviceAuthStore.getSessionByUserCode(userCode);
      if (session && session.status === "pending") {
        canApproveDevice = Boolean(oauthConfig?.issuer && portalOAuthState);
      } else if (session && session.status === "approved") {
        deviceNotice = {
          kind: "success",
          title: "Device Already Approved",
          message: `CLI device ${session.userCode} is already approved. Return to your terminal.`,
        };
      } else if (!session) {
        deviceNotice = {
          kind: "error",
          title: "Device Code Not Found or Expired",
          message:
            "Check the code in your terminal or run `codebridge login` again to get a fresh pairing code.",
        };
      }
    }

    sendPortalHtml(res, 200, {
      baseUrl,
      version,
      userCode,
      canApproveDevice,
      deviceNotice,
    });
    return true;
  }

  if (pathname === "/api/v5/connect-status" && req.method === "GET") {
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
        verificationUri: `${cleanBase}/connect`,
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
