import test from "node:test";
import assert from "node:assert/strict";
import { createNativeDeviceCredentialExchange } from "../src/native-modelfabric-device-exchange.js";

const scopeDigest = "a".repeat(64);
const deviceCredential = "d".repeat(64);
const token = "kmjmd_" + "t".repeat(48);
const start = 100_000;
const url = "https://kmjtechno.com/api/modelfabric/v1/device-credential";
function receipt(time = start, changes = {}, headers = {}) {
  return Response.json(
    {
      token,
      scope: "device-bound-provisioning",
      scope_digest: scopeDigest,
      expires_at_epoch: Math.floor(time / 1000) + 120,
      inference_authorized: false,
      ...changes,
    },
    {
      status: 201,
      headers: { "Cache-Control": "no-store, private", ...headers },
    },
  );
}

test("device exchange is lazy, scoped, bounded and never inference admission", async () => {
  let time = start;
  const calls = [];
  const client = createNativeDeviceCredentialExchange({
    deviceCredential,
    scopeDigest,
    authorized: () => true,
    now: () => time,
    request: async (address, options) => {
      calls.push(address);
      assert.equal(address, url);
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      assert.equal(options.credentials, "omit");
      assert.equal(options.body, undefined);
      assert.equal(options.headers.Authorization, "Bearer " + deviceCredential);
      assert.equal(options.headers["X-ModelFabric-Scope-Digest"], scopeDigest);
      return receipt(time);
    },
  });
  assert.equal(client.status(), "NOT_PROVISIONED");
  assert.equal(calls.length, 0);
  await assert.rejects(
    client.withCredential(() => {}),
    /UNAVAILABLE/,
  );
  assert.equal(
    await client.prepare(),
    "CREDENTIAL_READY_NOT_INFERENCE_ADMITTED",
  );
  assert.equal(
    await client.prepare(),
    "CREDENTIAL_READY_NOT_INFERENCE_ADMITTED",
  );
  assert.equal(calls.length, 1);
  assert.equal(
    await client.withCredential((value, valid) => {
      assert.equal(value, token);
      assert.equal(valid(), true);
      return "internal result";
    }),
    "internal result",
  );
  assert.equal(JSON.stringify(client).includes(token), false);
  time += 120_000;
  assert.equal(client.status(), "NOT_PROVISIONED");
  await assert.rejects(
    client.withCredential(() => {}),
    /UNAVAILABLE/,
  );
  assert.equal(
    await client.prepare(),
    "CREDENTIAL_READY_NOT_INFERENCE_ADMITTED",
  );
  assert.equal(calls.length, 2);
});

test("missing or revoked consent prevents exchange and invalidates custody", async () => {
  let consent = false;
  let calls = 0;
  const client = createNativeDeviceCredentialExchange({
    deviceCredential,
    scopeDigest,
    authorized: () => consent,
    now: () => start,
    request: async () => {
      calls++;
      return receipt();
    },
  });
  assert.equal(await client.prepare(), "NOT_AUTHORIZED");
  assert.equal(calls, 0);
  consent = true;
  await client.prepare();
  await assert.rejects(
    client.withCredential(async (_, valid) => {
      consent = false;
      assert.equal(valid(), false);
      return "must not escape";
    }),
    /UNAVAILABLE/,
  );
  assert.equal(client.status(), "NOT_AUTHORIZED");
  consent = true;
  assert.equal(await client.prepare(), "EXCHANGE_COOLDOWN");
  assert.equal(calls, 1);
});

test("malformed, generic, overlong, expired and widened credentials fail closed", async () => {
  for (const changes of [
    { token: "kmjmf_" + "t".repeat(48) },
    { token: token + "x" },
    { scope: "private-source-coding" },
    { scope_digest: "b".repeat(64) },
    { inference_authorized: true },
    { expires_at_epoch: 100 },
    { expires_at_epoch: 221 },
    { expires_at_epoch: "220" },
    { extra: true },
  ]) {
    let calls = 0;
    const client = createNativeDeviceCredentialExchange({
      deviceCredential,
      scopeDigest,
      authorized: () => true,
      now: () => start,
      request: async () => {
        calls++;
        return receipt(start, changes);
      },
    });
    assert.equal(await client.prepare(), "EXCHANGE_COOLDOWN");
    await assert.rejects(
      client.withCredential(() => {}),
      /UNAVAILABLE/,
    );
    assert.equal(await client.prepare(), "EXCHANGE_COOLDOWN");
    assert.equal(calls, 1);
  }
});

