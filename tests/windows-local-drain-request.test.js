import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWindowsDrainRequest } from "../src/windows-local-drain-request.js";

function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-drain-request-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, target: path.join(root, "windows-update-drain.json") };
}

test("exclusive request is canonical and never claims activation", (t) => {
  const { root, target } = fixture(t);
  const result = createWindowsDrainRequest(root);
  assert.equal(result.state, "DRAIN_REQUEST_WRITTEN");
  assert.equal(result.fileSyncVerified, true);
  assert.equal(result.admissionClosedVerified, false);
  assert.equal(result.nativeActivationVerified, false);
  assert.equal(result.restartAuthorized, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), result.request);
  assert.match(
    result.request.token,
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,
  );
  assert.equal(result.request.schema, 1);
  assert.equal(result.request.phase, "drain");
});

test("existing request is preserved byte for byte", (t) => {
  const { root, target } = fixture(t);
  for (const existing of ["", "partial request", '{"schema":1}\n']) {
    fs.writeFileSync(target, existing);
    assert.throws(
      () => createWindowsDrainRequest(root),
      /WINDOWS_DRAIN_REQUEST_ALREADY_EXISTS/,
    );
    assert.equal(fs.readFileSync(target, "utf8"), existing);
  }
});

test("untrusted relative or linked state roots are rejected", (t) => {
  const { root, target } = fixture(t);
  assert.throws(
    () => createWindowsDrainRequest("relative"),
    /WINDOWS_DRAIN_REQUEST_UNTRUSTED/,
  );
  const alias = path.join(root, "alias");
  fs.symlinkSync(
    root,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(
    () => createWindowsDrainRequest(alias),
    /WINDOWS_DRAIN_REQUEST_UNTRUSTED/,
  );
  assert.equal(fs.existsSync(target), false);
});
