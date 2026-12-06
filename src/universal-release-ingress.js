// Default-off, owner-scoped release intent ingress. An intent never grants
// production authority. The independent enrolled release adapter remains the
// only place that may validate release evidence, sign or activate production.
import { createHash } from "node:crypto";
import { z } from "zod";
import { fail, CodeBridgeError } from "./errors.js";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const target = z.enum(["codebridge", "main-platform"]);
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
});

export const releaseIntentIngressSchema = z.strictObject({
  tenant: id,
  ownerSubject: z.string().min(1).max(256),
  stateDir: z.string().min(1).max(512),
  allowedTargets: z
    .array(target)
    .min(1)
    .max(2)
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
