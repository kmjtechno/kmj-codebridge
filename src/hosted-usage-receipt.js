/**
 * Signed Ed25519 gateway execution receipt contract (Phase 6 Step 5).
 *
 * Produces and verifies canonical, tamper-evident execution receipts that a
 * hosted CodeBridge gateway can emit to KMJ Main Platform's future usage
 * ledger without trusting client UI or agent-reported counts.
 *
 * - Uses Ed25519 (node:crypto) with explicit key id (`kid`).
 * - Derives `period_utc` and `countable` deterministically from
 *   src/hosted-usage-policy.js (fail-closed).
 * - Rejects unknown fields, malformed bindings, wrong keys, tampered claims,
 *   and excessive clock skew.
 * - Source-only contract: never activates live metering without owner gates.
 */

import crypto from "node:crypto";
import {
  monthlyWindowUtc,
  shouldCountExecution,
} from "./hosted-usage-policy.js";

export const USAGE_RECEIPT_VERSION = 1;
export const USAGE_RECEIPT_PRODUCT = "KMJ_CODEBRIDGE";
export const MAX_FUTURE_SKEW_SECONDS = 300;

const BINDING_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const TOOL_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const EXEC_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_SAFE_UNIX = 9007199254740991;

const REQUIRED_KEYS = Object.freeze([
  "countable",
  "device",
  "executed_at",
  "execution_id",
  "outcome",
  "period_utc",
  "product",
  "tenant",
  "tool_name",
  "v",
]);

function b64urlEncode(buf) {
  return Buffer.from(buf).toString("base64url");
}

function b64urlDecode(str) {
  if (typeof str !== "string" || str.length === 0) {
    throw new Error("USAGE_RECEIPT_MALFORMED");
  }
  return Buffer.from(str, "base64url");
}

function canonicalPayloadJson(payload) {
  const ordered = {};
  for (const key of REQUIRED_KEYS) {
    ordered[key] = payload[key];
  }
  return JSON.stringify(ordered);
}

export function buildUsageReceiptPayload({
  executionId,
  tenant,
  device,
  toolName,
  outcome,
  executedAt,
} = {}) {
  if (typeof executionId !== "string" || !EXEC_ID_RE.test(executionId)) {
    throw new Error("USAGE_RECEIPT_INVALID_EXECUTION_ID");
  }
  if (typeof tenant !== "string" || !BINDING_RE.test(tenant)) {
    throw new Error("USAGE_RECEIPT_INVALID_TENANT");
  }
  if (typeof device !== "string" || !BINDING_RE.test(device)) {
    throw new Error("USAGE_RECEIPT_INVALID_DEVICE");
  }
  if (typeof toolName !== "string" || !TOOL_RE.test(toolName)) {
    throw new Error("USAGE_RECEIPT_INVALID_TOOL");
  }
  if (
    !Number.isSafeInteger(executedAt) ||
    executedAt < 0 ||
    executedAt > MAX_SAFE_UNIX
  ) {
    throw new Error("USAGE_RECEIPT_INVALID_TIME");
  }

  const normalizedOutcome =
    typeof outcome === "string" ? outcome.trim().toLowerCase() : "";
  const countable = shouldCountExecution(normalizedOutcome, false);
  const { period } = monthlyWindowUtc(executedAt);

  return {
    v: USAGE_RECEIPT_VERSION,
    product: USAGE_RECEIPT_PRODUCT,
    execution_id: executionId,
    tenant,
    device,
    tool_name: toolName,
    outcome: normalizedOutcome,
    executed_at: executedAt,
    period_utc: period,
    countable,
  };
}

