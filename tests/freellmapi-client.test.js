import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createFreeLlmApiClient } from "../src/freellmapi-client.js";
const ready = (id) => ({ id, available: true, execution_status: "ready" });
import { CodeBridgeError, publicError } from "../src/errors.js";

const KEY = "freellma-test-key-0001";
const verifiedProof = ({ chain, observedAtEpochMs }) => ({
  source: "authenticated_provider_billing_and_route_binding",
  chain,
  routeBindingVerified: true,
  accountNoChargeVerified: true,
  noPaidFallback: true,
  inputPriceUsdPerToken: 0,
  outputPriceUsdPerToken: 0,
  requestsRemaining: 2,
  observedAtEpochMs,
  expiresAtEpochMs: observedAtEpochMs + 30000,
});

function fake(handler) {
  return createFreeLlmApiClient({
    apiKey: KEY,
    verifyZeroCostChain: verifiedProof,
    approvedFreeChains: ["auto:default", "auto:code"],
    request: async (r) => handler(r),
  });
}

test("requires a configured key and a sane port", () => {
  assert.throws(() => createFreeLlmApiClient({ apiKey: undefined }), {
    message: "FREELLMAPI_KEY_NOT_CONFIGURED",
  });
  assert.throws(() => createFreeLlmApiClient({ apiKey: KEY, port: 80 }), {
    message: "FREELLMAPI_INVALID_PORT",
  });
});

test("missing FreeLLMAPI key exposes only the stable typed MCP blocker", () => {
  let actual;
  try {
    createFreeLlmApiClient({ apiKey: "" });
  } catch (error) {
    actual = error;
  }
  assert.ok(actual instanceof CodeBridgeError);
  assert.deepEqual(publicError(actual), {
    error: "FREELLMAPI_KEY_NOT_CONFIGURED",
  });
  assert.deepEqual(
    publicError(
      Object.assign(new Error("private credential path"), {
        code: "FREELLMAPI_KEY_NOT_CONFIGURED",
      }),
    ),
    { error: "INTERNAL_ERROR" },
  );
});

test("generate needs consent, an auto:<chain> name and bounded inputs", async () => {
  const c = fake(() => assert.fail("must not call upstream"));
  const base = {
    prompt: "hi",
    localProcessingApproved: true,
    upstreamCloudApproved: true,
  };
  const bad = (patch, code) =>
    assert.rejects(c.generate({ ...base, ...patch }), { message: code });
  await bad(
    { localProcessingApproved: undefined },
    "FREELLMAPI_CONSENT_REQUIRED",
  );
  await bad(
    { upstreamCloudApproved: undefined },
    "FREELLMAPI_CLOUD_CONSENT_REQUIRED",
  );
  await bad({ chain: "auto:unapproved" }, "FREELLMAPI_CHAIN_NOT_APPROVED");
  await bad({ chain: "gpt-5" }, "FREELLMAPI_CHAIN_NOT_ALLOWED");
  await bad({ chain: "auto:../x" }, "FREELLMAPI_CHAIN_NOT_ALLOWED");
  await bad({ prompt: "" }, "FREELLMAPI_INVALID_PROMPT");
  await bad({ maxTokens: 1 }, "FREELLMAPI_INVALID_MAX_TOKENS");
  await bad({ timeoutSeconds: 500 }, "FREELLMAPI_INVALID_TIMEOUT");
});

test("generate returns untrusted output with unknown upstream billing", async () => {
  let seen;
  const c = fake((r) => {
    seen = r;
    return {
      choices: [{ message: { content: "ok" }, finish_reason: "length" }],
    };
  });
  const out = await c.generate({
    prompt: "hi",
    localProcessingApproved: true,
    upstreamCloudApproved: true,
  });
  assert.equal(seen.path, "/v1/chat/completions");
  assert.equal(seen.body.model, "auto:default");
  assert.equal(seen.body.max_tokens, 256);
  assert.equal(out.response, "ok");
  assert.equal(out.hitTokenLimit, true);
  assert.equal(out.outputIsUntrusted, true);
  assert.equal(out.paidInference, null);
  assert.equal(out.cloudFallback, null);
  assert.equal(out.billingVerified, false);
  assert.equal(out.upstreamProviderVerified, false);
  assert.equal(out.writesApplied, false);
});

test("status lists only auto chains and never echoes the key", async () => {
  const c = fake(() => ({
    data: [
      { id: "auto:default" },
      { id: "gpt-oss-20b" },
      { id: "auto:bad name" },
    ],
  }));
  const s = await c.status();
  assert.deepEqual(s.chains, ["auto:default"]);
  assert.equal(s.modelCount, 3);
  assert.equal(s.paidInference, null);
  assert.deepEqual(s.approvedFreeChains, ["auto:default"]);
  assert.ok(!JSON.stringify(s).includes(KEY));
});

