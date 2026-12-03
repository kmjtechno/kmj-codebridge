import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validateNativeGrantApproval } from "../scripts/production/elite-native-owner-grant-issue.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const grant = Buffer.from("test grant bytes");
const runtime = Buffer.from("test release bytes");
const pair = Buffer.from("test native pair bytes");
const approval = {
  schema: 1,
  consent: "OWNER_APPROVES_EXACT_NATIVE_ENROLLMENT",
  grantSha256: hash(grant),
  runtimeManifestSha256: hash(runtime),
  nativePairSha256: hash(pair),
};

test("owner grant approval pins all three exact byte streams", () => {
  assert.equal(
    validateNativeGrantApproval(approval, grant, runtime, pair, 1000),
    true,
  );
  for (const altered of [
    { consent: "AUTO_SIGN_REVIEWED_MAIN_ONLY" },
    { schema: 2 },
    { grantSha256: hash(pair) },
    { runtimeManifestSha256: hash(grant) },
    { nativePairSha256: hash(runtime) },
    { extra: true },
  ]) {
    assert.throws(() =>
      validateNativeGrantApproval(
        { ...approval, ...altered },
        grant,
        runtime,
        pair,
        1000,
      ),
    );
  }
  assert.throws(() =>
    validateNativeGrantApproval(
      approval,
      Buffer.concat([grant, Buffer.from("\n")]),
      runtime,
      pair,
      1000,
    ),
  );
  assert.throws(() =>
    validateNativeGrantApproval(approval, grant, runtime, pair, NaN),
  );
});
