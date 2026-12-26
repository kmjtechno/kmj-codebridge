import crypto from "node:crypto";

const USER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateUserCode() {
  const bytes = crypto.randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i += 1) {
    raw += USER_CODE_ALPHABET[bytes[i] % USER_CODE_ALPHABET.length];
  }
  return `KMJ-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function createDeviceAuthStore(options = {}) {
  const ttlMs = (options.ttlSeconds ?? 600) * 1000;
  const intervalSeconds = options.intervalSeconds ?? 5;
  const maxSessions = options.maxSessions ?? 512;
  const nowFn = options.now ?? (() => Date.now());
  const byDeviceCode = new Map();
  const byUserCode = new Map();

  function pruneExpired() {
    const now = nowFn();
    for (const [deviceCode, session] of byDeviceCode.entries()) {
      if (session.expiresAt <= now) {
        byDeviceCode.delete(deviceCode);
        byUserCode.delete(session.userCode);
      }
    }
  }

  function startAuthorization({
    clientId = "kmj-codebridge-cli",
    scope = "codebridge:read codebridge:write codebridge:execute",
    verificationUri = "https://kmjtechno.com/connect",
  } = {}) {
    pruneExpired();
    if (byDeviceCode.size >= maxSessions) {
      const oldestKey = byDeviceCode.keys().next().value;
      const oldest = byDeviceCode.get(oldestKey);
      if (oldest) {
        byDeviceCode.delete(oldestKey);
        byUserCode.delete(oldest.userCode);
      }
    }

    const deviceCode = crypto.randomBytes(32).toString("base64url");
    const userCode = generateUserCode();
    const now = nowFn();
    const session = {
      deviceCode,
      userCode,
      clientId,
      scope,
      status: "pending",
      createdAt: now,
      expiresAt: now + ttlMs,
      lastPolledAt: 0,
      intervalSeconds,
      tokenPayload: null,
    };
    byDeviceCode.set(deviceCode, session);
    byUserCode.set(userCode, session);

    const completeUri = `${verificationUri}?user_code=${encodeURIComponent(userCode)}`;
    return {
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: verificationUri,
      verification_uri_complete: completeUri,
      expires_in: Math.floor(ttlMs / 1000),
      interval: intervalSeconds,
    };
  }

  function getSessionByUserCode(userCode) {
    pruneExpired();
    const normalized = String(userCode ?? "")
      .trim()
      .toUpperCase();
    const session = byUserCode.get(normalized);
    if (!session) return null;
    return {
      userCode: session.userCode,
      clientId: session.clientId,
      scope: session.scope,
      status: session.status,
      expiresAt: session.expiresAt,
    };
  }

  function approveByUserCode(userCode, tokenPayload) {
    pruneExpired();
    const normalized = String(userCode ?? "")
      .trim()
      .toUpperCase();
    const session = byUserCode.get(normalized);
    if (!session) return { ok: false, error: "expired_token" };
    if (session.status !== "pending") {
      return { ok: false, error: "already_processed" };
    }
    session.status = "approved";
    session.tokenPayload = {
      token_type: "Bearer",
      scope: session.scope,
      ...tokenPayload,
    };
    return { ok: true, user_code: session.userCode };
  }

  function denyByUserCode(userCode) {
    pruneExpired();
    const normalized = String(userCode ?? "")
      .trim()
      .toUpperCase();
    const session = byUserCode.get(normalized);
    if (!session) return { ok: false, error: "expired_token" };
    session.status = "denied";
    return { ok: true, user_code: session.userCode };
  }

  function pollToken(deviceCode) {
    pruneExpired();
    const session = byDeviceCode.get(String(deviceCode ?? ""));
    if (!session) {
      return { ok: false, status: 400, error: "expired_token" };
    }
    const now = nowFn();
    if (
      session.status === "pending" &&
      session.lastPolledAt > 0 &&
      now - session.lastPolledAt < session.intervalSeconds * 1000
    ) {
      session.intervalSeconds += 2;
      session.lastPolledAt = now;
      return {
        ok: false,
        status: 400,
        error: "slow_down",
        interval: session.intervalSeconds,
      };
    }
    session.lastPolledAt = now;

    if (session.status === "pending") {
      return { ok: false, status: 400, error: "authorization_pending" };
    }
    if (session.status === "denied") {
      byDeviceCode.delete(session.deviceCode);
      byUserCode.delete(session.userCode);
      return { ok: false, status: 400, error: "access_denied" };
    }

    const token = session.tokenPayload;
    byDeviceCode.delete(session.deviceCode);
    byUserCode.delete(session.userCode);
    return { ok: true, status: 200, token };
  }

  return {
    startAuthorization,
    getSessionByUserCode,
    approveByUserCode,
    denyByUserCode,
    pollToken,
    size: () => {
      pruneExpired();
      return byDeviceCode.size;
    },
  };
}

export async function runDeviceCodeLogin({
  authBaseUrl = "https://kmjtechno.com",
  clientId = "kmj-codebridge-cli",
  scope = "codebridge:read codebridge:write codebridge:execute",
  fetchImpl = globalThis.fetch,
  openBrowser = null,
  onCode = null,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxPolls = 120,
} = {}) {
  const base = authBaseUrl.replace(/\/+$/, "");
  const startRes = await fetchImpl(`${base}/oauth/device_authorization`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: clientId, scope }),
  });
  if (!startRes.ok) {
    throw new Error(`DEVICE_AUTH_START_FAILED:${startRes.status}`);
  }
  const auth = await startRes.json();
  if (typeof onCode === "function") {
    onCode(auth);
  }
  if (typeof openBrowser === "function" && auth.verification_uri_complete) {
    try {
      await openBrowser(auth.verification_uri_complete);
    } catch {
      // Browser auto-open is best-effort; user can open URL manually.
    }
  }

  let intervalMs = Math.max(1000, Number(auth.interval ?? 5) * 1000);
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    await sleepImpl(intervalMs);
    const pollRes = await fetchImpl(`${base}/oauth/device_token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: auth.device_code,
        client_id: clientId,
      }),
    });
    const body = await pollRes.json();
    if (pollRes.ok && body.access_token) {
      return {
        ok: true,
        userCode: auth.user_code,
        token: body,
      };
    }
    if (body.error === "authorization_pending") continue;
    if (body.error === "slow_down") {
      intervalMs += 2000;
      continue;
    }
    throw new Error(`DEVICE_AUTH_FAILED:${body.error ?? pollRes.status}`);
  }
  throw new Error("DEVICE_AUTH_FAILED:timeout");
}
