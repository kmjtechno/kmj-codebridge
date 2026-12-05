import { buildMissionActivity } from "./mission-control-activity.js";
import { createHostedMeteringPilot } from "./hosted-metering-pilot.js";
import { buildMissionWorkers } from "./mission-control-workers.js";
import { buildMissionWorkspace } from "./mission-control-workspace.js";
import { buildChatWorkspaceOpen } from "./chat-workspace-open.js";
import {
  needsLegacyContinuity,
  resolveChatWorkspaceCheckpoint,
} from "./chat-workspace-continuity.js";
import { buildCapabilityMemory } from "./capability-memory.js";
import {
  createOAuthVerifier,
  oauthMetadata,
  oauthChallenge,
  signInScope,
} from "./auth.js";
import { createUserIntrospector } from "./user-access.js";
import {
  insufficientScopeMeta,
  toolSecurityMeta,
} from "./client-extensions.js";
import { toolActivityIcons } from "./tool-activity-icons.js";
import { progressRequested, notifyProgress } from "./chat-progress.js";
import { readJsonLimited } from "./http.js";
import http from "node:http";
import { randomUUID, createHash, timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { normalizeObjectSchema } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import { gatewaySchema } from "./config.js";
import { definitions, FAST_READ_TOOLS } from "./tools.js";
import { toStudioImageToolResult } from "./studio-image-result.js";
import {
  adaptiveReadBatchResult,
  compactReadBatchResult,
} from "./compact-read-results.js";
import { createReadBatchCoalescer } from "./batch-read-coalescer.js";
import {
  allowEliteOperationsRead,
  eliteOperationsBatchSummary,
  isEliteOperationsRead,
} from "./elite-operations-batch.js";
import { createGitHubBridge, githubDefinitions } from "./github.js";
import { createCiFailureReader, ciFailureDefinitions } from "./ci-failure.js";
import {
  createGitHubReadiness,
  githubReadinessOptions,
} from "./github-readiness.js";
import { fail, publicError } from "./errors.js";
import { VERSION } from "./version.js";
import {
  KMJ_STATUS_RESOURCE_URI,
  KMJ_STATUS_HTML,
  APPROVED_ICON_URL,
  compactWorkBrief,
  compactStatusText,
} from "./branded-status.js";
import { fleetLane, fleetSummary } from "./fleet-overview.js";
import { runtimeRevision } from "./runtime-revision.js";
import { buildContextResume, unchangedResume } from "./context-resume.js";
import { buildDevelopmentFlow } from "./development-flow.js";
import { createGatewayReleaseDrain } from "./gateway-release-drain.js";
import {
  WindowsNativeHealthTickets,
  WINDOWS_NATIVE_HEALTH_ISSUE,
  WINDOWS_NATIVE_HEALTH_VERIFY,
  readWindowsNativeHealthRequest,
  windowsNativeCatalogSha256,
  windowsNativeHealthError,
} from "./windows-native-health-tickets.js";
const GIT_SHA = /^[0-9a-f]{7,40}$/;
// The critical workflow and lease tools reject extra top-level arguments
// at runtime, exactly as both public MCP catalogs advertise.
const CRITICAL_CLOSED_TOOLS = new Set([
  "chat_workspace_open",
  "coordination_list",
  "coordination_post",
  "autopilot_claim",
  "autopilot_checkpoint",
  "autopilot_wait",
  "autopilot_complete",
]);
function toolInputContract(name, definition) {
  return CRITICAL_CLOSED_TOOLS.has(name)
    ? z.strictObject(definition.input)
    : definition.input;
}

// Render injects RENDER_GIT_COMMIT. Non-Render deploys (e.g. the VPS gateway
// behind the customer-domain /mcp) set CODEBRIDGE_SOURCE_COMMIT at deploy time,
// so a gateway publishing an unchanged tool catalog from an older commit is
// visible rather than assumed current. Malformed values are never echoed.
export function deployedCommit(env = process.env) {
  for (const value of [env.RENDER_GIT_COMMIT, env.CODEBRIDGE_SOURCE_COMMIT]) {
    if (typeof value === "string" && GIT_SHA.test(value)) return value;
  }
  return null;
}

function identify(req, records) {
  const raw = req.headers.authorization;
  if (
    typeof raw !== "string" ||
    !raw.startsWith("Bearer ") ||
    raw.length > 1024
  )
    return null;
  const digest = createHash("sha256").update(raw.slice(7)).digest();
  return (
    records.find((r) =>
      timingSafeEqual(digest, Buffer.from(r.tokenHash, "hex")),
    ) ?? null
  );
}
const ONLINE_WINDOW_MS = 30000;
const STALE_WINDOW_MS = 120000;

// Every released agent aborts each gateway request after 20s
// (AGENT_REQUEST_TIMEOUT_MS in src/agent.js). An empty long poll held longer
// than that is seen by the agent as a failed request: it marks itself
// disconnected, backs off for up to 10s without polling, and re-probes
// /agent/health, which shows up as a climbing gatewaySessionCount and as
// work that waits for the backoff to end. The gateway therefore never holds
// an empty poll longer than this cap, whatever pollWaitMs is configured.
export const AGENT_POLL_WAIT_CAP_MS = 15000;
export const FLAPPING_POLL_WAIT_CAP_MS = 5000;
export function effectivePollWaitMs(configuredMs, health, now = Date.now()) {
  const cap =
    sessionChurn(health, now).sessionChurn === "flapping"
      ? FLAPPING_POLL_WAIT_CAP_MS
      : AGENT_POLL_WAIT_CAP_MS;
  return Number.isFinite(configuredMs) && configuredMs > 0
    ? Math.min(configuredMs, cap)
    : cap;
}

// A healthy agent opens one /agent/health session per gateway or agent start.
// Several new sessions inside a short window mean its requests keep failing
// (proxy or tunnel idle timeouts, poll/timeout mismatch, unstable network).
// This is a caller-visible hint only; it never changes authorization.
export const SESSION_CHURN_WINDOW_MS = 10 * 60 * 1000;
export const SESSION_CHURN_FLAPPING_COUNT = 5;
export const SESSION_HISTORY_LIMIT = 32;
export function recordSessionStart(previous, now) {
  const history = Array.isArray(previous?.recentSessionStarts)
    ? previous.recentSessionStarts
    : [];
  return {
    sessionCount: (previous?.sessionCount ?? 0) + 1,
    sessionStartedAt: now,
    lastHealthAt: now,
    recentSessionStarts: [...history, now].slice(-SESSION_HISTORY_LIMIT),
  };
}
export function sessionChurn(health, now = Date.now()) {
  const starts = Array.isArray(health?.recentSessionStarts)
    ? health.recentSessionStarts
    : [];
  const recentSessionCount = starts.filter(
    (at) =>
      Number.isFinite(at) && at <= now && now - at < SESSION_CHURN_WINDOW_MS,
  ).length;
  return {
    recentSessionCount,
    recentSessionWindowSeconds: SESSION_CHURN_WINDOW_MS / 1000,
    sessionChurn:
      recentSessionCount >= SESSION_CHURN_FLAPPING_COUNT
        ? "flapping"
        : "stable",
  };
}

// Explains an ACCESS_DENIED for the caller's own sign-in without revealing
// anything about other accounts: either this OAuth session was not granted
// the scope, or the account itself lacks the permission.
export function accessDenialReason(user, access, oauthEnabled) {
  const scope = `codebridge:${access}`;
  if (
    oauthEnabled &&
    Array.isArray(user?.grantedScopes) &&
    !user.grantedScopes.includes(scope)
  )
    return "OAUTH_SCOPE_NOT_GRANTED";
  return "ACCOUNT_PERMISSION_NOT_GRANTED";
}
export function accessSummary(user, oauthEnabled) {
  const effective = [...(user?.permissions ?? [])].sort();
  return {
    effectivePermissions: effective,
    grantedScopes: Array.isArray(user?.grantedScopes)
      ? user.grantedScopes.filter((s) => s.startsWith("codebridge:")).sort()
      : null,
    missing: ["read", "write", "execute"]
      .filter((access) => !effective.includes(access))
      .map((access) => ({
        permission: access,
        reason: accessDenialReason(user, access, oauthEnabled),
      })),
  };
}

export function connectionHealth(lastSeenAt, health, now = Date.now()) {
  const seen =
    Number.isFinite(lastSeenAt) && lastSeenAt > 0 ? lastSeenAt : null;
  const ageMs = seen === null ? null : Math.max(0, now - seen);
  const state =
    ageMs === null
      ? "never_seen"
      : ageMs < ONLINE_WINDOW_MS
        ? "online"
        : ageMs < STALE_WINDOW_MS
          ? "stale"
          : "offline";
  const sessionCount =
    Number.isInteger(health?.sessionCount) && health.sessionCount >= 0
      ? health.sessionCount
      : 0;
  const sessionStartedAt =
    Number.isFinite(health?.sessionStartedAt) && health.sessionStartedAt > 0
      ? new Date(health.sessionStartedAt).toISOString()
      : null;
  const lastHealthAt =
    Number.isFinite(health?.lastHealthAt) && health.lastHealthAt > 0
      ? new Date(health.lastHealthAt).toISOString()
      : null;

  return {
    online: state === "online",
    connectionState: state,
    lastSeenAt: seen === null ? null : new Date(seen).toISOString(),
    lastSeenAgeMs: ageMs,
    gatewaySessionCount: sessionCount,
    sessionStartedAt,
    lastHealthAt,
  };
}

// local_model_generate/autopilot_local_draft each accept their own
// timeoutSeconds (5-90s) for the Ollama call the P720 agent makes, but the
// gateway's own wait for the whole round trip was always capped by the
// single fixed config.deviceTimeoutMs (15s default, meant for fast
// filesystem/git tools). A cold 7B model load alone measured ~12s on real
// hardware, so any such call could be, and was, abandoned by the gateway
// as DEVICE_TIMEOUT - discarding real in-progress work - well before the
// caller's own requested timeoutSeconds, and well before the device-side
// Ollama call would have failed on its own. Give these two tools a wait
// floor that actually covers what they asked for, plus headroom for
// queue/poll/delivery latency, never shrinking the configured default and
// never exceeding gatewaySchema's own 120000ms ceiling.
const EXTENDED_TIMEOUT_TOOLS = new Set([
  "local_model_generate",
  "autopilot_local_draft",
  "freellmapi_generate",
]);
export function forwardTimeoutMs(deviceTimeoutMs, name, args) {
  if (
    !EXTENDED_TIMEOUT_TOOLS.has(name) ||
    !Number.isFinite(args?.timeoutSeconds)
  )
    return deviceTimeoutMs;
  return Math.min(
    120000,
    Math.max(deviceTimeoutMs, args.timeoutSeconds * 1000 + 15000),
  );
}

function json(res, status, data) {
  if (!res.writableEnded) {
    res.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(data));
  }
}
const body = readJsonLimited;
function trackReleaseResponse(releaseDrain, response) {
  const finish = releaseDrain.begin();
  let handlerFinished = false;
  let responseFinished = response.writableFinished || response.destroyed;
  const releaseWhenComplete = () => {
    if (!handlerFinished || !responseFinished) return;
    response.off("finish", onResponseFinished);
    response.off("close", onResponseFinished);
    finish();
  };
  const onResponseFinished = () => {
    responseFinished = true;
    releaseWhenComplete();
  };
  response.once("finish", onResponseFinished);
  response.once("close", onResponseFinished);
  return () => {
    handlerFinished = true;
    releaseWhenComplete();
  };
}

