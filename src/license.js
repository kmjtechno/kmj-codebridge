import { createPublicKey, verify } from "node:crypto";
import { fail } from "./errors.js";
import { isExactOwnerCapabilityManifest } from "./owner-capability-claims.js";
import {
  isAllowedFeature,
  validateCommercialClaims,
} from "./premium-entitlement.js";
export function verifyEntitlement(
  token,
  keys,
  binding,
  now = Math.floor(Date.now() / 1000),
) {
  try {
    if (typeof token !== "string" || token.length > 16384)
      fail("LICENSE_INVALID");
    const parts = token.split(".");
    if (
      parts.length !== 3 ||
      parts.some((p) => !p || !/^[A-Za-z0-9_-]+$/.test(p))
    )
      fail("LICENSE_INVALID");
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString());
    const p = JSON.parse(Buffer.from(parts[1], "base64url").toString());
    if (
      header.alg !== "EdDSA" ||
      typeof header.kid !== "string" ||
      !Object.hasOwn(keys, header.kid) ||
      header.crit
    )
      fail("LICENSE_KEY");
    const key = createPublicKey(keys[header.kid]);
    if (
      key.asymmetricKeyType !== "ed25519" ||
      !verify(
        null,
        Buffer.from(parts.slice(0, 2).join(".")),
        key,
        Buffer.from(parts[2], "base64url"),
      )
    )
      fail("LICENSE_SIGNATURE");
    if (
      p.v !== 1 ||
      p.product !== "KMJ_CODEBRIDGE" ||
      p.tenant !== binding.tenant ||
      p.device !== binding.device
    )
      fail("LICENSE_BINDING");
    if (
      ["license_id", "activation_id", "jti"].some(
        (k) => typeof p[k] !== "string" || !p[k] || p[k].length > 200,
      )
    )
      fail("LICENSE_CLAIMS");
    if (
      ["iat", "nbf", "exp", "grace_until", "sequence"].some(
        (k) => !Number.isSafeInteger(p[k]),
      ) ||
      p.sequence < 0
    )
      fail("LICENSE_TIME");
    if (
      p.iat > now ||
      p.nbf > now ||
      p.iat > p.exp ||
      p.nbf > p.exp ||
      p.exp > p.grace_until ||
      p.grace_until - p.exp > 172800 ||
      now >= p.grace_until
    )
      fail("LICENSE_EXPIRED");
    // Optional signed lifecycle status. Absent means ACTIVE, so tokens issued
    // before this claim existed keep verifying unchanged.
    if (
      p.status !== undefined &&
      p.status !== "ACTIVE" &&
      p.status !== "REVOKED"
    )
      fail("LICENSE_CLAIMS");
    if (
      !Array.isArray(p.features) ||
      p.features.some((f) => !isAllowedFeature(f))
    )
      fail("LICENSE_FEATURES");
    if (
      !p.limits ||
      !Number.isInteger(p.limits.concurrent_jobs) ||
      p.limits.concurrent_jobs < 1 ||
      p.limits.concurrent_jobs > 16 ||
      !Number.isInteger(p.limits.devices) ||
      p.limits.devices < 1
    )
      fail("LICENSE_LIMITS");
    // The optional owner claim is covered by the existing Ed25519 signature.
    // Legacy numeric limits remain in the token for older agents.
    if (
      p.owner_unlimited !== undefined &&
      (p.owner_unlimited !== true ||
        p.limits.concurrent_jobs !== 16 ||
        p.limits.devices !== 2147483647 ||
        !["read", "write", "execute"].every((f) => p.features.includes(f)))
    )
      fail("LICENSE_LIMITS");
    // A source/catalog label is not a grant. Only a device-bound Ed25519
    // owner lease may carry the complete owner capability manifest.
    // Legacy owner leases without this optional field remain compatible.
    if (
      p.owner_capabilities !== undefined &&
      (p.owner_unlimited !== true ||
        !isExactOwnerCapabilityManifest(p.owner_capabilities))
    )
      fail("LICENSE_OWNER_CAPABILITIES");
    // Optional signed commercial plan and 30-day Pro trial claims.
    // Legacy and owner leases without these fields remain compatible.
    const commercial = validateCommercialClaims(p);
    if (!commercial.ok) fail(commercial.code);
    if (p.status === "REVOKED") return { ...p, state: "REVOKED" };
    return { ...p, state: now < p.exp ? "ACTIVE" : "GRACE" };
  } catch (e) {
    // Expiry is only reachable after the signature and binding checks passed, so
    // it proves an authentic lapsed lease. Every other failure stays generic.
    if (e?.code === "LICENSE_EXPIRED") throw e;
    fail("LICENSE_INVALID");
  }
}
