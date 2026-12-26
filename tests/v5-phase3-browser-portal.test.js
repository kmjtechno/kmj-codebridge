import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createDeviceAuthStore } from "../src/v5-device-auth.js";
import {
  buildOAuthCompatibilityReport,
  createPortalOAuthState,
  handleV5PortalRequest,
  renderConnectPortalHtml,
} from "../src/v5-connect-portal.js";
import { registerWebMcpBridge } from "../extensions/webmcp-bridge/content-bridge.js";

function createMockResponse() {
  return {
    statusCode: null,
    headers: {},
    body: "",
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(chunk = "") {
      this.body += String(chunk);
    },
  };
}

test("buildOAuthCompatibilityReport verifies RFC 9728, RFC 8414, PKCE, CIMD, and DCR", () => {
  const unconfigured = buildOAuthCompatibilityReport(null);
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.clients.chatgptWeb, "oauth_required");

  const ready = buildOAuthCompatibilityReport({
    issuer: "https://auth.kmjtechno.com",
    resource: "https://kmjtechno.com/mcp",
  });
  assert.equal(ready.configured, true);
  assert.equal(ready.standards.rfc9728ProtectedResource, true);
  assert.equal(ready.standards.rfc8414AuthServer, true);
  assert.equal(ready.standards.pkceS256, true);
  assert.equal(ready.clients.chatgptWeb, "ready");
  assert.equal(ready.clients.claudeWeb, "ready");
});

test("handleV5PortalRequest serves CSP-hardened /connect HTML and JSON status", async () => {
  const html = renderConnectPortalHtml({
    baseUrl: "https://kmjtechno.com",
    userCode: "KMJ-1234-5678",
  });
  assert.match(html, /KMJ-1234-5678/);
  assert.match(html, /https:\/\/kmjtechno\.com\/mcp\?profile=core/);
  assert.match(html, /<h2>Gemini<\/h2>/);
  assert.match(html, /class="copy-btn"/);
  assert.match(html, /overflow-wrap:\s*anywhere/);

  const htmlNoCode = renderConnectPortalHtml({
    baseUrl: "https://kmjtechno.com",
  });
  assert.match(htmlNoCode, /name="user_code"/);
  assert.match(htmlNoCode, /Verify Code/);

  const resHtml = createMockResponse();
  const handledHtml = await handleV5PortalRequest(
    { method: "GET", url: "/connect?user_code=KMJ-9988-7766" },
    resHtml,
  );
  assert.equal(handledHtml, true);
  assert.equal(resHtml.statusCode, 200);
  const csp = resHtml.headers["content-security-policy"];
  assert.match(csp, /default-src 'none'/);
  const nonceMatch = csp.match(/script-src 'nonce-([a-f0-9]{32})'/);
  assert.ok(nonceMatch, "expected per-request 32-hex CSP script nonce");
  assert.match(resHtml.body, new RegExp(`nonce="${nonceMatch[1]}"`));
  assert.match(resHtml.body, /KMJ-9988-7766/);

  const resJson = createMockResponse();
  const handledJson = await handleV5PortalRequest(
    { method: "GET", url: "/api/v5/connect-status" },
    resJson,
    {
      oauthConfig: {
        issuer: "https://auth.kmjtechno.com",
        resource: "https://kmjtechno.com/mcp",
      },
    },
  );
  assert.equal(handledJson, true);
  assert.equal(resJson.statusCode, 200);
  const parsed = JSON.parse(resJson.body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.oauth.clients.claudeWeb, "ready");
});

test("handleV5PortalRequest completes RFC 8628 device auth HTTP handshake", async () => {
  let now = 1_700_000_000_000;
  const store = createDeviceAuthStore({
    ttlSeconds: 300,
    intervalSeconds: 1,
    now: () => now,
  });

  const startRes = createMockResponse();
  await handleV5PortalRequest(
    { method: "POST", url: "/oauth/device_authorization", body: {} },
    startRes,
    { deviceAuthStore: store },
  );
  assert.equal(startRes.statusCode, 200);
  const started = JSON.parse(startRes.body);
  assert.ok(started.device_code);

  const pendingRes = createMockResponse();
  await handleV5PortalRequest(
    {
      method: "POST",
      url: "/oauth/device_token",
      body: { device_code: started.device_code },
    },
    pendingRes,
    { deviceAuthStore: store },
  );
  assert.equal(pendingRes.statusCode, 400);
  assert.equal(JSON.parse(pendingRes.body).error, "authorization_pending");

  now += 2000;
  store.approveByUserCode(started.user_code, { access_token: "tok-portal-1" });

  const doneRes = createMockResponse();
  await handleV5PortalRequest(
    {
      method: "POST",
      url: "/oauth/device_token",
      body: { device_code: started.device_code },
    },
    doneRes,
    { deviceAuthStore: store },
  );
  assert.equal(doneRes.statusCode, 200);
  assert.equal(JSON.parse(doneRes.body).access_token, "tok-portal-1");
});

