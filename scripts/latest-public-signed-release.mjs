#!/usr/bin/env node
// Read-only public release evidence. The fixed owner signature remains the
// authority when V3 publishes artifacts without committing a manifest to Git.
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { isMainModule } from "../src/is-main-module.js";
import {
  latestSignedRelease,
  PINNED_OWNER_SPKI_SHA256,
  verifyOwnerSignedRelease,
} from "./latest-signed-release.mjs";

export const PUBLIC_STABLE_ROOT =
  "https://kmjtechno.com/codebridge/releases/stable";
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const NAMES = ["release-manifest.json", "release-manifest.sig"];

function need(ok, code) {
  if (!ok) throw new Error(code);
}

async function boundedGet(url, maximum, fetchImpl, signal) {
  const response = await fetchImpl(url, {
    method: "GET",
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    headers: { Accept: "application/json, text/plain" },
    signal,
  });
  need(
    response.status === 200 && !response.redirected && response.url === url,
    "PUBLIC_RELEASE_RESPONSE_UNVERIFIED",
  );
  const length = response.headers.get("content-length");
  need(
    length === null ||
      (/^[0-9]{1,9}$/.test(length) && Number(length) <= maximum),
    "PUBLIC_RELEASE_SIZE_LIMIT",
  );
  need(response.body, "PUBLIC_RELEASE_EMPTY_RESPONSE");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  let finished = false;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      size += value.byteLength;
      need(size <= maximum, "PUBLIC_RELEASE_SIZE_LIMIT");
      chunks.push(Buffer.from(value));
    }
    need(size > 0, "PUBLIC_RELEASE_EMPTY_RESPONSE");
    return Buffer.concat(chunks, size);
  } finally {
    // Transport cleanup must not extend the operation deadline: even after
    // abort, an underlying stream can leave its cancellation promise pending.
    // Start cancellation but preserve the bounded read's original outcome.
    if (!finished) {
      try {
        void reader.cancel().catch(() => {});
      } catch {}
    }
    try {
      reader.releaseLock();
    } catch {}
  }
}

export async function latestPublicSignedRelease({
  baseline,
  trustedPublicKeyPem,
  trustedSpkiSha256 = PINNED_OWNER_SPKI_SHA256,
  fetchImpl = fetch,
  signal: callerSignal,
  mirror,
} = {}) {
  need(
    baseline &&
      Number.isSafeInteger(baseline.sequence) &&
      baseline.sequence >= 1 &&
      typeof baseline.revision === "string" &&
      baseline.revision.length === 40 &&
      SHA.test(baseline.revision) &&
      typeof baseline.manifestSha256 === "string" &&
      baseline.manifestSha256.length === 64 &&
      DIGEST.test(baseline.manifestSha256),
    "PUBLIC_RELEASE_BASELINE_UNVERIFIED",
  );
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(30000),
    ...(callerSignal ? [callerSignal] : []),
  ]);
  const trust = {
    trustedPublicKeyPem,
    trustedSpkiSha256,
    minimumSequence: baseline.sequence,
  };
  const pair = (directory) =>
    Promise.all(
      NAMES.map((name, index) =>
        boundedGet(
          PUBLIC_STABLE_ROOT + "/" + directory + "/" + name,
          index === 0 ? 65536 : 1024,
          fetchImpl,
          signal,
        ),
      ),
    );
  try {
    let latest;
    let identity;
    // Atomic directory publication can fall between the two HTTP reads.
    // Retry that one mismatch once; never fall back to unsigned/local data.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      latest = await pair("latest");
      try {
        identity = verifyOwnerSignedRelease(...latest, trust);
        break;
      } catch (error) {
        if (attempt !== 0 || error?.message !== "RELEASE_SIGNATURE_INVALID")
          throw error;
      }
    }
    need(identity, "PUBLIC_RELEASE_SIGNATURE_UNVERIFIED");
    if (identity.sequence === baseline.sequence) {
      need(
        identity.revision === baseline.revision &&
          identity.manifestSha256 === baseline.manifestSha256,
        "PUBLIC_RELEASE_SEQUENCE_CONFLICT",
      );
    }
    const immutable = await pair(identity.revision);
    need(
      latest.every((bytes, index) => bytes.equals(immutable[index])),
      "PUBLIC_RELEASE_IMMUTABLE_MISMATCH",
    );
    // GitHub is a mirror of the existing V3 publication. A matching Git
    // revision alone cannot identify the signed compressed artifact.
    if (mirror !== undefined) {
      need(
        identity.sequence === baseline.sequence,
        "PUBLIC_RELEASE_MIRROR_NOT_CURRENT",
      );
      need(
        Buffer.isBuffer(mirror?.signature) &&
          immutable[1].equals(mirror.signature),
        "PUBLIC_RELEASE_MIRROR_SIGNATURE_MISMATCH",
      );
      // verifyOwnerSignedRelease already checked the exact fixed-origin URL.
      const { archive, bytes, sha256 } = JSON.parse(
        immutable[0].toString("utf8"),
      );
      need(bytes <= 300000000, "PUBLIC_RELEASE_SIZE_LIMIT");
      const asset = await boundedGet(archive, bytes, fetchImpl, signal);
      need(
        asset.length === bytes &&
          createHash("sha256").update(asset).digest("hex") === sha256,
        "PUBLIC_RELEASE_MIRROR_ARCHIVE_MISMATCH",
      );
    }
    const after = await pair("latest");
    need(
      latest.every((bytes, index) => bytes.equals(after[index])),
      "PUBLIC_RELEASE_FEED_CHANGED",
    );
    return {
      ...identity,
      source: "owner-signed-public-feed",
      immutableMetadataVerified: true,
      ...(mirror === undefined ? {} : { mirrorArchiveVerified: true }),
    };
  } finally {
    controller.abort();
  }
}

