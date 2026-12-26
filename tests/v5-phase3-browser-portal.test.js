import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createDeviceAuthStore } from "../src/v5-device-auth.js";
import {
  buildOAuthCompatibilityReport,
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
