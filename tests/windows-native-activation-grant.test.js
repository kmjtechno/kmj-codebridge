import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  prepareWindowsNativeActivationGrant,
  verifyWindowsNativeActivationGrant,
} from "../src/windows-native-activation-grant.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const now = 1796372400;
const scope = {
  device: "p520-codebridge",
  project: "kmj-codebridge",
  ownerSid: "S-1-5-21-2734629729-2540821879-3715402744-1001",
  sequence: 61,
  revision: "a".repeat(40),
  journalSha256: "b".repeat(64),
  nativePairManifestSha256: "c".repeat(64),
  msiSha256: "d".repeat(64),
  msiBytes: 4096,
};
const grant = () => ({
  schema: 1,
  keyId: "kmj-release-2026",
  purpose: "native-scm-activation-installer-v1",
  ...scope,
  issuedAt: now - 120,
  expiresAt: now + 120,
});

test("activation proposal has one exact signed purpose and ordered UTF8", () => {
  const raw = prepareWindowsNativeActivationGrant(grant());
  assert.equal(raw.toString("utf8"), JSON.stringify(grant()));
  assert.equal(
    JSON.parse(raw.toString("utf8")).purpose,
    "native-scm-activation-installer-v1",
  );
  assert.throws(
    () => prepareWindowsNativeActivationGrant({ ...grant(), extra: "bypass" }),
    /WINDOWS_NATIVE_ACTIVATION_GRANT_UNVERIFIED/,
  );
});

test("activation proposal uses native field order regardless of object insertion order", () => {
  const original = grant();
  const reordered = Object.fromEntries(Object.entries(original).reverse());
  const expected = Buffer.from(JSON.stringify(original), "utf8");
  assert.deepEqual(prepareWindowsNativeActivationGrant(reordered), expected);
  assert.deepEqual(prepareWindowsNativeActivationGrant(original), expected);
});

test("activation timestamps stay inside the native parser range", () => {
  const maximum = 253402300799;
  const lastValid = {
    ...grant(),
    issuedAt: maximum - 1,
    expiresAt: maximum,
  };
  assert.equal(
    JSON.parse(prepareWindowsNativeActivationGrant(lastValid)).expiresAt,
    maximum,
  );
  for (const values of [
    { issuedAt: maximum, expiresAt: maximum + 1 },
    { issuedAt: maximum + 1, expiresAt: maximum + 2 },
  ]) {
    assert.throws(
      () => prepareWindowsNativeActivationGrant({ ...grant(), ...values }),
      /WINDOWS_NATIVE_ACTIVATION_GRANT_UNVERIFIED/,
    );
  }
});

test("refuse stale, oversized, dangerous or cross-device activation intent", () => {
  const mutate = [
    (g) => {
      g.purpose = "native-owner-enrollment-v1";
    },
    (g) => {
      g.keyId = "attacker";
    },
    (g) => {
      g.device = "../d1";
    },
    (g) => {
      g.device = 123;
    },
    (g) => {
      g.project = ["kmj-codebridge"];
    },
    (g) => {
      g.revision = ["a".repeat(40)];
    },
    (g) => {
      g.journalSha256 = ["a".repeat(64)];
    },
    (g) => {
      g.nativePairManifestSha256 = ["a".repeat(64)];
    },
    (g) => {
      g.msiSha256 = ["a".repeat(64)];
    },
    (g) => {
      g.revision = "A".repeat(40);
    },
    (g) => {
      g.journalSha256 = "0";
    },
    (g) => {
      g.nativePairManifestSha256 = "0";
    },
    (g) => {
      g.msiSha256 = "0";
    },
    (g) => {
      g.msiBytes = 1;
    },
    (g) => {
      g.expiresAt = now + 4000;
    },
    (g) => {
      g.ownerSid = "S-1-5-18";
    },
    (g) => {
      g.ownerSid = "S-1-5-21-01-2-3-1001";
    },
    (g) => {
      g.ownerSid = "S-1-5-21-4294967296-2-3-1001";
    },
    (g) => {
      g.ownerSid = "S-1-5-21-1-2-3-0001";
    },
    (g) => {
      g.sequence = 0;
    },
  ];
  for (const f of mutate) {
    const g = grant();
    f(g);
    assert.throws(
      () => prepareWindowsNativeActivationGrant(g),
      /WINDOWS_NATIVE_ACTIVATION_GRANT_UNVERIFIED/,
    );
  }
});

test("signed activation rejects owner-signed or attacker-signed substitutes", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = prepareWindowsNativeActivationGrant(grant());
  const forged = sign(null, raw, privateKey).toString("base64url");
  const pem = publicKey.export({ format: "pem", type: "spki" });
  for (const expected of [
    scope,
    { ...scope, journalSha256: "e".repeat(64) },
    { ...scope, ownerSid: "S-1-5-21-1-2-3-1001" },
  ]) {
    assert.throws(
      () => verifyWindowsNativeActivationGrant(raw, forged, pem, expected, now),
      /WINDOWS_NATIVE_ACTIVATION_GRANT_UNVERIFIED/,
    );
  }
  assert.throws(
    () =>
      verifyWindowsNativeActivationGrant(raw, forged, pem, scope, now + 200),
    /WINDOWS_NATIVE_ACTIVATION_GRANT_UNVERIFIED/,
  );
  assert.throws(
    () =>
      verifyWindowsNativeActivationGrant(raw, forged, pem, scope, now - 200),
    /WINDOWS_NATIVE_ACTIVATION_GRANT_UNVERIFIED/,
  );
  assert.throws(
    () =>
      verifyWindowsNativeActivationGrant(
        Buffer.concat([raw, Buffer.from("\n")]),
        forged,
        pem,
        scope,
        now,
      ),
    /WINDOWS_NATIVE_ACTIVATION_GRANT_UNVERIFIED/,
  );
});

test("SDK-only MSI builder starts exactly the fixed preinstalled service", () => {
  const file = fileURLToPath(
    new URL(
      "../scripts/windows/native-supervisor-v2/native_activation_msi_builder.cpp",
      import.meta.url,
    ),
  );
  const code = fs.readFileSync(file, "utf8");
  assert.match(
    code,
    /KMJNativeSupervisorStartOnly','KMJ-CodeBridge-SupervisorV2',1,1,'KMJNativeActivationAnchor'/,
  );
  assert.match(code, /GITHUB_ACTIONS/);
  assert.doesNotMatch(
    code,
    /MsiInstallProduct|MsiConfigureProduct|StartServiceW|CreateServiceW/,
  );
  assert.equal(path.extname(file), ".cpp");
});
