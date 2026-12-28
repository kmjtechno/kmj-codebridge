import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  latestPublicSignedRelease,
  PUBLIC_STABLE_ROOT,
} from "../scripts/latest-public-signed-release.mjs";
import { verifyOwnerSignedRelease } from "../scripts/latest-signed-release.mjs";

function fixture() {
  // Disposable test authority; never production owner signing material.
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const trustedPublicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const trustedSpkiSha256 = crypto
    .createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
  const trust = { trustedPublicKeyPem, trustedSpkiSha256 };
  function signed(sequence, revision, extra = {}) {
    const manifest = {
      schema: 1,
      product: "KMJ CodeBridge",
      channel: "stable",
      sequence,
      version: "0.3.2",
      revision,
      archive:
        PUBLIC_STABLE_ROOT +
        "/" +
        revision +
        "/kmj-codebridge-0.3.2-" +
        revision.slice(0, 12) +
        ".tar.gz",
      sha256: "f".repeat(64),
      bytes: 3384874,
      nodeMajor: 24,
      publishedAt: "2026-12-04T15:00:00.000Z",
      keyId: "kmj-release-2026",
      ...extra,
    };
    const raw = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
    const signature = Buffer.from(
      crypto.sign(null, raw, privateKey).toString("base64url") + "\n",
    );
    return {
      raw,
      signature,
      identity: {
        sequence,
        revision,
        manifestSha256: crypto.createHash("sha256").update(raw).digest("hex"),
      },
    };
  }
  const committed = signed(62, "a".repeat(40));
  const published = signed(63, "b".repeat(40));
  return { ...trust, trust, signed, committed, published };
}

function response(url, body, options = {}) {
  const result = new Response(body, {
    status: options.status ?? 200,
    headers: options.headers,
  });
  Object.defineProperty(result, "url", { value: options.url ?? url });
  if (options.redirected)
    Object.defineProperty(result, "redirected", { value: true });
  return result;
}

function transport(bundle, override) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
    options.signal.throwIfAborted();
    const custom = override?.(url, options, calls);
    if (custom !== undefined) return custom;
    const prefix = PUBLIC_STABLE_ROOT + "/";
    assert.ok(url.startsWith(prefix));
    const [directory, name] = url.slice(prefix.length).split("/");
    assert.ok(["latest", bundle.identity.revision].includes(directory));
    assert.ok(["release-manifest.json", "release-manifest.sig"].includes(name));
    return response(
      url,
      name.endsWith(".json") ? bundle.raw : bundle.signature,
    );
  };
  return { fetchImpl, calls };
}

async function resolve(f, bundle = f.published, override, options = {}) {
  const net = transport(bundle, override);
  const result = await latestPublicSignedRelease({
    baseline: f.committed.identity,
    ...f.trust,
    fetchImpl: net.fetchImpl,
    ...options,
  });
  return { result, calls: net.calls };
}

test("a signed V3 release absent from Git is resolved from fixed public metadata", async () => {
  const f = fixture();
  const { result, calls } = await resolve(f);
  assert.deepEqual(result, {
    ...f.published.identity,
    source: "owner-signed-public-feed",
    immutableMetadataVerified: true,
  });
  assert.equal(calls.length, 6);
  assert.ok(calls.every(({ url }) => !url.endsWith(".tar.gz")));
  assert.equal("deployed" in result, false);
  assert.equal("archiveVerified" in result, false);
});

test("the exact committed baseline remains eligible without making another release", async () => {
  const f = fixture();
  const { result } = await resolve(f, f.committed);
  assert.equal(result.sequence, 62);
  assert.equal(result.revision, f.committed.identity.revision);
});

test("a signed feed below the committed floor cannot fall back to local success", async () => {
  const f = fixture();
  const old = f.signed(61, "c".repeat(40));
  await assert.rejects(resolve(f, old), /RELEASE_SEQUENCE_ROLLBACK/);
});

test("same-sequence source or manifest-byte reuse conflicts with the committed baseline", async () => {
  const f = fixture();
  await assert.rejects(
    resolve(f, f.signed(62, "c".repeat(40))),
    /PUBLIC_RELEASE_SEQUENCE_CONFLICT/,
  );
  await assert.rejects(
    resolve(f, f.signed(62, f.committed.identity.revision, { bytes: 4000000 })),
    /PUBLIC_RELEASE_SEQUENCE_CONFLICT/,
  );
});

