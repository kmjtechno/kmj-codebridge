import { createHash, createPublicKey } from "node:crypto";

// PUBLIC Ed25519 release-verification key supplied by the owner from the
// protected Elite stable-update configuration on 2026-11-15.
// The pinned bytes alone are NOT proof of provenance: require an
// independently owner-attested root-source SPKI fingerprint as input.
const PUBLIC_PEM =
  "-----BEGIN PUBLIC KEY-----\n" +
  "MCowBQYDK2VwAyEA5KblzKLYvHE1FwJHOCITtn4BTHjy8QADSGKU/9HH+7E=\n" +
  "-----END PUBLIC KEY-----\n";
const ATTESTED_PUBLIC_PEM_SHA256 =
  "e2cc3af00ed64206f1e86c7f26a15805491b3fd2ec5948b4897e883719be8c0c";
const ATTESTED_SPKI_SHA256 =
  "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const SHA256 = /^[a-f0-9]{64}$/;

function denied() {
  throw new Error("OWNER_RELEASE_PUBLIC_TRUST_DENIED");
}

export function stageOwnerReleasePublicKey(
  rootAttestedSpkiSha256,
  pem = PUBLIC_PEM,
) {
  if (
    typeof rootAttestedSpkiSha256 !== "string" ||
    !SHA256.test(rootAttestedSpkiSha256) ||
    rootAttestedSpkiSha256 !== ATTESTED_SPKI_SHA256 ||
    typeof pem !== "string" ||
    pem !== PUBLIC_PEM ||
    pem.includes("PRIVATE KEY") ||
    createHash("sha256").update(pem, "utf8").digest("hex") !==
      ATTESTED_PUBLIC_PEM_SHA256
  ) {
    denied();
  }
  let key;
  try {
    key = createPublicKey(pem);
  } catch {
    denied();
  }
  if (
    key.asymmetricKeyType !== "ed25519" ||
    key.export({ type: "spki", format: "pem" }) !== pem ||
    createHash("sha256")
      .update(key.export({ type: "spki", format: "der" }))
      .digest("hex") !== rootAttestedSpkiSha256
  ) {
    denied();
  }
  return {
    pem,
    pemSha256: ATTESTED_PUBLIC_PEM_SHA256,
    spkiSha256: ATTESTED_SPKI_SHA256,
  };
}
