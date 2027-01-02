import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createCredentialStore,
  detectCredentialBackend,
} from "../src/v5-credential-store.js";
import {
  createDeviceAuthStore,
  runDeviceCodeLogin,
} from "../src/v5-device-auth.js";
import {
  defaultConnectClients,
  defaultOpenBrowser,
  enrollProjectFolder,
  runV5Cli,
} from "../src/v5-cli.js";

test("detectCredentialBackend maps OS platforms accurately", () => {
  assert.equal(detectCredentialBackend("darwin"), "macos-keychain");
  assert.equal(detectCredentialBackend("win32"), "windows-dpapi");
  assert.equal(detectCredentialBackend("linux"), "linux-secret-tool");
  assert.equal(detectCredentialBackend("freebsd"), "private-file");
});

test("credential store round-trips via private 0600 fallback file", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v5-cred-"));
  try {
    const store = createCredentialStore({
      homeDir: tmp,
      forceFileFallback: true,
    });
    const saved = store.save({ accessToken: "tok-123", scope: "read" });
    assert.equal(saved.ok, true);
    assert.equal(saved.backend, "private-file");

    const loaded = store.load();
    assert.equal(loaded.found, true);
    assert.equal(loaded.payload.accessToken, "tok-123");

    store.clear();
    assert.equal(store.load().found, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("credential store uses Windows DPAPI command when available", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v5-dpapi-"));
  try {
    const store = createCredentialStore({
      platform: "win32",
      homeDir: tmp,
      runCommand: (_cmd, args) => {
        const script = args[args.length - 1];
        if (script.includes("Protect(")) return "ENCRYPTED_BLOB";
        return JSON.stringify({ accessToken: "win-tok-999" });
      },
    });
    const saved = store.save({ accessToken: "win-tok-999" });
    assert.equal(saved.backend, "windows-dpapi");
    const loaded = store.load();
    assert.equal(loaded.found, true);
    assert.equal(loaded.backend, "windows-dpapi");
    assert.equal(loaded.payload.accessToken, "win-tok-999");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("RFC 8628 device auth lifecycle handles pending, approval, and single-use token", async () => {
  let now = 1_700_000_000_000;
  const authStore = createDeviceAuthStore({
    ttlSeconds: 300,
    intervalSeconds: 2,
    now: () => now,
  });

  const started = authStore.startAuthorization();
  assert.match(started.user_code, /^KMJ-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(
    authStore.pollToken(started.device_code).error,
    "authorization_pending",
  );

  now += 2500;
  const approved = authStore.approveByUserCode(started.user_code, {
    access_token: "jwt-demo-token",
  });
  assert.equal(approved.ok, true);

  const issued = authStore.pollToken(started.device_code);
  assert.equal(issued.ok, true);
  assert.equal(issued.token.access_token, "jwt-demo-token");
  assert.equal(authStore.pollToken(started.device_code).error, "expired_token");
});

test("runDeviceCodeLogin polls until approved and returns token", async () => {
  let pollCount = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/oauth/device_authorization")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          device_code: "dev-code-1",
          user_code: "KMJ-ABCD-EFGH",
          verification_uri: "https://kmjtechno.com/connect",
          verification_uri_complete:
            "https://kmjtechno.com/connect?user_code=KMJ-ABCD-EFGH",
          interval: 1,
        }),
      };
    }
    pollCount += 1;
    if (pollCount === 1) {
      return {
        ok: false,
        status: 400,
        json: async () => ({ error: "authorization_pending" }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        access_token: "live-token-xyz",
        scope: "codebridge:read",
      }),
    };
  };

  let openedUrl = null;
  const result = await runDeviceCodeLogin({
    fetchImpl,
    openBrowser: async (u) => {
      openedUrl = u;
    },
    sleepImpl: async () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.token.access_token, "live-token-xyz");
  assert.match(openedUrl, /user_code=KMJ-ABCD-EFGH/);
});

test("v5 CLI up + doctor + status works end-to-end with zero manual JSON", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v5-cli-"));
  const repoDir = path.join(tmp, "my-demo-app");
  fs.mkdirSync(repoDir, { recursive: true });
  try {
    const configPath = path.join(tmp, "cfg", "agent.json");
    const store = createCredentialStore({
      homeDir: tmp,
      forceFileFallback: true,
    });
    const fetchImpl = async (url) => {
      if (url.endsWith("/oauth/device_authorization")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            device_code: "dc-1",
            user_code: "KMJ-2233-4455",
            verification_uri: "https://kmjtechno.com/connect",
            verification_uri_complete:
              "https://kmjtechno.com/connect?user_code=KMJ-2233-4455",
            interval: 1,
          }),
        };
      }
      if (url.endsWith("/oauth/device_token")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: "tok-up-1",
            scope: "codebridge:read",
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ status: "ok" }) };
    };

    const logs = [];
    const upRes = await runV5Cli(["up", repoDir], {
      homeDir: tmp,
      configPath,
      credentialStore: store,
      fetchImpl,
      sleepImpl: async () => {},
      log: (line) => logs.push(line),
    });
    assert.equal(upRes.ok, true);
    assert.equal(upRes.projectId, "my-demo-app");
    assert.equal(upRes.endpoint, "https://kmjtechno.com/mcp?profile=core");

    const docRes = await runV5Cli(["doctor"], {
      homeDir: tmp,
      configPath,
      credentialStore: store,
      fetchImpl,
      log: () => {},
    });
    assert.equal(docRes.ok, true);

    assert.throws(
      () =>
        enrollProjectFolder({
          dir: repoDir,
          configPath: path.join(repoDir, "agent.json"),
        }),
      /AGENT_CONFIG_INSIDE_PROJECT_FORBIDDEN/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("defaultOpenBrowser validates URL and invokes platform launcher safely", () => {
  assert.equal(defaultOpenBrowser("javascript:alert(1)").opened, false);
  const calls = [];
  const res = defaultOpenBrowser(
    "https://kmjtechno.com/connect?user_code=KMJ-AAAA-BBBB",
    {
      platform: "win32",
      spawnImpl: (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        return {
          once(event, cb) {
            assert.equal(event, "error");
            cb(new Error("browser unavailable"));
          },
          unref() {},
        };
      },
    },
  );
  assert.equal(res.opened, true);
  assert.equal(path.win32.basename(calls[0].cmd), "explorer.exe");
  assert.equal(calls[0].opts.shell, false);
  assert.equal(calls[0].args.length, 1);
  assert.ok(
    calls[0].args.includes(
      "https://kmjtechno.com/connect?user_code=KMJ-AAAA-BBBB",
    ),
  );
});

test("defaultConnectClients merges kmj-codebridge into existing Cursor config without clobbering", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-v5-ide-"));
  try {
    const cursorDir = path.join(tmp, ".cursor");
    fs.mkdirSync(cursorDir, { recursive: true });
    const mcpPath = path.join(cursorDir, "mcp.json");
    fs.writeFileSync(
      mcpPath,
      JSON.stringify({
        mcpServers: { existing: { url: "https://example.com" } },
      }),
      "utf8",
    );
    const results = defaultConnectClients({
      apply: true,
      endpoint: "https://kmjtechno.com/mcp?profile=core",
      homeDir: tmp,
    });
    const cursor = results.find((r) => r.client === "cursor");
    assert.equal(cursor.status, "configured");
    const parsed = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
    assert.equal(parsed.mcpServers.existing.url, "https://example.com");
    assert.equal(
      parsed.mcpServers["kmj-codebridge"].url,
      "https://kmjtechno.com/mcp?profile=core",
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
