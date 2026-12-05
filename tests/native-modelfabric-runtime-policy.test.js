import test from "node:test";
import assert from "node:assert/strict";
import { modelFabricOnlyCodingProjects } from "../src/native-modelfabric-runtime-policy.js";

const native = {
  enabled: true,
  inferenceRoute: "native-verified-free-cloud-only",
  nativeModelFabricApproved: true,
  cloudSourceTransferApproved: true,
  cloudProxyApproved: false,
  localProcessingApproved: false,
  model: "modelfabric-auto",
  nativeTokenEnv: "CODEBRIDGE_KMJ_MODELFABRIC_TOKEN",
};

test("actual agent coding projects admit only native ModelFabric", () => {
  const projects = [
    { id: "native", writable: true, autopilotCodingWorker: { ...native } },
    {
      id: "local",
      writable: true,
      autopilotCodingWorker: {
        enabled: true,
        localProcessingApproved: true,
        model: "qwen3:4b",
      },
    },
    {
      id: "legacy-cloud",
      writable: true,
      autopilotCodingWorker: {
        enabled: true,
        inferenceRoute: "verified-free-cloud-only",
        cloudProxyApproved: true,
        cloudSourceTransferApproved: true,
        model: "auto:coder",
      },
    },
    {
      id: "no-private-consent",
      writable: true,
      autopilotCodingWorker: { ...native, cloudSourceTransferApproved: false },
    },
    {
      id: "no-native-grant",
      writable: true,
      autopilotCodingWorker: { ...native, nativeModelFabricApproved: false },
    },
    { id: "read-only", writable: false, autopilotCodingWorker: { ...native } },
    {
      id: "local-fallback",
      writable: true,
      autopilotCodingWorker: { ...native, localProcessingApproved: true },
    },
  ];
  assert.deepEqual(
    modelFabricOnlyCodingProjects(projects).map((project) => project.id),
    ["native"],
  );
  assert.deepEqual(modelFabricOnlyCodingProjects(null), []);
});

test("no provider route is admitted when missing scoped token variable or approved model", () => {
  for (const changes of [
    { nativeTokenEnv: "OPENROUTER_API_KEY" },
    { nativeTokenEnv: "" },
    { model: "qwen3:4b" },
    { cloudProxyApproved: true },
    { enabled: false },
  ]) {
    assert.deepEqual(
      modelFabricOnlyCodingProjects([
        {
          id: "blocked",
          writable: true,
          autopilotCodingWorker: { ...native, ...changes },
        },
      ]),
      [],
    );
  }
});
