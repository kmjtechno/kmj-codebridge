import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  parseNativeOwnerGrant,
  prepareNativeOwnerGrant,
  prepareNativeOwnerGrantForSigning,
  verifyNativeOwnerGrant,
} from "../src/windows-native-owner-grant.js";

const request = {
  device: "p520",
  project: "codebridge",
  ownerSid: "S-1-5-21-1-2-3-1001",
  enrollmentId: "a".repeat(32),
  sequence: 61,
  revision: "b".repeat(40),
  issuedAt: 1000,
  expiresAt: 2000,
};
const plan = {
  state: "NEW_SIGNED_RELEASE_CANDIDATE",
  sequence: request.sequence,
  revision: request.revision,
};

test("owner grant canonical bytes match native fixture", () => {
  const expected =
    '{"schema":1,"keyId":"kmj-release-2026",' +
    '"purpose":"native-owner-enrollment-v1","device":"p520",' +
    '"project":"codebridge","ownerSid":"S-1-5-21-1-2-3-1001",' +
    '"enrollmentId":"' +
    "a".repeat(32) +
    '","sequence":61,"revision":"' +
    "b".repeat(40) +
    '","issuedAt":1000,"expiresAt":2000}';
  const raw = prepareNativeOwnerGrant(request);
  assert.equal(raw.toString("utf8"), expected);
  assert.equal(parseNativeOwnerGrant(raw).ownerSid, request.ownerSid);
  const prepared = prepareNativeOwnerGrantForSigning(
    request,
    { ...request },
    plan,
    1000,
  );
  assert.deepEqual(prepared.raw, raw);
  assert.equal(prepared.signingAuthorized, false);
  assert.equal(prepared.signatureVerified, false);
  assert.equal(prepared.activationAuthorized, false);
});

test("reject malformed grant, scope, account, time and encodings", () => {
  for (const changed of [
    { device: "../p520" },
    { device: "p520\n" },
    { ownerSid: "S-1-5-21-1-2-3-1001\n" },
    { revision: "b".repeat(40) + "\n" },
    { project: "" },
    { ownerSid: "S-1-5-32-544" },
    { ownerSid: "S-1-5-21-01-2-3-1001" },
    { ownerSid: "S-1-5-21-4294967296-2-3-1001" },
    { enrollmentId: "0".repeat(32) },
    { sequence: 0 },
    { revision: "B".repeat(40) },
    { expiresAt: 90000 },
    { extra: true },
  ]) {
    assert.throws(() => prepareNativeOwnerGrant({ ...request, ...changed }));
  }
  const raw = prepareNativeOwnerGrant(request);
  for (const text of [
    raw.toString() + "\n",
    raw.toString().replace('"schema":1', '"schema":1,"schema":1'),
    raw.toString().replace('"p520"', '"p\\u003520"'),
    raw.toString().replace('"device":"p520",', '"device":"P520", '),
  ]) {
    assert.throws(() => parseNativeOwnerGrant(Buffer.from(text)));
  }
});

test("exact approval, release and time must all match", () => {
  for (const changes of [
    { ownerSid: "S-1-5-21-1-2-3-1002" },
    { device: "p720" },
    { project: "studio" },
    { enrollmentId: "c".repeat(32) },
    { sequence: 62 },
    { revision: "c".repeat(40) },
    { expiresAt: 1999 },
  ]) {
    assert.throws(() =>
      prepareNativeOwnerGrantForSigning(
        request,
        { ...request, ...changes },
        plan,
        1000,
      ),
    );
  }
  for (const now of [999, 2000, NaN]) {
    assert.throws(() =>
      prepareNativeOwnerGrantForSigning(request, request, plan, now),
    );
  }
  assert.throws(() =>
    prepareNativeOwnerGrantForSigning(
      request,
      request,
      { ...plan, sequence: 62 },
      1000,
    ),
  );
});

test("foreign key cannot authorize an otherwise canonical grant", () => {
  const raw = prepareNativeOwnerGrant(request);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signature = sign(null, raw, privateKey).toString("base64url");
  const pem = publicKey.export({ type: "spki", format: "pem" });
  assert.throws(() =>
    verifyNativeOwnerGrant(raw, signature, pem, request, 1000),
  );
  assert.throws(() =>
    verifyNativeOwnerGrant(raw, signature, pem, request, 2000),
  );
});