test("unsigned and forged high sequences never become release evidence", async () => {
  const f = fixture();
  await assert.rejects(
    resolve(f, { ...f.published, signature: Buffer.from("unsigned\n") }),
    /RELEASE_SIGNATURE_SHAPE_INVALID/,
  );
  const forged = {
    ...f.published,
    signature: Buffer.from(Buffer.alloc(64).toString("base64url") + "\n"),
  };
  const net = transport(forged);
  await assert.rejects(
    latestPublicSignedRelease({
      baseline: f.committed.identity,
      ...f.trust,
      fetchImpl: net.fetchImpl,
    }),
    /RELEASE_SIGNATURE_INVALID/,
  );
  assert.equal(net.calls.length, 4, "only one bounded pair retry");
});

test("one manifest/signature race during feed rollover is reacquired as a complete pair", async () => {
  const f = fixture();
  const { result, calls } = await resolve(
    f,
    f.published,
    (url, _options, seen) => {
      if (seen.length <= 2 && url.endsWith("/latest/release-manifest.json"))
        return response(url, f.committed.raw);
    },
  );
  assert.equal(result.sequence, 63);
  assert.equal(calls.length, 8);
});

test("latest metadata must match the immutable directory byte for byte", async () => {
  const f = fixture();
  await assert.rejects(
    resolve(f, f.published, (url) => {
      if (url.includes("/" + f.published.identity.revision + "/"))
        return response(url, f.committed.raw);
    }),
    /PUBLIC_RELEASE_IMMUTABLE_MISMATCH/,
  );
});

test("a feed move during immutable readback cannot produce stale success", async () => {
  const f = fixture();
  const next = f.signed(64, "c".repeat(40));
  await assert.rejects(
    resolve(f, f.published, (url, _options, calls) => {
      if (calls.length >= 5 && url.includes("/latest/"))
        return response(url, url.endsWith(".json") ? next.raw : next.signature);
    }),
    /PUBLIC_RELEASE_FEED_CHANGED/,
  );
});

test("redirects, wrong origins and non-success responses fail closed", async () => {
  const f = fixture();
  for (const options of [
    { status: 302 },
    { redirected: true },
    { url: "https://untrusted.invalid/release-manifest.json" },
    { status: 404 },
  ]) {
    await assert.rejects(
      resolve(f, f.published, (url) => response(url, f.published.raw, options)),
      /PUBLIC_RELEASE_RESPONSE_UNVERIFIED/,
    );
  }
});

test("declared and streaming size limits apply before metadata parsing", async () => {
  const f = fixture();
  await assert.rejects(
    resolve(f, f.published, (url) =>
      response(url, "{}", { headers: { "content-length": "999999" } }),
    ),
    /PUBLIC_RELEASE_SIZE_LIMIT/,
  );
  await assert.rejects(
    resolve(f, f.published, (url) => response(url, Buffer.alloc(65537))),
    /PUBLIC_RELEASE_SIZE_LIMIT/,
  );
  await assert.rejects(
    resolve(f, f.published, (url) => response(url, "")),
    /PUBLIC_RELEASE_EMPTY_RESPONSE/,
  );
});

test("network failure and cancellation do not manufacture local-current evidence", async () => {
  const f = fixture();
  await assert.rejects(
    resolve(f, f.published, () => {
      throw new Error("offline");
    }),
    /offline/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    resolve(f, f.published, undefined, { signal: controller.signal }),
    { name: "AbortError" },
  );
});

test(
  "a stalled stream cancellation cannot hold an oversized-response failure open",
  { timeout: 1500 },
  async () => {
    const f = fixture();
    let cancellations = 0;
    await assert.rejects(
      resolve(f, f.published, (url) =>
        response(
          url,
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(65537));
            },
            cancel() {
              cancellations++;
              return new Promise(() => {});
            },
          }),
        ),
      ),
      /PUBLIC_RELEASE_SIZE_LIMIT/,
    );
    assert.equal(cancellations, 2);
  },
);