async function main() {
  need(process.argv.length === 2, "PUBLIC_RELEASE_ARGUMENTS_INVALID");
  const b64 = process.env.KMJ_RELEASE_OWNER_PUBLIC_KEY_B64 ?? "";
  need(/^[A-Za-z0-9+/=\r\n]{60,8192}$/.test(b64), "RELEASE_OWNER_KEY_REQUIRED");
  const trustedPublicKeyPem = Buffer.from(b64, "base64").toString("utf8");
  const baseline = latestSignedRelease("releases/stable", {
    trustedPublicKeyPem,
    trustedSpkiSha256: PINNED_OWNER_SPKI_SHA256,
    minimumSequence: 25,
    includeManifestDigest: true,
  });
  const release = await latestPublicSignedRelease({
    baseline,
    trustedPublicKeyPem,
    trustedSpkiSha256: PINNED_OWNER_SPKI_SHA256,
  });
  console.log(
    "LATEST_PUBLIC_SIGNED_RELEASE sequence=" +
      release.sequence +
      " revision=" +
      release.revision +
      " immutableMetadata=VERIFIED",
  );
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      "revision=" + release.revision + "\nsequence=" + release.sequence + "\n",
    );
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    const allowed = new Set([
      "PUBLIC_RELEASE_ARGUMENTS_INVALID",
      "PUBLIC_RELEASE_BASELINE_UNVERIFIED",
      "PUBLIC_RELEASE_RESPONSE_UNVERIFIED",
      "PUBLIC_RELEASE_SIZE_LIMIT",
      "PUBLIC_RELEASE_EMPTY_RESPONSE",
      "PUBLIC_RELEASE_SIGNATURE_UNVERIFIED",
      "PUBLIC_RELEASE_SEQUENCE_CONFLICT",
      "PUBLIC_RELEASE_IMMUTABLE_MISMATCH",
      "PUBLIC_RELEASE_FEED_CHANGED",
      "RELEASE_OWNER_KEY_REQUIRED",
      "RELEASE_OWNER_KEY_UNTRUSTED",
      "RELEASE_OWNER_KEY_NOT_ED25519",
      "RELEASE_SEQUENCE_ROLLBACK",
      "RELEASE_SIGNED_BYTES_INVALID",
      "RELEASE_MANIFEST_JSON_INVALID",
      "RELEASE_MANIFEST_SHAPE_INVALID",
      "RELEASE_SIGNATURE_SHAPE_INVALID",
      "RELEASE_SIGNATURE_INVALID",
      "RELEASE_SEQUENCE_FLOOR_INVALID",
      "RELEASE_ROOT_UNTRUSTED",
      "RELEASE_DIRECTORY_UNTRUSTED",
      "RELEASE_SIGNED_FILE_MISSING",
      "RELEASE_SIGNED_FILE_UNTRUSTED",
      "RELEASE_SIGNED_FILE_RACE",
      "RELEASE_REVISION_DIR_MISMATCH",
      "RELEASE_SEQUENCE_INVALID",
      "RELEASE_SEQUENCE_DUPLICATE",
      "RELEASE_NONE_VERIFIED",
    ]);
    console.error(
      "LATEST_PUBLIC_SIGNED_RELEASE=FAIL " +
        (allowed.has(error?.message)
          ? error.message
          : "PUBLIC_RELEASE_UNVERIFIED"),
    );
    process.exitCode = 1;
  });
}
