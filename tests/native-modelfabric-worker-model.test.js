import test from "node:test";
import assert from "node:assert/strict";
import { createNativeModelFabricWorkerModel } from "../src/native-modelfabric-worker-model.js";
import { codingRouteApproved } from "../src/autopilot-coding-worker.js";
import { normalizeModelReceipt } from "../src/model-attribution.js";

const token = "kmjmf_" + "a".repeat(48);
const now = () => 100_000;
const config = {
  enabled: true,
  inferenceRoute: "native-verified-free-cloud-only",
  nativeModelFabricApproved: true,
  cloudSourceTransferApproved: true,
  cloudProxyApproved: false,
  localProcessingApproved: false,
  model: "modelfabric-auto",
  nativeTokenEnv: "CODEBRIDGE_KMJ_MODELFABRIC_TOKEN",
};

test("native worker route forbids legacy and local fallback", () => {
  assert.equal(codingRouteApproved(config), true);
  for (const change of [
    { nativeModelFabricApproved: false },
    { cloudSourceTransferApproved: false },
    { cloudProxyApproved: true },
    { localProcessingApproved: true },
    { model: "auto:code" },
    { nativeTokenEnv: "GITHUB_TOKEN" },
  ])
    assert.equal(codingRouteApproved({ ...config, ...change }), false);
});

test("native worker consumes fresh request-bound ticket without legacy calls", async () => {
  const calls = [];
  const model = createNativeModelFabricWorkerModel({
    token,
    authorized: () => true,
    now,
    request: async (url, options) => {
      calls.push({ url, method: options.method });
      if (options.method === "GET") {
        return Response.json({
          object: "list",
          modelfabric: {
            scope: "private-source-coding",
            policy: "strict-free-cloud",
            native_admission: {
              source: "kmj_native_provider_admission",
              route_model: "modelfabric-auto",
              route_kind: "verified-free-cloud",
              account_no_charge_verified: true,
              exact_route_binding_verified: true,
              no_paid_fallback: true,
              private_source_approved: true,
              input_price_usd_per_token: 0,
              output_price_usd_per_token: 0,
              request_digest: options.headers["X-ModelFabric-Request-Digest"],
              ticket: "t".repeat(64),
              requests_remaining: 5,
              issued_at_ms: now(),
              expires_at_ms: now() + 20_000,
            },
          },
        });
      }
      assert.equal(
        options.headers["X-ModelFabric-Admission-Ticket"],
        "t".repeat(64),
      );
      return Response.json({
        object: "chat.completion",
        modelfabric: { policy: "strict-free-cloud" },
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: "patch" },
          },
        ],
      });
    },
  });
  assert.equal(model.readiness(), "NOT_VERIFIED");
  assert.equal(calls.length, 0);
  assert.equal((await model.status()).available, true);
  assert.equal(model.readiness(), "FREE_ADMISSION_CACHED");
  assert.equal(calls.length, 1);
  const result = await model.generate({
    model: config.model,
    prompt: "synthetic task",
    authorizeRequest: () => true,
  });
  assert.equal(result.response, "patch");
  assert.equal(model.readiness(), "NOT_VERIFIED");
  assert.equal(
    normalizeModelReceipt(result.modelUsage).provider,
    "kmj-modelfabric",
  );
  assert.equal(result.modelUsage.paidInference, null);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "GET", "POST"],
  );
  assert.ok(calls.every((c) => c.url.startsWith("https://kmjtechno.com/")));
});

test("planning-only response cannot activate or send source", async () => {
  let posts = 0;
  const model = createNativeModelFabricWorkerModel({
    token,
    authorized: () => true,
    now,
    request: async (_, options) => {
      if (options.method === "POST") posts++;
      return Response.json({
        object: "list",
        modelfabric: { routes: 2, free_routes: 2 },
      });
    },
  });
  assert.equal((await model.status()).available, false);
  await assert.rejects(
    model.generate({
      model: config.model,
      prompt: "synthetic task",
      authorizeRequest: () => true,
    }),
  );
  assert.equal(posts, 0);
});

