import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWindowsDrainRequest } from "../src/windows-local-drain-request.js";
import { observeWindowsLocalDrain } from "../src/windows-local-drain-observation.js";

function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-observe-drain-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { request } = createWindowsDrainRequest(root);
  const receiptPath = path.join(root, "windows-update-drained.json");
  const native = {
    processIdentityVerified: true,
    freshObservationVerified: true,
    protectedControlFilesVerified: true,
    agentLockVerified: true,
    pid: 1234,
    agentOwner: "12345678-1234-1234-1234-123456789abc",
  };
  const receipt = {
    schema: 1,
    token: request.token,
    pid: native.pid,
    agentOwner: native.agentOwner,
    cooperativeIdle: true,
    nativeActivationVerified: false,
  };
  const write = () =>
    fs.writeFileSync(receiptPath, JSON.stringify(receipt) + "\n");
  return { root, request, native, receipt, receiptPath, write };
}

test("missing receipt is pending and does not invoke native readback", async (t) => {
  const { root, request } = fixture(t);
  const result = await observeWindowsLocalDrain(root, request, () =>
    assert.fail("must not call native reader"),
  );
  assert.equal(result.state, "DRAIN_RECEIPT_PENDING");
  assert.equal(result.restartAuthorized, false);
});

test("stable exact receipt correlates but grants no restart", async (t) => {
  const { root, request, native, write } = fixture(t);
  write();
  const result = await observeWindowsLocalDrain(root, request, () => native);
  assert.equal(result.state, "COOPERATIVE_RECEIPT_CORRELATED");
  assert.equal(result.cooperativeReceiptVerified, true);
  assert.equal(result.nativeActivationVerified, false);
  assert.equal(result.restartAuthorized, false);
});

test("changed receipt during native readback fails closed", async (t) => {
  const { root, request, native, receipt, write } = fixture(t);
  write();
  await assert.rejects(
    observeWindowsLocalDrain(root, request, () => {
      receipt.pid++;
      write();
      return native;
    }),
    /WINDOWS_DRAIN_OBSERVATION_UNTRUSTED/,
  );
});

test("unverified native process cannot authorize drain", async (t) => {
  const { root, request, native, write } = fixture(t);
  write();
  const result = await observeWindowsLocalDrain(root, request, () => ({
    ...native,
    freshObservationVerified: false,
  }));
  assert.equal(result.state, "NATIVE_DRAIN_EVIDENCE_UNVERIFIED");
  assert.equal(result.restartAuthorized, false);
});
