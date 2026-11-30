import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { buildPinnedOwnerKeyset } from "../src/owner-license-keyset.js";

const now = Date.UTC(2026, 10, 30, 12, 0, 0);
const { publicKey } = generateKeyPairSync("ed25519");
const spki = publicKey.export({ type: "spki", format: "der" });
const raw = spki.subarray(-32);
const spkiPin = createHash("sha256").update(spki).digest("hex");
const kid =
  "cb-license-" + createHash("sha256").update(raw).digest("hex").slice(0, 32);
function stamp(value) {
  return new Date(value).toISOString().replace("T", " ").slice(0, 19);
}
const key = {
  kid,
  purpose: "license",
  public_key: raw.toString("base64url"),
  status: "active",
  not_before: stamp(now - 1000),
  not_after: stamp(now + 400 * 86400 * 1000),
};
const feed = { product: "KMJ_CODEBRIDGE", algorithm: "Ed25519", keys: [key] };
function inspect(value, pin = spkiPin) {
  return buildPinnedOwnerKeyset(JSON.stringify(value), pin, now);
}

test("root-attested SPKI pin converts scoped public key into fixed owner PEM JSON", () => {
  const result = inspect(feed);
  assert.equal(result.spkiSha256, spkiPin);
  assert.equal(result.kid, kid);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(
    createPublicKey(JSON.parse(result.json)[kid])
      .export({ type: "spki", format: "der" })
      .toString("hex"),
    spki.toString("hex"),
  );
  assert.equal(
    createHash("sha256").update(result.json).digest("hex"),
    result.sha256,
  );
});

test("unverified keys and wrong product cannot bootstrap owner entitlement", () => {
  const invalid = [
    [{ ...feed, product: "KMJ_CLOUDOS" }],
    [{ ...feed, algorithm: "RSA" }],
    [{ ...feed, keys: [...feed.keys, key] }],
    [{ ...feed, keys: [{ ...key, kid: "cb-license-other" }] }],
    [{ ...feed, keys: [{ ...key, status: "revoked" }] }],
    [{ ...feed, keys: [{ ...key, purpose: "release" }] }],
    [{ ...feed, keys: [{ ...key, not_after: stamp(now + 86400 * 1000) }] }],
    [{ ...feed, keys: [{ ...key, public_key: "A".repeat(43) }] }],
  ];
  for (const [body] of invalid) {
    assert.throws(() => inspect(body), /OWNER_PUBLIC_KEYSET_DENIED/);
  }
  assert.throws(
    () => inspect(feed, "0".repeat(64)),
    /OWNER_PUBLIC_KEYSET_DENIED/,
  );
  assert.throws(() => buildPinnedOwnerKeyset("bad", spkiPin, now));
  assert.throws(() => buildPinnedOwnerKeyset("x".repeat(33000), spkiPin, now));
});