test("native worker exposes busy state and refuses overlapping probes or generation", async () => {
  let resolveProbe;
  let calls = 0;
  const model = createNativeModelFabricWorkerModel({
    token,
    authorized: () => true,
    now,
    request: () => {
      calls++;
      return new Promise((resolve) => {
        resolveProbe = resolve;
      });
    },
  });
  const input = {
    model: config.model,
    prompt: "synthetic task",
    authorizeRequest: () => true,
  };
  const pending = model.status();
  assert.equal(model.readiness(), "BUSY");
  assert.deepEqual(await model.status(), {
    available: false,
    activeRequest: true,
    models: [],
  });
  await assert.rejects(model.generate(input), /NATIVE_MODEL_FABRIC_BUSY/);
  assert.equal(calls, 1);
  resolveProbe(Response.json({ object: "list" }));
  assert.equal((await pending).activeRequest, false);

  const generation = model.generate(input);
  assert.equal((await model.status()).activeRequest, true);
  await assert.rejects(model.generate(input), /NATIVE_MODEL_FABRIC_BUSY/);
  assert.equal(calls, 2);
  resolveProbe(Response.json({ object: "list" }));
  await assert.rejects(generation, /NATIVE_MODEL_FABRIC_NOT_AUTHORIZED/);
  const next = model.status();
  assert.equal(calls, 3);
  resolveProbe(Response.json({ object: "list" }));
  assert.equal((await next).activeRequest, false);
});

test("native admission refreshes at proof expiry rather than waiting for a stale probe interval", async () => {
  let time = 100_000;
  let calls = 0;
  const model = createNativeModelFabricWorkerModel({
    token,
    authorized: () => true,
    now: () => time,
    request: async (_, options) => {
      calls++;
      return Response.json({
        object: "list",
        modelfabric: {
          scope: "private-source-coding",
          policy: "strict-free-cloud",
          native_admission: {
            source: "kmj_native_provider_admission",
            route_model: "modelfabric-auto",
            route_kind: "verified-free-cloud",
            account_no_charge_verified: true,
            exact_route_binding_verified: true,
            no_paid_fallback: true,
            private_source_approved: true,
            input_price_usd_per_token: 0,
            output_price_usd_per_token: 0,
            request_digest: options.headers["X-ModelFabric-Request-Digest"],
            ticket: "t".repeat(64),
            requests_remaining: 1,
            issued_at_ms: time,
            expires_at_ms: time + 20_000,
          },
        },
      });
    },
  });
  assert.equal((await model.status()).available, true);
  time += 19_999;
  assert.equal((await model.status()).available, true);
  assert.equal(calls, 1);
  time++;
  assert.equal(model.readiness(), "NOT_VERIFIED");
  assert.equal((await model.status()).available, true);
  assert.equal(calls, 2);
});

test("native worker refuses zero-cost ticket claims without account pricing proof", async () => {
  const valid = {
    source: "kmj_native_provider_admission",
    route_model: "modelfabric-auto",
    route_kind: "verified-free-cloud",
    account_no_charge_verified: true,
    exact_route_binding_verified: true,
    no_paid_fallback: true,
    private_source_approved: true,
    input_price_usd_per_token: 0,
    output_price_usd_per_token: 0,
    ticket: "t".repeat(64),
    requests_remaining: 3,
    issued_at_ms: now(),
    expires_at_ms: now() + 20_000,
  };
  for (const mutation of [
    { account_no_charge_verified: undefined },
    { account_no_charge_verified: false },
    { exact_route_binding_verified: false },
    { no_paid_fallback: false },
    { private_source_approved: false },
    { input_price_usd_per_token: 0.000001 },
    { output_price_usd_per_token: "0" },
    { route_kind: "unverified-free-cloud" },
    { route_model: "charged-model" },
  ]) {
    const called = [];
    const model = createNativeModelFabricWorkerModel({
      token,
      authorized: () => true,
      now,
      request: async (_, options) => {
        called.push(options.method);
        return Response.json({
          object: "list",
          modelfabric: {
            scope: "private-source-coding",
            policy: "strict-free-cloud",
            native_admission: {
              ...valid,
              ...mutation,
              request_digest: options.headers["X-ModelFabric-Request-Digest"],
            },
          },
        });
      },
    });
    assert.equal((await model.status()).available, false);
    assert.equal(model.readiness(), "NOT_VERIFIED");
    await assert.rejects(
      model.generate({
        model: config.model,
        prompt: "synthetic task",
        authorizeRequest: () => true,
      }),
      /NATIVE_MODEL_FABRIC_NOT_AUTHORIZED/,
    );
    assert.deepEqual(called, ["GET", "GET"]);
  }
});

