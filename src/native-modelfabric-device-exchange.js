// Credential exchange only. This helper is not wired into model generation.
// The existing generic ModelFabric client must never accept this credential.
const URL = "https://kmjtechno.com/api/modelfabric/v1/device-credential";
const MAX_BYTES = 4096;
const TTL = 120_000;
const TIMEOUT = 10_000;
const TOKEN = /^kmjmd_[A-Za-z0-9]{48}$/;

export function createNativeDeviceCredentialExchange({
  deviceCredential,
  scopeDigest,
  authorized = () => false,
  request = globalThis.fetch,
  now = Date.now,
} = {}) {
  let token = null;
  let expires = 0;
  let nextAttempt = 0;
  let busy = false;
  let lastClock = 0;
  let clockFault = false;

  function clear() {
    token = null;
    expires = 0;
  }

  function clock() {
    let value;
    try {
      value = now();
    } catch {
      value = null;
    }
    if (
      clockFault ||
      !Number.isSafeInteger(value) ||
      value <= 0 ||
      value < lastClock ||
      value > Number.MAX_SAFE_INTEGER - TTL - TIMEOUT
    ) {
      clockFault = true;
      clear();
      return null;
    }
    lastClock = value;
    return value;
  }

  function approved() {
    try {
      return (
        authorized() === true &&
        typeof deviceCredential === "string" &&
        deviceCredential.length >= 32 &&
        deviceCredential.length <= 4096 &&
        /^[A-Za-z0-9._~+/-]+={0,2}$/.test(deviceCredential) &&
        typeof scopeDigest === "string" &&
        /^[a-f0-9]{64}$/.test(scopeDigest) &&
        typeof request === "function"
      );
    } catch {
      return false;
    }
  }

  function current(at) {
    if (at === null || !approved() || at >= expires) clear();
    return token !== null;
  }

  function status() {
    const at = clock();
    const ready = current(at);
    if (at === null) return "CLOCK_INVALID";
    if (!approved()) return "NOT_AUTHORIZED";
    if (busy) return "BUSY";
    if (ready) return "CREDENTIAL_READY_NOT_INFERENCE_ADMITTED";
    return at < nextAttempt ? "EXCHANGE_COOLDOWN" : "NOT_PROVISIONED";
  }

  async function readResponse(response) {
    if (
      response?.status !== 201 ||
      response.redirected === true ||
      (response.url && response.url !== URL) ||
      !/^application\/json(?:\s*;|$)/i.test(
        response.headers?.get("content-type") ?? "",
      ) ||
      !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
        response.headers?.get("cache-control") ?? "",
      ) ||
      !response.body
    )
      return null;

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let raw = "";
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_BYTES || !approved() || clock() === null) return null;
        raw += decoder.decode(value, { stream: true });
      }
      raw += decoder.decode();
      finished = true;
      return JSON.parse(raw);
    } finally {
      if (!finished) {
        try {
          void reader.cancel().catch(() => {});
        } catch {}
      }
      reader.releaseLock();
    }
  }

  return {
    // Observation is network-free and never includes credentials.
    status,
    async prepare() {
      const initial = status();
      if (initial !== "NOT_PROVISIONED") return initial;
      const started = clock();
      if (started === null || !approved()) return status();
      busy = true;
      // Unknown outcomes may have created a server-side credential. Do not
      // automatically retry until that possible credential has expired.
      nextAttempt = started + TIMEOUT + TTL;
      try {
        const response = await request(URL, {
          method: "POST",
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${deviceCredential}`,
            "X-ModelFabric-Scope-Digest": scopeDigest,
          },
          signal: AbortSignal.timeout(TIMEOUT),
        });
        const payload = await readResponse(response);
        const at = clock();
        const expiry = payload?.expires_at_epoch;
        if (
          at === null ||
          !approved() ||
          !payload ||
          Object.keys(payload).sort().join(",") !==
            "expires_at_epoch,inference_authorized,scope,scope_digest,token" ||
          payload.scope !== "device-bound-provisioning" ||
          payload.scope_digest !== scopeDigest ||
          payload.inference_authorized !== false ||
          typeof payload.token !== "string" ||
          !TOKEN.test(payload.token) ||
          !Number.isSafeInteger(expiry) ||
          !Number.isSafeInteger(expiry * 1000) ||
          expiry * 1000 <= at ||
          // A delayed exchange response must not extend the credential's
          // entire possible issuance window beyond the request deadline.
          at - started > TIMEOUT ||
          expiry * 1000 > Math.min(at + TTL, started + TIMEOUT + TTL)
        ) {
          clear();
        } else {
          token = payload.token;
          expires = expiry * 1000;
          nextAttempt = expires;
        }
      } catch {
        clear();
      } finally {
        const completed = clock();
        if (!current(completed) && completed !== null)
          nextAttempt = Math.max(nextAttempt, completed + TTL);
        busy = false;
      }
      return status();
    },
    // Trusted internal consumer only; never route this return through a tool,
    // job receipt or generic model. The future dispatcher must recheck both
    // credentials, scope and provider admission immediately before dispatch.
    async withCredential(consume) {
      if (
        status() !== "CREDENTIAL_READY_NOT_INFERENCE_ADMITTED" ||
        typeof consume !== "function"
      )
        throw new Error("NATIVE_DEVICE_CREDENTIAL_UNAVAILABLE");
      const captured = token;
      const valid = () => current(clock()) && token === captured;
      busy = true;
      try {
        if (!valid()) throw new Error("NATIVE_DEVICE_CREDENTIAL_UNAVAILABLE");
        const result = await consume(captured, valid);
        if (!valid()) throw new Error("NATIVE_DEVICE_CREDENTIAL_UNAVAILABLE");
        return result;
      } catch {
        throw new Error("NATIVE_DEVICE_CREDENTIAL_UNAVAILABLE");
      } finally {
        busy = false;
      }
    },
  };
}
