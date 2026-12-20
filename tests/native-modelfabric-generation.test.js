import test from "node:test";
import assert from "node:assert/strict";
import { createNativeModelFabricGeneration } from "../src/native-modelfabric-generation.js";

const token = "kmjmf_" + "a".repeat(48);
const now = () => 100_000;
const proof = ({ endpoint, policy, requestDigest }) => ({
  source: "trusted_native_account_and_route_verifier",
  endpoint,
  policy,
  requestDigest,
  admissionTicket: "t".repeat(64),
  accountNoChargeVerified: true,
  exactRouteBindingVerified: true,
  noPaidFallback: true,
  privateSourceApproved: true,
  inputPriceUsdPerToken: 0,
  outputPriceUsdPerToken: 0,
  requestsRemaining: 3,
  observedAtEpochMs: now(),
  expiresAtEpochMs: now() + 10_000,
});
const input = {
  model: "modelfabric-auto",
  prompt: "synthetic patch request",
  maxTokens: 4096,
  timeoutSeconds: 90,
  authorizeRequest: () => true,
};
const output = {
  object: "chat.completion",
  modelfabric: { policy: "strict-free-cloud" },
  choices: [
    {
      finish_reason: "stop",
      message: { role: "assistant", content: "synthetic patch" },
    },
  ],
};

test("native generation requires explicit trusted admission before POST", async () => {
  let calls = 0;
  const request = async () => {
    calls++;
    return Response.json(output);
  };
  for (const verifyAdmission of [
    undefined,
    async () => ({ plannedFreeRoutes: 2 }),
    async (args) => ({ ...proof(args), requestsRemaining: 0 }),
    async (args) => ({ ...proof(args), noPaidFallback: false }),
    async (args) => ({ ...proof(args), expiresAtEpochMs: now() }),
    async (args) => ({ ...proof(args), requestDigest: "wrong" }),
  ]) {
    const client = createNativeModelFabricGeneration({
      token,
      authorized: () => true,
      verifyAdmission,
      request,
      now,
    });
    await assert.rejects(
      client.generate(input),
      /NATIVE_MODEL_FABRIC_NOT_AUTHORIZED/,
    );
  }
  assert.equal(calls, 0);
});

test("native generation uses only fixed origin and bounded policy", async () => {
  let calls = 0;
  const client = createNativeModelFabricGeneration({
    token,
    authorized: () => true,
    verifyAdmission: async (args) => proof(args),
    request: async (url, options) => {
      calls++;
      assert.equal(
        url,
        "https://kmjtechno.com/api/modelfabric/v1/chat/completions",
      );
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(
        options.headers["X-ModelFabric-Admission-Ticket"],
        "t".repeat(64),
      );
      assert.equal(JSON.parse(options.body).max_tokens, 4096);
      assert.equal(JSON.parse(options.body).stream, false);
      return Response.json(output);
    },
    now,
  });
  const result = await client.generate(input);
  assert.equal(result.response, "synthetic patch");
  assert.equal(result.billingVerified, false);
  assert.equal(result.outputIsUntrusted, true);
  assert.equal(calls, 1);
});

test("consent revoked during admission blocks all prompt transfer", async () => {
  let approved = true;
  let calls = 0;
  const client = createNativeModelFabricGeneration({
    token,
    authorized: () => approved,
    verifyAdmission: async (args) => {
      approved = false;
      return proof(args);
    },
    request: async () => {
      calls++;
      return Response.json(output);
    },
    now,
  });
  await assert.rejects(client.generate(input));
  assert.equal(calls, 0);
});

test("incomplete or policy-mismatched output cannot become a patch", async () => {
  for (const response of [
    Response.json({
      ...output,
      choices: [{ ...output.choices[0], finish_reason: "length" }],
    }),
    Response.json({
      ...output,
      modelfabric: { policy: "default" },
    }),
    new Response("x".repeat(262145)),
  ]) {
    const client = createNativeModelFabricGeneration({
      token,
      authorized: () => true,
      verifyAdmission: async (args) => proof(args),
      request: async () => response,
      now,
    });
    await assert.rejects(client.generate(input));
  }
});

// Remote cancellation has no authority to extend a failed, bounded
// response indefinitely. This fixture never resolves cancel().
test("oversized generated content rejects promptly despite hung cancellation", async () => {
  let cancels = 0;
  let releases = 0;
  const client = createNativeModelFabricGeneration({
    token,
    authorized: () => true,
    verifyAdmission: async (args) => proof(args),
    now,
    request: async () => ({
      ok: true,
      body: {
        getReader: () => ({
          read: async () => ({
            done: false,
            value: new Uint8Array(256 * 1024 + 1),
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
    }),
  });
  let timer;
  try {
    await assert.rejects(
      Promise.race([
        client.generate(input),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("NATIVE_GENERATION_CANCEL_HUNG")),
            2_000,
          );
        }),
      ]),
      /NATIVE_MODEL_FABRIC_NOT_AUTHORIZED/,
    );
    assert.equal(cancels, 1);
    assert.equal(releases, 1);
  } finally {
    clearTimeout(timer);
  }
});

test("invalid or regressed generation clock cannot authorize prompt transfer", async () => {
  let calls = 0;
  for (const initial of [NaN, Infinity, -1, 0, 100000.5]) {
    const client = createNativeModelFabricGeneration({
      token,
      authorized: () => true,
      verifyAdmission: async (args) => proof(args),
      request: async () => {
        calls++;
        return Response.json(output);
      },
      now: () => initial,
    });
    await assert.rejects(
      client.generate(input),
      /NATIVE_MODEL_FABRIC_NOT_AUTHORIZED/,
    );
  }
  let time = 100_001;
  const client = createNativeModelFabricGeneration({
    token,
    authorized: () => true,
    verifyAdmission: async (args) => {
      time = 100_000;
      return proof(args);
    },
    request: async () => {
      calls++;
      return Response.json(output);
    },
    now: () => time,
  });
  await assert.rejects(
    client.generate(input),
    /NATIVE_MODEL_FABRIC_NOT_AUTHORIZED/,
  );
  assert.equal(calls, 0);
});

test("invalid UTF-8 and interrupted streams cancel without blocking cleanup", async () => {
  for (const read of [
    async () => ({ done: false, value: new Uint8Array([0xff]) }),
    async () => {
      throw new Error("fixture transport failure");
    },
  ]) {
    let cancels = 0;
    let releases = 0;
    const client = createNativeModelFabricGeneration({
      token,
      authorized: () => true,
      verifyAdmission: async (args) => proof(args),
      now,
      request: async () => ({
        ok: true,
        body: {
          getReader: () => ({
            read,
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
    let timer;
    try {
      await assert.rejects(
        Promise.race([
          client.generate(input),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("NATIVE_GENERATION_CLEANUP_HUNG")),
              2_000,
            );
          }),
        ]),
        /NATIVE_MODEL_FABRIC_NOT_AUTHORIZED/,
      );
      assert.equal(cancels, 1);
      assert.equal(releases, 1);
    } finally {
      clearTimeout(timer);
    }
  }
});
