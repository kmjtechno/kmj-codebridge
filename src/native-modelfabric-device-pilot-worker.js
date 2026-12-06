// Internal worker adapter for an explicitly enrolled, exact-body native pilot.
// A locally eligible pilot is not a verified available model or inference proof.
import {
  createNativeDevicePilot,
  nativeDevicePilotScope,
} from "./native-modelfabric-device-pilot.js";
import { nativeCloudCodingReceipt } from "./model-attribution.js";

export function nativeDevicePilotConfigApproved(config) {
  const pilot = config?.nativeDevicePilot;
  if (
    !pilot ||
    typeof pilot !== "object" ||
    Array.isArray(pilot) ||
    Object.keys(pilot).sort().join(",") !==
      "bodySha256,head,recipe,scopeDigest" ||
    config.nativeTokenEnv !== undefined ||
    typeof pilot.recipe !== "string" ||
    !/^[A-Za-z0-9_-]{1,40}$/.test(pilot.recipe) ||
    typeof pilot.head !== "string" ||
    !/^[a-f0-9]{40}$/.test(pilot.head) ||
    typeof pilot.bodySha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(pilot.bodySha256) ||
    typeof pilot.scopeDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(pilot.scopeDigest)
  )
    return false;
  return (
    config.recipes != null &&
    Object.keys(config.recipes).length === 1 &&
    Object.hasOwn(config.recipes, pilot.recipe) &&
    config.recipes[pilot.recipe]?.approvedSourceHead === pilot.head
  );
}

export function nativeDevicePilotEnrollmentMatches(agent, project) {
  const config = project?.autopilotCodingWorker;
  if (!nativeDevicePilotConfigApproved(config)) return false;
  try {
    const gateway = new URL(agent.gateway);
    const pilot = config.nativeDevicePilot;
    return (
      gateway.origin === "https://kmjtechno.com" &&
      !gateway.username &&
      !gateway.password &&
      !gateway.search &&
      !gateway.hash &&
      nativeDevicePilotScope({
        tenant: agent.tenant,
        device: agent.id,
        project: project.id,
        head: pilot.head,
        bodySha256: pilot.bodySha256,
      }) === pilot.scopeDigest
    );
  } catch {
    return false;
  }
}

export function nativeDevicePilotBody(prompt, maxTokens) {
  return JSON.stringify({
    model: "modelfabric-auto",
    messages: [{ role: "user", content: prompt }],
    max_tokens: maxTokens,
    stream: false,
  });
}

export function createNativeDevicePilotWorkerModel({
  agent,
  project,
  deviceCredential,
  authorized = () => false,
  request = globalThis.fetch,
  now = Date.now,
} = {}) {
  const config = project?.autopilotCodingWorker;
  const enrollment = config?.nativeDevicePilot;
  const fingerprint = JSON.stringify(enrollment);
  const approved = () => {
    try {
      return (
        authorized() === true &&
        project.writable === true &&
        project.autopilotCodingWorker === config &&
        JSON.stringify(config.nativeDevicePilot) === fingerprint &&
        nativeDevicePilotEnrollmentMatches(agent, project) &&
        config.enabled === true &&
        config.inferenceRoute === "native-verified-free-cloud-only" &&
        config.nativeModelFabricApproved === true &&
        config.cloudSourceTransferApproved === true &&
        config.localProcessingApproved !== true &&
        config.cloudProxyApproved !== true &&
        config.model === "modelfabric-auto"
      );
    } catch {
      return false;
    }
  };
  const pilot = createNativeDevicePilot({
    tenant: agent?.tenant,
    device: agent?.id,
    project: project?.id,
    head: enrollment?.head,
    bodySha256: enrollment?.bodySha256,
    scopeDigest: enrollment?.scopeDigest,
    deviceCredential,
    authorized: approved,
    request,
    now,
  });

  function readiness() {
    const state = pilot.status();
    if (
      state === "NOT_PROVISIONED" ||
      state === "CREDENTIAL_READY_NOT_INFERENCE_ADMITTED"
    )
      return "PILOT_ELIGIBLE_NOT_ADMITTED";
    if (state === "EXCHANGE_COOLDOWN") return "PILOT_EXCHANGE_COOLDOWN";
    if (state === "PILOT_ATTEMPT_CONSUMED" || state === "BUSY") return state;
    return "NOT_AUTHORIZED";
  }

  return {
    readiness,
    async status() {
      const state = readiness();
      return {
        available: false,
        models: [],
        activeRequest: state === "BUSY",
        exactPilotEligible: state === "PILOT_ELIGIBLE_NOT_ADMITTED",
      };
    },
    async generate(input) {
      const allowed = () => {
        try {
          return (
            approved() &&
            typeof input?.authorizeRequest === "function" &&
            input.authorizeRequest() === true &&
            input.expectedHead === enrollment.head &&
            input.recipeName === enrollment.recipe &&
            input.model === "modelfabric-auto" &&
            input.maxTokens === config.maxTokens &&
            input.timeoutSeconds === config.timeoutSeconds
          );
        } catch {
          return false;
        }
      };
      if (!allowed()) throw new Error("NATIVE_DEVICE_PILOT_NOT_AUTHORIZED");
      const result = await pilot.dispatch({
        rawBody: nativeDevicePilotBody(input.prompt, input.maxTokens),
        authorizeRequest: allowed,
        timeoutSeconds: input.timeoutSeconds,
      });
      return { ...result, modelUsage: nativeCloudCodingReceipt() };
    },
  };
}
