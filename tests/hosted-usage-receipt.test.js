import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import {
  MAX_FUTURE_SKEW_SECONDS,
  signUsageReceipt,
  validateUsageReceiptPayload,
  verifyUsageReceipt,
} from "../src/hosted-usage-receipt.js";

function makeKeypair() {
  return crypto.generateKeyPairSync("ed25519");
}

test("signUsageReceipt and verifyUsageReceipt round-trip cleanly", () => {
  const { privateKey, publicKey } = makeKeypair();
  const now = 1798727400; // 2026-12-31T14:30:00Z

  const token = signUsageReceipt(
    {
      executionId: "exec-20261231-001",
      tenant: "tenant_alpha",
      device: "kmj-elite-main-platform",
      toolName: "read_file",
      outcome: "completed",
      executedAt: now,
    },
    { privateKey, kid: "gw-2026-k1" },
  );

  const verified = verifyUsageReceipt(token, {
    publicKeysByKid: { "gw-2026-k1": publicKey },
    nowUnix: now + 10,
  });

  assert.equal(verified.kid, "gw-2026-k1");
  assert.equal(verified.payload.execution_id, "exec-20261231-001");
  assert.equal(verified.payload.period_utc, "2026-12");
  assert.equal(verified.payload.countable, true);
  assert.equal(verified.payload.outcome, "completed");
});

test("denied and transport_failed receipts sign with countable=false", () => {
  const { privateKey, publicKey } = makeKeypair();
  const now = 1798727400;

  const token = signUsageReceipt(
    {
      executionId: "exec-20261231-002",
      tenant: "tenant_alpha",
      device: "dev-1",
      toolName: "edit_file",
      outcome: "denied",
      executedAt: now,
    },
    { privateKey, kid: "gw-k1" },
  );

  const verified = verifyUsageReceipt(token, {
    publicKeysByKid: { "gw-k1": publicKey },
    nowUnix: now,
  });

  assert.equal(verified.payload.countable, false);
  assert.equal(verified.payload.outcome, "denied");
});

test("verifyUsageReceipt rejects tampered payload and wrong key", () => {
  const k1 = makeKeypair();
  const k2 = makeKeypair();
  const now = 1798727400;

  const token = signUsageReceipt(
    {
      executionId: "exec-003",
      tenant: "tenant_alpha",
      device: "dev-1",
      toolName: "git_status",
      outcome: "completed_error",
      executedAt: now,
    },
    { privateKey: k1.privateKey, kid: "gw-k1" },
  );

  const [h, p, s] = token.split(".");
  const parsed = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
  parsed.countable = false;
  const tampered = `${h}.${Buffer.from(JSON.stringify(parsed)).toString(
    "base64url",
  )}.${s}`;

  assert.throws(
    () =>
      verifyUsageReceipt(tampered, {
        publicKeysByKid: { "gw-k1": k1.publicKey },
        nowUnix: now,
      }),
    /USAGE_RECEIPT_INVALID_SIGNATURE/,
  );

  assert.throws(
    () =>
      verifyUsageReceipt(token, {
        publicKeysByKid: { "gw-k1": k2.publicKey },
        nowUnix: now,
      }),
    /USAGE_RECEIPT_INVALID_SIGNATURE/,
  );

  assert.throws(
    () =>
      verifyUsageReceipt(token, {
        publicKeysByKid: { "other-kid": k1.publicKey },
        nowUnix: now,
      }),
    /USAGE_RECEIPT_UNKNOWN_KEY/,
  );
});

test("verifyUsageReceipt rejects future timestamps beyond skew", () => {
  const { privateKey, publicKey } = makeKeypair();
  const now = 1798727400;

  const token = signUsageReceipt(
    {
      executionId: "exec-004",
      tenant: "tenant_alpha",
      device: "dev-1",
      toolName: "git_status",
      outcome: "completed",
      executedAt: now + MAX_FUTURE_SKEW_SECONDS + 1,
    },
    { privateKey, kid: "gw-k1" },
  );

  assert.throws(
    () =>
      verifyUsageReceipt(token, {
        publicKeysByKid: { "gw-k1": publicKey },
        nowUnix: now,
      }),
    /USAGE_RECEIPT_FUTURE_TIMESTAMP/,
  );
});

test("validateUsageReceiptPayload rejects mismatched derived claims", () => {
  assert.throws(
    () =>
      validateUsageReceiptPayload({
        v: 1,
        product: "KMJ_CODEBRIDGE",
        execution_id: "exec-005",
        tenant: "tenant_alpha",
        device: "dev-1",
        tool_name: "read_file",
        outcome: "denied",
        executed_at: 1798727400,
        period_utc: "2026-12",
        countable: true,
      }),
    /USAGE_RECEIPT_CLAIM_MISMATCH/,
  );
});
