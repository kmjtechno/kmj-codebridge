import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { writePrecreatedOwnerStage } from "../scripts/windows/stage-universal-owner-signed-runtime.mjs";

test("the native-admitted stage uses an already empty, held regular file only", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-win-owner-stage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stage = path.join(dir, "owner-stage.json");
  fs.writeFileSync(stage, "");
  writePrecreatedOwnerStage(stage, dir, "approved owner stage\n");
  assert.equal(fs.readFileSync(stage, "utf8"), "approved owner stage\n");
  assert.throws(
    () => writePrecreatedOwnerStage(stage, dir, "again"),
    /WINDOWS_OWNER_STAGE_DENIED/,
  );
  assert.throws(
    () => writePrecreatedOwnerStage(stage, path.dirname(dir), "x"),
    /WINDOWS_OWNER_STAGE_DENIED/,
  );
  assert.throws(
    () => writePrecreatedOwnerStage(path.join(dir, "absent"), dir, "x"),
    { code: "ENOENT" },
  );
  assert.throws(
    () => writePrecreatedOwnerStage(stage, dir, ""),
    /WINDOWS_OWNER_STAGE_DENIED/,
  );
  assert.throws(
    () => writePrecreatedOwnerStage(stage, dir, "x".repeat(262145)),
    /WINDOWS_OWNER_STAGE_DENIED/,
  );
});

test("the stage cannot overwrite a hardlinked precreated private file", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-win-owner-hardlink-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = path.join(dir, "protected-lease");
  const link = path.join(dir, "stage-lease");
  fs.writeFileSync(original, "");
  try {
    fs.linkSync(original, link);
  } catch (e) {
    if (["EPERM", "EACCES", "ENOTSUP"].includes(e.code)) {
      t.diagnostic("Platform does not permit temporary hardlink fixture");
      return;
    }
    throw e;
  }
  assert.throws(
    () => writePrecreatedOwnerStage(link, dir, "secret"),
    /WINDOWS_OWNER_STAGE_DENIED/,
  );
  assert.equal(fs.statSync(original).size, 0);
});

test("a symlink cannot be used as an owner-only stage path", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-win-owner-link-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "protected");
  const alias = path.join(dir, "stage");
  fs.writeFileSync(target, "");
  try {
    fs.symlinkSync(target, alias, "file");
  } catch (e) {
    if (["EPERM", "EACCES", "ENOTSUP"].includes(e.code)) {
      t.diagnostic("Platform does not permit temporary symlink fixture");
      return;
    }
    throw e;
  }
  assert.throws(
    () => writePrecreatedOwnerStage(alias, dir, "secret"),
    /WINDOWS_OWNER_STAGE_DENIED/,
  );
  assert.equal(fs.statSync(target).size, 0);
});

test("unapproved direct runtime invocation never stages a lease", () => {
  const script = path.resolve(
    "scripts/windows/stage-universal-owner-signed-runtime.mjs",
  );
  const run = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    timeout: 15000,
    windowsHide: true,
    shell: false,
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /WINDOWS_OWNER_SIGNED_STAGE=BLOCKED/);
  assert.match(run.stderr, /SECRET_OUTPUT=NONE/);
  assert.doesNotMatch(
    run.stdout + run.stderr,
    /owner-admin-entitlement\.jws|PRIVATE KEY|Bearer\s/i,
  );
});
