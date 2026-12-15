// Default-off, owner-scoped release intent ingress. An intent never grants
// production authority. The independent enrolled release adapter remains the
// only place that may validate release evidence, sign or activate production.
import { createHash } from "node:crypto";
import { z } from "zod";
import { fail, CodeBridgeError } from "./errors.js";
import { runFixedPrepareStep } from "./main-platform-fixed-prepare.js";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const target = z.enum(["codebridge", "main-platform", "mail-engine"]);
const requestInput = {
  requestKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
  projectId: target,
  mode: z.enum(["one-click", "automatic", "scheduled"]),
  notBefore: z.number().int().positive().nullable(),
};
const requestSchema = z.strictObject(requestInput);
const statusInput = {
  projectId: target,
  requestKey: requestInput.requestKey,
};
const statusSchema = z.strictObject(statusInput);
const mainPlatformPrepareSchema = z.strictObject({
  candidateSha: z
    .string()
    .length(40)
    .regex(/^[a-f0-9]{40}$/),
  expectedLiveRelease: z
    .string()
    .length(21)
    .regex(/^platform-[a-f0-9]{12}$/),
});

// Only these known product/device bindings participate in this pilot. No
// caller-supplied repository, device, path, command or privilege mapping.
const scopes = Object.freeze({
  codebridge: Object.freeze({
    device: "kmj-codebridge-elite",
    project: "kmj-codebridge",
  }),
  "main-platform": Object.freeze({
    device: "kmj-elite-main-platform",
    project: "kmj-main-platform",
  }),
  "mail-engine": Object.freeze({
    device: "kmj-mail-engine-kmj-elite",
    project: "kmj-mail-engine",
  }),
});

export const releaseIntentIngressSchema = z.strictObject({
  tenant: id,
  ownerSubject: z.string().min(1).max(256),
  stateDir: z.string().min(1).max(512),
  enableExactDispatch: z.boolean().optional().default(false),
  enableMainPlatformPrepare: z.boolean().optional().default(false),
  allowedTargets: z
    .array(target)
    .min(1)
    .max(3)
    .refine((items) => new Set(items).size === items.length),
});

export const releaseRequestDefinitions = Object.freeze({
  release_request: {
    title: "Record an exact-source release request",
    description:
      "Owner-enrolled CodeBridge release-intent pilot. Record a durable request for an authorized project using the server-observed exact source revision. Does not sign, deploy, schedule a worker or report a release as live. The existing owner-controlled release adapter must independently authorize and execute it.",
    access: "write",
    input: requestInput,
  },
  release_one_click: {
    title: "One-click owner-reviewed exact V3 release",
    description:
      "For an explicitly enrolled owner tenant only: record a server-observed current-main SHA and request the fixed, pinned ELITE V3 controller. Requires the owner's explicit project-scoped execute grant and nonprivileged ledger. Accepted does not mean signed, published or LIVE. No direct root shell or caller-selected target.",
    access: "execute",
    input: requestInput,
  },
  release_status: {
    title: "Read a scoped release request receipt",
    description:
      "Read the owner's existing exact-source release intent receipt. No storage initialization, deployment claim, signing or live runtime verification.",
    access: "read",
    input: statusInput,
  },
});

async function recordIntent(stateDir, request, context, observation, now) {
  // Do not load SQLite or create a ledger on gateways without this opt-in.
  const { UniversalReleaseIntentStore } =
    await import("./universal-release-intent-store.js");
  const store = new UniversalReleaseIntentStore(stateDir);
  try {
    return store.record(request, context, observation, now);
  } finally {
    store.close();
  }
}

async function lookupIntent(stateDir, requestKey, projectId, context) {
  const { readReleaseIntent } =
    await import("./universal-release-intent-store.js");
  return readReleaseIntent(stateDir, requestKey, projectId, context);
}

