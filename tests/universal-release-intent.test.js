import test from "node:test";
import assert from "node:assert/strict";
import {
  buildReleaseIntent,
  releaseIntentId,
} from "../src/universal-release-intent.js";

const NOW = 1_790_000_000_000;
const REV = "a".repeat(40);

function fixture() {
  return {
    request: {
      requestKey: "release-01",
      projectId: "codebridge",
      mode: "one-click",
      notBefore: null,
    },
    context: {
      origin: "codebridge-mcp",
      subjectId: "owner-fixture",
      allowedProjectIds: ["codebridge"],
    },
    observation: {
      repository: "kmjtechno/kmj-codebridge",
      branch: "main",
      revision: REV,
      observedAt: NOW,
    },
  };
}

function build(f, now = NOW) {
  return buildReleaseIntent(f.request, f.context, f.observation, now);
}

test("CodeBridge can construct an exact-self-release request without signing or activation", () => {
  const intent = build(fixture());
  assert.equal(intent.origin, "codebridge-mcp");
  assert.equal(intent.adapter, "codebridge-artifact-v3");
  assert.equal(intent.revision, REV);
  assert.equal(intent.state, "REQUEST_ONLY");
  assert.equal(intent.authorization, "NONE");
  assert.equal(intent.execution, "NOT_PERFORMED");
  assert.ok(Object.isFrozen(intent));
});

test("Mission Control and Super Admin have the same bounded request contract", () => {
  for (const origin of ["mission-control", "super-admin"]) {
    const f = fixture();
    f.context.origin = origin;
    f.request.projectId = "main-platform";
    f.context.allowedProjectIds = ["main-platform"];
    f.observation.repository = "kmjtechno/kmj-main-platform";
    const intent = build(f);
    assert.equal(intent.adapter, "main-platform-staged");
    assert.equal(intent.authorization, "NONE");
    assert.equal(intent.origin, origin);
  }
});

test("Request identity is stable, but source drift changes its binding digest", () => {
  const f = fixture();
  const first = build(f);
  const retry = build(f, NOW + 1000);
  assert.equal(first.intentDigest, retry.intentDigest);
  assert.equal(releaseIntentId(first), releaseIntentId(retry));
  f.observation.revision = "b".repeat(40);
  const drift = build(f);
  assert.equal(releaseIntentId(first), releaseIntentId(drift));
  assert.notEqual(first.intentDigest, drift.intentDigest);
  f.context.subjectId = "another-subject";
  assert.notEqual(releaseIntentId(first), releaseIntentId(build(f)));
});

test("CodeBridge refuses unscoped, unenrolled, stale or caller-controlled release data", () => {
  for (const mutate of [
    (f) => (f.request.projectId = "mail-engine"),
    (f) => (f.request.projectId = "constructor"),
    (f) => (f.request.origin = "super-admin"),
    (f) => (f.request.command = "arbitrary"),
    (f) => (f.request.revision = REV),
    (f) => (f.context.origin = "untrusted"),
    (f) => (f.context.allowedProjectIds = ["main-platform"]),
    (f) => (f.context.allowedProjectIds = ["codebridge", "codebridge"]),
    (f) => (f.context.subjectId = ""),
    (f) => (f.observation.branch = "other-branch"),
    (f) => (f.observation.repository = "other/repo"),
    (f) => (f.observation.revision = "main"),
    (f) => (f.observation.observedAt = NOW - 60_001),
    (f) => (f.observation.observedAt = NOW + 1),
    (f) => (f.observation.authorization = "approved"),
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => build(f), /RELEASE_INTENT_/);
  }
});

test("Standing-policy and scheduled intent never grant policy or execution", () => {
  const f = fixture();
  f.request.mode = "automatic";
  assert.equal(build(f).authorization, "NONE");
  f.request.mode = "scheduled";
  f.request.notBefore = NOW + 60_000;
  assert.equal(build(f).execution, "NOT_PERFORMED");
  f.request.notBefore = NOW - 1;
  assert.throws(() => build(f), /RELEASE_INTENT_SCHEDULE_INVALID/);
});

test("Mail intent preserves adapter absence, scope, exact ref and request-only state", () => {
  const f = fixture();
  f.request.projectId = "mail-engine";
  f.context.allowedProjectIds = ["mail-engine"];
  f.observation.repository = "kmjtechno/kmj-mail-engine";
  const intent = build(f);
  assert.equal(intent.adapter, null);
  assert.equal(intent.state, "REQUEST_ONLY");
  assert.equal(intent.authorization, "NONE");
  assert.equal(intent.execution, "NOT_PERFORMED");
  f.request.mode = "automatic";
  assert.throws(() => build(f), /RELEASE_INTENT_ADAPTER_UNAVAILABLE/);
  f.request.mode = "scheduled";
  f.request.notBefore = NOW + 1000;
  assert.throws(() => build(f), /RELEASE_INTENT_ADAPTER_UNAVAILABLE/);
});
