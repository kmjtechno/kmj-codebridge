import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { prepareNativeOwnerGrant } from "../src/windows-native-owner-grant.js";
import {
  parseNativeMaintenanceGrant,
  prepareNativeMaintenanceGrant,
  verifyNativeMaintenanceGrant,
} from "../src/windows-native-maintenance-grant.js";

const request = {
  device: "p520",
  project: "kmj-codebridge",
  ownerSid: "S-1-5-21-1-2-3-1001",
  enrollmentId: "1".repeat(32),
  sequence: 61,
  revision: "f".repeat(40),
  serviceName: "KMJ-CodeBridge-SupervisorV2",
  originalJournalSha256: "a".repeat(64),
  stoppedServicePreimageSha256: "b".repeat(64),
  predecessorBackupSha256: "c".repeat(64),
  replacementPairSha256: "d".repeat(64),
  installerSha256: "e".repeat(64),
  grantId: "2".repeat(32),
  issuedAt: 1000,
  expiresAt: 1300,
};

test("P520 maintenance grant has separate canonical domain and exact fields", () => {
  const raw = prepareNativeMaintenanceGrant(request);
  const canonical = JSON.parse(raw.toString("utf8"));
  assert.equal(canonical.purpose, "native-clean-reinstall-maintenance-v1");
  assert.equal(canonical.serviceName, "KMJ-CodeBridge-SupervisorV2");
  assert.deepEqual(parseNativeMaintenanceGrant(raw), canonical);
  assert.equal(raw.toString("utf8"), JSON.stringify(canonical));
  assert.ok(raw.length < 4096);
});

test("enrollment grant is never a maintenance teardown grant", () => {
  const enrollment = prepareNativeOwnerGrant({
    device: request.device,
    project: request.project,
    ownerSid: request.ownerSid,
    enrollmentId: request.enrollmentId,
    sequence: request.sequence,
    revision: request.revision,
    issuedAt: request.issuedAt,
    expiresAt: request.expiresAt,
  });
  assert.throws(() => parseNativeMaintenanceGrant(enrollment));
});

test("maintenance grant must bind exact service, protected evidence and nonce", () => {
  for (const bad of [
    { serviceName: "KMJ-CodeBridge-Supervisor-P520" },
    { originalJournalSha256: "0".repeat(64) },
    { stoppedServicePreimageSha256: "0".repeat(64) },
    { predecessorBackupSha256: "0".repeat(64) },
    { replacementPairSha256: "0".repeat(64) },
    { installerSha256: "0".repeat(64) },
    { grantId: "0".repeat(32) },
    { enrollmentId: "0".repeat(32) },
    { sequence: 0 },
    { revision: "F".repeat(40) },
    { ownerSid: "S-1-5-18" },
    { ownerSid: "S-1-5-21-01-2-3-1001" },
    { ownerSid: "S-1-5-21-4294967296-2-3-1001" },
    { device: "../p520" },
    { project: "" },
    { expiresAt: request.issuedAt },
    { expiresAt: request.issuedAt + 601 },
    { extra: true },
  ]) {
    assert.throws(() => prepareNativeMaintenanceGrant({ ...request, ...bad }));
  }
});

test("canonical parser rejects duplicates, reordered keys and altered syntax", () => {
  const text = prepareNativeMaintenanceGrant(request).toString("utf8");
  for (const altered of [
    text + "\n",
    text.replace('"schema":1', '"schema":1,"schema":1'),
    text.replace('"device":"p520"', '"device":"p\\u003520"'),
    text.replace('"device":"p520",', '"device":"P520", '),
    text.replace(
      '"native-clean-reinstall-maintenance-v1"',
      '"native-owner-enrollment-v1"',
    ),
    text.replace('"sequence":61', '"sequence":61.0'),
  ]) {
    assert.throws(() => parseNativeMaintenanceGrant(Buffer.from(altered)));
  }
  assert.throws(() => parseNativeMaintenanceGrant(Buffer.alloc(4097)));
});

test("maintenance grant verification rejects foreign signer and mismatched scope", () => {
  const raw = prepareNativeMaintenanceGrant(request);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signature = sign(null, raw, privateKey).toString("base64url");
  const pem = publicKey.export({ type: "spki", format: "pem" });
  assert.throws(() =>
    verifyNativeMaintenanceGrant(raw, signature, pem, request, 1100),
  );
  assert.throws(() =>
    verifyNativeMaintenanceGrant(
      raw,
      signature,
      pem,
      { ...request, predecessorBackupSha256: "f".repeat(64) },
      1100,
    ),
  );
  assert.throws(() =>
    verifyNativeMaintenanceGrant(raw, signature, pem, request, 1300),
  );
  assert.throws(() =>
    verifyNativeMaintenanceGrant(raw, signature, pem, request, 999),
  );
});

test("maintenance contract contains no local signer or mutation API", () => {
  const raw = prepareNativeMaintenanceGrant(request);
  const parsed = parseNativeMaintenanceGrant(raw);
  assert.equal(parsed.purpose, "native-clean-reinstall-maintenance-v1");
  assert.equal(Object.hasOwn(parsed, "mutationAuthorized"), false);
  assert.equal(Object.hasOwn(parsed, "signed"), false);
  assert.equal(Object.hasOwn(parsed, "releaseActivated"), false);
});