test("unknown outcome is not automatically replayed and overlapping use is denied", async () => {
  let time = start;
  let finish;
  let calls = 0;
  const client = createNativeDeviceCredentialExchange({
    deviceCredential,
    scopeDigest,
    authorized: () => true,
    now: () => time,
    request: async () => {
      calls++;
      if (calls === 1)
        return new Promise((resolve) => {
          finish = resolve;
        });
      return receipt(time);
    },
  });
  const pending = client.prepare();
  assert.equal(await client.prepare(), "BUSY");
  await assert.rejects(
    client.withCredential(() => {}),
    /UNAVAILABLE/,
  );
  finish(new Response("", { status: 503 }));
  assert.equal(await pending, "EXCHANGE_COOLDOWN");
  time += 129_999;
  assert.equal(await client.prepare(), "EXCHANGE_COOLDOWN");
  time++;
  assert.equal(
    await client.prepare(),
    "CREDENTIAL_READY_NOT_INFERENCE_ADMITTED",
  );
  assert.equal(calls, 2);
});

test("clock rollback invalidates the exchange instance permanently", async () => {
  let time = start;
  let calls = 0;
  const client = createNativeDeviceCredentialExchange({
    deviceCredential,
    scopeDigest,
    authorized: () => true,
    now: () => time,
    request: async () => {
      calls++;
      return receipt(time);
    },
  });
  await client.prepare();
  time--;
  assert.equal(client.status(), "CLOCK_INVALID");
  time += 1_000_000;
  assert.equal(await client.prepare(), "CLOCK_INVALID");
  await assert.rejects(
    client.withCredential(() => {}),
    /UNAVAILABLE/,
  );
  assert.equal(calls, 1);
});

test("oversize response cancels without waiting for remote stream and never exposes credentials", async () => {
  let cancelled = 0;
  let released = 0;
  const client = createNativeDeviceCredentialExchange({
    deviceCredential,
    scopeDigest,
    authorized: () => true,
    now: () => start,
    request: async () => ({
      status: 201,
      headers: new Headers({
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      }),
      body: {
        getReader: () => ({
          read: async () => ({ done: false, value: new Uint8Array(4097) }),
          cancel: () => {
            cancelled++;
            return new Promise(() => {});
          },
          releaseLock: () => {
            released++;
          },
        }),
      },
    }),
  });
  assert.equal(await client.prepare(), "EXCHANGE_COOLDOWN");
  assert.equal(cancelled, 1);
  assert.equal(released, 1);
  await assert.rejects(
    client.withCredential(() => {}),
    /UNAVAILABLE/,
  );
});

test("a cacheable exchange response is rejected", async () => {
  const client = createNativeDeviceCredentialExchange({
    deviceCredential,
    scopeDigest,
    authorized: () => true,
    now: () => start,
    request: async () => receipt(start, {}, { "Cache-Control": "public" }),
  });
  assert.equal(await client.prepare(), "EXCHANGE_COOLDOWN");
  await assert.rejects(
    client.withCredential(() => {}),
    /UNAVAILABLE/,
  );
});

test("credential response arriving after the request deadline is not admitted", async () => {
  let time = start;
  const client = createNativeDeviceCredentialExchange({
    deviceCredential,
    scopeDigest,
    authorized: () => true,
    now: () => time,
    request: async () => {
      time += 10_001;
      return receipt(time);
    },
  });
  assert.equal(await client.prepare(), "EXCHANGE_COOLDOWN");
  await assert.rejects(
    client.withCredential(() => {}),
    /UNAVAILABLE/,
  );
});