export function createReleaseIntentIngress({
  config,
  authorize,
  observeSource,
  persist = recordIntent,
  lookup = lookupIntent,
  dispatchExact = null,
  mainPlatformPrepareAdapter = null,
  now = Date.now,
}) {
  const settings = releaseIntentIngressSchema.parse(config);

  function contextFor(user, projectId, requireWrite = true) {
    const scope = scopes[projectId];
    if (
      !scope ||
      !settings.allowedTargets.includes(projectId) ||
      user?.dynamic !== true ||
      user.subject !== settings.ownerSubject ||
      !Array.isArray(user.memberships) ||
      !Array.isArray(user.grantedScopes) ||
      !user.grantedScopes.includes("codebridge:read") ||
      (requireWrite && !user.grantedScopes.includes("codebridge:write"))
    )
      fail("RELEASE_INGRESS_SCOPE_DENIED");
    const memberships = user.memberships.filter(
      (entry) => entry.tenant === settings.tenant,
    );
    const membership = memberships[0];
    // Dynamic all-device fallback is insufficient for a release request.
    // Require an explicit project grant in this exact tenant.
    if (
      memberships.length !== 1 ||
      !membership.permissions?.includes("read") ||
      (requireWrite && !membership.permissions?.includes("write")) ||
      !membership.devices ||
      !Object.hasOwn(membership.devices, scope.device) ||
      !Array.isArray(membership.devices[scope.device]) ||
      !membership.devices[scope.device].includes(scope.project)
    )
      fail("RELEASE_INGRESS_SCOPE_DENIED");
    const readable = authorize(user, scope, "read");
    const writable = requireWrite ? authorize(user, scope, "write") : readable;
    if (
      readable !== writable ||
      readable?.tenant !== settings.tenant ||
      readable?.id !== scope.device
    )
      fail("RELEASE_INGRESS_SCOPE_DENIED");
    return {
      origin: "codebridge-mcp",
      subjectId: createHash("sha256")
        .update(JSON.stringify([settings.tenant, settings.ownerSubject]))
        .digest("hex"),
      allowedProjectIds: [projectId],
    };
  }

  async function requestRelease(user, input) {
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) fail("RELEASE_INTENT_REQUEST_INVALID");
    const request = parsed.data;
    // Mail has an intent-only binding, not an enrolled deployment adapter.
    // Do not accept a standing-policy or scheduled Mail release request.
    if (request.projectId === "mail-engine" && request.mode !== "one-click")
      fail("RELEASE_INTENT_ADAPTER_UNAVAILABLE");
    contextFor(user, request.projectId);
    const observation = await observeSource(request.projectId);
    const context = contextFor(user, request.projectId);
    try {
      return await persist(
        settings.stateDir,
        request,
        context,
        observation,
        now(),
      );
    } catch (error) {
      if (error instanceof CodeBridgeError) throw error;
      if (/^RELEASE_(?:INTENT|LEDGER)_[A-Z_]{1,64}$/.test(error?.message ?? ""))
        fail(error.message);
      fail("RELEASE_REQUEST_STORAGE_UNVERIFIED");
    }
  }

  requestRelease.startOneClick = async (user, input) => {
    if (
      settings.enableExactDispatch !== true ||
      typeof dispatchExact !== "function"
    )
      fail("RELEASE_EXACT_DISPATCH_NOT_ENROLLED");
    const parsed = requestSchema.safeParse(input);
    if (
      !parsed.success ||
      parsed.data.projectId !== "codebridge" ||
      parsed.data.mode !== "one-click" ||
      parsed.data.notBefore !== null
    )
      fail("RELEASE_EXACT_REQUEST_UNSUPPORTED");
    const scope = scopes.codebridge;
    contextFor(user, "codebridge");
    const executor = authorize(user, scope, "execute");
    if (executor?.id !== scope.device || executor.tenant !== settings.tenant)
      fail("RELEASE_EXACT_EXECUTE_SCOPE_DENIED");
    const recorded = await requestRelease(user, parsed.data);
    // The complete owner scope must still hold after the asynchronous
    // source observation and durable write, immediately before dispatch.
    // A retained execute grant alone cannot replace revoked owner read/write
    // or explicit project membership.
    contextFor(user, "codebridge");
    const refreshed = authorize(user, scope, "execute");
    if (
      refreshed !== executor ||
      refreshed?.id !== scope.device ||
      refreshed.tenant !== settings.tenant
    )
      fail("RELEASE_EXACT_EXECUTE_SCOPE_DENIED");
    const revision = recorded?.intent?.revision;
    if (typeof revision !== "string" || !/^[a-f0-9]{40}$/.test(revision))
      fail("RELEASE_EXACT_SOURCE_UNVERIFIED");
    let outcome;
    try {
      outcome = await dispatchExact(user, revision);
    } catch {
      fail("RELEASE_EXACT_DISPATCH_UNVERIFIED");
    }
    if (
      outcome?.accepted !== true ||
      outcome.revision !== revision ||
      outcome.execution !== "REQUEST_ACK_ONLY" ||
      outcome.liveStatus !== "UNVERIFIED"
    )
      fail("RELEASE_EXACT_DISPATCH_UNVERIFIED");
    return {
      ...recorded,
      dispatch: "ACKNOWLEDGED_NOT_LIVE",
      authorization: "EXISTING_PROTECTED_POLICY_REQUIRED",
      execution: "REQUEST_SENT_NOT_VERIFIED",
      liveStatus: "UNVERIFIED",
    };
  };

  // Internal source candidate only: intentionally absent from public tool
  // definitions and gateway routing until the fixed root adapter is enrolled.
  // This does not widen the existing CodeBridge-only exact V3 dispatch.
  requestRelease.prepareMainPlatform = async (user, input) => {
    if (
      settings.enableMainPlatformPrepare !== true ||
      typeof mainPlatformPrepareAdapter?.readEvidence !== "function" ||
      typeof mainPlatformPrepareAdapter?.reserve !== "function" ||
      typeof mainPlatformPrepareAdapter?.deployApprovedStaging !== "function"
    )
      fail("MAIN_PLATFORM_PREPARE_NOT_ENROLLED");
    const parsed = mainPlatformPrepareSchema.safeParse(input);
    if (!parsed.success) fail("MAIN_PLATFORM_PREPARE_REQUEST_INVALID");
    const request = Object.freeze(parsed.data);
    const scope = scopes["main-platform"];
    const requireOwner = () => {
      contextFor(user, "main-platform");
      const membership = user.memberships.find(
        (entry) => entry.tenant === settings.tenant,
      );
      if (
        !user.grantedScopes.includes("codebridge:execute") ||
        !membership.permissions?.includes("execute")
      )
        fail("MAIN_PLATFORM_PREPARE_EXECUTE_SCOPE_DENIED");
      const executor = authorize(user, scope, "execute");
      if (executor?.id !== scope.device || executor.tenant !== settings.tenant)
        fail("MAIN_PLATFORM_PREPARE_EXECUTE_SCOPE_DENIED");
      return executor;
    };
    const original = requireOwner();
    const adapter = mainPlatformPrepareAdapter;
    let approvalDigest;
    const result = await runFixedPrepareStep(request, {
      authorize: async () => {
        try {
          return requireOwner() === original;
        } catch {
          return false;
        }
      },
      readEvidence: async () => {
        // Observe root-owned evidence afresh; this is never caller data.
        const evidence = await adapter.readEvidence(scope, request);
        const digest = evidence?.staging?.approvalDigest;
        if (
          typeof digest !== "string" ||
          digest.length !== 64 ||
          !/^[a-f0-9]{64}$/.test(digest) ||
          (approvalDigest !== undefined && approvalDigest !== digest)
        )
          return null;
        approvalDigest = digest;
        return evidence;
      },
      now,
      reserve: (record) => adapter.reserve(scope, record, approvalDigest),
      deployApprovedStaging: async (fixed, record) => {
        // The enrolled root adapter must independently check the exact
        // digest and reservation in the fixed runner transaction. Never
        // substitute the legacy unbound staging deploy or receipt RPC.
        const ack = await adapter.deployApprovedStaging(
          scope,
          fixed,
          record,
          approvalDigest,
        );
        return {
          accepted:
            ack?.accepted === true &&
            ack.approvedSha === record.candidateSha &&
            ack.expectedStagingSha === record.expectedStagingSha &&
            ack.expectedLiveRelease === record.expectedLiveRelease &&
            ack.approvalDigest === approvalDigest &&
            ack.deploymentVerified === false &&
            ack.productionActivation === false,
        };
      },
    });
    return { ...result, liveStatus: "UNVERIFIED" };
  };

  requestRelease.readStatus = async (user, input) => {
    const parsed = statusSchema.safeParse(input);
    if (!parsed.success) fail("RELEASE_INTENT_REQUEST_INVALID");
    const { projectId, requestKey } = parsed.data;
    const context = contextFor(user, projectId, false);
    try {
      return await lookup(settings.stateDir, requestKey, projectId, context);
    } catch (error) {
      if (error instanceof CodeBridgeError) throw error;
      if (/^RELEASE_(?:INTENT|LEDGER)_[A-Z_]{1,64}$/.test(error?.message ?? ""))
        fail(error.message);
      fail("RELEASE_REQUEST_STORAGE_UNVERIFIED");
    }
  };
  return requestRelease;
}
