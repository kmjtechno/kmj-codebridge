import { requestRenewal } from "./renewal.js";
import {
  loadPilotSigner,
  pilotReceiptMessage,
} from "./hosted-metering-pilot.js";
import { readJsonLimited } from "./http.js";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { enrolledAgentSchema } from "./config.js";
import { resolveAgentGatewayCredential } from "./agent-gateway-credential.js";
import { createSignedUpdateHint, HINT_HEADER } from "./signed-update-hint.js";
import { AgentUpdateGuard } from "./update-maintenance.js";
import { WindowsAgentDrainGuard } from "./windows-agent-drain.js";
import { JobRunner } from "./jobs.js";
import { AutopilotJournal } from "./autopilot.js";
import { AgentCoordination } from "./agent-coordination.js";
import { startOptionalAutopilotContinuationBridge } from "./autopilot-continuation-bridge.js";
import { startAutopilotGateWorker } from "./autopilot-gate-worker.js";
import { startWorkspaceJobWorker } from "./workspace-job-worker.js";
import { startIsolatedRepairWorker } from "./autopilot-repair-worker.js";
import { startGitHubCiWatchWorker } from "./autopilot-ci-watch-worker.js";
import {
  configuredWorktreeLaneLimit,
  WorktreeLanes,
} from "./worktree-lanes.js";
import {
  startLocalFirstCodingWorker,
  codingRouteApproved,
} from "./autopilot-coding-worker.js";
import { createNativeModelFabricWorkerModel } from "./native-modelfabric-worker-model.js";
import { createNativeDevicePilotWorkerModel } from "./native-modelfabric-device-pilot-worker.js";
import { modelFabricOnlyCodingProjects } from "./native-modelfabric-runtime-policy.js";
import {
  createDisabledLocalModel,
  createDisabledLegacyRouter,
} from "./modelfabric-only-disabled-inference.js";
import { AuditLedger } from "./audit.js";
import {
  supervisorRequest,
  windowsSupervisorRequest,
  ELITE_CLOUDOS_SUPERVISOR_SOCKET,
  ELITE_DEV_SUPERVISOR_SOCKET,
  ELITE_MAIL_SUPERVISOR_SOCKET,
  ELITE_KRISTI_SUPERVISOR_SOCKET,
} from "./supervisor-client.js";
import { createDispatcher } from "./tools.js";
import {
  createToolGuardHost,
  registerReadOnlyProjectGuard,
} from "./tool-guard-host.js";
import { createLicenseProvider } from "./license-provider.js";
import { refreshLicensedJobCapacity } from "./licensed-job-concurrency.js";
import { fail, publicError } from "./errors.js";
import { acquireAgentLock, releaseAgentLock } from "./agent-lock.js";
import { singleFlightClose } from "./single-flight-close.js";
import {
  AgentConnectionMarker,
  AgentConnectionRecorder,
  gatewayFailureCode,
} from "./agent-connection-status.js";
import { VERSION } from "./version.js";

