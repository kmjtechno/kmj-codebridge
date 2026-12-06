import test from "node:test";
import assert from "node:assert/strict";
import {
  createDisabledLocalModel,
  createDisabledLegacyRouter,
} from "../src/modelfabric-only-disabled-inference.js";

test("retired Ollama adapter never reports availability or generates", async () => {
  const model = createDisabledLocalModel();
  const status = await model.status();
  assert.equal(status.available, false);
  assert.deepEqual(status.models, []);
  await assert.rejects(
    model.generate({ model: "qwen3:4b", prompt: "do not send" }),
    /MODELFABRIC_ONLY_INFERENCE_REQUIRED/,
  );
});

test("retired FreeLLMAPI adapter never contacts or selects providers", async () => {
  const router = createDisabledLegacyRouter();
  assert.equal((await router.status()).available, false);
  assert.deepEqual(await router.catalog(), []);
  await assert.rejects(
    router.generateRouted({ prompt: "do not send" }),
    /MODELFABRIC_ONLY_INFERENCE_REQUIRED/,
  );
});
