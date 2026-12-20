import assert from "node:assert/strict";
import { test } from "node:test";
import { createVerifiedFreeCloudCodingModel } from "../src/cloud-coding-model.js";
import { createFreeLlmApiClient } from "../src/freellmapi-client.js";
import {
  cloudCodingReceipt,
  normalizeModelReceipt,
} from "../src/model-attribution.js";

const receipt = (chain = "auto:code") => ({
  provider: "freellmapi-loopback",
  chain,
  response: "diff --git a/src/app.js b/src/app.js",
  hitTokenLimit: false,
  zeroCostRouteAdmissionVerified: true,
  billingVerified: false,
  paidInference: null,
  actualUpstreamModel: null,
  cloudFallback: null,
  outputIsUntrusted: true,
});

test("cloud coding stays offline and never initializes a client without explicit owner permission", async () => {
  let calls = 0;
  const model = createVerifiedFreeCloudCodingModel({
    createClient: () => {
      calls++;
      throw new Error("MUST_NOT_CONNECT");
    },
  });
  assert.deepEqual(await model.status(), {
    available: false,
    activeRequest: false,
    models: [],
  });
  await assert.rejects(
    model.generate({ model: "auto:code", prompt: "private source" }),
    /CLOUD_CODING_NOT_AUTHORIZED/,
  );
  assert.equal(calls, 0);
});

