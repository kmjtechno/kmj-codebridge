import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createNativeDevicePilot,
  nativeDevicePilotScope,
} from "../src/native-modelfabric-device-pilot.js";

const rawBody = JSON.stringify({
  model: "modelfabric-auto",
  messages: [{ role: "user", content: "synthetic reviewed source" }],
  max_tokens: 1024,
  stream: false,
});
const identity = {
  tenant: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  device: "kmj-codebridge-elite",
  project: "kmj-codebridge",
  head: "a".repeat(40),
  bodySha256: createHash("sha256").update(rawBody).digest("hex"),
};
const scopeDigest = nativeDevicePilotScope(identity);
const deviceCredential = "d".repeat(64);
const scoped = "kmjmd_" + "t".repeat(48);
const clock = () => 100_000;
const exchangeUrl =
  "https://kmjtechno.com/api/modelfabric/v1/device-credential";
const dispatchUrl =
  "https://kmjtechno.com/api/modelfabric/v1/device-chat/completions";
const headers = { "Cache-Control": "no-store, private" };

function credential() {
  return Response.json(
    {
      scope: "device-bound-provisioning",
      token: scoped,
      expires_at_epoch: 220,
      scope_digest: scopeDigest,
      inference_authorized: false,
    },
    { status: 201, headers },
  );
}

function result(overrides = {}) {
  return Response.json(
    {
      object: "chat.completion",
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: "synthetic patch" },
        },
      ],
      modelfabric: {
        policy: "strict-free-cloud",
        device_bound: true,
        exact_body_scope: true,
        billing_verified: false,
        ...overrides,
      },
    },
    { status: 200, headers },
  );
}

function fixture(request, overrides = {}) {
  return createNativeDevicePilot({
    ...identity,
    scopeDigest,
    deviceCredential,
    authorized: () => true,
    request,
    now: clock,
    ...overrides,
  });
}
const input = { rawBody, authorizeRequest: () => true };

test("pilot computes the same scope contract as the first-party dispatcher", () => {
  const expected = createHash("sha256")
    .update(
      [
        "kmj-native-device-pilot-v1",
        identity.tenant,
        identity.device,
        identity.project,
        identity.head,
        identity.bodySha256,
      ].join("\n"),
    )
    .digest("hex");
  assert.equal(scopeDigest, expected);
  assert.equal(nativeDevicePilotScope({ ...identity, head: "main" }), null);
});

test("exact pilot exchanges once then dispatches only the reviewed bytes", async () => {
  const calls = [];
  const pilot = fixture(async (url, options) => {
    calls.push(url);
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(options.credentials, "omit");
    assert.equal(options.headers.Authorization, "Bearer " + deviceCredential);
    if (url === exchangeUrl) {
      assert.equal(options.body, undefined);
      return credential();
    }
    assert.equal(url, dispatchUrl);
    assert.equal(options.headers["X-ModelFabric-Scoped-Token"], scoped);
    assert.equal(options.body, rawBody);
    return result();
  });
  assert.equal(pilot.status(), "NOT_PROVISIONED");
  assert.equal(calls.length, 0);
  const output = await pilot.dispatch(input);
  assert.equal(output.response, "synthetic patch");
  assert.equal(output.outputIsUntrusted, true);
  assert.equal(output.billingVerified, false);
  assert.equal(pilot.status(), "PILOT_ATTEMPT_CONSUMED");
  await assert.rejects(pilot.dispatch(input), /NOT_COMPLETED/);
  assert.deepEqual(calls, [exchangeUrl, dispatchUrl]);
});

test("unapproved scope, body or local lease cannot contact the exchange", async () => {
  let calls = 0;
  const request = async () => {
    calls++;
    return credential();
  };
  for (const [overrides, supplied] of [
    [{ scopeDigest: "f".repeat(64) }, input],
    [{ authorized: () => false }, input],
    [{}, { ...input, rawBody: rawBody + " " }],
    [{}, { ...input, authorizeRequest: () => false }],
    [{}, { ...input, timeoutSeconds: 91 }],
  ]) {
    await assert.rejects(
      fixture(request, overrides).dispatch(supplied),
      /NOT_COMPLETED/,
    );
  }
  assert.equal(calls, 0);
});

test("revocation during exchange prevents source dispatch", async () => {
  let lease = true;
  const calls = [];
  const pilot = fixture(async (url) => {
    calls.push(url);
    lease = false;
    return credential();
  });
  await assert.rejects(
    pilot.dispatch({ ...input, authorizeRequest: () => lease }),
    /NOT_COMPLETED/,
  );
  assert.deepEqual(calls, [exchangeUrl]);
});

test("uncertain or malformed dispatch outcomes never trigger a source retry", async () => {
  for (const response of [
    () => new Response("", { status: 503 }),
    () => result({ exact_body_scope: false }),
    () => result({ billing_verified: true }),
    () => {
      throw new Error("synthetic lost response");
    },
  ]) {
    const calls = [];
    const pilot = fixture(async (url) => {
      calls.push(url);
      return url === exchangeUrl ? credential() : response();
    });
    await assert.rejects(pilot.dispatch(input), /NOT_COMPLETED/);
    assert.equal(pilot.status(), "PILOT_ATTEMPT_CONSUMED");
    await assert.rejects(pilot.dispatch(input), /NOT_COMPLETED/);
    assert.deepEqual(calls, [exchangeUrl, dispatchUrl]);
  }
});

test("revocation while reading a dispatch result cannot yield a patch", async () => {
  let lease = true;
  const pilot = fixture(async (url) => {
    if (url === exchangeUrl) return credential();
    lease = false;
    return result();
  });
  await assert.rejects(
    pilot.dispatch({ ...input, authorizeRequest: () => lease }),
    /NOT_COMPLETED/,
  );
  assert.equal(pilot.status(), "PILOT_ATTEMPT_CONSUMED");
});