// Must stay above the gateway's AGENT_POLL_WAIT_CAP_MS (src/gateway.js), or an
// idle long poll is aborted and counted as a connection failure.
export const AGENT_REQUEST_TIMEOUT_MS = 20000;
// Exact project-binding guard shared by startup and hermetic profile tests.
// A dedicated socket never authorizes access to a different enrolled project.
export function resolveEliteKristiSupervisorSocket(
  config,
  {
    env = process.env,
    platform = process.platform,
    stat = fs.lstatSync,
    uid = process.getuid?.(),
    gid = process.getgid?.(),
  } = {},
) {
  const flag = env.KMJ_CODEBRIDGE_ELITE_KRISTI_SUPERVISOR_BIND;
  if (flag === undefined) {
    if (config.supervisorSocket === ELITE_KRISTI_SUPERVISOR_SOCKET)
      throw new Error("ELITE_KRISTI_SUPERVISOR_BINDING_DENIED");
    return config.supervisorSocket;
  }
  if (
    flag !== "1" ||
    platform !== "linux" ||
    config.id !== "kmj-kristi-kmj-elite" ||
    config.projects?.length !== 1 ||
    config.projects[0]?.id !== "kmj-kristi" ||
    (config.supervisorSocket &&
      config.supervisorSocket !== ELITE_KRISTI_SUPERVISOR_SOCKET) ||
    config.supervisorPipe ||
    config.supervisorTokenFile ||
    !Number.isSafeInteger(uid) ||
    uid === 0 ||
    !Number.isSafeInteger(gid)
  )
    throw new Error("ELITE_KRISTI_SUPERVISOR_BINDING_DENIED");
  // The fixed socket MUST already be installed under the dedicated
  // kmjkristicb identity. Do not allow startup to silently fall back to Main
  // Platform or CloudOS when the socket is absent or malformed.
  try {
    const parent = stat("/run/kmj-codebridge-kristi");
    const socket = stat(ELITE_KRISTI_SUPERVISOR_SOCKET);
    if (
      !parent.isDirectory() ||
      parent.uid !== 0 ||
      (parent.mode & 0o022) !== 0 ||
      !socket.isSocket() ||
      socket.uid !== uid ||
      socket.gid !== gid ||
      socket.nlink !== 1 ||
      (socket.mode & 0o777) !== 0o600
    )
      throw new Error("INVALID_KRISTI_SOCKET");
  } catch {
    throw new Error("ELITE_KRISTI_SUPERVISOR_BINDING_UNAVAILABLE");
  }
  return ELITE_KRISTI_SUPERVISOR_SOCKET;
}

export function assertSupervisorProjectSocketScope(config) {
  const kristi = config.id === "kmj-kristi-kmj-elite";
  if (
    (kristi &&
      config.supervisorSocket &&
      config.supervisorSocket !== ELITE_KRISTI_SUPERVISOR_SOCKET) ||
    (config.supervisorSocket === ELITE_KRISTI_SUPERVISOR_SOCKET &&
      (!kristi ||
        config.projects?.length !== 1 ||
        config.projects[0]?.id !== "kmj-kristi"))
  )
    throw new Error("ELITE_KRISTI_SUPERVISOR_PROJECT_MISMATCH");
  // Enforce Mail's device boundary BEFORE other profiles. The generic Main
  // Platform socket otherwise has no project-specific scope in this helper.
  if (
    config.id === "kmj-mail-engine-kmj-elite" &&
    config.supervisorSocket &&
    config.supervisorSocket !== ELITE_MAIL_SUPERVISOR_SOCKET
  )
    throw new Error("ELITE_MAIL_SUPERVISOR_PROJECT_MISMATCH");
  const scopes = [
    [
      ELITE_CLOUDOS_SUPERVISOR_SOCKET,
      "kmj-cloudos",
      "ELITE_CLOUDOS_SUPERVISOR_PROJECT_MISMATCH",
    ],
    [
      ELITE_DEV_SUPERVISOR_SOCKET,
      "kmj-codebridge",
      "ELITE_DEV_SUPERVISOR_PROJECT_MISMATCH",
    ],
    [
      ELITE_MAIL_SUPERVISOR_SOCKET,
      "kmj-mail-engine",
      "ELITE_MAIL_SUPERVISOR_PROJECT_MISMATCH",
    ],
  ];
  for (const [socket, project, reason] of scopes) {
    if (
      config.supervisorSocket === socket &&
      (config.projects?.length !== 1 ||
        config.projects[0]?.id !== project ||
        (socket === ELITE_MAIL_SUPERVISOR_SOCKET &&
          config.id !== "kmj-mail-engine-kmj-elite"))
    )
      throw new Error(reason);
  }
}

