import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  parseWindowsNativePairManifest,
  verifyWindowsNativePairSignature,
  verifyWindowsNativePairBytes,
  verifyWindowsNativeSignedPair,
} from "../src/windows-native-signed-pair.js";

const artifacts = {
  runtimeArchive: Buffer.from("runtime"),
  supervisorExe: Buffer.from("supervisor"),
  ownerControlExe: Buffer.from("control"),
};
const components = Object.fromEntries(
  Object.entries(artifacts).map(([name, bytes]) => [
    name,
    {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
    },
  ]),
);
const manifest = {
  schema: 1,
  keyId: "kmj-release-2026",
  platform: "win32-x64",
  sequence: 55,
  revision: "a".repeat(40),
  components,
};
const plan = {
  state: "NEW_SIGNED_RELEASE_CANDIDATE",
  sequence: manifest.sequence,
  revision: manifest.revision,
  archiveSha256: components.runtimeArchive.sha256,
  archiveBytes: components.runtimeArchive.bytes,
};
const raw = Buffer.from(JSON.stringify(manifest));

test("exact native component pair matches signed runtime candidate", () => {
  assert.deepEqual(parseWindowsNativePairManifest(raw, plan), manifest);
  assert.deepEqual(verifyWindowsNativePairBytes(manifest, artifacts), {
    componentBytesVerified: true,
    activationAttempted: false,
    runtimeHealthVerified: false,
  });
});

test("mixed release, missing component and changed bytes are rejected", () => {
  for (const mismatch of [
    { sequence: 54 },
    { revision: "b".repeat(40) },
    { archiveSha256: "c".repeat(64) },
    { archiveBytes: 100 },
  ]) {
    assert.throws(() =>
      parseWindowsNativePairManifest(raw, { ...plan, ...mismatch }),
    );
  }
  assert.throws(() =>
    verifyWindowsNativePairBytes(manifest, {
      ...artifacts,
      supervisorExe: Buffer.from("tampered"),
    }),
  );
  assert.throws(() =>
    verifyWindowsNativePairBytes(manifest, {
      runtimeArchive: artifacts.runtimeArchive,
      supervisorExe: artifacts.supervisorExe,
    }),
  );
});

test("manifest refuses extra fields and duplicate-key serialization", () => {
  assert.throws(() =>
    parseWindowsNativePairManifest(
      Buffer.from(JSON.stringify({ ...manifest, extra: true })),
      plan,
    ),
  );
  assert.throws(() =>
    parseWindowsNativePairManifest(
      Buffer.from(
        raw.toString().replace('"schema":1', '"schema":1,"schema":1'),
      ),
      plan,
    ),
  );
});

test("fixture key proves signature logic but cannot pass Elite trust anchor", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signature = sign(null, raw, privateKey).toString("base64url");
  verifyWindowsNativePairSignature(raw, signature, publicKey);
  assert.throws(() =>
    verifyWindowsNativePairSignature(
      Buffer.from("changed"),
      signature,
      publicKey,
    ),
  );
  assert.throws(() =>
    verifyWindowsNativeSignedPair(
      raw,
      signature,
      publicKey.export({ type: "spki", format: "pem" }),
      plan,
    ),
  );
});

test("component field names cannot alias comma-joined key sets", () => {
  assert.throws(() =>
    verifyWindowsNativePairBytes(manifest, {
      "runtimeArchive,supervisorExe": artifacts.runtimeArchive,
      ownerControlExe: artifacts.ownerControlExe,
    }),
  );
  assert.throws(() =>
    parseWindowsNativePairManifest(
      Buffer.from(
        JSON.stringify({
          ...manifest,
          components: {
            "runtimeArchive,supervisorExe": components.runtimeArchive,
            ownerControlExe: components.ownerControlExe,
          },
        }),
      ),
      plan,
    ),
  );
});