// Never let a remote stream's unresolved cancellation retain the worker's
// busy flag after a locally verified response-size limit has been reached.
test("oversized free-route admission fails closed even if stream cancellation hangs", async () => {
  let cancels = 0;
  let releases = 0;
  let posts = 0;
  const model = createNativeModelFabricWorkerModel({
    token,
    authorized: () => true,
    now,
    request: async (_, options) => {
      if (options.method === "POST") posts++;
      return {
        ok: true,
        body: {
          getReader: () => ({
            read: async () => ({
              done: false,
              value: new Uint8Array(64 * 1024 + 1),
            }),
            cancel: () => {
              cancels++;
              return new Promise(() => {});
            },
            releaseLock: () => {
              releases++;
            },
          }),
        },
      };
    },
  });
  let timer;
  try {
    const result = await Promise.race([
      model.status(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("NATIVE_ADMISSION_CANCEL_HUNG")),
          2_000,
        );
      }),
    ]);
    assert.equal(result.available, false);
    assert.equal(result.activeRequest, false);
    assert.equal(model.readiness(), "NOT_VERIFIED");
    assert.equal(posts, 0);
    assert.equal(cancels, 1);
    assert.equal(releases, 1);
  } finally {
    clearTimeout(timer);
  }
});

test("cached free admission cannot survive invalid or regressed clocks", async () => {
  let time = 100_000;
  let consent = true;
  let gets = 0;
  let posts = 0;
  const model = createNativeModelFabricWorkerModel({
    token,
    authorized: () => consent,
    now: () => time,
    request: async (_, options) => {
      if (options.method === "POST") {
        posts++;
        throw new Error("unexpected generation");
      }
      gets++;
      return Response.json({
        object: "list",
        modelfabric: {
          scope: "private-source-coding",
          policy: "strict-free-cloud",
          native_admission: {
            source: "kmj_native_provider_admission",
            route_model: "modelfabric-auto",
            route_kind: "verified-free-cloud",
            account_no_charge_verified: true,
            exact_route_binding_verified: true,
            no_paid_fallback: true,
            private_source_approved: true,
            input_price_usd_per_token: 0,
            output_price_usd_per_token: 0,
            request_digest: options.headers["X-ModelFabric-Request-Digest"],
            ticket: "t".repeat(64),
            requests_remaining: 1,
            issued_at_ms: time,
            expires_at_ms: time + 20_000,
          },
        },
      });
    },
  });
  assert.equal((await model.status()).available, true);
  time += 5000;
  assert.equal(model.readiness(), "FREE_ADMISSION_CACHED");
  time -= 1;
  assert.equal(model.readiness(), "NOT_VERIFIED");
  assert.equal(gets, 1);
  assert.equal((await model.status()).available, true);
  assert.equal(gets, 2);
  for (const invalid of [
    NaN,
    Infinity,
    -1,
    0,
    100.5,
    Number.MAX_SAFE_INTEGER,
  ]) {
    time = invalid;
    assert.equal(model.readiness(), "NOT_VERIFIED");
    assert.equal((await model.status()).available, false);
    await assert.rejects(
      model.generate({
        model: config.model,
        prompt: "synthetic task",
        authorizeRequest: () => true,
      }),
      /NATIVE_MODEL_FABRIC_NOT_AUTHORIZED/,
    );
  }
  assert.equal(gets, 2);
  assert.equal(posts, 0);
  time = 110_000;
  assert.equal((await model.status()).available, true);
  consent = false;
  assert.equal(model.readiness(), "NOT_AUTHORIZED");
  consent = true;
  assert.equal(model.readiness(), "NOT_VERIFIED");
  assert.equal((await model.status()).available, true);
  assert.equal(gets, 4);
});

test("interrupted admission streams cancel without retaining the reader", async () => {
  for (const malformed of [true, false]) {
    let cancels = 0;
    let releases = 0;
    const client = createNativeModelFabricWorkerModel({
      token,
      authorized: () => true,
      now,
      request: async () => ({
        ok: true,
        body: {
          getReader: () => ({
            read: async () => {
              if (!malformed) throw new Error("fixture transport failure");
              return { done: false, value: new Uint8Array([0xff]) };
            },
            cancel: () => {
              cancels++;
              return new Promise(() => {});
            },
            releaseLock: () => {
              releases++;
            },
          }),
        },
      }),
    });
    const result = await client.status();
    assert.equal(result.available, false);
    assert.equal(result.activeRequest, false);
    assert.equal(cancels, 1);
    assert.equal(releases, 1);
  }
});
