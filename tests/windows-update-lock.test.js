import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withWindowsUpdateLock } from "../src/windows-update-lock.js";

function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-update-lock-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("one update transaction at a time and release after success", async (t) => {
  const root = fixture(t);
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const first = withWindowsUpdateLock(root, () => pending);
  await assert.rejects(
    withWindowsUpdateLock(root, () => assert.fail("overlapping transaction")),
    /WINDOWS_UPDATE_LOCK_BUSY_OR_STALE/,
  );
  release("staged");
  assert.equal(await first, "staged");
  assert.equal(await withWindowsUpdateLock(root, () => "next"), "next");
});

test("failed transaction retains lock and prevents automatic retry", async (t) => {
  const root = fixture(t);
  await assert.rejects(
    withWindowsUpdateLock(root, () => {
      throw new Error("staging failed");
    }),
    /staging failed/,
  );
  assert.equal(
    fs.existsSync(path.join(root, "update-transaction.lock")),
    true,
  );
  await assert.rejects(
    withWindowsUpdateLock(root, () => assert.fail("stale lock bypassed")),
    /WINDOWS_UPDATE_LOCK_BUSY_OR_STALE/,
  );
});

test("invalid roots and non-directory collisions never run work", async (t) => {
  const root = fixture(t);
  const never = () => assert.fail("untrusted transaction");
  await assert.rejects(
    withWindowsUpdateLock(path.join(root, "missing"), never),
    /WINDOWS_UPDATE_LOCK_ROOT_UNTRUSTED/,
  );
  await assert.rejects(
    withWindowsUpdateLock("relative", never),
    /WINDOWS_UPDATE_LOCK_ROOT_UNTRUSTED/,
  );
  const collision = path.join(root, "update-transaction.lock");
  fs.writeFileSync(collision, "keep");
  await assert.rejects(
    withWindowsUpdateLock(root, never),
    /WINDOWS_UPDATE_LOCK_BUSY_OR_STALE/,
  );
  assert.equal(fs.readFileSync(collision, "utf8"), "keep");
});