// Operator-selected via a root-owned systemd drop-in. No private enrollment
// file rewrite is necessary: this exact read-only socket is usable ONLY by
// the separately enrolled Elite kmjdev development agent. Neither generic
// environment paths nor agent-controlled project settings are accepted.
export function resolveEliteDevSupervisorSocket(
  config,
  {
    env = process.env,
    platform = process.platform,
    stat = fs.lstatSync,
    uid = process.getuid?.(),
    gid = process.getgid?.(),
  } = {},
) {
  const flag = env.KMJ_CODEBRIDGE_ELITE_DEV_SUPERVISOR_BIND;
  if (flag === undefined) return config.supervisorSocket;
  if (
    flag !== "1" ||
    platform !== "linux" ||
    config.id !== "kmj-codebridge-elite" ||
    config.projects?.length !== 1 ||
    config.projects[0]?.id !== "kmj-codebridge" ||
    (config.supervisorSocket &&
      config.supervisorSocket !== ELITE_DEV_SUPERVISOR_SOCKET) ||
    config.supervisorPipe ||
    config.supervisorTokenFile ||
    !Number.isSafeInteger(uid) ||
    uid === 0 ||
    !Number.isSafeInteger(gid)
  )
    throw new Error("ELITE_DEV_SUPERVISOR_BINDING_DENIED");
  // The fixed socket MUST already be installed under the dedicated
  // kmjdev identity. Do not allow startup to silently fall back to Main
  // Platform or CloudOS when the socket is absent or malformed.
  try {
    const parent = stat("/run/kmj-codebridge-dev");
    const socket = stat(ELITE_DEV_SUPERVISOR_SOCKET);
    if (
      !parent.isDirectory() ||
      parent.uid !== 0 ||
      (parent.mode & 0o022) !== 0 ||
      !socket.isSocket() ||
      socket.uid !== uid ||
      socket.gid !== gid ||
      socket.nlink !== 1 ||
      (socket.mode & 0o777) !== 0o600
    )
      throw new Error("INVALID_DEV_SOCKET");
  } catch {
    throw new Error("ELITE_DEV_SUPERVISOR_BINDING_UNAVAILABLE");
  }
  return ELITE_DEV_SUPERVISOR_SOCKET;
}

// Operator opt-in for the separately enrolled ELITE Mail Engine agent only.
// Never select a caller-provided path or share the Main Platform root socket.
// A trusted, root-owned owner-signed installer must provision the socket;
// this source-only gate cannot provision or start any service.
export function resolveEliteMailSupervisorSocket(
  config,
  {
    env = process.env,
    platform = process.platform,
    stat = fs.lstatSync,
    uid = process.getuid?.(),
    gid = process.getgid?.(),
  } = {},
) {
  const flag = env.KMJ_CODEBRIDGE_ELITE_MAIL_SUPERVISOR_BIND;
  if (flag === undefined) {
    // A copied enrollment file cannot silently opt into root RPC.
    if (config.supervisorSocket === ELITE_MAIL_SUPERVISOR_SOCKET)
      throw new Error("ELITE_MAIL_SUPERVISOR_BINDING_DENIED");
    return config.supervisorSocket;
  }
  if (
    flag !== "1" ||
    platform !== "linux" ||
    config.id !== "kmj-mail-engine-kmj-elite" ||
    config.projects?.length !== 1 ||
    config.projects[0]?.id !== "kmj-mail-engine" ||
    (config.supervisorSocket &&
      config.supervisorSocket !== ELITE_MAIL_SUPERVISOR_SOCKET) ||
    config.supervisorPipe ||
    config.supervisorTokenFile ||
    !Number.isSafeInteger(uid) ||
    uid === 0 ||
    !Number.isSafeInteger(gid)
  )
    throw new Error("ELITE_MAIL_SUPERVISOR_BINDING_DENIED");

  try {
    const parent = stat("/run/kmj-codebridge-mail");
    const socket = stat(ELITE_MAIL_SUPERVISOR_SOCKET);
    if (
      !parent.isDirectory() ||
      parent.uid !== 0 ||
      (parent.mode & 0o022) !== 0 ||
      !socket.isSocket() ||
      socket.uid !== uid ||
      socket.gid !== gid ||
      socket.nlink !== 1 ||
      (socket.mode & 0o777) !== 0o600
    )
      throw new Error("INVALID_MAIL_SOCKET");
  } catch {
    throw new Error("ELITE_MAIL_SUPERVISOR_BINDING_UNAVAILABLE");
  }
  return ELITE_MAIL_SUPERVISOR_SOCKET;
}