test("real HTTP path: loopback only, bearer sent, 429 maps to quota error", async () => {
  let auth;
  const server = http.createServer((req, res) => {
    auth = req.headers.authorization;
    res.statusCode = 429;
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const c = createFreeLlmApiClient({ apiKey: KEY, port });
    await assert.rejects(c.status(), { message: "FREELLMAPI_QUOTA_EXHAUSTED" });
    assert.equal(auth, `Bearer ${KEY}`);
  } finally {
    server.close();
  }
});

import { candidateChains } from "../src/freellmapi-client.js";

test("candidateChains prefers task chains the router really has", () => {
  assert.deepEqual(candidateChains("code", ["auto:default", "auto:code"]), [
    "auto:code",
    "auto:default",
  ]);
  assert.deepEqual(candidateChains("fast", ["auto:default"]), ["auto:default"]);
  assert.deepEqual(candidateChains("reasoning", []), []);
  assert.deepEqual(candidateChains("bogus", ["auto:default"]), [
    "auto:default",
  ]);
});

test("generateRouted routes by task and retries one next chain on quota", async () => {
  const calls = [];
  const c = createFreeLlmApiClient({
    apiKey: KEY,
    verifyZeroCostChain: verifiedProof,
    approvedFreeChains: ["auto:default", "auto:code"],
    request: async (r) => {
      if (r.path === "/v1/models")
        return { data: [ready("auto:default"), ready("auto:code")] };
      calls.push(r.body.model);
      if (r.body.model === "auto:code")
        throw new Error("FREELLMAPI_QUOTA_EXHAUSTED");
      return {
        choices: [{ message: { content: "done" }, finish_reason: "stop" }],
      };
    },
  });
  const out = await c.generateRouted({
    task: "code",
    prompt: "hi",
    localProcessingApproved: true,
    upstreamCloudApproved: true,
  });
  assert.deepEqual(calls, ["auto:code", "auto:default"]);
  assert.equal(out.routing.chosen, "auto:default");
  assert.deepEqual(out.routing.attempts, [
    { chain: "auto:code", outcome: "quota_exhausted" },
  ]);
});

test("generateRouted fails closed when every chain is exhausted or task invalid", async () => {
  const c = createFreeLlmApiClient({
    apiKey: KEY,
    verifyZeroCostChain: verifiedProof,
    approvedFreeChains: ["auto:default", "auto:code"],
    request: async (r) => {
      if (r.path === "/v1/models") return { data: [ready("auto:default")] };
      throw new Error("FREELLMAPI_QUOTA_EXHAUSTED");
    },
  });
  const args = {
    prompt: "hi",
    localProcessingApproved: true,
    upstreamCloudApproved: true,
  };
  await assert.rejects(c.generateRouted(args), {
    message: "FREELLMAPI_QUOTA_EXHAUSTED",
  });
  await assert.rejects(c.generateRouted({ ...args, task: "x" }), {
    message: "FREELLMAPI_INVALID_TASK",
  });
});

test("no fallback, no cloud consent and unapproved chains never send a prompt", async () => {
  const sent = [];
  const client = createFreeLlmApiClient({
    apiKey: KEY,
    verifyZeroCostChain: verifiedProof,
    approvedFreeChains: ["auto:code"],
    request: async (r) => {
      if (r.path === "/v1/models")
        return { data: [ready("auto:default"), ready("auto:code")] };
      sent.push(r.body);
      return { choices: [{ message: { content: "unexpected" } }] };
    },
  });
  await assert.rejects(
    client.generateRouted({
      prompt: "private work",
      localProcessingApproved: true,
    }),
    { message: "FREELLMAPI_CLOUD_CONSENT_REQUIRED" },
  );
  await assert.rejects(
    client.generateRouted({
      task: "general",
      prompt: "private work",
      localProcessingApproved: true,
      upstreamCloudApproved: true,
    }),
    { message: "FREELLMAPI_NO_APPROVED_CHAIN" },
  );
  await assert.rejects(
    client.generateRouted({
      task: "code",
      chain: "auto:default",
      prompt: "private work",
      localProcessingApproved: true,
      upstreamCloudApproved: true,
    }),
    { message: "FREELLMAPI_NO_APPROVED_CHAIN" },
  );
  assert.deepEqual(sent, []);
});

test("no owner-approved chains means no cloud processing", async () => {
  const client = createFreeLlmApiClient({
    apiKey: KEY,
    request: async (r) =>
      r.path === "/v1/models"
        ? { data: [ready("auto:default")] }
        : assert.fail("must never generate"),
  });
  await assert.rejects(
    client.generateRouted({
      prompt: "hello",
      localProcessingApproved: true,
      upstreamCloudApproved: true,
    }),
    { message: "FREELLMAPI_NO_APPROVED_CHAIN" },
  );
});

test("429 fallback shares one bounded timeout across both chains", async () => {
  let clock = 1000000;
  const calls = [];
  const c = createFreeLlmApiClient({
    apiKey: KEY,
    now: () => clock,
    verifyZeroCostChain: verifiedProof,
    approvedFreeChains: ["auto:code", "auto:default"],
    request: async (r) => {
      if (r.path === "/v1/models")
        return { data: [ready("auto:code"), ready("auto:default")] };
      calls.push({ chain: r.body.model, timeoutMs: r.timeoutMs });
      if (calls.length === 1) {
        clock += 20000;
        throw new Error("FREELLMAPI_QUOTA_EXHAUSTED");
      }
      return {
        choices: [{ message: { content: "done" }, finish_reason: "stop" }],
      };
    },
  });
  const out = await c.generateRouted({
    task: "code",
    prompt: "test content",
    timeoutSeconds: 30,
    localProcessingApproved: true,
    upstreamCloudApproved: true,
  });
  assert.equal(out.routing.chosen, "auto:default");
  assert.deepEqual(calls, [
    { chain: "auto:code", timeoutMs: 30000 },
    { chain: "auto:default", timeoutMs: 10000 },
  ]);
});

test("429 after exhausted deadline never sends prompt to another cloud chain", async () => {
  let clock = 1000000;
  const sent = [];
  const c = createFreeLlmApiClient({
    apiKey: KEY,
    now: () => clock,
    verifyZeroCostChain: verifiedProof,
    approvedFreeChains: ["auto:code", "auto:default"],
    request: async (r) => {
      if (r.path === "/v1/models")
        return { data: [ready("auto:code"), ready("auto:default")] };
      sent.push(r.body.model);
      clock += 27000;
      throw new Error("FREELLMAPI_QUOTA_EXHAUSTED");
    },
  });
  await assert.rejects(
    c.generateRouted({
      task: "code",
      prompt: "private text must not be retried",
      timeoutSeconds: 30,
      localProcessingApproved: true,
      upstreamCloudApproved: true,
    }),
    { message: "FREELLMAPI_DEADLINE_EXCEEDED" },
  );
  assert.deepEqual(sent, ["auto:code"]);
});

test("catalog discovery consumes the same generation deadline", async () => {
  let clock = 1000000;
  let promptsSent = 0;
  const c = createFreeLlmApiClient({
    apiKey: KEY,
    now: () => clock,
    verifyZeroCostChain: verifiedProof,
    approvedFreeChains: ["auto:default"],
    request: async (r) => {
      if (r.path === "/v1/models") {
        clock += 27000;
        return { data: [ready("auto:default")] };
      }
      promptsSent += 1;
      return { choices: [{ message: { content: "unreachable" } }] };
    },
  });
  await assert.rejects(
    c.generateRouted({
      prompt: "do not forward after discovery expiry",
      timeoutSeconds: 30,
      localProcessingApproved: true,
      upstreamCloudApproved: true,
    }),
    { message: "FREELLMAPI_DEADLINE_EXCEEDED" },
  );
  assert.equal(promptsSent, 0);
});

test("without independent zero-charge route proof no prompt is sent", async () => {
  const sent = [];
  const client = createFreeLlmApiClient({
    apiKey: KEY,
    approvedFreeChains: ["auto:default"],
    request: async (request) => {
      if (request.path === "/v1/models")
        return { data: [ready("auto:default")] };
      sent.push(request.body);
      return { choices: [{ message: { content: "not allowed" } }] };
    },
  });
  await assert.rejects(
    client.generate({
      prompt: "PRIVATE_SOURCE_SENTINEL",
      localProcessingApproved: true,
      upstreamCloudApproved: true,
    }),
    { message: "FREELLMAPI_ZERO_COST_NOT_ATTESTED" },
  );
  await assert.rejects(
    client.generateRouted({
      prompt: "PRIVATE_SOURCE_SENTINEL",
      localProcessingApproved: true,
      upstreamCloudApproved: true,
    }),
    { message: "FREELLMAPI_ZERO_COST_NOT_ATTESTED" },
  );
  assert.deepEqual(sent, []);
});

test("stale, mismatched or paid route proofs cannot authorize code transmission", async () => {
  const wrong = [
    { chain: "auto:other" },
    { accountNoChargeVerified: false },
    { routeBindingVerified: false },
    { noPaidFallback: false },
    { inputPriceUsdPerToken: 0.01 },
    { outputPriceUsdPerToken: 0.01 },
    { requestsRemaining: 0 },
    { source: "user_claim" },
    { expiresAtEpochMs: 0 },
    { observedAtEpochMs: 0 },
  ];
  for (const patch of wrong) {
    let sent = false;
    const client = createFreeLlmApiClient({
      apiKey: KEY,
      approvedFreeChains: ["auto:default"],
      verifyZeroCostChain: (args) => ({ ...verifiedProof(args), ...patch }),
      request: async () => {
        sent = true;
        throw new Error("unexpected network");
      },
    });
    await assert.rejects(
      client.generate({
        prompt: "private-code",
        localProcessingApproved: true,
        upstreamCloudApproved: true,
      }),
      { message: "FREELLMAPI_ZERO_COST_NOT_ATTESTED" },
    );
    assert.equal(sent, false);
  }
});

test("read-only no-charge route admission never sends prompt and requires exact trusted proof", async () => {
  let network = 0;
  const ready = fake(() => {
    network++;
    throw new Error("UNEXPECTED_PROVIDER_REQUEST");
  });
  assert.deepEqual(await ready.checkZeroCostChain({ chain: "auto:code" }), {
    admitted: true,
    chain: "auto:code",
  });
  assert.equal(network, 0);
  await assert.rejects(ready.checkZeroCostChain({ chain: "auto:unapproved" }), {
    message: "FREELLMAPI_CHAIN_NOT_APPROVED",
  });
  const closed = createFreeLlmApiClient({
    apiKey: KEY,
    approvedFreeChains: ["auto:code"],
    request: async () => {
      network++;
      throw new Error("UNEXPECTED_PROVIDER_REQUEST");
    },
  });
  await assert.rejects(closed.checkZeroCostChain({ chain: "auto:code" }), {
    message: "FREELLMAPI_ZERO_COST_NOT_ATTESTED",
  });
  assert.equal(network, 0);
});

test("failures carry the stable reason as .code so the MCP layer does not report INTERNAL_ERROR", async () => {
  assert.throws(
    () => createFreeLlmApiClient({ apiKey: "short" }),
    (error) => error.code === "FREELLMAPI_KEY_NOT_CONFIGURED",
  );
  const client = createFreeLlmApiClient({
    apiKey: "abcdefgh12345",
    request: async () => {
      const error = new Error("FREELLMAPI_QUOTA_EXHAUSTED");
      error.code = "FREELLMAPI_QUOTA_EXHAUSTED";
      throw error;
    },
  });
  await assert.rejects(
    () => client.status(),
    (error) => error.code === "FREELLMAPI_QUOTA_EXHAUSTED",
  );
});

test("catalog() returns strictly validated live rows and rejects malformed catalogs", async () => {
  const rows = [
    { id: "auto" },
    { id: "m1", available: true, execution_status: "ready" },
  ];
  const ok = fake(async (r) => {
    assert.equal(r.method, "GET");
    assert.equal(r.path, "/v1/models");
    return { data: rows };
  });
  assert.deepEqual((await ok.catalog()).data, rows);
  for (const bad of [
    {},
    { data: "x" },
    { data: [null] },
    { data: [{ id: 1 }] },
  ])
    await assert.rejects(
      fake(async () => bad).catalog(),
      /FREELLMAPI_BAD_RESPONSE/,
    );
});

test("billing attestation consumes the remaining transport budget", async () => {
  let clock = 1000000;
  const calls = [];
  const client = createFreeLlmApiClient({
    apiKey: KEY,
    now: () => clock,
    approvedFreeChains: ["auto:default"],
    verifyZeroCostChain: async (args) => {
      clock += 17000;
      return verifiedProof(args);
    },
    request: async (r) => {
      if (r.path === "/v1/models") {
        clock += 1000;
        return { data: [ready("auto:default")] };
      }
      calls.push(r.timeoutMs);
      return {
        choices: [{ message: { content: "done" }, finish_reason: "stop" }],
      };
    },
  });
  await client.generateRouted({
    prompt: "synthetic",
    timeoutSeconds: 30,
    localProcessingApproved: true,
    upstreamCloudApproved: true,
  });
  assert.deepEqual(calls, [12000]);
});

test("expired billing lookup cannot initiate a provider POST", async () => {
  let clock = 1000000;
  let posts = 0;
  const client = createFreeLlmApiClient({
    apiKey: KEY,
    now: () => clock,
    approvedFreeChains: ["auto:default"],
    verifyZeroCostChain: async (args) => {
      clock += 6000;
      return verifiedProof(args);
    },
    request: async () => {
      posts++;
      throw new Error("POST_NOT_ALLOWED");
    },
  });
  await assert.rejects(
    client.generate({
      prompt: "synthetic",
      timeoutSeconds: 5,
      localProcessingApproved: true,
      upstreamCloudApproved: true,
    }),
    { message: "FREELLMAPI_DEADLINE_EXCEEDED" },
  );
  assert.equal(posts, 0);
});
