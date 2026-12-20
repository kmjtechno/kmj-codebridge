import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyEntitlement } from "../src/license.js";
import { OWNER_CAPABILITY_IDS } from "../src/owner-capability-claims.js";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const keys = { k1: publicKey.export({ type: "spki", format: "pem" }) };
const now = 1800000000;
const binding = { tenant: "t1", device: "d1" };
const base = {
  v: 1,
  product: "KMJ_CODEBRIDGE",
  tenant: "t1",
  device: "d1",
  license_id: "l1",
  activation_id: "a1",
  jti: "j1",
  sequence: 1,
  iat: now - 100,
  nbf: now - 100,
  exp: now + 100,
  grace_until: now + 200,
  features: ["read", "write", "execute"],
  limits: { devices: 3, concurrent_jobs: 2 },
};
function token(
  payload = base,
  header = { alg: "EdDSA", kid: "k1", typ: "JWT" },
) {
  const body = [header, payload]
    .map((v) => Buffer.from(JSON.stringify(v)).toString("base64url"))
    .join(".");
  return (
    body + "." + sign(null, Buffer.from(body), privateKey).toString("base64url")
  );
}
test("accepts authentic entitlement bound to tenant and device", () => {
  assert.equal(verifyEntitlement(token(), keys, binding, now).state, "ACTIVE");
});
for (const [name, change] of Object.entries({
  product: { product: "OTHER" },
  tenant: { tenant: "other" },
  device: { device: "other" },
  future: { nbf: now + 10 },
  expired: { exp: now - 20, grace_until: now - 10 },
  invalid_limits: { limits: { concurrent_jobs: -1 } },
  missing_id: { license_id: "" },
  bad_time: { exp: "tomorrow" },
}))
  test("rejects " + name, () =>
    assert.throws(
      () =>
        verifyEntitlement(token({ ...base, ...change }), keys, binding, now),
      /LICENSE/,
    ),
  );
test("rejects tampered payload", () => {
  let parts = token().split(".");
  parts[1] = Buffer.from(JSON.stringify({ ...base, tenant: "other" })).toString(
    "base64url",
  );
  assert.throws(
    () => verifyEntitlement(parts.join("."), keys, binding, now),
    /LICENSE/,
  );
});
test("rejects wrong algorithm and unknown key", () => {
  assert.throws(
    () =>
      verifyEntitlement(
        token(base, { alg: "none", kid: "k1" }),
        keys,
        binding,
        now,
      ),
    /LICENSE/,
  );
  assert.throws(
    () =>
      verifyEntitlement(
        token(base, { alg: "EdDSA", kid: "unknown" }),
        keys,
        binding,
        now,
      ),
    /LICENSE/,
  );
});
test("grace must be signed and bounded to 48 hours", () => {
  assert.equal(
    verifyEntitlement(token({ ...base, exp: now - 1 }), keys, binding, now)
      .state,
    "GRACE",
  );
  assert.throws(
    () =>
      verifyEntitlement(
        token({ ...base, grace_until: now + 200000 }),
        keys,
        binding,
        now,
      ),
    /LICENSE/,
  );
});
test("rejects unsupported version and oversized token", () => {
  assert.throws(
    () => verifyEntitlement(token({ ...base, v: 2 }), keys, binding, now),
    /LICENSE/,
  );
  assert.throws(
    () => verifyEntitlement("x".repeat(20000), keys, binding, now),
    /LICENSE/,
  );
});

test("signed REVOKED status is reported as REVOKED and absent status stays ACTIVE", () => {
  const revoked = verifyEntitlement(
    token({ ...base, status: "REVOKED", sequence: 2 }),
    keys,
    binding,
    now,
  );
  assert.equal(revoked.state, "REVOKED");
  assert.equal(
    verifyEntitlement(token({ ...base, status: "ACTIVE" }), keys, binding, now)
      .state,
    "ACTIVE",
  );
});
test("rejects unknown status values", () => {
  for (const status of ["SUSPENDED", "", 1, null])
    assert.throws(
      () => verifyEntitlement(token({ ...base, status }), keys, binding, now),
      /LICENSE/,
    );
});
test("unsigned status tampering is rejected by the signature", () => {
  const parts = token().split(".");
  parts[1] = Buffer.from(
    JSON.stringify({ ...base, status: "REVOKED" }),
  ).toString("base64url");
  assert.throws(
    () => verifyEntitlement(parts.join("."), keys, binding, now),
    /LICENSE/,
  );
});

test("owner capability manifest is signed, complete and owner-only", () => {
  const owner = {
    ...base,
    owner_unlimited: true,
    limits: { devices: 2147483647, concurrent_jobs: 16 },
  };
  const signed = {
    ...owner,
    owner_capabilities: [...OWNER_CAPABILITY_IDS],
  };
  const verified = verifyEntitlement(token(signed), keys, binding, now);
  assert.equal(verified.owner_unlimited, true);
  assert.deepEqual(verified.owner_capabilities, OWNER_CAPABILITY_IDS);
  assert.equal(OWNER_CAPABILITY_IDS.length, 12);
  // Preserve old signed Owner leases that predate this optional field.
  assert.equal(
    verifyEntitlement(token(owner), keys, binding, now).state,
    "ACTIVE",
  );
  for (const owner_capabilities of [
    [],
    [...OWNER_CAPABILITY_IDS].reverse(),
    [...OWNER_CAPABILITY_IDS].slice(0, -1),
    [...OWNER_CAPABILITY_IDS, "unrestricted_shell"],
    [...OWNER_CAPABILITY_IDS.slice(0, -1), "unrestricted_shell"],
    { 0: OWNER_CAPABILITY_IDS[0] },
    null,
  ]) {
    assert.throws(
      () =>
        verifyEntitlement(
          token({ ...owner, owner_capabilities }),
          keys,
          binding,
          now,
        ),
      /LICENSE/,
    );
  }
  // A fully populated manifest is never accepted for a non-owner lease.
  assert.throws(
    () =>
      verifyEntitlement(
        token({ ...base, owner_capabilities: [...OWNER_CAPABILITY_IDS] }),
        keys,
        binding,
        now,
      ),
    /LICENSE/,
  );
  const changed = token(signed).split(".");
  changed[1] = Buffer.from(
    JSON.stringify({
      ...signed,
      owner_capabilities: [...OWNER_CAPABILITY_IDS, "unapproved"],
    }),
  ).toString("base64url");
  assert.throws(
    () => verifyEntitlement(changed.join("."), keys, binding, now),
    /LICENSE/,
  );
});
