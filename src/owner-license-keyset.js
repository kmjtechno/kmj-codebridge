import { createHash, createPublicKey } from "node:crypto";

const PUBLIC_SPKI_PREFIX = Buffer.from(
  "302a300506032b6570032100",
  "hex",
);
const SHA = /^[0-9a-f]{64}$/;
const RAW_KEY = /^[A-Za-z0-9_-]{43}$/;
const KID = /^cb-license-[0-9a-f]{32}$/;

function deny() {
  throw new Error("OWNER_PUBLIC_KEYSET_DENIED");
}

function utcInstant(value) {
  if (typeof value !== "string") deny();
  const match = value.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d{1,6})?(?:Z|\+00:00)?$/,
  );
  if (!match) deny();
  const millis = Date.parse(match[1] + "T" + match[2] + "Z");
  if (!Number.isFinite(millis)) deny();
  return millis;
}

export function buildPinnedOwnerKeyset(feedText, expectedSpkiSha256, now) {
  if (
    typeof feedText !== "string" ||
    Buffer.byteLength(feedText, "utf8") > 32768 ||
    !SHA.test(expectedSpkiSha256) ||
    !Number.isInteger(now) ||
    now <= 0
  )
    deny();
  let data;
  try {
    data = JSON.parse(feedText);
  } catch {
    deny();
  }
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    data.product !== "KMJ_CODEBRIDGE" ||
    data.algorithm !== "Ed25519" ||
    !Array.isArray(data.keys) ||
    data.keys.length < 1 ||
    data.keys.length > 8
  )
    deny();

  const matching = [];
  const seen = new Set();
  for (const entry of data.keys) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      deny();
    if (
      entry.purpose !== "license" ||
      entry.status !== "active" ||
      !KID.test(entry.kid) ||
      !RAW_KEY.test(entry.public_key) ||
      seen.has(entry.kid) ||
      utcInstant(entry.not_before) > now ||
      utcInstant(entry.not_after) <= now + 3 * 86400 * 1000
    )
      deny();
    seen.add(entry.kid);
    const raw = Buffer.from(entry.public_key, "base64url");
    if (
      raw.length !== 32 ||
      raw.toString("base64url") !== entry.public_key ||
      entry.kid !==
        "cb-license-" + createHash("sha256").update(raw).digest("hex").slice(0, 32)
    )
      deny();
    const spki = Buffer.concat([PUBLIC_SPKI_PREFIX, raw]);
    if (
      createHash("sha256").update(spki).digest("hex") ===
      expectedSpkiSha256
    ) {
      const key = createPublicKey({ key: spki, format: "der", type: "spki" });
      if (key.asymmetricKeyType !== "ed25519") deny();
      matching.push([entry.kid, key.export({ type: "spki", format: "pem" })]);
    }
  }
  if (matching.length !== 1) deny();
  const [kid, pem] = matching[0];
  const json = JSON.stringify({ [kid]: pem }, null, 2) + "\n";
  return {
    json,
    sha256: createHash("sha256").update(json).digest("hex"),
    kid,
    spkiSha256: expectedSpkiSha256,
  };
}
