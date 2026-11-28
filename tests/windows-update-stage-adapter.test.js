import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { prepareLockedWindowsStage } from "../src/windows-update-stage-adapter.js";

function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-update-stage-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("locked stage refuses missing workspace before loading state", async (t) => {
  const root = fixture(t);
  const never = () => assert.fail("state loader must not run");
  await assert.rejects(
    prepareLockedWindowsStage(root, never),
    /WINDOWS_UPDATE_WORKSPACE_UNTRUSTED/,
  );
  assert.ok(fs.existsSync(path.join(root, "update-transaction.lock")));
  await assert.rejects(
    prepareLockedWindowsStage(root, never),
    /WINDOWS_UPDATE_LOCK_BUSY_OR_STALE/,
  );
});

test("trusted-state loading occurs under lock and wrong signer fails closed", async (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "downloads"));
  fs.mkdirSync(path.join(root, "stages"));
  const { publicKey } = generateKeyPairSync("ed25519");
  const revision = "a".repeat(40);
  await assert.rejects(
    prepareLockedWindowsStage(root, () => {
      assert.ok(fs.existsSync(path.join(root, "update-transaction.lock")));
      return {
        accepted: { sequence: 46, revision },
        runningRevision: revision,
        trustedPublicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
      };
    }),
    /WINDOWS_UPDATE_OWNER_KEY_UNTRUSTED/,
  );
  assert.deepEqual(fs.readdirSync(path.join(root, "downloads")), []);
  assert.deepEqual(fs.readdirSync(path.join(root, "stages")), []);
  assert.ok(fs.existsSync(path.join(root, "update-transaction.lock")));
});