test("handleV5PortalRequest completes OAuth 2.1 PKCE device approval with CSRF cookie check", async () => {
  let now = 1_700_000_000_000;
  const store = createDeviceAuthStore({
    ttlSeconds: 300,
    intervalSeconds: 1,
    now: () => now,
  });
  const portalOAuthState = createPortalOAuthState();
  const oauthConfig = {
    issuer: "https://kmjtechno.com",
    resource: "https://kmjtechno.com/mcp",
  };

  let tokenExchangeBody = "";
  const mockFetch = async (url, init = {}) => {
    const href = String(url);
    if (href.endsWith("/.well-known/oauth-authorization-server")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          authorization_endpoint: "https://kmjtechno.com/oauth/authorize",
          token_endpoint: "https://kmjtechno.com/oauth/token",
          registration_endpoint: "https://kmjtechno.com/oauth/register",
        }),
      };
    }
    if (href.endsWith("/oauth/register")) {
      return {
        ok: true,
        status: 201,
        json: async () => ({ client_id: "cb_portal_test_1" }),
      };
    }
    if (href.endsWith("/oauth/token")) {
      tokenExchangeBody = String(init.body ?? "");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "live-oauth-access-token-123",
          refresh_token: "live-oauth-refresh-token-456",
          token_type: "Bearer",
          expires_in: 3600,
        }),
      };
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  };

  const started = store.startAuthorization();

  // 1. Visiting /connect?user_code=... shows Sign in & Approve button
  const viewRes = createMockResponse();
  await handleV5PortalRequest(
    { method: "GET", url: `/connect?user_code=${started.user_code}` },
    viewRes,
    {
      oauthConfig,
      deviceAuthStore: store,
      portalOAuthState,
      fetchImpl: mockFetch,
    },
  );
  assert.equal(viewRes.statusCode, 200);
  assert.match(viewRes.body, /id="approve-device-btn"/);
  assert.match(viewRes.body, /action=start_approve/);

  // 2. Clicking Approve starts PKCE S256 redirect + sets HttpOnly CSRF cookie
  const redirectRes = createMockResponse();
  await handleV5PortalRequest(
    {
      method: "GET",
      url: `/connect?action=start_approve&user_code=${started.user_code}`,
    },
    redirectRes,
    {
      oauthConfig,
      deviceAuthStore: store,
      portalOAuthState,
      fetchImpl: mockFetch,
    },
  );
  assert.equal(redirectRes.statusCode, 302);
  const loc = new URL(redirectRes.headers.location);
  assert.equal(
    loc.origin + loc.pathname,
    "https://kmjtechno.com/oauth/authorize",
  );
  assert.equal(loc.searchParams.get("client_id"), "cb_portal_test_1");
  assert.equal(loc.searchParams.get("code_challenge_method"), "S256");
  assert.ok(loc.searchParams.get("code_challenge"));
  const stateParam = loc.searchParams.get("state");
  assert.ok(stateParam);
  const setCookie = redirectRes.headers["set-cookie"];
  assert.match(setCookie, /kmj_cb_dev_state=/);
  const cookiePair = setCookie.split(";")[0];

  // 3. Callback with wrong/missing CSRF cookie is rejected
  const csrfFailRes = createMockResponse();
  await handleV5PortalRequest(
    {
      method: "GET",
      url: `/connect?code=auth-code-1&state=${encodeURIComponent(stateParam)}`,
      headers: { cookie: "kmj_cb_dev_state=wrong" },
    },
    csrfFailRes,
    {
      oauthConfig,
      deviceAuthStore: store,
      portalOAuthState,
      fetchImpl: mockFetch,
    },
  );
  assert.equal(csrfFailRes.statusCode, 400);
  assert.equal(store.getSessionByUserCode(started.user_code).status, "pending");

  // 4. Start fresh approve and complete valid callback with matching cookie
  const redirectRes2 = createMockResponse();
  await handleV5PortalRequest(
    {
      method: "GET",
      url: `/connect?action=start_approve&user_code=${started.user_code}`,
    },
    redirectRes2,
    {
      oauthConfig,
      deviceAuthStore: store,
      portalOAuthState,
      fetchImpl: mockFetch,
    },
  );
  const loc2 = new URL(redirectRes2.headers.location);
  const state2 = loc2.searchParams.get("state");
  const cookiePair2 = redirectRes2.headers["set-cookie"].split(";")[0];

  const cbRes = createMockResponse();
  await handleV5PortalRequest(
    {
      method: "GET",
      url: `/connect?code=auth-code-valid&state=${encodeURIComponent(state2)}`,
      headers: { cookie: cookiePair2 },
    },
    cbRes,
    {
      oauthConfig,
      deviceAuthStore: store,
      portalOAuthState,
      fetchImpl: mockFetch,
    },
  );
  assert.equal(cbRes.statusCode, 200);
  assert.match(cbRes.body, /Device Approved!/);
  assert.match(tokenExchangeBody, /grant_type=authorization_code/);
  assert.match(tokenExchangeBody, /code_verifier=/);

  // 5. CLI polling /oauth/device_token now immediately receives the real OAuth token
  now += 2000;
  const pollRes = createMockResponse();
  await handleV5PortalRequest(
    {
      method: "POST",
      url: "/oauth/device_token",
      body: { device_code: started.device_code },
    },
    pollRes,
    { oauthConfig, deviceAuthStore: store, portalOAuthState },
  );
  assert.equal(pollRes.statusCode, 200);
  const token = JSON.parse(pollRes.body);
  assert.equal(token.access_token, "live-oauth-access-token-123");
  assert.equal(token.refresh_token, "live-oauth-refresh-token-456");
});

test("Chrome WebMCP companion manifest and bridge register cleanly", () => {
  const manifestPath = path.resolve("extensions/webmcp-bridge/manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.manifest_version, 3);

  const registered = [];
  const res = registerWebMcpBridge({
    registerTool(tool) {
      registered.push(tool);
    },
  });
  assert.equal(res.registered, true);
  assert.equal(res.count, 1);
  assert.equal(registered[0].name, "kmj_codebridge_connect_status");
});