test("cloud coding uses only device-approved discovered chains and reports truthful attribution", async () => {
  let authorized = true;
  const sent = [];
  const model = createVerifiedFreeCloudCodingModel({
    authorized: () => authorized,
    createClient: () => ({
      status: async () => ({
        available: true,
        chains: ["auto:code", "auto:paid"],
        approvedFreeChains: ["auto:code"],
      }),
      checkZeroCostChain: async ({ chain }) => ({ admitted: true, chain }),
      generate: async (args) => {
        sent.push(args);
        return receipt(args.chain);
      },
    }),
  });
  assert.deepEqual((await model.status()).models, ["auto:code"]);
  const output = await model.generate({
    model: "auto:code",
    prompt: "private source",
    maxTokens: 256,
    timeoutSeconds: 10,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chain, "auto:code");
  assert.equal(sent[0].localProcessingApproved, true);
  assert.equal(sent[0].upstreamCloudApproved, true);
  assert.deepEqual(output.modelUsage, cloudCodingReceipt("auto:code"));
  assert.deepEqual(normalizeModelReceipt(output.modelUsage), output.modelUsage);
  assert.equal(output.modelUsage.paidInference, null);
  assert.equal(output.modelUsage.provider, "freellmapi-loopback");
  assert.equal(
    JSON.stringify(output.modelUsage).includes("private source"),
    false,
  );
  authorized = false;
  await assert.rejects(
    model.generate({ model: "auto:code", prompt: "private source" }),
    /CLOUD_CODING_NOT_AUTHORIZED/,
  );
  assert.equal(sent.length, 1);
});

test("cloud source consent revoked during discovery or generation cannot authorize further work", async () => {
  let consent = true;
  let generated = 0;
  const model = createVerifiedFreeCloudCodingModel({
    authorized: () => consent,
    createClient: () => ({
      status: async () => {
        consent = false;
        return { available: true, approvedFreeChains: ["auto:code"] };
      },
      generate: async () => {
        generated++;
        return receipt();
      },
    }),
  });
  assert.deepEqual((await model.status()).models, []);
  await assert.rejects(
    model.generate({ model: "auto:code", prompt: "code" }),
    /CLOUD_CODING_NOT_AUTHORIZED/,
  );
  assert.equal(generated, 0);
  consent = true;
  const during = createVerifiedFreeCloudCodingModel({
    authorized: () => consent,
    createClient: () => ({
      status: async () => ({
        available: true,
        approvedFreeChains: ["auto:code"],
      }),
      generate: async () => {
        consent = false;
        return receipt();
      },
    }),
  });
  await assert.rejects(
    during.generate({ model: "auto:code", prompt: "code" }),
    /CLOUD_CODING_NOT_AUTHORIZED/,
  );
});

test("cloud adapter refuses false provider, route, billing and model claims", async () => {
  const patches = [
    { provider: "local-ollama" },
    { chain: "auto:other" },
    { zeroCostRouteAdmissionVerified: false },
    { paidInference: false },
    { billingVerified: true },
    { actualUpstreamModel: "hidden-vendor" },
    { cloudFallback: "paid-backup" },
    { outputIsUntrusted: false },
    { response: "" },
    { response: "   " },
    { response: null },
    { response: { patch: "not text" } },
    { response: "diff --git a/a b/b\0malformed" },
    { response: "x".repeat(1_048_577) },
  ];
  for (const patch of patches) {
    const model = createVerifiedFreeCloudCodingModel({
      authorized: () => true,
      createClient: () => ({
        generate: async () => ({ ...receipt(), ...patch }),
      }),
    });
    await assert.rejects(
      model.generate({ model: "auto:code", prompt: "private" }),
      /CLOUD_CODING_ATTESTATION_INVALID/,
    );
  }
  const model = createVerifiedFreeCloudCodingModel({
    authorized: () => true,
    createClient: () => ({ generate: async () => receipt() }),
  });
  await assert.rejects(
    model.generate({ model: "local:qwen", prompt: "private" }),
    /CLOUD_CODING_CHAIN_INVALID/,
  );
});

test("no trusted zero-cost attestor means no upstream cloud POST, even with explicit consent", async () => {
  let posts = 0;
  const model = createVerifiedFreeCloudCodingModel({
    authorized: () => true,
    createClient: () =>
      createFreeLlmApiClient({
        apiKey: "codebridge-test-key",
        approvedFreeChains: ["auto:code"],
        request: async ({ method }) => {
          if (method === "GET") return { data: [{ id: "auto:code" }] };
          posts++;
          return { choices: [] };
        },
      }),
  });
  assert.deepEqual((await model.status()).models, []);
  await assert.rejects(
    model.generate({
      model: "auto:code",
      prompt: "PRIVATE_CODE_NEVER_SENT",
      maxTokens: 256,
      timeoutSeconds: 10,
    }),
    /FREELLMAPI_ZERO_COST_NOT_ATTESTED/,
  );
  assert.equal(posts, 0);
});

test("cloud status rejects mismatched and unverified zero-cost attestations", async () => {
  const proofs = [
    { admitted: false, chain: "auto:code" },
    { admitted: true, chain: "auto:other" },
    { admitted: "true", chain: "auto:code" },
    null,
  ];
  for (const proof of proofs) {
    let calls = 0;
    const model = createVerifiedFreeCloudCodingModel({
      authorized: () => true,
      createClient: () => ({
        status: async () => ({
          available: true,
          approvedFreeChains: ["auto:code"],
        }),
        checkZeroCostChain: async () => {
          calls++;
          return proof;
        },
        generate: async () => {
          throw new Error("MUST_NOT_GENERATE");
        },
      }),
    });
    assert.deepEqual(await model.status(), {
      available: false,
      activeRequest: false,
      models: [],
    });
    assert.equal(calls, 1);
  }
});

test("cloud status fails closed when consent is revoked during zero-cost verification", async () => {
  let consent = true;
  const model = createVerifiedFreeCloudCodingModel({
    authorized: () => consent,
    createClient: () => ({
      status: async () => ({
        available: true,
        approvedFreeChains: ["auto:code"],
      }),
      checkZeroCostChain: async ({ chain }) => {
        consent = false;
        return { admitted: true, chain };
      },
    }),
  });
  assert.deepEqual(await model.status(), {
    available: false,
    activeRequest: false,
    models: [],
  });
});

test("cloud consent is checked after billing proof and before any private POST", async () => {
  for (const revoked of [false, "throw", "nonboolean", null]) {
    const now = 1_800_000_000_000;
    let consent = true;
    let proofs = 0;
    let posts = 0;
    const model = createVerifiedFreeCloudCodingModel({
      authorized: () => {
        if (consent === "throw") throw new Error("CONSENT_BACKEND_OFFLINE");
        return consent;
      },
      createClient: (options) =>
        createFreeLlmApiClient({
          ...options,
          apiKey: "codebridge-test-key",
          approvedFreeChains: ["auto:code"],
          now: () => now,
          verifyZeroCostChain: async ({ chain }) => {
            proofs++;
            await Promise.resolve();
            if (revoked !== null) consent = revoked;
            return {
              source: "authenticated_provider_billing_and_route_binding",
              chain,
              routeBindingVerified: true,
              accountNoChargeVerified: true,
              noPaidFallback: true,
              inputPriceUsdPerToken: 0,
              outputPriceUsdPerToken: 0,
              requestsRemaining: 1,
              observedAtEpochMs: now,
              expiresAtEpochMs: now + 1000,
            };
          },
          request: async ({ method }) => {
            assert.equal(method, "POST");
            posts++;
            return {
              choices: [
                {
                  message: { content: "safe fixture patch" },
                  finish_reason: "stop",
                },
              ],
            };
          },
        }),
    });
    const generate = () =>
      model.generate({
        model: "auto:code",
        prompt: "PRIVATE_SOURCE_FIXTURE",
        maxTokens: 256,
        timeoutSeconds: 10,
      });
    if (revoked === null) {
      assert.equal((await generate()).response, "safe fixture patch");
      assert.equal(posts, 1);
    } else {
      await assert.rejects(generate(), /FREELLMAPI_CLOUD_CONSENT_REQUIRED/);
      assert.equal(posts, 0);
    }
    assert.equal(proofs, 1);
  }
});

test("unreadable cloud discovery data fails closed before verification", async () => {
  const { proxy: revoked, revoke } = Proxy.revocable([], {});
  revoke();
  const malformed = [
    Object.defineProperty({}, "available", {
      get() {
        throw new Error("UNREADABLE_AVAILABLE");
      },
    }),
    Object.defineProperty({ available: true }, "approvedFreeChains", {
      get() {
        throw new Error("UNREADABLE_CATALOG");
      },
    }),
    { available: true, approvedFreeChains: revoked },
    {
      available: true,
      approvedFreeChains: new Proxy(["auto:code"], {
        get(target, key, receiver) {
          if (key === "0") throw new Error("UNREADABLE_ENTRY");
          return Reflect.get(target, key, receiver);
        },
      }),
    },
    {
      available: true,
      approvedFreeChains: new Proxy([], {
        get(target, key, receiver) {
          if (key === "length") return Infinity;
          return Reflect.get(target, key, receiver);
        },
      }),
    },
  ];
  for (const status of malformed) {
    let verified = 0;
    const model = createVerifiedFreeCloudCodingModel({
      authorized: () => true,
      createClient: () => ({
        status: async () => status,
        checkZeroCostChain: async ({ chain }) => {
          verified++;
          return { admitted: true, chain };
        },
      }),
    });
    assert.deepEqual(await model.status(), {
      available: false,
      activeRequest: false,
      models: [],
    });
    assert.equal(verified, 0);
  }
});

test("cloud catalog uses bounded distinct entries without discovery-owned methods", async () => {
  const names = Array.from({ length: 40 }, (_, i) => `auto:route${i}`);
  const chains = [names[0], null, names[0], ...names];
  Object.defineProperty(chains, "slice", {
    get() {
      throw new Error("MUST_NOT_USE_DISCOVERY_METHOD");
    },
  });
  const checked = [];
  const model = createVerifiedFreeCloudCodingModel({
    authorized: () => true,
    createClient: () => ({
      status: async () => ({ available: true, approvedFreeChains: chains }),
      checkZeroCostChain: async ({ chain }) => {
        checked.push(chain);
        return { admitted: true, chain };
      },
    }),
  });
  assert.deepEqual((await model.status()).models, names.slice(0, 32));
  assert.deepEqual(checked, names.slice(0, 32));

  const sparse = Array(257).fill(null);
  sparse[256] = "auto:outside";
  const bounded = createVerifiedFreeCloudCodingModel({
    authorized: () => true,
    createClient: () => ({
      status: async () => ({ available: true, approvedFreeChains: sparse }),
      checkZeroCostChain: async ({ chain }) => {
        checked.push(chain);
        return { admitted: true, chain };
      },
    }),
  });
  assert.equal((await bounded.status()).available, false);
  assert.equal(checked.length, 32);
});

test("cloud discovery and failing verifiers stop immediately on revoked consent", async () => {
  let consent = true;
  const checked = [];
  const revoked = createVerifiedFreeCloudCodingModel({
    authorized: () => consent,
    createClient: () => ({
      status: async () => ({
        available: true,
        get approvedFreeChains() {
          consent = false;
          return ["auto:first"];
        },
      }),
      checkZeroCostChain: async ({ chain }) => {
        checked.push(chain);
        return { admitted: true, chain };
      },
    }),
  });
  assert.equal((await revoked.status()).available, false);
  assert.deepEqual(checked, []);
  consent = true;
  const failed = createVerifiedFreeCloudCodingModel({
    authorized: () => consent,
    createClient: () => ({
      status: async () => ({
        available: true,
        approvedFreeChains: ["auto:first", "auto:second"],
      }),
      checkZeroCostChain: async ({ chain }) => {
        checked.push(chain);
        consent = false;
        throw new Error("VERIFIER_STOPPED");
      },
    }),
  });
  assert.deepEqual(await failed.status(), {
    available: false,
    activeRequest: false,
    models: [],
  });
  assert.deepEqual(checked, ["auto:first"]);
});

test("cloud receipt exceptions are normalized and validated response is read once", async () => {
  const generate = (result) =>
    createVerifiedFreeCloudCodingModel({
      authorized: () => true,
      createClient: () => ({ generate: async () => result }),
    }).generate({ model: "auto:code", prompt: "fixture" });
  for (const field of ["provider", "response", "hitTokenLimit", "truncated"]) {
    const result = Object.defineProperty(receipt(), field, {
      get() {
        throw new Error("UNREADABLE_RECEIPT");
      },
    });
    await assert.rejects(generate(result), /CLOUD_CODING_ATTESTATION_INVALID/);
  }
  let reads = 0;
  const result = Object.defineProperty(receipt(), "response", {
    get() {
      reads++;
      return reads === 1 ? "validated fixture" : "different\0response";
    },
  });
  assert.equal((await generate(result)).response, "validated fixture");
  assert.equal(reads, 1);
});

test("cloud receipt read cannot revive a revoked request", async () => {
  let consent = true;
  const result = Object.defineProperty(receipt(), "truncated", {
    get() {
      consent = false;
      return false;
    },
  });
  const model = createVerifiedFreeCloudCodingModel({
    authorized: () => true,
    createClient: () => ({ generate: async () => result }),
  });
  await assert.rejects(
    model.generate({
      model: "auto:code",
      prompt: "fixture",
      authorizeRequest: () => consent,
    }),
    /CLOUD_CODING_NOT_AUTHORIZED/,
  );
});