export async function startGateway(
  rawConfig,
  { releaseDrainFactory = createGatewayReleaseDrain } = {},
) {
  const config = gatewaySchema.parse(rawConfig);
  const meter = createHostedMeteringPilot(
    config.hostedMeteringPilot,
    config.oauth,
  );
  // Use the repository-approved, immutable CodeBridge icon when the operator
  // has not configured a different public HTTPS icon URL. MCP hosts decide
  // whether to display it; this only makes the standards metadata complete.
  const clientIconUrl = config.iconUrl ?? APPROVED_ICON_URL;
  const clientIcons = [{ src: clientIconUrl, mimeType: "image/png" }];
  const iconsFor = (name) =>
    toolActivityIcons(name, clientIcons, Boolean(config.iconUrl));
  if (
    new Set(config.agents.map((a) => a.id)).size !== config.agents.length ||
    new Set(
      [...config.users, ...config.agents]
        .map((a) => a.tokenHash)
        .filter(Boolean),
    ).size !==
      [...config.users, ...config.agents].filter((a) => a.tokenHash).length
  )
    fail("DUPLICATE_IDENTITY");
  const resolveOAuthUser = config.userIntrospection
    ? createUserIntrospector(config.userIntrospection)
    : null;
  const verifyOAuth = config.oauth
    ? createOAuthVerifier(config.oauth, config.users, resolveOAuthUser)
    : null;
  const githubDispatch = createGitHubBridge(config.github);
  const ciDispatch = createCiFailureReader(config.github?.circleci);
  const enabledGitHubDefinitions = config.github?.publicReadOnly
    ? Object.fromEntries(
        Object.entries(githubDefinitions).filter(
          ([, definition]) => definition.access === "read",
        ),
      )
    : githubDefinitions;
  const allDefinitions = {
    ...definitions,
    ...(githubDispatch ? enabledGitHubDefinitions : {}),
    ...(ciDispatch ? ciFailureDefinitions : {}),
  };
  // One set of actual public catalog objects supplies both tools/list and the
  // native health contract digest. The digest conveys compatibility evidence,
  // never caller/runtime attestation or tool authorization.
  const publicTools = Object.entries(allDefinitions).map(([name, d]) => {
    const input = normalizeObjectSchema(toolInputContract(name, d));
    const security = toolSecurityMeta(config.oauth, d.access, name);
    return {
      name,
      title: d.title,
      description: d.description,
      inputSchema: input
        ? toJsonSchemaCompat(input, {
            strictUnions: true,
            pipeStrategy: "input",
          })
        : { type: "object", properties: {} },
      icons: iconsFor(name),
      annotations: {
        title: d.title,
        readOnlyHint: d.access === "read",
        destructiveHint: d.access !== "read",
        idempotentHint: d.access === "read",
        openWorldHint:
          name === "run_quality_gate" || name.startsWith("github_"),
      },
      ...security,
      ...(name === "render_codebridge_status"
        ? {
            _meta: {
              ...security._meta,
              ui: { resourceUri: KMJ_STATUS_RESOURCE_URI },
              "openai/outputTemplate": KMJ_STATUS_RESOURCE_URI,
            },
          }
        : {}),
    };
  });
  const probeGitHub = createGitHubReadiness(
    githubDispatch
      ? () =>
          githubDispatch("github_repository", {
            repository: config.github.repositories[0],
          })
      : null,
    githubReadinessOptions(config.github),
  );
  const agents = new Map(config.agents.map((a) => [a.id, a]));
  const dynamicByToken = new Map();
  const nativeAgentEvidence = new Map();
  const pending = new Map(),
    waiting = new Map(),
    lastSeen = new Map(),
    agentHealth = new Map(),
    nativeResumeAgents = new Map(),
    rate = new Map();
  const releaseDrain = releaseDrainFactory({
    revision: deployedCommit(),
    pendingRequests: () => pending.size,
  });
  const deployRevision = deployedCommit();
  const nativeHealthTickets = new WindowsNativeHealthTickets({
    currentAuthority: nativeHealthAuthority,
    catalogSha256: windowsNativeCatalogSha256(publicTools),
    gatewayRevision: deployRevision?.length === 40 ? deployRevision : null,
  });
  const membershipFor = (user, tenant) =>
    user.memberships?.find((membership) => membership.tenant === tenant) ??
    (user.tenant === tenant ? user : undefined);
  const allowedProjects = (user, agent) => {
    const membership = membershipFor(user, agent.tenant);
    if (!membership) return undefined;
    if (membership.devices !== undefined) {
      if (!Object.hasOwn(membership.devices, agent.id)) return undefined;
      const granted = membership.devices[agent.id];
      return agent.dynamic
        ? granted.filter((project) => agent.projects?.includes(project))
        : granted;
    }
    if (!agent.dynamic) {
      const legacyUser = config.users.find(
        (candidate) =>
          candidate.subject === user.subject &&
          candidate.tenant === agent.tenant,
      );
      const legacyProjects = legacyUser?.devices?.[agent.id];
      if (legacyProjects !== undefined) return legacyProjects;
    }
    return agent.dynamic ? agent.projects : undefined;
  };
  const allowedPermissions = (user, agent) =>
    membershipFor(user, agent.tenant)?.permissions ?? [];
  const agentProjectPermissions = (agent, project) => {
    const grant = agent.projectGrants?.find((item) => item.id === project);
    if (grant?.status === "paused") return [];
    return (
      grant?.permissions ?? agent.permissions ?? ["read", "write", "execute"]
    );
  };

  async function identifyAgent(req, { bypassCache = false } = {}) {
    const configured = identify(req, config.agents);
    if (configured) return configured;
    if (!config.agentIntrospection) return null;

    const raw = req.headers.authorization;
    if (
      typeof raw !== "string" ||
      !raw.startsWith("Bearer ") ||
      raw.length > 4096
    )
      return null;
    const tokenHash = createHash("sha256").update(raw.slice(7)).digest("hex");
    const cached = dynamicByToken.get(tokenHash);
    if (
      !bypassCache &&
      cached &&
      Date.now() - cached.verifiedAt <
        config.agentIntrospection.cacheSeconds * 1000
    )
      return cached.agent;
    const rejectFresh = () => {
      // A newer unsuccessful authentication observation invalidates native
      // issuance evidence even when legacy cache/forwarding state is retained.
      // This also advances any in-flight native probe's invalidation generation.
      invalidateNativeAuthority(tokenHash);
      return null;
    };

    let response;
    try {
      response = await fetch(config.agentIntrospection.endpoint, {
        method: "POST",
        headers: {
          authorization: raw,
          "content-type": "application/json",
        },
        body: "{}",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      return rejectFresh();
    }
    if (!response.ok) {
      dynamicByToken.delete(tokenHash);
      return rejectFresh();
    }
    let data;
    try {
      data = await readJsonLimited(response.body, 16384);
    } catch {
      return rejectFresh();
    }
    if (
      data?.active !== true ||
      typeof data.device_id !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(data.device_id) ||
      typeof data.tenant_id !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(data.tenant_id) ||
      !Array.isArray(data.projects) ||
      data.projects.length < 1 ||
      data.projects.length > 100 ||
      data.projects.some((project) => {
        if (typeof project === "string")
          return !/^[A-Za-z0-9_-]{1,64}$/.test(project);
        if (!project || typeof project !== "object" || Array.isArray(project))
          return true;
        const keys = Object.keys(project);
        if (
          keys.some(
            (key) =>
              !["id", "permissions", "gate_preset", "status"].includes(key),
          ) ||
          typeof project.id !== "string" ||
          !/^[A-Za-z0-9_-]{1,64}$/.test(project.id)
        )
          return true;
        if (
          project.permissions !== undefined &&
          (!Array.isArray(project.permissions) ||
            project.permissions.length < 1 ||
            project.permissions.some(
              (permission) =>
                !["read", "write", "execute"].includes(permission),
            ))
        )
          return true;
        if (
          project.gate_preset !== undefined &&
          (typeof project.gate_preset !== "string" ||
            !/^[A-Za-z0-9_-]{1,64}$/.test(project.gate_preset))
        )
          return true;
        return (
          project.status !== undefined &&
          !["active", "paused"].includes(project.status)
        );
      }) ||
      !Array.isArray(data.permissions) ||
      data.permissions.length < 1 ||
      data.permissions.some(
        (permission) => !["read", "write", "execute"].includes(permission),
      )
    )
      return rejectFresh();

    const existing = agents.get(data.device_id);
    if (
      existing &&
      (!existing.dynamic ||
        existing.tenant !== data.tenant_id ||
        existing.tokenHash !== tokenHash)
    )
      return rejectFresh();

    const normalizedProjectGrants = data.projects.map((project) =>
      typeof project === "string"
        ? {
            id: project,
            permissions: [...new Set(data.permissions)],
            gatePreset: null,
            status: "active",
          }
        : {
            id: project.id,
            permissions: [...new Set(project.permissions ?? data.permissions)],
            gatePreset: project.gate_preset ?? null,
            status: project.status ?? "active",
          },
    );
    if (
      new Set(normalizedProjectGrants.map((project) => project.id)).size !==
      normalizedProjectGrants.length
    )
      return rejectFresh();
    const agent = {
      id: data.device_id,
      tenant: data.tenant_id,
      tokenHash,
      projects: normalizedProjectGrants
        .filter((project) => project.status === "active")
        .map((project) => project.id),
      projectGrants: normalizedProjectGrants,
      permissions: [...new Set(data.permissions)],
      dynamic: true,
    };
    const native = nativeAgentEvidence.get(tokenHash);
    if (
      native?.scope &&
      !sameNativeScope(
        native.scope,
        nativeScopeFromAgent(agent, native.scope.authenticatedAt),
      )
    )
      invalidateNativeAuthority(tokenHash);
    agents.set(agent.id, agent);
    dynamicByToken.set(tokenHash, { agent, verifiedAt: Date.now() });
    return agent;
  }

  function nativeScopeFromAgent(agent, authenticatedAt) {
    if (
      !agent?.dynamic ||
      !agent.permissions.includes("read") ||
      !agent.projects.length ||
      agent.projects.some(
        (project) => !agentProjectPermissions(agent, project).includes("read"),
      )
    )
      return null;
    const grants = agent.projectGrants
      .map((grant) => ({
        id: grant.id,
        status: grant.status,
        permissions: [...grant.permissions].sort(),
        gatePreset: grant.gatePreset,
      }))
      .sort((left, right) =>
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
      );
    return {
      tenant: agent.tenant,
      device: agent.id,
      tokenHash: agent.tokenHash,
      projects: [...agent.projects].sort(),
      grantsSha256: createHash("sha256")
        .update(
          JSON.stringify({
            permissions: [...agent.permissions].sort(),
            grants,
          }),
        )
        .digest("hex"),
      authenticatedAt,
    };
  }
  function sameNativeScope(left, right) {
    return Boolean(
      left &&
      right &&
      ["tenant", "device", "tokenHash", "grantsSha256"].every(
        (key) => left[key] === right[key],
      ) &&
      JSON.stringify(left.projects) === JSON.stringify(right.projects),
    );
  }
  function invalidateNativeAuthority(tokenHash) {
    const evidence = nativeAgentEvidence.get(tokenHash);
    if (evidence) {
      evidence.scope = null;
      evidence.generation += 1;
    }
    nativeHealthTickets.invalidateAuthority(tokenHash);
  }
  async function identifyNativeAgent(req) {
    const raw = req.headers.authorization;
    if (
      typeof raw !== "string" ||
      !raw.startsWith("Bearer ") ||
      raw.length > 4096
    )
      return null;
    const tokenHash = createHash("sha256").update(raw.slice(7)).digest("hex");
    const now = performance.now();
    for (const [hash, evidence] of nativeAgentEvidence) {
      if (!evidence.pending && now - evidence.startedAt >= 30000) {
        invalidateNativeAuthority(hash);
        nativeAgentEvidence.delete(hash);
      }
    }
    const previous = nativeAgentEvidence.get(tokenHash);
    if (previous?.pending || (!previous && nativeAgentEvidence.size >= 256))
      fail("NATIVE_HEALTH_CAPACITY");
    // A separate native single-flight record cannot be resurrected by an
    // older generic cache refresh completing after a failed native probe.
    const evidence = {
      pending: true,
      startedAt: now,
      scope: previous?.scope ?? null,
      generation: previous?.generation ?? 0,
    };
    const generation = evidence.generation;
    nativeAgentEvidence.set(tokenHash, evidence);
    try {
      const agent = await identifyAgent(req, { bypassCache: true });
      if (evidence.generation !== generation) {
        evidence.pending = false;
        return null;
      }
      const scope = nativeScopeFromAgent(agent, performance.now());
      if (!scope || (evidence.scope && !sameNativeScope(evidence.scope, scope)))
        invalidateNativeAuthority(tokenHash);
      evidence.scope = scope;
      evidence.pending = false;
      return agent;
    } catch (error) {
      invalidateNativeAuthority(tokenHash);
      evidence.pending = false;
      throw error;
    } finally {
      if (
        !evidence.pending &&
        !evidence.scope &&
        nativeAgentEvidence.get(tokenHash) === evidence
      )
        nativeAgentEvidence.delete(tokenHash);
    }
  }
  function nativeHealthAuthority({ tenant, device, tokenHash }) {
    const evidence = nativeAgentEvidence.get(tokenHash);
    const agent = agents.get(device);
    if (
      !evidence?.scope ||
      evidence.pending ||
      evidence.scope.tenant !== tenant ||
      evidence.scope.device !== device ||
      evidence.scope.tokenHash !== tokenHash ||
      dynamicByToken.get(tokenHash)?.agent !== agent ||
      !sameNativeScope(
        evidence.scope,
        nativeScopeFromAgent(agent, evidence.scope.authenticatedAt),
      )
    )
      return null;
    return evidence.scope;
  }

  function authorize(user, args, access) {
    const a = agents.get(args.device);
    const projects = a ? allowedProjects(user, a) : undefined;
    const permissions = a ? allowedPermissions(user, a) : [];
    if (
      !a ||
      !membershipFor(user, a.tenant) ||
      !projects?.includes(args.project) ||
      !permissions.includes(access) ||
      (a.permissions && !a.permissions.includes(access)) ||
      !agentProjectPermissions(a, args.project).includes(access)
    )
      fail("ACCESS_DENIED");
    return a;
  }
  function next(agent) {
    for (const job of pending.values())
      if (
        job.agent === agent.id &&
        job.tenant === agent.tenant &&
        !job.delivered
      ) {
        job.delivered = true;
        return {
          id: job.id,
          tool: job.tool,
          args: job.args,
          permissions: job.permissions,
          ...(job.metering ? { metering: job.metering } : {}),
        };
      }
    return null;
  }
  async function forward(user, name, args) {
    const a = authorize(user, args, definitions[name].access);
    if (
      pending.size >= 256 ||
      [...pending.values()].filter((p) => p.agent === a.id).length >= 16
    )
      fail("GATEWAY_BUSY");
    const id = randomUUID();
    const metering =
      meter && a.tenant === meter.tenant && name === "git_status"
        ? await meter.reserve(user, a, id, args)
        : null;
    if (
      pending.size >= 256 ||
      [...pending.values()].filter((p) => p.agent === a.id).length >= 16
    )
      fail("GATEWAY_BUSY");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          pending.delete(id);
          reject(Object.assign(new Error(), { code: "DEVICE_TIMEOUT" }));
        },
        forwardTimeoutMs(config.deviceTimeoutMs, name, args),
      );
      pending.set(id, {
        id,
        agent: a.id,
        tenant: a.tenant,
        metering,
        tool: name,
        args,
        permissions: allowedPermissions(user, a).filter(
          (permission) =>
            (!a.permissions || a.permissions.includes(permission)) &&
            agentProjectPermissions(a, args.project).includes(permission),
        ),
        delivered: false,
        resolve: (value) => {
          clearTimeout(timer);
          pending.delete(id);
          resolve(value);
        },
        reject: () => {
          clearTimeout(timer);
          pending.delete(id);
          reject(new Error("closed"));
        },
      });
      const wake = waiting.get(a.id);
      if (wake) wake();
    });
  }

  function decodeForwardedResult(result) {
    const text = result?.content?.find(
      (item) => item?.type === "text" && typeof item.text === "string",
    )?.text;
    let value = null;
    try {
      value = text === undefined ? null : JSON.parse(text);
    } catch {
      return { ok: false, error: "INVALID_AGENT_RESULT" };
    }
    if (result?.isError)
      return {
        ok: false,
        error:
          value && typeof value.error === "string"
            ? value.error
            : "AGENT_TOOL_FAILED",
      };
    return { ok: true, value };
  }

  async function fastContext(user, args) {
    authorize(user, args, "read");
    const scope = { device: args.device, project: args.project };
    const calls = [
      ["project", "inspect_project", scope],
      ["git", "git_status", scope],
      [
        "autopilot",
        "autopilot_status",
        {
          ...scope,
          limit: args.autopilotLimit,
        },
      ],
    ];
    const settled = await Promise.all(
      calls.map(async ([key, name, input]) => {
        try {
          return [key, decodeForwardedResult(await forward(user, name, input))];
        } catch (error) {
          return [key, { ok: false, error: publicError(error).error }];
        }
      }),
    );
    return {
      generatedAt: new Date().toISOString(),
      device: args.device,
      project: args.project,
      parts: Object.fromEntries(settled),
    };
  }

  async function fleetOverview(user, args) {
    const grants = new Map();
    const add = (device, project, tenant) => {
      const agent = agents.get(device);
      if (
        agent?.tenant === tenant &&
        !allowedProjects(user, agent)?.includes(project)
      )
        return;
      const key = JSON.stringify([device, project]);
      if (!grants.has(key)) grants.set(key, { device, project, tenant });
    };
    for (const membership of user.memberships?.length
      ? user.memberships
      : [user]) {
      if (!membership?.permissions?.includes("read")) continue;
      for (const [device, projects] of Object.entries(
        membership.devices ?? {},
      )) {
        if (!Array.isArray(projects)) continue;
        for (const project of projects) add(device, project, membership.tenant);
      }
    }
    for (const agent of agents.values()) {
      if (!allowedPermissions(user, agent).includes("read")) continue;
      for (const project of allowedProjects(user, agent) ?? []) {
        add(agent.id, project, agent.tenant);
      }
    }
    const all = [...grants.values()].sort(
      (a, b) =>
        a.project.localeCompare(b.project) || a.device.localeCompare(b.device),
    );
    const limit = args.maxProjects ?? 8;
    const lanes = await Promise.all(
      all.slice(0, limit).map(async (item) => {
        const { device, project, tenant } = item;
        const agent = agents.get(device);
        const registered = agent?.tenant === tenant;
        const health = registered
          ? connectionHealth(lastSeen.get(device), agentHealth.get(device))
          : null;
        const status = !registered
          ? "GATEWAY_REGISTRATION_MISSING"
          : health.online
            ? "READY"
            : health.connectionState === "never_seen"
              ? "AGENT_NEVER_ONLINE"
              : "AGENT_OFFLINE";
        if (status !== "READY") return fleetLane(device, project, status);
        const results = await Promise.all(
          [
            ["autopilot_status", { device, project, limit: 1 }],
            ["execution_capacity", { device, project }],
            ["inspect_project", { device, project }],
          ].map(async ([name, input]) => {
            try {
              return decodeForwardedResult(await forward(user, name, input));
            } catch (error) {
              return { ok: false, error: publicError(error).error };
            }
          }),
        );
        return fleetLane(
          device,
          project,
          status,
          results[0],
          results[1],
          results[2],
        );
      }),
    );
    return {
      generatedAt: new Date().toISOString(),
      ...fleetSummary(lanes, all.length, runtimeRevision()),
    };
  }

  async function getCompactWorkBrief(user, args) {
    authorize(user, args, "read");
    const scope = { device: args.device, project: args.project };
    const requests = [
      ["git_status", scope],
      ["autopilot_status", { ...scope, limit: 1 }],
      ["execution_capacity", scope],
    ];
    const parts = await Promise.all(
      requests.map(async ([name, input]) => {
        try {
          return decodeForwardedResult(await forward(user, name, input));
        } catch (error) {
          return { ok: false, error: publicError(error).error };
        }
      }),
    );
    return compactWorkBrief({
      ...scope,
      git: parts[0],
      autopilot: parts[1],
      capacity: parts[2],
    });
  }

  async function getMissionControlBrief(user, args) {
    authorize(user, args, "read");
    const scope = { device: args.device, project: args.project };
    const scopedRead = async (name, input) => {
      try {
        return decodeForwardedResult(await forward(user, name, input));
      } catch (error) {
        return { ok: false, error: publicError(error).error };
      }
    };
    const workspaceReads =
      args.includeWorkspace === true
        ? Promise.all([
            scopedRead("project_tree", {
              ...scope,
              path: "",
              maxDepth: 2,
              maxEntries: 48,
            }),
            scopedRead("git_diff", scope),
          ])
        : Promise.resolve(null);
    const [brief, jobs, workspaceParts, workers] = await Promise.all([
      getCompactWorkBrief(user, args),
      scopedRead("list_project_jobs", {
        ...scope,
        limit: 6,
        state: "all",
        cursor: null,
      }),
      workspaceReads,
      scopedRead("autopilot_worker_runtime_status", scope),
    ]);
    return {
      ...brief,
      activity: buildMissionActivity({ project: args.project, jobs }),
      workers: buildMissionWorkers({ ...scope, report: workers }),
      ...(workspaceParts
        ? {
            workspace: buildMissionWorkspace({
              project: args.project,
              tree: workspaceParts[0],
              diff: workspaceParts[1],
            }),
          }
        : {}),
    };
  }

  async function getContextResume(user, args) {
    const agent = authorize(user, args, "read");
    const scope = { device: args.device, project: args.project };
    // Only authenticated, explicitly capable agents use the local aggregate.
    // Hosted metering still requires the original per-git-status settlement.
    if (
      nativeResumeAgents.has(agent.id) &&
      nativeResumeAgents.get(agent.id) === agent.tokenHash &&
      !(meter && agent.tenant === meter.tenant)
    ) {
      const result = decodeForwardedResult(
        await forward(user, "context_resume", args),
      );
      if (
        result.ok &&
        result.value?.kind === "codebridge.context_resume" &&
        result.value.device === scope.device &&
        result.value.project === scope.project &&
        /^[a-f0-9]{64}$/.test(result.value.digest ?? "")
      )
        return result.value;
      if (result.error !== "UNKNOWN_TOOL")
        fail("NATIVE_CONTEXT_RESUME_UNVERIFIED");
      // A stale capability advertisement must not cause a retry loop.
      nativeResumeAgents.delete(agent.id);
    }
    const requests = [
      ["git_status", scope],
      ["autopilot_status", { ...scope, limit: 10 }],
      ["chat_lane_status", scope],
      ["coordination_list", { ...scope, limit: 5, after: null, latest: true }],
      ["execution_capacity", scope],
    ];
    const parts = await Promise.all(
      requests.map(async ([name, input]) => {
        try {
          return decodeForwardedResult(await forward(user, name, input));
        } catch (error) {
          return { ok: false, error: publicError(error).error };
        }
      }),
    );
    // Older agents may ignore the latest flag and return the oldest page.
    // Only accept a verified tail or a complete small mailbox. Do not page
    // the entire history on every resume, or label an old prefix as recent.
    const mailbox = parts[3];
    const value = mailbox.value;
    const complete =
      Array.isArray(value?.messages) &&
      Number.isSafeInteger(value.totalStored) &&
      value.totalStored >= 0 &&
      value.messages.length === Math.min(5, value.totalStored) &&
      value.nextCursor === null &&
      (value.latest === true || value.totalStored <= 5);
    const packet = buildContextResume({
      ...scope,
      git: parts[0],
      autopilot: parts[1],
      lanes: parts[2],
      mailbox:
        mailbox.ok && complete
          ? mailbox
          : { ok: false, error: "MAILBOX_LATEST_UNVERIFIED" },
      capacity: parts[4],
    });
    return args.ifNoneMatch === packet.digest
      ? unchangedResume(packet)
      : packet;
  }

  async function getChatWorkspaceOpen(user, args) {
    authorize(user, args, "read");
    const scope = { device: args.device, project: args.project };
    // Gateway composition works on older enrolled agents without forcing
    // a risky unattended runtime restart. Every subcall is scoped, read-only,
    // independently authorized, and sanitized by the shared summary builder.
    const read = async (name, input) => {
      try {
        return decodeForwardedResult(await forward(user, name, input));
      } catch (error) {
        return { ok: false, error: publicError(error).error };
      }
    };
    const [
      home,
      progress,
      checkpoint,
      browser,
      catalog,
      inspected,
      model,
      worker,
      updater,
    ] = await Promise.all([
      read("workspace_home", {
        ...scope,
        maxDepth: 2,
        maxEntries: args.maxEntries,
        recentJobs: args.recentJobs,
      }),
      read("project_progress", { ...scope, recentJobs: args.recentJobs }),
      read("compact_session_resume", { ...scope, lane: args.lane }),
      read("browser_runtime_status", scope),
      read("policy_catalog", scope),
      read("inspect_project", scope),
      read("local_model_status", scope),
      read("autopilot_worker_runtime_status", scope),
      read("supervisor_update_status", scope),
    ]);
    // An enrolled agent may expose compact_session_resume but have no
    // compact checkpoint on this lane while legacy continuity *does* exist.
    // Fall back for absent/empty compact state; never claim a transcript or
    // permission grant based on caller-authored handoff data.
    const legacyCheckpoint = needsLegacyContinuity(checkpoint, scope)
      ? await read("chat_continuity_read", { ...scope, lane: args.lane })
      : null;
    const restored = resolveChatWorkspaceCheckpoint({
      compact: checkpoint,
      legacy: legacyCheckpoint,
      scope: { ...scope, lane: args.lane },
    });
    return buildChatWorkspaceOpen({
      ...scope,
      lane: args.lane,
      writable: home.ok ? home.value?.writable : null,
      environment: home.ok ? home.value?.environment : null,
      explorer: home.ok ? home.value?.explorer : null,
      qualityGates: home.ok ? home.value?.qualityGates : null,
      progress: progress.ok ? progress.value : null,
      capabilityMemory: buildCapabilityMemory({
        catalog: catalog.ok ? catalog.value : null,
        inspected: inspected.ok ? inspected.value : null,
        model: model.ok ? model.value : null,
        worker: worker.ok ? worker.value : null,
        updater: updater.ok ? updater.value : null,
      }),
      checkpoint: restored.checkpoint,
      checkpointSaveTool: restored.checkpointSaveTool,
      browser: browser.ok ? browser.value : null,
      browserCapability: browser.ok
        ? "AVAILABLE"
        : browser.error === "UNKNOWN_TOOL"
          ? "UNSUPPORTED_ON_AGENT"
          : "UNAVAILABLE",
      ifNoneMatch: args.ifNoneMatch,
    });
  }

  async function getMultiChatSync(user, args) {
    authorize(user, args, "read");
    const scope = { device: args.device, project: args.project };
    // Request in parallel; a slow or temporarily offline lane should not
    // invent successful state or block the truthfulness of other evidence.
    const [context, continuity] = await Promise.all([
      getContextResume(user, scope),
      (async () => {
        try {
          return decodeForwardedResult(
            await forward(user, "chat_continuity_read", {
              ...scope,
              lane: args.lane,
            }),
          );
        } catch (error) {
          return { ok: false, error: publicError(error).error };
        }
      })(),
    ]);
    const summary = {
      version: 1,
      kind: "codebridge.multi_chat_sync",
      device: args.device,
      project: args.project,
      lane: args.lane,
      contextDigest: context.digest,
      checkpointRevision: continuity.ok
        ? (continuity.value?.revision ?? null)
        : "UNKNOWN",
      checkpointAvailable: continuity.ok,
    };
    const digest = createHash("sha256")
      .update(JSON.stringify(summary))
      .digest("hex");
    if (args.ifNoneMatch === digest)
      return {
        kind: summary.kind,
        device: args.device,
        project: args.project,
        lane: args.lane,
        unchanged: true,
        digest,
      };
    return {
      ...summary,
      digest,
      context,
      checkpoint: continuity.ok
        ? continuity.value
        : { status: "UNKNOWN", error: continuity.error },
      developmentFlow: buildDevelopmentFlow({
        ...scope,
        lane: args.lane,
        checkpoint: resolveChatWorkspaceCheckpoint({
          compact: null,
          legacy: continuity,
          scope: { ...scope, lane: args.lane },
        }).checkpoint,
        progress:
          context.evidence?.tasks === true && context.tasks !== "UNKNOWN"
            ? {
                taskTrackingAvailable: true,
                nextReadyTaskId: context.tasks?.nextReadyTaskId,
              }
            : null,
      }),
      hostChatAutoWake: false,
      hostContextWindowExtended: false,
      notes:
        "Lane labels and saved summaries are client-authored claims. Background work requires separately enabled authorized device workers.",
    };
  }

  const fastReadTools = new Set(FAST_READ_TOOLS);

  async function fastReadBatch(user, args) {
    authorize(user, args, "read");
    const scope = { device: args.device, project: args.project };
    const read = createReadBatchCoalescer(args.responseMode);
    const results = await Promise.all(
      args.calls.map(async (call) => {
        if (!fastReadTools.has(call.tool))
          return {
            key: call.key,
            tool: call.tool,
            ok: false,
            error: "FAST_READ_TOOL_NOT_ALLOWED",
          };
        if (
          isEliteOperationsRead(call.tool) &&
          !allowEliteOperationsRead(scope, call)
        )
          return {
            key: call.key,
            tool: call.tool,
            ok: false,
            error: "ACCESS_DENIED",
          };
        const input = { ...call.args, ...scope };
        try {
          return {
            key: call.key,
            tool: call.tool,
            ...(await read(call.tool, input, async () =>
              decodeForwardedResult(await forward(user, call.tool, input)),
            )),
          };
        } catch (error) {
          return {
            key: call.key,
            tool: call.tool,
            ok: false,
            error: publicError(error).error,
          };
        }
      }),
    );
    const operationsReadiness = eliteOperationsBatchSummary(scope, results);
    return {
      generatedAt: new Date().toISOString(),
      device: args.device,
      project: args.project,
      responseMode: args.responseMode ?? "full",
      ...(operationsReadiness ? { operationsReadiness } : {}),
      results:
        args.responseMode === "compact"
          ? results.map(compactReadBatchResult)
          : args.responseMode === "auto"
            ? results.map(adaptiveReadBatchResult)
            : results,
    };
  }
  const server = http.createServer(async (req, res) => {
    try {
      const allowedHosts = config.allowedHosts.length
        ? config.allowedHosts
        : ["127.0.0.1", "localhost", "[::1]"];
      let hostname;
      try {
        hostname = new URL("http://" + req.headers.host).hostname;
      } catch {
        json(res, 400, { error: "INVALID_HOST" });
        return;
      }
      if (!allowedHosts.includes(hostname)) {
        json(res, 403, { error: "HOST_DENIED" });
        return;
      }
      if (
        req.headers.origin &&
        !config.allowedOrigins.includes(req.headers.origin)
      ) {
        json(res, 403, { error: "ORIGIN_DENIED" });
        return;
      }
      if (
        config.openaiAppsChallenge &&
        req.url === "/.well-known/openai-apps-challenge" &&
        req.method === "GET"
      ) {
        res.writeHead(200, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        res.end(config.openaiAppsChallenge);
        return;
      }
      // RFC 9728: the path-suffixed location is canonical for the /mcp
      // resource; the root location is kept for existing clients.
      if (
        config.oauth &&
        (req.url === "/.well-known/oauth-protected-resource" ||
          req.url === "/.well-known/oauth-protected-resource/mcp") &&
        req.method === "GET"
      ) {
        json(res, 200, oauthMetadata(config.oauth));
        return;
      }
      if (req.url === "/healthz" && req.method === "GET") {
        // One status read triggers at most one coalesced background refresh;
        // githubReadiness carries only fixed codes, never secrets or URLs.
        const githubReadiness = probeGitHub.status();
        const commit = deployedCommit();
        json(res, 200, {
          status: "ok",
          version: VERSION,
          capabilities: {
            github: Boolean(githubDispatch),
            githubReady: githubReadiness.state === "ready",
            ...(releaseDrain.available ? { releaseDrain: true } : {}),
          },
          githubReadiness,
          ...(commit !== null ? { commit } : {}),
        });
        return;
      }
      if (req.url === "/internal/dashboard/presence") {
        // The platform is the trusted session/license/grant authorizer.
        // This endpoint is deliberately NOT an MCP tool or a public route.
        const reader = config.dashboardPresence;
        if (
          !reader ||
          req.socket.remoteAddress !== "127.0.0.1" ||
          hostname !== "127.0.0.1" ||
          req.headers.origin ||
          req.headers.forwarded ||
          req.headers["x-forwarded-for"] ||
          req.headers["x-forwarded-host"] ||
          req.headers["x-forwarded-proto"]
        ) {
          json(res, 404, { error: "NOT_FOUND" });
          return;
        }
        if (req.method !== "POST") {
          json(res, 405, { error: "METHOD_NOT_ALLOWED" });
          return;
        }
        if (!identify(req, [reader])) {
          json(res, 401, { error: "UNAUTHORIZED" });
          return;
        }
        const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
        const parsed = z
          .object({
            tenant: id,
            grants: z
              .array(z.object({ device: id, project: id }).strict())
              .max(100),
          })
          .strict()
          .safeParse(await body(req, 16384));
        if (!parsed.success) {
          json(res, 400, { error: "INVALID_PRESENCE_SCOPE" });
          return;
        }
        const { tenant, grants } = parsed.data;
        if (
          new Set(grants.map((g) => g.device + "/" + g.project)).size !==
          grants.length
        ) {
          json(res, 400, { error: "INVALID_PRESENCE_SCOPE" });
          return;
        }
        const now = Date.now();
        const entries = grants.map(({ device, project }) => {
          const agent = agents.get(device);
          // Static legacy registrations do not advertise an independently
          // introspected project list. They cannot prove project readiness.
          const verified = agent?.dynamic
            ? dynamicByToken.get(agent.tokenHash)
            : null;
          if (
            !agent ||
            agent.tenant !== tenant ||
            !agent.projects?.includes(project) ||
            !verified ||
            verified.agent !== agent ||
            now - verified.verifiedAt >=
              config.agentIntrospection.cacheSeconds * 1000 ||
            !agentProjectPermissions(agent, project).includes("read")
          )
            return { device, project, status: "UNKNOWN", lastSeenAt: null };
          const health = connectionHealth(
            lastSeen.get(device),
            agentHealth.get(device),
            now,
          );
          return {
            device,
            project,
            status: health.online ? "READY" : "UNKNOWN",
            lastSeenAt: health.lastSeenAt,
          };
        });
        json(res, 200, {
          tenant,
          observedAt: new Date(now).toISOString(),
          entries,
        });
        return;
      }
      if (
        req.url === WINDOWS_NATIVE_HEALTH_ISSUE ||
        req.url === WINDOWS_NATIVE_HEALTH_VERIFY
      ) {
        if (req.method !== "POST") {
          json(res, 405, { error: "METHOD_NOT_ALLOWED" });
          return;
        }
        try {
          if (req.url === WINDOWS_NATIVE_HEALTH_ISSUE) {
            const agent = await identifyNativeAgent(req);
            if (!agent) {
              json(res, 401, { error: "NATIVE_HEALTH_UNAUTHORIZED" });
              return;
            }
            const request = await readWindowsNativeHealthRequest(req, "issue");
            const authority = nativeHealthAuthority({
              tenant: agent.tenant,
              device: agent.id,
              tokenHash: agent.tokenHash,
            });
            json(res, 200, nativeHealthTickets.issue(request, authority));
          } else {
            // A one-time launch preimage is usable only here. It is never an
            // agent bearer and grants no poll, job, tool or configuration API.
            const request = await readWindowsNativeHealthRequest(req, "verify");
            json(
              res,
              200,
              nativeHealthTickets.verify(request, req.headers.authorization),
            );
          }
        } catch (error) {
          const failure = windowsNativeHealthError(error);
          // Incomplete/oversized bodies cannot retain an idle keepalive socket.
          res.setHeader("connection", "close");
          json(res, failure.status, failure.body);
        }
        return;
      }
      if (req.url?.startsWith("/agent/")) {
        const a = await identifyAgent(req);
        if (!a) {
          json(res, 401, { error: "UNAUTHORIZED" });
          return;
        }
        if (req.method !== "POST") {
          json(res, 405, { error: "METHOD_NOT_ALLOWED" });
          return;
        }
        const data = await body(req);
        if (req.url === "/agent/health") {
          const now = Date.now();
          lastSeen.set(a.id, now);
          const previous = agentHealth.get(a.id);
          agentHealth.set(a.id, recordSessionStart(previous, now));
          if (data?.nativeContextResume === 1)
            nativeResumeAgents.set(a.id, a.tokenHash);
          else nativeResumeAgents.delete(a.id);
          json(res, 200, { ok: true });
          return;
        }
        if (req.url === "/agent/poll") {
          if (waiting.has(a.id)) {
            json(res, 409, { error: "POLL_ALREADY_OPEN" });
            return;
          }
          lastSeen.set(a.id, Date.now());
          // Repeat on polls so a restarted gateway negotiates without
          // requiring the device to reconnect or re-enroll.
          if (data?.nativeContextResume === 1)
            nativeResumeAgents.set(a.id, a.tokenHash);
          else nativeResumeAgents.delete(a.id);
          const immediate = next(a);
          if (immediate) {
            json(res, 200, immediate);
            return;
          }
          await new Promise((resolve) => {
            let timer,
              settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              waiting.delete(a.id);
              if (!res.destroyed) json(res, 200, next(a));
              resolve();
            };
            waiting.set(a.id, finish);
            timer = setTimeout(
              finish,
              effectivePollWaitMs(config.pollWaitMs, agentHealth.get(a.id)),
            );
            res.once("close", finish);
          });
          return;
        }
        if (req.url === "/agent/result") {
          const p = pending.get(data?.id);
          if (!p || p.agent !== a.id || p.tenant !== a.tenant || !p.delivered) {
            json(res, 404, { error: "REQUEST_NOT_FOUND" });
            return;
          }
          if (
            !data.result ||
            typeof data.result !== "object" ||
            !Array.isArray(data.result.content)
          ) {
            json(res, 400, { error: "INVALID_RESULT" });
            return;
          }
          if (p.settling) {
            json(res, 409, { error: "RESULT_SETTLEMENT_IN_PROGRESS" });
            return;
          }
          if (p.metering && data.result.isError !== true) {
            p.settling = true;
            try {
              await meter.settle(p.metering, data.receiptSignature);
            } catch {
              p.settling = false;
              json(res, 409, {
                error: "HOSTED_METERING_SETTLEMENT_UNVERIFIED",
              });
              return;
            }
          }
          lastSeen.set(a.id, Date.now());
          p.resolve(data.result);
          json(res, 200, { ok: true });
          return;
        }
        json(res, 404, { error: "NOT_FOUND" });
        return;
      }
      if (req.url !== "/mcp") {
        json(res, 404, { error: "NOT_FOUND" });
        return;
      }
      if (req.method !== "POST") {
        json(res, 405, { error: "METHOD_NOT_ALLOWED" });
        return;
      }
      const data = await body(req);
      const publicDiscovery = [
        "initialize",
        "notifications/initialized",
        "tools/list",
        "ping",
      ].includes(data?.method);
      const user = verifyOAuth
        ? await verifyOAuth(req.headers.authorization)
        : identify(req, config.users);
      if (!user && !publicDiscovery) {
        if (config.oauth) {
          // HTTP authorization failures must be transport-level responses.
          // Tool-result challenges alone are invisible to IDE OAuth clients.
          const requestedTool =
            data?.method === "tools/call" &&
            typeof data?.params?.name === "string"
              ? allDefinitions[data.params.name]
              : null;
          const scope = requestedTool
            ? `codebridge:${requestedTool.access}`
            : undefined;
          res.setHeader(
            "WWW-Authenticate",
            oauthChallenge(config.oauth, signInScope(config.oauth, scope)) +
              ', error="invalid_token", error_description="Sign in to KMJ CodeBridge to continue"',
          );
        }
        json(res, 401, { error: "UNAUTHORIZED" });
        return;
      }
      if (user) {
        const minute = Math.floor(Date.now() / 60000);
        let quota = rate.get(user.id);
        if (!quota || quota.minute !== minute) {
          quota = { minute, count: 0 };
          rate.set(user.id, quota);
        }
        if (++quota.count > 240) {
          json(res, 429, { error: "RATE_LIMIT" });
          return;
        }
      }
      let streamProgress = false;
      if (user && progressRequested(data, req.headers.accept)) {
        try {
          authorize(user, data.params.arguments, "read");
          streamProgress =
            allDefinitions[data.params.name]?.access === "read" &&
            user.permissions.includes("read");
        } catch {
          // Denials retain the existing JSON transport and error handling.
        }
      }
      const serverCommit = deployedCommit();
      const mcp = new McpServer({
        name: "kmj-codebridge",
        title: "KMJ CodeBridge",
        version: VERSION,
        description:
          "Secure, project-scoped AI coding across authorized computers and VPSs through one MCP bridge.",
        websiteUrl: "https://kmjtechno.com",
        // Same validated public deploy marker as /healthz; initialize is public
        // discovery, so origins that only route /mcp can still be verified.
        ...(serverCommit !== null ? { commit: serverCommit } : {}),
        // Standard MCP `Implementation.icons` (spec 2025-11-25 / SEP-973).
        // Defaults to CodeBridge's pinned, approved PNG; an operator can
        // explicitly override it with a validated public HTTPS iconUrl.
        // Rendering/permission-dialog appearance is controlled by the host.
        icons: clientIcons,
      });
      for (const [name, d] of Object.entries(allDefinitions))
        mcp.registerTool(
          name,
          {
            title: d.title,
            description: d.description,
            inputSchema: toolInputContract(name, d),
            // Category glyphs for native chat activity; brand fallback.
            icons: iconsFor(name),
            ...toolSecurityMeta(config.oauth, d.access, name),
            annotations: {
              title: d.title,
              readOnlyHint: d.access === "read",
              destructiveHint: d.access !== "read",
              idempotentHint: d.access === "read",
              openWorldHint:
                name === "run_quality_gate" || name.startsWith("github_"),
            },
          },
          async (args, extra) => {
            let finishReleaseActivity;
            try {
              if (!user) {
                const authenticate = config.oauth
                  ? [
                      oauthChallenge(
                        config.oauth,
                        signInScope(config.oauth, `codebridge:${d.access}`),
                      ) +
                        ', error="invalid_token", error_description="Sign in to KMJ CodeBridge to continue"',
                    ]
                  : null;
                return {
                  isError: true,
                  content: [{ type: "text", text: '{"error":"UNAUTHORIZED"}' }],
                  ...(authenticate
                    ? { _meta: { "mcp/www_authenticate": authenticate } }
                    : {}),
                };
              }
              if (!user.permissions.includes(d.access))
                return {
                  isError: true,
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        error: "ACCESS_DENIED",
                        reason: accessDenialReason(
                          user,
                          d.access,
                          Boolean(config.oauth),
                        ),
                        requiredPermission: d.access,
                      }),
                    },
                  ],
                  ...insufficientScopeMeta(config.oauth, user, d.access),
                };
              // A settled mutation still needs its HTTP/SSE response flushed.
              // A closed client alone cannot release a running async handler.
              finishReleaseActivity = trackReleaseResponse(releaseDrain, res);
              const withProgress = async (operation) => {
                if (!streamProgress) return operation();
                authorize(user, args, "read");
                await notifyProgress(extra, 1, "Collecting project evidence");
                const result = await operation();
                await notifyProgress(extra, 2, "Project evidence returned");
                return result;
              };
              if (name === "connection_overview") {
                const memberships = user.memberships?.length
                  ? user.memberships
                  : [user];
                const devices = [];
                const addDeviceProjects = (membership, device, projects) => {
                  if (args.expectedDevice && args.expectedDevice !== device)
                    return;
                  const agent = agents.get(device);
                  const registered =
                    agent !== undefined && agent.tenant === membership.tenant;
                  const health = registered
                    ? connectionHealth(
                        lastSeen.get(device),
                        agentHealth.get(device),
                      )
                    : null;
                  for (const project of projects) {
                    if (
                      args.expectedProject &&
                      args.expectedProject !== project
                    )
                      continue;
                    const activeProject =
                      registered &&
                      (!agent.dynamic || agent.projects?.includes(project));
                    const status = !registered
                      ? "GATEWAY_REGISTRATION_MISSING"
                      : !activeProject
                        ? "PROJECT_SCOPE_MISMATCH"
                        : health.online
                          ? "READY"
                          : health.connectionState === "never_seen"
                            ? "AGENT_NEVER_ONLINE"
                            : "AGENT_OFFLINE";
                    const nextAction = {
                      READY: "NONE",
                      GATEWAY_REGISTRATION_MISSING: "RUN_VM_CONNECTION_DOCTOR",
                      PROJECT_SCOPE_MISMATCH:
                        "VERIFY_ENROLLED_PROJECT_AND_GRANT",
                      AGENT_NEVER_ONLINE: "CHECK_AGENT_SERVICE_LOGS",
                      AGENT_OFFLINE: "CHECK_AGENT_SERVICE_LOGS",
                    }[status];
                    devices.push({
                      device,
                      project,
                      status,
                      nextAction,
                      ...(health
                        ? { connectionState: health.connectionState }
                        : {}),
                      ...(registered &&
                      sessionChurn(agentHealth.get(device)).sessionChurn ===
                        "flapping"
                        ? {
                            sessionChurn: "flapping",
                            stabilityHint: "CHECK_PROXY_AND_POLL_TIMEOUTS",
                          }
                        : {}),
                    });
                  }
                };
                for (const membership of memberships) {
                  if (!membership?.tenant) continue;
                  if (membership.devices !== undefined) {
                    for (const [device, projects] of Object.entries(
                      membership.devices,
                    ))
                      addDeviceProjects(membership, device, projects);
                    continue;
                  }
                  for (const agent of agents.values()) {
                    if (agent.tenant !== membership.tenant) continue;
                    addDeviceProjects(
                      membership,
                      agent.id,
                      allowedProjects(user, agent) ?? [],
                    );
                  }
                }
                devices.sort(
                  (a, b) =>
                    a.device.localeCompare(b.device) ||
                    a.project.localeCompare(b.project),
                );
                const expectedNotGranted =
                  Boolean(args.expectedDevice || args.expectedProject) &&
                  devices.length === 0;
                const overview = {
                  overallStatus: expectedNotGranted
                    ? args.expectedProject && !args.expectedDevice
                      ? "ACCOUNT_PROJECT_GRANT_MISSING"
                      : "ACCOUNT_GRANT_MISSING"
                    : !devices.length
                      ? "NO_GRANTED_DEVICES"
                      : devices.every((entry) => entry.status === "READY")
                        ? "READY"
                        : "NEEDS_ATTENTION",
                  ...(expectedNotGranted
                    ? {
                        ...(args.expectedDevice
                          ? { expectedDevice: args.expectedDevice }
                          : {}),
                        ...(args.expectedProject
                          ? { expectedProject: args.expectedProject }
                          : {}),
                        nextAction:
                          "CHECK_MAIN_PLATFORM_ACCOUNT_AND_DEVICE_PAIRING",
                      }
                    : {}),
                  readyCount: devices.filter(
                    (entry) => entry.status === "READY",
                  ).length,
                  attentionCount: devices.filter(
                    (entry) => entry.status !== "READY",
                  ).length,
                  devices,
                };
                return {
                  content: [{ type: "text", text: JSON.stringify(overview) }],
                  structuredContent: overview,
                };
              }
              if (name === "account_diagnostics") {
                const memberships = (
                  user.memberships?.length ? user.memberships : [user]
                ).map((membership) => ({
                  tenant: membership.tenant,
                  permissions: [...(membership.permissions ?? [])].sort(),
                  devices:
                    membership.devices === undefined
                      ? null
                      : Object.fromEntries(
                          Object.entries(membership.devices)
                            .sort(([a], [b]) => a.localeCompare(b))
                            .map(([device, projects]) => [
                              device,
                              [...projects].sort(),
                            ]),
                        ),
                }));
                const visibleAgents = [...agents.values()]
                  .filter((agent) => allowedProjects(user, agent)?.length)
                  .map((agent) => ({
                    id: agent.id,
                    tenant: agent.tenant,
                    projects: (agent.projects ?? [])
                      .filter((project) =>
                        allowedProjects(user, agent)?.includes(project),
                      )
                      .sort(),
                    ...connectionHealth(
                      lastSeen.get(agent.id),
                      agentHealth.get(agent.id),
                    ),
                    ...sessionChurn(agentHealth.get(agent.id)),
                    dynamic: Boolean(agent.dynamic),
                  }))
                  .sort((a, b) => a.id.localeCompare(b.id));
                return {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        subject: user.subject ?? null,
                        dynamic: Boolean(user.dynamic),
                        access: accessSummary(user, Boolean(config.oauth)),
                        memberships,
                        visibleAgents,
                      }),
                    },
                  ],
                };
              }
              if (name === "list_devices") {
                const devicesById = new Map();
                for (const agent of agents.values()) {
                  const projects = allowedProjects(user, agent);
                  if (!membershipFor(user, agent.tenant) || !projects?.length)
                    continue;
                  devicesById.set(agent.id, {
                    id: agent.id,
                    projects,
                    online: connectionHealth(
                      lastSeen.get(agent.id),
                      agentHealth.get(agent.id),
                    ).online,
                  });
                }

                const memberships = user.memberships?.length
                  ? user.memberships
                  : [user];
                for (const membership of memberships) {
                  if (!membership?.devices) continue;
                  for (const [device, projects] of Object.entries(
                    membership.devices,
                  )) {
                    const knownAgent = agents.get(device);
                    if (
                      !projects?.length ||
                      devicesById.has(device) ||
                      knownAgent
                    )
                      continue;
                    devicesById.set(device, {
                      id: device,
                      projects,
                      online: false,
                    });
                  }
                }

                const devices = [...devicesById.values()].sort((a, b) =>
                  a.id.localeCompare(b.id),
                );
                const account = {
                  tenants: memberships
                    .map((membership) => membership.tenant)
                    .filter(Boolean)
                    .sort(),
                  explicitDeviceGrants: Object.fromEntries(
                    memberships
                      .filter((membership) => membership.devices)
                      .flatMap((membership) =>
                        Object.entries(membership.devices).map(
                          ([device, projects]) => [
                            device,
                            [...projects].sort(),
                          ],
                        ),
                      )
                      .sort(([a], [b]) => a.localeCompare(b)),
                  ),
                };
                return {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({ devices, account }),
                    },
                  ],
                };
              }
              if (name === "compact_work_brief") {
                const result = await withProgress(() =>
                  getCompactWorkBrief(user, args),
                );
                return {
                  content: [{ type: "text", text: JSON.stringify(result) }],
                  structuredContent: result,
                };
              }
              if (name === "chat_workspace_open") {
                const result = await withProgress(() =>
                  getChatWorkspaceOpen(user, args),
                );
                return {
                  content: [{ type: "text", text: JSON.stringify(result) }],
                  structuredContent: result,
                };
              }
              if (name === "multi_chat_sync") {
                const result = await getMultiChatSync(user, args);
                return {
                  content: [{ type: "text", text: JSON.stringify(result) }],
                  structuredContent: result,
                };
              }
              if (name === "context_resume") {
                const result = await withProgress(() =>
                  getContextResume(user, args),
                );
                return {
                  content: [{ type: "text", text: JSON.stringify(result) }],
                  structuredContent: result,
                };
              }
              if (name === "render_codebridge_status") {
                authorize(user, args, "read");
                if (streamProgress)
                  await notifyProgress(extra, 1, "Collecting project evidence");
                const result = await getMissionControlBrief(user, args);
                if (streamProgress)
                  await notifyProgress(extra, 2, "Project snapshot returned");
                return {
                  content: [{ type: "text", text: compactStatusText(result) }],
                  structuredContent: result,
                };
              }
              if (name === "fleet_overview") {
                const result = await fleetOverview(user, args);
                return {
                  content: [{ type: "text", text: JSON.stringify(result) }],
                };
              }
              if (name === "fast_context") {
                const result = await withProgress(() =>
                  fastContext(user, args),
                );
                return {
                  content: [{ type: "text", text: JSON.stringify(result) }],
                };
              }
              if (name === "fast_read_batch") {
                const result = await withProgress(() =>
                  fastReadBatch(user, args),
                );
                return {
                  content: [{ type: "text", text: JSON.stringify(result) }],
                };
              }
              if (ciDispatch && name === "ci_status_failure_log") {
                const result = await ciDispatch(name, args);
                return {
                  content: [{ type: "text", text: JSON.stringify(result) }],
                };
              }
              if (githubDispatch && name.startsWith("github_")) {
                const result = await githubDispatch(name, args);
                return {
                  content: [{ type: "text", text: JSON.stringify(result) }],
                };
              }
              const result = await withProgress(() =>
                forward(user, name, args),
              );
              if (name === "studio_desktop_evidence_image") {
                // The agent has independently checked its private file and
                // SHA-256. Revalidate the envelope here before emitting an
                // MCP image; never echo base64 into text or structured data.
                const decoded = decodeForwardedResult(result);
                if (!decoded.ok) return result;
                return toStudioImageToolResult(
                  decoded.value,
                  args.expectedSha256,
                  args.evidenceId,
                );
              }
              // Keep the legacy text receipt, but also expose the same bounded
              // file result to clients that consume structured MCP responses.
              if (
                [
                  "read_file",
                  "read_file_range",
                  "read_file_tail",
                  "read_files_batch",
                  "inspect_large_file",
                  "read_large_file_range",
                  "write_file",
                  "edit_file",
                  "edit_large_file",
                  "write_files_atomic",
                ].includes(name)
              ) {
                const decoded = decodeForwardedResult(result);
                if (
                  !result?.isError &&
                  decoded.ok &&
                  decoded.value !== null &&
                  typeof decoded.value === "object" &&
                  !Array.isArray(decoded.value)
                )
                  return { ...result, structuredContent: decoded.value };
                if (!result?.isError) fail("INVALID_AGENT_RESULT");
              }
              return result;
            } catch (e) {
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: JSON.stringify(
                      e.code === "DEVICE_TIMEOUT"
                        ? {
                            error: "DEVICE_TIMEOUT",
                            retry:
                              "Inspect state before repeating writes; reuse the same quality-gate requestKey.",
                          }
                        : publicError(e),
                    ),
                  },
                ],
              };
            } finally {
              finishReleaseActivity?.();
            }
          },
        );
      // Use one canonical public JSON-Schema converter in both OAuth and
      // non-OAuth modes. SDK default discovery on Zod v4 omits
      // additionalProperties:false, whereas the protected origin publishes
      // the closed contract. Keep authorization and handlers unchanged.
      mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: publicTools,
      }));

      mcp.registerResource(
        "KMJ CodeBridge status card",
        KMJ_STATUS_RESOURCE_URI,
        {
          title: "KMJ TECHNO Project Status",
          mimeType: "text/html;profile=mcp-app",
          description:
            "Lightweight branded status display, zero remote scripts.",
        },
        async (uri) => ({
          contents: [
            {
              uri: uri.href,
              mimeType: "text/html;profile=mcp-app",
              text: KMJ_STATUS_HTML,
              _meta: {
                ui: {
                  prefersBorder: true,
                  csp: {
                    connectDomains: [],
                    resourceDomains: ["https://raw.githubusercontent.com"],
                  },
                },
              },
            },
          ],
        }),
      );

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: !streamProgress,
      });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, data);
    } catch (e) {
      json(res, e.code === "BODY_TOO_LARGE" ? 413 : 400, publicError(e));
    }
  });
  server.requestTimeout = 20000;
  server.headersTimeout = 10000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });
  releaseDrain.start();
  return {
    url: `http://${config.host}:${server.address().port}`,
    close: async () => {
      nativeAgentEvidence.clear();
      nativeHealthTickets.close();
      releaseDrain.close();
      for (const wake of waiting.values()) wake();
      for (const p of pending.values()) p.reject();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