export function validateUsageReceiptPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("USAGE_RECEIPT_INVALID_CLAIMS");
  }
  const keys = Object.keys(payload).sort();
  if (
    keys.length !== REQUIRED_KEYS.length ||
    keys.some((k, i) => k !== REQUIRED_KEYS[i])
  ) {
    throw new Error("USAGE_RECEIPT_INVALID_CLAIMS");
  }
  if (
    payload.v !== USAGE_RECEIPT_VERSION ||
    payload.product !== USAGE_RECEIPT_PRODUCT
  ) {
    throw new Error("USAGE_RECEIPT_INVALID_CLAIMS");
  }

  const expected = buildUsageReceiptPayload({
    executionId: payload.execution_id,
    tenant: payload.tenant,
    device: payload.device,
    toolName: payload.tool_name,
    outcome: payload.outcome,
    executedAt: payload.executed_at,
  });

  if (
    payload.period_utc !== expected.period_utc ||
    payload.countable !== expected.countable ||
    payload.outcome !== expected.outcome
  ) {
    throw new Error("USAGE_RECEIPT_CLAIM_MISMATCH");
  }

  return expected;
}

export function signUsageReceipt(input, { privateKey, kid } = {}) {
  if (typeof kid !== "string" || !KID_RE.test(kid)) {
    throw new Error("USAGE_RECEIPT_INVALID_KEY");
  }
  if (!privateKey) {
    throw new Error("USAGE_RECEIPT_INVALID_KEY");
  }

  const payload = buildUsageReceiptPayload(input);
  const header = { alg: "EdDSA", kid, typ: "KMJ-USAGE+JWT" };
  const signingInput = `${b64urlEncode(JSON.stringify(header))}.${b64urlEncode(
    canonicalPayloadJson(payload),
  )}`;
  const signature = crypto.sign(null, Buffer.from(signingInput), privateKey);

  return `${signingInput}.${b64urlEncode(signature)}`;
}

export function verifyUsageReceipt(
  token,
  { publicKeysByKid, nowUnix = Math.floor(Date.now() / 1000) } = {},
) {
  if (typeof token !== "string") {
    throw new Error("USAGE_RECEIPT_MALFORMED");
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("USAGE_RECEIPT_MALFORMED");
  }

  let header;
  let payload;
  try {
    header = JSON.parse(b64urlDecode(parts[0]).toString("utf8"));
    payload = JSON.parse(b64urlDecode(parts[1]).toString("utf8"));
  } catch {
    throw new Error("USAGE_RECEIPT_MALFORMED");
  }

  if (
    !header ||
    typeof header !== "object" ||
    header.alg !== "EdDSA" ||
    header.typ !== "KMJ-USAGE+JWT" ||
    typeof header.kid !== "string" ||
    !KID_RE.test(header.kid)
  ) {
    throw new Error("USAGE_RECEIPT_INVALID_HEADER");
  }

  const publicKey =
    publicKeysByKid && Object.hasOwn(publicKeysByKid, header.kid)
      ? publicKeysByKid[header.kid]
      : null;
  if (!publicKey) {
    throw new Error("USAGE_RECEIPT_UNKNOWN_KEY");
  }

  const signature = b64urlDecode(parts[2]);
  if (signature.length !== 64) {
    throw new Error("USAGE_RECEIPT_INVALID_SIGNATURE");
  }

  const signingInput = `${parts[0]}.${parts[1]}`;
  const validSig = crypto.verify(
    null,
    Buffer.from(signingInput),
    publicKey,
    signature,
  );
  if (!validSig) {
    throw new Error("USAGE_RECEIPT_INVALID_SIGNATURE");
  }

  const verified = validateUsageReceiptPayload(payload);
  if (
    !Number.isSafeInteger(nowUnix) ||
    nowUnix < 0 ||
    nowUnix > MAX_SAFE_UNIX
  ) {
    throw new Error("USAGE_RECEIPT_INVALID_TIME");
  }
  if (verified.executed_at > nowUnix + MAX_FUTURE_SKEW_SECONDS) {
    throw new Error("USAGE_RECEIPT_FUTURE_TIMESTAMP");
  }

  return {
    kid: header.kid,
    payload: verified,
  };
}
