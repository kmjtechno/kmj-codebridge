import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createV5GatewayHook } from "../src/v5-gateway-hook.js";

test("v5 gateway hook serves live HTTP /connect, /api/v5/connect-status, and RFC 8628 endpoints", async () => {
  const hook = createV5GatewayHook({
    oauthConfig: {
      issuer: "https://auth.kmjtechno.com",
      resource: "https://codebridge.kmjtechno.com/mcp",
    },
    version: "0.3.2",
    intervalSeconds: 1,
  });

  const server = http.createServer(async (req, res) => {
    const handled = await hook.handleRequest(req, res, "127.0.0.1");
    if (!handled) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "NOT_FOUND" }));
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const htmlRes = await fetch(`${base}/connect?user_code=KMJ-LIVE-TEST`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /KMJ-LIVE-TEST/);
    assert.match(html, /mcp\?profile=core/);

    const statusRes = await fetch(`${base}/api/v5/connect-status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.oauth.clients.chatgptWeb, "ready");
    assert.equal(statusJson.oauth.clients.claudeWeb, "ready");

    const startRes = await fetch(`${base}/oauth/device_authorization`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: "kmj-codebridge-cli" }),
    });
    assert.equal(startRes.status, 200);
    const started = await startRes.json();
    assert.ok(started.device_code);
    assert.match(started.user_code, /^KMJ-/);

    hook.deviceAuthStore.approveByUserCode(started.user_code, {
      access_token: "live-http-token-1",
    });

    const tokenRes = await fetch(`${base}/oauth/device_token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_code: started.device_code }),
    });
    assert.equal(tokenRes.status, 200);
    const tokenJson = await tokenRes.json();
    assert.equal(tokenJson.access_token, "live-http-token-1");

    const missRes = await fetch(`${base}/healthz`);
    assert.equal(missRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
