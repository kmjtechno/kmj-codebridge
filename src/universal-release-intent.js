// Pure request contract for future authenticated CodeBridge/Mission Control
// and Super Admin ingress. This is NOT an authentication implementation,
// persistent queue, signer, release executor, or deployment authority.
import { createHash } from "node:crypto";
import { UNIVERSAL_RELEASE_PROJECTS } from "./universal-release-plan.js";

const SHA = /^[a-f0-9]{40}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const MAX_AGE_MS = 60_000;
const MAX_SCHEDULE_MS = 30 * 86_400_000;
const origins = new Set(["codebridge-mcp", "mission-control", "super-admin"]);
const modes = new Set(["one-click", "automatic", "scheduled"]);
const projects = new Map(UNIVERSAL_RELEASE_PROJECTS.map((p) => [p.id, p]));

function exact(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function validKey(value) {
  return typeof value === "string" && KEY.test(value);
}

function validTime(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function requireIntent(ok, reason) {
  if (!ok) throw Error(reason);
}

// The caller must derive context from server-side authentication and scope,
// and observation from a fixed-repository, server-side current ref read.
// Never deserialize either from an MCP/HTTP request. A shaped context is
// not proof of auth. The actual gateway binding must be reviewed separately.
export function buildReleaseIntent(request, context, observation, now) {
  requireIntent(validTime(now), "RELEASE_INTENT_CLOCK_INVALID");
  requireIntent(
    exact(request, ["requestKey", "projectId", "mode", "notBefore"]) &&
      validKey(request.requestKey) &&
      typeof request.projectId === "string" &&
      modes.has(request.mode),
    "RELEASE_INTENT_REQUEST_INVALID",
  );
  const spec = projects.get(request.projectId);
  requireIntent(
    spec &&
      (spec.adapter !== null ||
        (spec.id === "mail-engine" && request.mode === "one-click")),
    "RELEASE_INTENT_ADAPTER_UNAVAILABLE",
  );
  requireIntent(
    exact(context, ["origin", "subjectId", "allowedProjectIds"]) &&
      origins.has(context.origin) &&
      validKey(context.subjectId) &&
      Array.isArray(context.allowedProjectIds) &&
      context.allowedProjectIds.length <= projects.size &&
      new Set(context.allowedProjectIds).size ===
        context.allowedProjectIds.length &&
      context.allowedProjectIds.every((id) => projects.has(id)) &&
      context.allowedProjectIds.includes(spec.id),
    "RELEASE_INTENT_SCOPE_DENIED",
  );
  requireIntent(
    exact(observation, ["repository", "branch", "revision", "observedAt"]) &&
      observation.repository === spec.repository &&
      observation.branch === spec.branch &&
      typeof observation.revision === "string" &&
      SHA.test(observation.revision) &&
      validTime(observation.observedAt) &&
      observation.observedAt <= now &&
      now - observation.observedAt <= MAX_AGE_MS,
    "RELEASE_INTENT_SOURCE_UNVERIFIED",
  );
  requireIntent(
    request.mode === "scheduled"
      ? validTime(request.notBefore) &&
          request.notBefore >= now &&
          request.notBefore - now <= MAX_SCHEDULE_MS
      : request.notBefore === null,
    "RELEASE_INTENT_SCHEDULE_INVALID",
  );

  const binding = {
    schemaVersion: 1,
    origin: context.origin,
    subjectId: context.subjectId,
    requestKey: request.requestKey,
    projectId: spec.id,
    repository: spec.repository,
    branch: spec.branch,
    revision: observation.revision,
    // Null deliberately preserves the absence of an enrolled Mail adapter.
    adapter: spec.adapter,
    mode: request.mode,
    notBefore: request.notBefore,
  };
  const digest = createHash("sha256")
    .update(JSON.stringify(binding), "utf8")
    .digest("hex");
  return Object.freeze({
    ...binding,
    intentDigest: digest,
    observedAt: observation.observedAt,
    requestedAt: now,
    state: "REQUEST_ONLY",
    authorization: "NONE",
    execution: "NOT_PERFORMED",
  });
}

// An intent store will use this key as a unique index scoped to the trusted
// subject and ingress. Same id + changed revision/mode/target is a conflict,
// never permission to overwrite or to deploy a different current revision.
export function releaseIntentId(intent) {
  return createHash("sha256")
    .update(
      JSON.stringify([intent.origin, intent.subjectId, intent.requestKey]),
      "utf8",
    )
    .digest("hex");
}