test("an unverified baseline, wrong trust pin or signed URL override is rejected", async () => {
  const f = fixture();
  for (const baseline of [
    null,
    {},
    { ...f.committed.identity, sequence: "62" },
    { ...f.committed.identity, revision: [f.committed.identity.revision] },
    { ...f.committed.identity, revision: f.committed.identity.revision + "\n" },
    { ...f.committed.identity, manifestSha256: null },
    {
      ...f.committed.identity,
      manifestSha256: f.committed.identity.manifestSha256 + "\n",
    },
  ])
    await assert.rejects(
      resolve(f, f.published, undefined, { baseline }),
      /PUBLIC_RELEASE_BASELINE_UNVERIFIED/,
    );
  await assert.rejects(
    resolve(f, f.published, undefined, { trustedSpkiSha256: "0".repeat(64) }),
    /RELEASE_OWNER_KEY_UNTRUSTED/,
  );
  const query = f.signed(63, "b".repeat(40), {
    archive:
      PUBLIC_STABLE_ROOT +
      "/" +
      "b".repeat(40) +
      "/extra/kmj-codebridge-0.3.2-" +
      "b".repeat(12) +
      ".tar.gz",
  });
  await assert.rejects(resolve(f, query), /RELEASE_MANIFEST_SHAPE_INVALID/);
});

test("shared verifier requires bounded exact bytes and a scalar source revision", () => {
  const f = fixture();
  assert.throws(
    () => verifyOwnerSignedRelease("{}", f.published.signature, f.trust),
    /RELEASE_SIGNED_BYTES_INVALID/,
  );
  assert.throws(
    () =>
      verifyOwnerSignedRelease(
        Buffer.from("null"),
        f.published.signature,
        f.trust,
      ),
    /RELEASE_MANIFEST_SHAPE_INVALID/,
  );
  assert.deepEqual(
    verifyOwnerSignedRelease(f.published.raw, f.published.signature, f.trust),
    f.published.identity,
  );
});

test("CLI rejects caller-selected URLs before any public request", () => {
  const result = spawnSync(
    process.execPath,
    ["scripts/latest-public-signed-release.mjs", "https://untrusted.invalid"],
    { encoding: "utf8", env: { PATH: process.env.PATH } },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PUBLIC_RELEASE_ARGUMENTS_INVALID/);
  assert.doesNotMatch(result.stderr, /untrusted\.invalid/);
});

test("a GitHub mirror requires the exact signed V3 pair and archive, even if two archives unpack identically", async () => {
  const { gzipSync } = await import("node:zlib");
  const f = fixture();
  const tar = crypto.randomBytes(8192);
  const archive = gzipSync(tar, { level: 9 });
  const hash = (bytes) =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  const bundle = f.signed(175, "d".repeat(40), {
    bytes: archive.length,
    sha256: hash(archive),
  });
  const run = (wire, signature = bundle.signature, source = bundle) =>
    resolve(
      f,
      source,
      (url) => (url.endsWith(".tar.gz") ? response(url, wire) : undefined),
      { baseline: bundle.identity, mirror: { signature } },
    );
  const pass = await run(archive);
  assert.equal(pass.result.mirrorArchiveVerified, true);
  assert.equal(pass.calls.length, 7);
  assert.ok(pass.calls[4].url.endsWith(".tar.gz"));
  await assert.rejects(
    run(gzipSync(tar, { level: 1 })),
    /ARCHIVE_MISMATCH|SIZE_LIMIT/,
  );
  await assert.rejects(
    run(archive, Buffer.from("different")),
    /MIRROR_SIGNATURE_MISMATCH/,
  );
  await assert.rejects(
    run(archive, bundle.signature, f.signed(176, "e".repeat(40))),
    /MIRROR_NOT_CURRENT/,
  );
  await assert.rejects(
    run(archive, bundle.signature, f.signed(175, "d".repeat(40))),
    /SEQUENCE_CONFLICT/,
  );
});

test("historical compression stays reproducible and subsequent packaging matches Elite V3", async () => {
  const { buildStableArchive } =
    await import("../scripts/verify-stable-release.mjs");
  const { gzipSync } = await import("node:zlib");
  const tar = Buffer.alloc(8192, 65);
  const legacy = Buffer.from("historical git archive");
  const read = (format) => (format === "tar" ? tar : legacy);
  assert.equal(buildStableArchive(174, read), legacy);
  const expected = gzipSync(tar, { level: 9 });
  expected[9] = 0x03;
  assert.deepEqual(buildStableArchive(175, read), expected);
  assert.throws(
    () => buildStableArchive(175, () => Buffer.alloc(1)),
    /ARCHIVE_INVALID/,
  );
});
