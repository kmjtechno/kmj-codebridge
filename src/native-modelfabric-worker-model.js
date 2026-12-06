// Native ModelFabric worker transport. Trust only the fixed authenticated KMJ
// admission endpoint; the server verifies provider evidence and consumes the
// exact-route ticket before dispatch. No legacy router or local model fallback.
import { randomBytes } from "node:crypto";
import { createNativeModelFabricGeneration } from "./native-modelfabric-generation.js";
import { nativeCloudCodingReceipt } from "./model-attribution.js";

const MODELS_URL = "https://kmjtechno.com/api/modelfabric/v1/models";
const ENDPOINT = "https://kmjtechno.com/api/modelfabric/v1/chat/completions";
const POLICY = "strict-free-cloud";
const MODEL = "modelfabric-auto";
const MAX_BYTES = 64 * 1024;

export function createNativeModelFabricWorkerModel({
  token,
  authorized = () => false,
  request = globalThis.fetch,
  now = Date.now,
} = {}) {
  const approved = () => {
    try {
      return (
        authorized() === true &&
        typeof token === "string" &&
        token.length === 54 &&
        /^kmjmf_[A-Za-z0-9]{48}$/.test(token)
      );
    } catch {
      return false;
    }
  };
  let nextProbe = 0;
  let readyUntil = 0;
  let activeRequest = false;
  let lastClock = null;
  function invalidateAdmission() {
    readyUntil = 0;
    nextProbe = 0;
  }
  function clock() {
    let current;
    try {
      current = now();
    } catch {
      current = null;
    }
    if (
      !Number.isSafeInteger(current) ||
      current <= 0 ||
      current > Number.MAX_SAFE_INTEGER - 30_000
    ) {
      invalidateAdmission();
      lastClock = null;
      return null;
    }
    if (lastClock !== null && current < lastClock) {
      invalidateAdmission();
      lastClock = current;
      return null;
    }
    lastClock = current;
    return current;
  }
  async function admission(requestDigest) {
    const startedAt = clock();
    if (!approved() || startedAt === null) return null;
    try {
      const response = await request(MODELS_URL, {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          "X-ModelFabric-Policy": POLICY,
          "X-ModelFabric-Request-Digest": requestDigest,
        },
        signal: AbortSignal.timeout(65_000),
      });
      if (!response.ok || !response.body || !approved()) return null;
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let bytes = 0;
      let raw = "";
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_BYTES || !approved()) {
            // Untrusted streams may never settle a cancel promise. Abort
            // admission immediately; do not pin the worker in BUSY forever.
            try {
              void reader.cancel().catch(() => {});
            } catch {}
            return null;
          }
          raw += decoder.decode(value, { stream: true });
        }
        raw += decoder.decode();
      } finally {
        reader.releaseLock();
      }
      const payload = JSON.parse(raw);
      const meta = payload?.modelfabric;
      const a = meta?.native_admission;
      const current = clock();
      if (
        current === null ||
        current < startedAt ||
        !approved() ||
        payload?.object !== "list" ||
        meta?.scope !== "private-source-coding" ||
        meta?.policy !== POLICY ||
        a?.source !== "kmj_native_provider_admission" ||
        a.route_model !== MODEL ||
        a.route_kind !== "verified-free-cloud" ||
        a.account_no_charge_verified !== true ||
        a.exact_route_binding_verified !== true ||
        a.no_paid_fallback !== true ||
        a.private_source_approved !== true ||
        a.input_price_usd_per_token !== 0 ||
        a.output_price_usd_per_token !== 0 ||
        a.request_digest !== requestDigest ||
        typeof a.ticket !== "string" ||
        a.ticket.length !== 64 ||
        !/^[A-Za-z0-9]{64}$/.test(a.ticket) ||
        !Number.isSafeInteger(a.requests_remaining) ||
        a.requests_remaining < 1 ||
        !Number.isSafeInteger(a.issued_at_ms) ||
        !Number.isSafeInteger(a.expires_at_ms) ||
        a.issued_at_ms <= 0 ||
        a.issued_at_ms > current ||
        a.expires_at_ms <= current ||
        a.expires_at_ms - a.issued_at_ms > 30_000
      )
        return null;

      return {
        source: "trusted_native_account_and_route_verifier",
        endpoint: ENDPOINT,
        policy: POLICY,
        requestDigest,
        admissionTicket: a.ticket,
        // Carry the native account verifier's actual facts into the
        // generation gate, never fabricate a free-price attestation.
        accountNoChargeVerified: a.account_no_charge_verified,
        exactRouteBindingVerified: a.exact_route_binding_verified,
        noPaidFallback: a.no_paid_fallback,
        privateSourceApproved: a.private_source_approved,
        inputPriceUsdPerToken: a.input_price_usd_per_token,
        outputPriceUsdPerToken: a.output_price_usd_per_token,
        requestsRemaining: a.requests_remaining,
        observedAtEpochMs: a.issued_at_ms,
        expiresAtEpochMs: a.expires_at_ms,
      };
    } catch {
      return null;
    }
  }
  const generation = createNativeModelFabricGeneration({
    token,
    authorized: approved,
    verifyAdmission: ({ requestDigest }) => admission(requestDigest),
    request,
    now: clock,
  });
  function snapshot(current) {
    const authorizedNow = approved();
    if (!authorizedNow) invalidateAdmission();
    const available =
      !activeRequest &&
      authorizedNow &&
      current !== null &&
      current < readyUntil;
    return {
      available,
      activeRequest,
      models: available ? [MODEL] : [],
    };
  }
  return {
    // Pure observation: never probes the provider or reads credentials into
    // a tool response. Fresh request-specific admission is still mandatory.
    readiness() {
      if (!approved()) {
        invalidateAdmission();
        return "NOT_AUTHORIZED";
      }
      const current = clock();
      if (activeRequest) return "BUSY";
      return current !== null && current < readyUntil
        ? "FREE_ADMISSION_CACHED"
        : "NOT_VERIFIED";
    },
    async status() {
      const current = clock();
      if (current === null || activeRequest || !approved())
        return snapshot(current);
      if (current >= nextProbe) {
        activeRequest = true;
        readyUntil = 0;
        try {
          const proof = await admission(randomBytes(32).toString("hex"));
          const observedAt = clock();
          if (
            proof &&
            approved() &&
            observedAt !== null &&
            observedAt >= proof.observedAtEpochMs &&
            observedAt < proof.expiresAtEpochMs
          )
            readyUntil = proof.expiresAtEpochMs;
        } finally {
          const completedAt = clock();
          if (completedAt === null || !approved()) invalidateAdmission();
          else
            nextProbe =
              readyUntil > completedAt
                ? Math.min(readyUntil, completedAt + 30_000)
                : completedAt + 30_000;
          activeRequest = false;
        }
      }
      return snapshot(clock());
    },
    async generate(input) {
      if (activeRequest) throw new Error("NATIVE_MODEL_FABRIC_BUSY");
      activeRequest = true;
      readyUntil = 0;
      try {
        const result = await generation.generate(input);
        return {
          ...result,
          modelUsage: nativeCloudCodingReceipt(),
        };
      } finally {
        nextProbe = 0;
        activeRequest = false;
      }
    },
  };
}
