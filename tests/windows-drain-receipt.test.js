import test from "node:test";
import assert from "node:assert/strict";
import { verifyWindowsDrainReceipt } from "../src/windows-drain-receipt.js";

const request = {
  schema: 1,
  phase: "drain",
  token: "11111111-1111-4111-8111-111111111111",
};
const native = {
  pid: 1200,
  agentOwner: "22222222-2222-4222-8222-222222222222",
  processIdentityVerified: true,
  freshObservationVerified: true,
  protectedControlFilesVerified: true,
  agentLockVerified: true,
};
const receipt = {
  schema: 1,
  token: request.token,
  pid: native.pid,
  agentOwner: native.agentOwner,
  cooperativeIdle: true,
  nativeActivationVerified: false,
};

test("correlates cooperative receipt but never authorizes restart", () => {
  assert.deepEqual(verifyWindowsDrainReceipt(request, receipt, native), {
    state: "COOPERATIVE_RECEIPT_CORRELATED",
    cooperativeReceiptVerified: true,
    nativeActivationVerified: false,
    restartAuthorized: false,
  });
});

test("rejects stale, unprotected or uncorrelated native observations", () => {
  for (const override of [
    { processIdentityVerified: false },
    { freshObservationVerified: false },
    { protectedControlFilesVerified: false },
    { agentLockVerified: false },
    { pid: "1200" },
    { pid: 0 },
    { agentOwner: "unknown" },
  ]) {
    assert.equal(
      verifyWindowsDrainReceipt(request, receipt, { ...native, ...override })
        .state,
      "NATIVE_DRAIN_EVIDENCE_UNVERIFIED",
    );
  }
});

test("rejects stale receipts, wrong owners and false activation claims", () => {
  for (const override of [
    { token: native.agentOwner },
    { pid: 1201 },
    { pid: "1200" },
    { agentOwner: request.token },
    { cooperativeIdle: false },
    { nativeActivationVerified: true },
    { restartAuthorized: true },
  ]) {
    assert.equal(
      verifyWindowsDrainReceipt(request, { ...receipt, ...override }, native)
        .state,
      "COOPERATIVE_RECEIPT_MISMATCH",
    );
  }
});

test("rejects malformed drain requests and extra fields", () => {
  for (const override of [
    { phase: "resume" },
    { token: "invalid" },
    { schema: 2 },
    { extra: true },
  ]) {
    assert.equal(
      verifyWindowsDrainReceipt({ ...request, ...override }, receipt, native)
        .state,
      "DRAIN_REQUEST_INVALID",
    );
  }
});