export async function startAgent(
  rawConfig,
  {
    createUpdateGuard = (options) =>
      process.platform === "win32"
        ? new WindowsAgentDrainGuard(options)
        : new AgentUpdateGuard(options),
  } = {},
) {
  const c = enrolledAgentSchema.parse(rawConfig);
  const worktreeLimit = configuredWorktreeLaneLimit(c);
  const dedicatedSocket = resolveEliteDevSupervisorSocket(c);
  if (dedicatedSocket !== undefined) c.supervisorSocket = dedicatedSocket;
  const mailSocket = resolveEliteMailSupervisorSocket(c);
  if (mailSocket !== undefined) c.supervisorSocket = mailSocket;
  // Validate the gateway's credential source before acquiring an agent lock,
  // starting workers, or contacting the network. No credential is logged.
  const gatewayCredential = await resolveAgentGatewayCredential(c);
  const receiptSigner = await loadPilotSigner(c);
  const url = new URL(c.gateway);
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
  )
    fail("HTTPS_REQUIRED");
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    fail("INVALID_GATEWAY_URL");
  if (c.license.mode === "free" && c.projects.length !== 1)
    fail("FREE_PROJECT_LIMIT");
  if (
    c.license.mode === "signed" &&
    c.license.fallbackToFree === true &&
    c.projects.length !== 1
  )
    fail("FREE_PROJECT_LIMIT");
  if (new Set(c.projects.map((p) => p.id)).size !== c.projects.length)
    fail("DUPLICATE_PROJECT");
  fs.mkdirSync(c.stateDir, { recursive: true, mode: 0o700 });
  const state = fs.realpathSync(c.stateDir);
  let laneBase;
  if (c.laneBaseDir !== undefined) {
    fs.mkdirSync(c.laneBaseDir, { recursive: true, mode: 0o700 });
    laneBase = fs.realpathSync(c.laneBaseDir);
  }
  if (c.license.mode === "signed")
    c.license.tokenFile = fs.realpathSync(c.license.tokenFile);
  for (const project of c.projects) {
    const root = fs.realpathSync(project.root);
    if (c.license.mode === "signed") {
      const tokenPath = fs.realpathSync(c.license.tokenFile);
      const tokenRel = path.relative(root, tokenPath);
      if (
        !tokenRel ||
        (!tokenRel.startsWith(".." + path.sep) &&
          tokenRel !== ".." &&
          !path.isAbsolute(tokenRel))
      )
        fail("LICENSE_INSIDE_PROJECT");
    }
    const rel = path.relative(root, state);
    if (
      !rel ||
      (!rel.startsWith(".." + path.sep) &&
        rel !== ".." &&
        !path.isAbsolute(rel))
    )
      fail("STATE_INSIDE_PROJECT");
    if (laneBase) {
      // Lane base must be disjoint from every project tree in both directions.
      for (const [a, b] of [
        [root, laneBase],
        [laneBase, root],
      ]) {
        const r = path.relative(a, b);
        if (
          !r ||
          (!r.startsWith(".." + path.sep) && r !== ".." && !path.isAbsolute(r))
        )
          fail("LANE_BASE_INSIDE_PROJECT");
      }
    }
  }
  const agentLock = acquireAgentLock(state);
  let runner;
  let autopilot;
  let audit;
  try {
    runner = new JobRunner(path.join(state, "jobs"), {
      archiveMaxEntries: c.jobArchiveMaxEntries,
      localResourceMode: c.localResourceMode,
    });
    autopilot = new AutopilotJournal(path.join(state, "autopilot"));
    audit = new AuditLedger(path.join(state, "audit"));
  } catch (e) {
    if (runner) await runner.close();
    releaseAgentLock(agentLock);
    throw e;
  }
  const licenseProvider = createLicenseProvider(c, state, {
    // Tamper-evident record of licence state changes, written to every project
    // ledger with the existing audit schema (no tool input or token content).
    onTransition: ({ to, code }) => {
      for (const project of c.projects)
        audit.append(project.id, {
          device: c.id,
          tool: "license_state",
          access: "read",
          risk: "READ",
          phase: "result",
          outcome: to === "ACTIVE" || to === "GRACE" ? "succeeded" : "failed",
          error: code ?? undefined,
        });
    },
  });
  // Revalidate at every individual job admission, not only the gateway
  // poll. A lease can expire or be revoked while queued work is waiting.
  runner.setAdmissionRefresh(() =>
    refreshLicensedJobCapacity(runner, licenseProvider),
  );
  // Apply the signed limit before autonomous workers start.
  refreshLicensedJobCapacity(runner, licenseProvider);
  const kristiSocket = resolveEliteKristiSupervisorSocket(c);
  if (kristiSocket !== undefined) c.supervisorSocket = kristiSocket;
  assertSupervisorProjectSocketScope(c);
  if (c.supervisorSocket && (c.supervisorPipe || c.supervisorTokenFile))
    throw new Error(
      "Configure either the Linux supervisor socket or the Windows pipe, not both.",
    );
  if (Boolean(c.supervisorPipe) !== Boolean(c.supervisorTokenFile))
    throw new Error(
      "supervisorPipe and supervisorTokenFile must be configured together.",
    );
  const supervisor = c.supervisorSocket
    ? {
        request: (request) => supervisorRequest(c.supervisorSocket, request),
      }
    : c.supervisorPipe
      ? {
          request: (request) =>
            windowsSupervisorRequest(
              { pipePath: c.supervisorPipe, tokenFile: c.supervisorTokenFile },
              request,
            ),
        }
      : null;
  // Owner requires ModelFabric for every AI workflow. No loopback Ollama
  // client or legacy provider router may be constructed in the live agent.
  const localModel = createDisabledLocalModel;
  let workerHandles = null;
  let workers = [];
  const activity = createUpdateGuard({
    stateDir: state,
    agentOwner: agentLock.owner,
    isIdle: () =>
      runner.active.size === 0 &&
      runner.pending.size === 0 &&
      workers.every((worker) => worker.isIdle()),
  });

  const toolGuardHost = createToolGuardHost();
  registerReadOnlyProjectGuard(toolGuardHost);
  const dispatch = createDispatcher(
    c,
    runner,
    licenseProvider,
    autopilot,
    supervisor,
    audit,
    localModel,
    () => workerHandles,
    toolGuardHost,
    createDisabledLegacyRouter,
  );
  const sharedLanes = new WorktreeLanes(state, laneBase, worktreeLimit);
  const gateWorker = startAutopilotGateWorker({
    activity,
    canStart: () => activity.canStart(),
    projects: c.projects,
    journal: autopilot,
    runner,
    licenseProvider,
    // Reuse audited WorktreeLanes boundaries. This never executes another
    // agent's dirty checkout; enabling still requires admin-approved gates.
    lanes: sharedLanes,
  });
  const repairWorker = startIsolatedRepairWorker({
    activity,
    canStart: () => activity.canStart(),
    projects: c.projects,
    journal: autopilot,
    runner,
    licenseProvider,
    lanes: sharedLanes,
  });
  let ownerCiMailbox;
  const ciWatchWorker = startGitHubCiWatchWorker({
    activity,
    canStart: () => activity.canStart(),
    projects: c.projects,
    journal: autopilot,
    postOwnerObservation: (project, observation) => {
      ownerCiMailbox ??= new AgentCoordination(state);
      return ownerCiMailbox.post(project, observation);
    },
    licenseProvider,
  });
  const nativeCodingModels = new WeakMap();
  const codingWorker = startLocalFirstCodingWorker({
    activity,
    canStart: () => activity.canStart(),
    // Never enroll local/FreeLLMAPI worker configs in the actual agent.
    projects: modelFabricOnlyCodingProjects(c.projects),
    journal: autopilot,
    runner,
    licenseProvider,
    localModel,
    cloudModel: (project) => {
      const approvedConfig = project.autopilotCodingWorker;
      if (!modelFabricOnlyCodingProjects([project]).length) {
        return {
          status: async () => ({
            available: false,
            activeRequest: false,
            models: [],
          }),
          generate: async () => {
            throw new Error("MODELFABRIC_ONLY_CODING_POLICY_REQUIRED");
          },
        };
      }
      if (approvedConfig.nativeDevicePilot !== undefined) {
        const cached = nativeCodingModels.get(project);
        const fingerprint = JSON.stringify(approvedConfig.nativeDevicePilot);
        if (
          cached?.config === approvedConfig &&
          cached.pilotFingerprint === fingerprint
        )
          return cached.model;
        const model = createNativeDevicePilotWorkerModel({
          agent: c,
          project,
          deviceCredential: gatewayCredential,
          authorized: () => codingRouteApproved(approvedConfig),
        });
        nativeCodingModels.set(project, {
          config: approvedConfig,
          pilotFingerprint: fingerprint,
          model,
        });
        return model;
      }
      const tokenEnv = approvedConfig.nativeTokenEnv;
      const token = process.env[tokenEnv];
      const cached = nativeCodingModels.get(project);
      if (cached?.config === approvedConfig && cached.token === token)
        return cached.model;
      const model = createNativeModelFabricWorkerModel({
        token,
        authorized: () =>
          project.writable === true &&
          project.autopilotCodingWorker === approvedConfig &&
          approvedConfig.inferenceRoute === "native-verified-free-cloud-only" &&
          approvedConfig.nativeTokenEnv === tokenEnv &&
          process.env[tokenEnv] === token &&
          codingRouteApproved(approvedConfig),
      });
      nativeCodingModels.set(project, {
        config: approvedConfig,
        token,
        model,
      });
      return model;
    },
    lanes: sharedLanes,
  });
  // Opt-in Main Platform workspace tool queue. Uses ONLY the device's existing signed-license
  // renewal credential and that endpoint's own origin; no new listener, URL or installer.
  const renewalConfig =
    c.license.mode === "signed" ? c.license.renewal : undefined;
  const workspaceJobWorker = startWorkspaceJobWorker({
    activity,
    projects: c.projects,
    runner,
    licenseProvider,
    origin: renewalConfig ? new URL(renewalConfig.endpoint).origin + "/" : null,
    credential: renewalConfig?.credential ?? null,
  });
  workers = [
    gateWorker,
    workspaceJobWorker,
    repairWorker,
    ciWatchWorker,
    codingWorker,
  ];
  const continuationBridge = startOptionalAutopilotContinuationBridge({
    journal: autopilot,
    stateDir: state,
    projects: c.projects.map((project) => project.id),
  });
  activity.start();
  const controller = new AbortController();
  let stopped = false;
  workerHandles = {
    gate: gateWorker.enabledProjects,
    repair: repairWorker.enabledProjects,
    githubCiWatch: ciWatchWorker.enabledProjects,
    // Retired worker: keep the disabled compatibility status, not an object
    // or lifecycle hook that can never execute in ModelFabric-only agents.
    localDraft: [],
    coding: codingWorker.enabledProjects,
    nativeCodingReadiness: (projectId) => {
      const project = c.projects.find((item) => item.id === projectId);
      const config = project?.autopilotCodingWorker;
      if (
        project?.writable !== true ||
        config?.inferenceRoute !== "native-verified-free-cloud-only" ||
        !codingRouteApproved(config)
      )
        return "NOT_AUTHORIZED";
      if (config.nativeDevicePilot !== undefined) {
        const cached = nativeCodingModels.get(project);
        if (
          cached?.config !== config ||
          cached.pilotFingerprint !== JSON.stringify(config.nativeDevicePilot)
        )
          return "NOT_VERIFIED";
        return cached.model.readiness();
      }
      const token = process.env[config.nativeTokenEnv];
      if (
        typeof token !== "string" ||
        token.length !== 54 ||
        !/^kmjmf_[A-Za-z0-9]{48}$/.test(token)
      )
        return "NOT_AUTHORIZED";
      const cached = nativeCodingModels.get(project);
      if (cached?.config !== config || cached.token !== token)
        return "NOT_VERIFIED";
      return cached.model.readiness();
    },
    continuation: continuationBridge.projects,
    continuationStatus: (project) => continuationBridge.status(project),
    get agentRunning() {
      return !stopped;
    },
  };
  const cachedRuntimeIdentity = (() => {
    const identity = { version: VERSION, release: null };
    try {
      const marker = JSON.parse(
        fs.readFileSync(
          new URL("../.codebridge-release.json", import.meta.url),
          "utf8",
        ),
      );
      if (
        marker?.schema === 1 &&
        marker.version === VERSION &&
        Number.isSafeInteger(marker.sequence) &&
        marker.sequence >= 0 &&
        typeof marker.revision === "string" &&
        /^[a-f0-9]{40}$/.test(marker.revision) &&
        typeof marker.sha256 === "string" &&
        /^[a-f0-9]{64}$/.test(marker.sha256)
      )
        identity.release = {
          sequence: marker.sequence,
          version: marker.version,
          revision: marker.revision,
          sha256: marker.sha256,
        };
    } catch {}
    return identity;
  })();
  const onUpdateHint =
    process.platform === "linux" &&
    process.env.KMJ_SIGNED_UPDATE_HINTS === "1" &&
    url.protocol === "https:" &&
    c.supervisorSocket &&
    supervisor
      ? createSignedUpdateHint({
          sequence: cachedRuntimeIdentity.release?.sequence,
          request: supervisor.request,
          idle: () =>
            !stopped &&
            activity.canStart() &&
            runner.active.size === 0 &&
            runner.pending.size === 0 &&
            workers.every((worker) => worker.isIdle()),
        })
      : null;
  const connectionMarker = new AgentConnectionMarker(state);
  const connectionRecorder = new AgentConnectionRecorder(state);
  const markConnected = () => {
    connectionMarker.record(cachedRuntimeIdentity);
    connectionRecorder.record("CONNECTED");
  };
  const post = async (endpoint, data, timeoutMs = AGENT_REQUEST_TIMEOUT_MS) => {
    const response = await fetch(new URL(endpoint, c.gateway), {
      method: "POST",
      headers: {
        authorization: `Bearer ${gatewayCredential}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(data),
      signal: AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(timeoutMs),
      ]),
      redirect: "error",
    });
    if (!response.ok) {
      const error = new Error("GATEWAY_REQUEST_FAILED");
      error.code = gatewayFailureCode(response.status);
      throw error;
    }
    const payload = await readJsonLimited(response.body);
    markConnected();
    if (onUpdateHint && endpoint === "/agent/poll" && !payload)
      await onUpdateHint(response.headers.get(HINT_HEADER));
    return payload;
  };
  let nextRenewal = 0;
  const renew = async () => {
    if (
      c.license.mode !== "signed" ||
      !c.license.renewal ||
      Date.now() < nextRenewal
    )
      return;
    nextRenewal = Date.now() + c.license.renewal.intervalSeconds * 1000;
    const now = Math.floor(Date.now() / 1000);
    if (now + 60 < licenseProvider.trusted().lastTime) return;
    try {
      // Check the installed cache before requesting a strictly newer signed lease.
      // If it is expired, persisted high-water marks still constrain renewal.
      try {
        licenseProvider();
      } catch (e) {
        if (e.code === "LICENSE_CLOCK_ROLLBACK" || e.code === "LICENSE_REPLAY")
          return;
      }
      const renewal = await requestRenewal(
        c.license.renewal,
        c.license.keys,
        { tenant: c.tenant, device: c.id },
        licenseProvider.trusted().sequence,
        { signal: controller.signal },
      );
      const tmp = c.license.tokenFile + ".renew-" + process.pid;
      let fd;
      try {
        fd = fs.openSync(tmp, "wx", 0o600);
        fs.writeFileSync(fd, renewal.token);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(tmp, c.license.tokenFile);
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      }
      licenseProvider();
    } catch {
      // An outage never fabricates an entitlement or extends signed grace.
      // Tool dispatch independently revalidates the installed lease.
    }
  };
  const loop = (async () => {
    let failures = 0;
    let needsHealthProbe = true;
    while (!stopped) {
      try {
        await renew();
        // Refresh on every gateway poll, including after lease renewal,
        // expiry, revocation or missing tokens. No cached unlimited cap.
        refreshLicensedJobCapacity(runner, licenseProvider);
        if (needsHealthProbe) {
          await post("/agent/health", {
            nativeContextResume: 1,
            targetedAutopilotClaim: 1,
          });
          needsHealthProbe = false;
        }
        const work = await post("/agent/poll", {
          ...(onUpdateHint ? { signedUpdateHint: 1 } : {}),
          nativeContextResume: 1,
          targetedAutopilotClaim: 1,
        });
        failures = 0;
        if (work) {
          await activity.track(async () => {
            let result;
            let receiptMessage;
            try {
              if (work.metering !== undefined) {
                if (!receiptSigner)
                  throw Error("HOSTED_RECEIPT_SIGNER_MISSING");
                receiptMessage = pilotReceiptMessage(work.metering, work, c);
              }
              const output = await activity.run(() =>
                dispatch(work.tool, work.args, work.permissions),
              );
              result = {
                content: [{ type: "text", text: JSON.stringify(output) }],
              };
            } catch (e) {
              result = {
                isError: true,
                content: [
                  { type: "text", text: JSON.stringify(publicError(e)) },
                ],
              };
            }
            const delivery = {
              id: work.id,
              result,
              ...(receiptMessage && !result.isError
                ? { receiptSignature: receiptSigner(receiptMessage) }
                : {}),
            };
            try {
              await post("/agent/result", delivery);
            } catch (error) {
              // Retry only the identical already-executed unmetered result
              // once on a transient transport failure. Never dispatch
              // again, retry an authorization denial, or settle a meter twice.
              if (
                work.metering !== undefined ||
                controller.signal.aborted ||
                !(
                  error instanceof TypeError ||
                  error?.name === "TimeoutError" ||
                  error?.code === "GATEWAY_UNAVAILABLE"
                )
              )
                throw error;
              await delay(200, undefined, { signal: controller.signal });
              await post("/agent/result", delivery, 5000);
            }
          });
        }
      } catch (error) {
        if (stopped) break;
        connectionRecorder.record(error?.code);
        connectionMarker.disconnected();
        needsHealthProbe = true;
        failures = Math.min(failures + 1, 6);
        try {
          await delay(Math.min(10000, c.pollMs * 2 ** failures), undefined, {
            signal: controller.signal,
          });
        } catch {
          break;
        }
      }
    }
  })();
  return {
    close: singleFlightClose(async () => {
      stopped = true;
      activity.close();
      controller.abort();
      // Stop every worker's admission immediately, including coding, and wait
      // for all in-flight loops before closing shared jobs or releasing custody.
      await Promise.all([loop, ...workers.map((worker) => worker.close())]);
      continuationBridge.close();
      await runner.close();
      releaseAgentLock(agentLock);
    }),
  };
}
