import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  exactNativeActivationReadback,
  readFixedNativeActivationBytes,
} from "../scripts/windows/inspect-native-first-activation.mjs";

const owner =
  "SUPERVISOR_V2_ACTIVATION_OWNER_TOKEN=VERIFIED\nACTIVATION_VERIFIED=NO\n";
const database =
  "SUPERVISOR_V2_FIXED_MSI_TABLES=VERIFIED\nACTIVATION_VERIFIED=NO\n";
const native =
  "NATIVE_FIRST_ACTIVATION_FRESH_ELITE_SIGNATURE=PASS\n" +
  "NATIVE_FIRST_ACTIVATION_OWNER_AND_PAIR=PASS\n" +
  "NATIVE_FIRST_ACTIVATION_MSI=PASS\n" +
  "ACTIVATION_VERIFIED=NO\n" +
  "AGENT_HEALTH_VERIFIED=NO\n";
const fail = /WINDOWS_NATIVE_ACTIVATION_OWNER_PREFLIGHT_BLOCKED/;

test("activation grant read uses one held inode and rejects noncanonical file custody", (t) => {
  const staging = fs.mkdtempSync(
    path.join(os.tmpdir(), "kmj-native-activation-bytes-"),
  );
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const grant = path.join(staging, "activation-grant.json");
  fs.writeFileSync(grant, '{"schema":1}', "ascii");
  assert.equal(
    readFixedNativeActivationBytes(staging, "activation-grant.json", 2048),
    '{"schema":1}',
  );
  for (const name of ["../../secret", "foo.json", "first-start.msi"]) {
    assert.throws(
      () => readFixedNativeActivationBytes(staging, name, 2048),
      fail,
    );
  }
  for (const max of [0, 4097, -1, 0.5]) {
    assert.throws(
      () =>
        readFixedNativeActivationBytes(staging, "activation-grant.json", max),
      fail,
    );
  }
  fs.writeFileSync(grant, Buffer.from([0x41, 0x80, 0x42]));
  assert.throws(
    () =>
      readFixedNativeActivationBytes(staging, "activation-grant.json", 2048),
    fail,
  );
  fs.writeFileSync(grant, "x".repeat(2049));
  assert.throws(
    () =>
      readFixedNativeActivationBytes(staging, "activation-grant.json", 2048),
    fail,
  );
  fs.writeFileSync(grant, '{"schema":1}', "ascii");
  const alias = path.join(staging, "other-hardlink.json");
  try {
    fs.linkSync(grant, alias);
    assert.throws(
      () =>
        readFixedNativeActivationBytes(staging, "activation-grant.json", 2048),
      fail,
    );
    fs.unlinkSync(alias);
  } catch (error) {
    if (!["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) throw error;
  }
  const copy = path.join(staging, "grant-target.json");
  fs.writeFileSync(copy, '{"schema":1}', "ascii");
  fs.unlinkSync(grant);
  try {
    fs.symlinkSync(copy, grant, "file");
    assert.throws(
      () =>
        readFixedNativeActivationBytes(staging, "activation-grant.json", 2048),
      fail,
    );
  } catch (error) {
    if (!["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) throw error;
  }
});

test("native source-matched signed grant, protected journal and MSI receipt is read-only", () => {
  assert.equal(
    exactNativeActivationReadback(native, "", 0, "native-grant"),
    true,
  );
  for (const modified of [
    native + "ACTIVATION_VERIFIED=YES\n",
    native.replace("ACTIVATION_VERIFIED=NO", "ACTIVATION_VERIFIED=YES"),
    native.replace("AGENT_HEALTH_VERIFIED=NO", "AGENT_HEALTH_VERIFIED=YES"),
    native.replace("MSI=PASS", "MSI=FAIL"),
    native.replace("FRESH_ELITE_SIGNATURE=PASS", "FRESH_ELITE_SIGNATURE=FAIL"),
    native.slice(0, -1),
    native + "\n",
  ]) {
    assert.throws(
      () => exactNativeActivationReadback(modified, "", 0, "native-grant"),
      /WINDOWS_NATIVE_ACTIVATION_OWNER_PREFLIGHT_BLOCKED/,
    );
  }
});
test("exact native owner TokenUser and MSI inspector outputs admitted as read-only", () => {
  assert.equal(exactNativeActivationReadback(owner, "", 0, "owner"), true);
  assert.equal(
    exactNativeActivationReadback(database, "", 0, "database"),
    true,
  );
});

test("complete native Windows CRLF receipts use the same exact readback contract", () => {
  for (const [kind, valid] of [
    ["owner", owner],
    ["database", database],
    ["native-grant", native],
  ]) {
    const crlf = valid.replaceAll("\n", "\r\n");
    assert.equal(exactNativeActivationReadback(crlf, "", 0, kind), true);
    assert.throws(
      () =>
        exactNativeActivationReadback(valid.replace("\n", "\r\n"), "", 0, kind),
      fail,
    );
    assert.throws(
      () => exactNativeActivationReadback(crlf + "\r\n", "", 0, kind),
      fail,
    );
  }
});

test("reject forged, mixed, truncated, errored or claimed LIVE native evidence", () => {
  for (const kind of ["owner", "database"]) {
    const valid = kind === "owner" ? owner : database;
    for (const tuple of [
      [valid, "", 1, kind],
      [valid, "warning", 0, kind],
      [valid + "ACTIVATION_VERIFIED=YES\n", "", 0, kind],
      [
        valid.replace("ACTIVATION_VERIFIED=NO", "ACTIVATION_VERIFIED=YES"),
        "",
        0,
        kind,
      ],
      [valid.slice(0, -1), "", 0, kind],
      [valid + "\n", "", 0, kind],
      [valid.replaceAll("\n", "\\n"), "", 0, kind],
      [valid, "", 0, "unknown"],
    ]) {
      assert.throws(() => exactNativeActivationReadback(...tuple), fail);
    }
  }
  assert.throws(
    () => exactNativeActivationReadback(owner, "", 0, "database"),
    fail,
  );
  assert.throws(
    () => exactNativeActivationReadback(database, "", 0, "owner"),
    fail,
  );
});
