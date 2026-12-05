import { isDeepStrictEqual } from "node:util";
import { agentSchema } from "./config.js";
import { planNativeCodingPilot } from "./native-coding-pilot-plan.js";
import { createNativeModelFabricWorkerModel } from "./native-modelfabric-worker-model.js";

// Prepare a candidate in memory only. Callers must validate against the
// signed runtime schema and use the protected operator installation path.
// Never serialize the candidate into a tool response or diagnostic log.
export function stageDisabledNativePilot(config, scope) {
  const plan = planNativeCodingPilot(scope);
  if (plan.status !== "PROPOSAL_ONLY_NOT_ACTIVATED")
    return { status: plan.status };
  const matches = Array.isArray(config?.projects)
    ? config.projects.filter((project) => project?.id === plan.project)
    : [];
  if (matches.length !== 1 || matches[0].writable !== true)
    return { status: "EXACT_WRITABLE_PROJECT_REQUIRED" };

  const project = matches[0];
  if (
    project.gates !== undefined &&
    (!project.gates ||
      typeof project.gates !== "object" ||
      Array.isArray(project.gates))
  )
    return { status: "GATES_INVALID" };

  if (
    (Object.hasOwn(project, "autopilotCodingWorker") &&
      !isDeepStrictEqual(project.autopilotCodingWorker, plan.worker)) ||
    (Object.hasOwn(project.gates ?? {}, plan.gateName) &&
      !isDeepStrictEqual(project.gates[plan.gateName], plan.gate))
  )
    return { status: "EXISTING_CODING_CONFIG_REVIEW_REQUIRED" };

  let candidate;
  try {
    candidate = structuredClone(config);
  } catch {
    return { status: "CONFIG_SCHEMA_VALIDATION_FAILED" };
  }
  const target = candidate.projects.find((item) => item.id === plan.project);
  target.gates ??= {};
  target.gates[plan.gateName] = plan.gate;
  target.autopilotCodingWorker = plan.worker;

  // Validate the whole candidate, but preserve the untransformed raw config.
  // Never return validation issues, which may contain private config data.
  try {
    if (!agentSchema.safeParse(candidate).success)
      return { status: "CONFIG_SCHEMA_VALIDATION_FAILED" };
  } catch {
    return { status: "CONFIG_SCHEMA_VALIDATION_FAILED" };
  }

  return {
    status: "DISABLED_CANDIDATE_ONLY",
    changed: !isDeepStrictEqual(config, candidate),
    candidate,
  };
}

// Owner-operated configuration preparation only. The native model performs
// a fresh authenticated GET against the fixed first-party endpoint. A route
// count or a caller-provided claim of free quota is not admission evidence.
// The returned candidate contains the original private configuration and
// must remain in the protected owner process. No live configuration, token
// installation, service restart, worktree creation or generation occurs here.
export async function stageAdmittedNativePilot(
  config,
  scope,
  { token, request = globalThis.fetch, now = Date.now } = {},
) {
  const plan = planNativeCodingPilot(scope);
  if (plan.status !== "PROPOSAL_ONLY_NOT_ACTIVATED")
    return { status: plan.status };
  const approvedGate = { ...plan.gate, autopilotCodingSafe: true };
  if (
    config?.id !== "kmj-codebridge-elite" ||
    scope?.ownerApprovedDevice !== config.id ||
    scope.ownerApprovedProject !== plan.project ||
    scope.privateSourceTransferApproved !== true ||
    !isDeepStrictEqual(scope.ownerApprovedSourceScope, plan.sourceScope) ||
    !isDeepStrictEqual(scope.ownerApprovedGate, approvedGate)
  )
    return { status: "EXACT_NATIVE_PILOT_APPROVAL_REQUIRED" };

  const staged = stageDisabledNativePilot(config, scope);
  if (staged.status !== "DISABLED_CANDIDATE_ONLY") return staged;
  if (
    typeof token !== "string" ||
    token.length !== 54 ||
    !/^kmjmf_[A-Za-z0-9]{48}$/.test(token)
  )
    return { status: "SCOPED_TOKEN_NOT_CONFIGURED" };

  // Prepare and schema-check the enabled candidate before any network
  // request. Preserve all unrelated project settings and enrollment bytes.
  const candidate = staged.candidate;
  const target = candidate.projects.find((p) => p.id === plan.project);
  target.gates[plan.gateName] = approvedGate;
  Object.assign(target.autopilotCodingWorker, {
    enabled: true,
    nativeModelFabricApproved: true,
    cloudSourceTransferApproved: true,
  });
  try {
    if (!agentSchema.safeParse(candidate).success)
      return { status: "CONFIG_SCHEMA_VALIDATION_FAILED" };
  } catch {
    return { status: "CONFIG_SCHEMA_VALIDATION_FAILED" };
  }

  let original, consent;
  try {
    original = structuredClone(config);
    consent = structuredClone(scope);
  } catch {
    return { status: "CONFIG_SCHEMA_VALIDATION_FAILED" };
  }
  const approved = () =>
    isDeepStrictEqual(config, original) && isDeepStrictEqual(scope, consent);
  try {
    const model = createNativeModelFabricWorkerModel({
      token,
      authorized: approved,
      now,
      request: (url, options) => {
        if (
          url !== "https://kmjtechno.com/api/modelfabric/v1/models" ||
          options.method !== "GET" ||
          options.body !== undefined
        )
          throw new Error("READONLY_ADMISSION_ONLY");
        return request(url, options);
      },
    });
    const observed = await model.status();
    if (!approved()) return { status: "NATIVE_PILOT_PREIMAGE_CHANGED" };
    if (
      observed.available !== true ||
      model.readiness() !== "FREE_ADMISSION_CACHED"
    )
      return { status: "FREE_ADMISSION_NOT_VERIFIED" };
    return {
      status: "ADMITTED_CANDIDATE_ONLY",
      expectedHead: plan.expectedHead,
      candidate,
    };
  } catch {
    return { status: "FREE_ADMISSION_NOT_VERIFIED" };
  }
}
