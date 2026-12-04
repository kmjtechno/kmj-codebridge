import test from "node:test";
import assert from "node:assert/strict";
import { exactNativeActivationReadback } from "../scripts/windows/inspect-native-first-activation.mjs";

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
