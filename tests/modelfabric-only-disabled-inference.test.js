import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDispatcher } from "../src/tools.js";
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

test("default dispatcher keeps retired inference endpoints disabled without network access", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-retired-inference-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projectRoot = path.join(root, "project");
  fs.mkdirSync(projectRoot);
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw Error("UNEXPECTED_NETWORK_ACCESS");
  });
  const dispatch = createDispatcher(
    {
      id: "d1",
      stateDir: path.join(root, "state"),
      projects: [
        {
          id: "p1",
          root: projectRoot,
          writable: true,
          gates: {},
          commands: {},
        },
      ],
    },
    { maxConcurrent: 1 },
    () => ({
      features: ["read", "execute"],
      limits: { concurrent_jobs: 1 },
    }),
  );
  const scope = { device: "d1", project: "p1" };
  for (const name of ["local_model_status", "freellmapi_status"]) {
    const status = await dispatch(name, scope, ["read"]);
    assert.equal(status.available, false);
    assert.equal(status.reason, "MODELFABRIC_ONLY_INFERENCE_REQUIRED");
  }
  const args = { ...scope, prompt: "fixture", localProcessingApproved: true };
  await assert.rejects(
    dispatch("local_model_generate", { ...args, model: "tiny:1b" }, [
      "execute",
    ]),
    /MODELFABRIC_ONLY_INFERENCE_REQUIRED/,
  );
  await assert.rejects(
    dispatch(
      "freellmapi_generate",
      { ...args, upstreamCloudApproved: true },
      ["execute"],
    ),
    /MODELFABRIC_ONLY_INFERENCE_REQUIRED/,
  );
  assert.equal(fetch.mock.callCount(), 0);
});
