// Exact-body one-shot native device pilot. This is a trusted host helper,
// not a generic chat model, and is not wired into the live worker yet.
import { createHash } from "node:crypto";
import { createNativeDeviceCredentialExchange } from "./native-modelfabric-device-exchange.js";

const ENDPOINT =
  "https://kmjtechno.com/api/modelfabric/v1/device-chat/completions";
const MAX_BODY = 256 * 1024;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const denied = () => new Error("NATIVE_DEVICE_PILOT_NOT_COMPLETED");

export function nativeDevicePilotScope({
  tenant,
  device,
  project,
  head,
  bodySha256,
} = {}) {
  if (
    typeof tenant !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      tenant,
    ) ||
    typeof device !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(device) ||
    typeof project !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(project) ||
    typeof head !== "string" ||
    !/^[a-f0-9]{40}$/.test(head) ||
    typeof bodySha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(bodySha256)
  )
    return null;
  return sha256(
    [
      "kmj-native-device-pilot-v1",
      tenant,
      device,
      project,
      head,
      bodySha256,
    ].join("\n"),
  );
}

export function createNativeDevicePilot({
  tenant,
  device,
  project,
  head,
  bodySha256,
  scopeDigest,
  deviceCredential,
  authorized = () => false,
  request = globalThis.fetch,
  now = Date.now,
} = {}) {
  const scope = nativeDevicePilotScope({
    tenant,
    device,
    project,
    head,
    bodySha256,
  });
  let busy = false;
  let attempted = false;
  function approved() {
    try {
      return scope !== null && scope === scopeDigest && authorized() === true;
    } catch {
      return false;
    }
  }

  const exchange = createNativeDeviceCredentialExchange({
    deviceCredential,
    scopeDigest,
    authorized: approved,
    request,
    now,
  });

  function exactBody(raw) {
    if (
      typeof raw !== "string" ||
      Buffer.byteLength(raw, "utf8") > MAX_BODY ||
      sha256(raw) !== bodySha256
    )
      return false;
    try {
      const body = JSON.parse(raw);
      const message = body?.messages?.[0];
      return (
        body?.model === "modelfabric-auto" &&
        body.stream === false &&
        Object.keys(body).join(",") === "model,messages,max_tokens,stream" &&
        Number.isInteger(body.max_tokens) &&
        body.max_tokens >= 1 &&
        body.max_tokens <= 4096 &&
        Array.isArray(body.messages) &&
        body.messages.length === 1 &&
        message?.role === "user" &&
        Object.keys(message).join(",") === "role,content" &&
        typeof message.content === "string" &&
        message.content.trim().length > 0 &&
        !message.content.includes("\0") &&
        Buffer.byteLength(message.content, "utf8") <= 200_000
      );
    } catch {
      return false;
    }
  }

  return {
    // Never use this observation as a proof of available inference.
    status() {
      if (busy) return "BUSY";
      if (attempted) return "PILOT_ATTEMPT_CONSUMED";
      return approved() ? exchange.status() : "NOT_AUTHORIZED";
    },

    async dispatch({ rawBody, authorizeRequest, timeoutSeconds = 90 } = {}) {
      const current = () => {
        try {
          return (
            approved() &&
            typeof authorizeRequest === "function" &&
            authorizeRequest() === true
          );
        } catch {
          return false;
        }
      };
      if (
        busy ||
        attempted ||
        !current() ||
        !exactBody(rawBody) ||
        !Number.isInteger(timeoutSeconds) ||
        timeoutSeconds < 1 ||
        timeoutSeconds > 90
      )
        throw denied();

      busy = true;
      try {
        if (
          (await exchange.prepare()) !==
            "CREDENTIAL_READY_NOT_INFERENCE_ADMITTED" ||
          !current()
        )
          throw denied();
        return await exchange.withCredential(async (token, valid) => {
          const allowed = () => current() && valid();
          if (!allowed()) throw denied();
          // Once the exact request is sent, never retry it automatically,
          // including after a lost response. The server also persists a fence.
          attempted = true;
          const response = await request(ENDPOINT, {
            method: "POST",
            redirect: "error",
            cache: "no-store",
            credentials: "omit",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              Authorization: `Bearer ${deviceCredential}`,
              "X-ModelFabric-Scoped-Token": token,
            },
            body: rawBody,
            signal: AbortSignal.timeout(timeoutSeconds * 1000),
          });
          if (
            !allowed() ||
            response?.status !== 200 ||
            response.redirected === true ||
            (response.url && response.url !== ENDPOINT) ||
            !response.body ||
            !/^application\/json(?:\s*;|$)/i.test(
              response.headers?.get("content-type") ?? "",
            ) ||
            !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
              response.headers?.get("cache-control") ?? "",
            )
          )
            throw denied();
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
              if (bytes > MAX_BODY || !allowed()) throw denied();
              raw += decoder.decode(value, { stream: true });
            }
            raw += decoder.decode();
            finished = true;
          } finally {
            if (!finished) {
              try {
                void reader.cancel().catch(() => {});
              } catch {}
            }
            reader.releaseLock();
          }

          const payload = JSON.parse(raw);
          const choice = payload?.choices?.[0];
          const content = choice?.message?.content;
          if (
            !allowed() ||
            payload?.object !== "chat.completion" ||
            payload?.modelfabric?.policy !== "strict-free-cloud" ||
            payload.modelfabric.device_bound !== true ||
            payload.modelfabric.exact_body_scope !== true ||
            payload.modelfabric.billing_verified !== false ||
            !Array.isArray(payload.choices) ||
            payload.choices.length !== 1 ||
            choice?.finish_reason !== "stop" ||
            choice?.message?.role !== "assistant" ||
            typeof content !== "string" ||
            content.trim().length === 0 ||
            content.includes("\0") ||
            content.length > 65_536
          )
            throw denied();
          return {
            response: content,
            hitTokenLimit: false,
            truncated: false,
            outputIsUntrusted: true,
            billingVerified: false,
          };
        });
      } catch {
        throw denied();
      } finally {
        busy = false;
      }
    },
  };
}
