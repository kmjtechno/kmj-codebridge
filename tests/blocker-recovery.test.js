import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { JobRunner } from "../src/jobs.js";
import { AutopilotJournal } from "../src/autopilot.js";
import { definitions, createDispatcher } from "../src/tools.js";
import { observeSupervisorSocket } from "../src/supervisor-socket-observation.js";
import {
  inspectBlockers,
  isTrustedWindowsSupervisorStatus,
  scopedSupervisorDoctorRequest,
  isTrustedMailSupervisorDeviceStatus,
  safeSupervisorRpcFailure,
  remediationTaskForBlocker,
} from "../src/blocker-recovery.js";

function fixture(
  t,
  runtimeSource = null,
  projectOptions = {},
  supervisorSocket = null,
  nativeSupervisor = null,
  runtimeScope = null,
) {
  const scopedDevice = runtimeScope?.device ?? "device1";
  const scopedProject = runtimeScope?.project ?? "project1";
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-blocker-recovery-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "project");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "unchanged.txt"), "other agent work\n");
  const runner = new JobRunner(path.join(base, "jobs"));
  t.after(async () => runner.close());
  const autopilot = new AutopilotJournal(path.join(base, "autopilot"));
  const license = () => ({
    features: ["read", "write", "execute"],
    limits: { concurrent_jobs: 1 },
  });
  const dispatch = createDispatcher(
    {
      id: scopedDevice,
      stateDir: path.join(base, "state"),
      ...(supervisorSocket ? { supervisorSocket } : {}),
      ...(nativeSupervisor
        ? {
            supervisorPipe: "\\\\.\\pipe\\kmj-codebridge-supervisor-p720",
            supervisorTokenFile: path.join(base, "supervisor.token"),
          }
        : {}),
      projects: [
        {
          id: scopedProject,
          root,
          writable: true,
          gates: {},
          commands: {},
          ...projectOptions,
        },
      ],
    },
    runner,
    license,
    autopilot,
    nativeSupervisor,
    null,
    undefined,
    runtimeSource,
  );
  return {
    dispatch,
    autopilot,
    scope: { device: scopedDevice, project: scopedProject },
    root,
  };
}

test("retired inference tools do not block external MCP development", () => {
  const result = inspectBlockers({
    clientVisibleTools: ["connection_doctor", "autopilot_status"],
  });
  assert.equal(result.mode, "READ_ONLY_ADVICE");
  assert.deepEqual(result.clientModelToolsMissing, []);
  assert.ok(
    !result.blockers.some(
      (entry) => entry.code === "CLIENT_TOOL_NOT_ADVERTISED",
    ),
  );
  assert.equal(result.externalClientExecution.requiresInternalModel, false);
  assert.equal(
    result.externalClientExecution.requiresInternalCodingWorker,
    false,
  );
  assert.equal(
    result.externalClientExecution.requiresAuthorizedToolAccess,
    true,
  );
  assert.equal(result.externalClientExecution.executionVerified, false);
  assert.equal(
    result.blockers.find(
      (entry) => entry.code === "NO_AUTONOMOUS_CODING_EXECUTOR",
    )?.scope,
    "INTERNAL_AUTONOMOUS_ONLY",
  );
  assert.equal(result.autonomousCodingProven, false);
  assert.equal(result.taskActuallyClaimed, false);
  assert.equal(result.productionOrBillingModified, false);
});

test("Main Platform client capture reports the missing fixed offsite diagnostic without granting root access", async (t) => {
  const { dispatch, scope } = fixture(t, null, {}, null, null, {
    device: "kmj-elite-main-platform",
    project: "kmj-main-platform",
  });
  const clientVisibleTools = [
    "connection_doctor",
    "local_model_status",
    "local_model_generate",
    "autopilot_local_draft",
  ];
  const result = await dispatch(
    "connection_doctor",
    { ...scope, clientVisibleTools },
    ["read"],
  );
  assert.deepEqual(result.blockerRecovery.clientModelToolsMissing, [
    "supervisor_main_platform_offsite_diagnostic",
  ]);
  const blocker = result.blockerRecovery.blockers.find(
    (entry) => entry.code === "CLIENT_TOOL_NOT_ADVERTISED",
  );
  assert.deepEqual(blocker?.evidence.missingTools, [
    "supervisor_main_platform_offsite_diagnostic",
  ]);
  assert.equal(blocker?.evidenceSource, "CALLER_CLIENT_TOOL_SNAPSHOT");
  assert.match(blocker?.nextAction ?? "", /refresh app\/catalog/);
  assert.equal(result.blockerRecovery.productionOrBillingModified, false);
  assert.equal(result.blockerRecovery.autonomousCodingProven, false);
  // This is only a client-capture report; no root command was executed.
  const ordinary = fixture(t);
  const unscoped = await ordinary.dispatch(
    "connection_doctor",
    { ...ordinary.scope, clientVisibleTools },
    ["read"],
  );
  assert.deepEqual(unscoped.blockerRecovery.clientModelToolsMissing, []);
});

test("project-required client tool names are fixed and cannot request arbitrary privileged tools", () => {
  assert.throws(
    () =>
      inspectBlockers({
        fixedProjectRequiredTools: [
          "supervisor_main_platform_production_activate",
        ],
      }),
    /INVALID_FIXED_CLIENT_TOOL_POLICY/,
  );
  assert.throws(
    () =>
      inspectBlockers({
        fixedProjectRequiredTools: [
          "supervisor_main_platform_offsite_diagnostic",
          "supervisor_main_platform_offsite_diagnostic",
        ],
      }),
    /INVALID_FIXED_CLIENT_TOOL_POLICY/,
  );
  const withoutCapture = inspectBlockers({
    fixedProjectRequiredTools: ["supervisor_main_platform_offsite_diagnostic"],
  });
  assert.equal(withoutCapture.clientModelToolsMissing, null);
  assert.ok(
    !withoutCapture.blockers.some(
      (entry) => entry.code === "CLIENT_TOOL_NOT_ADVERTISED",
    ),
  );
});

test("supervisor absent is diagnosed from runtime config without privilege escalation", async (t) => {
  const { dispatch, scope } = fixture(t);
  const report = await dispatch("connection_doctor", scope, ["read"]);
  assert.equal(report.blockerRecovery.supervisor.configured, false);
  assert.equal(report.blockerRecovery.supervisor.connectionVerified, false);
  const expectedCode =
    process.platform === "win32"
      ? "WINDOWS_SUPERVISOR_NOT_CONFIGURED"
      : process.platform === "linux"
        ? "SUPERVISOR_NOT_CONFIGURED"
        : "SUPERVISOR_UNSUPPORTED_PLATFORM";
  const expectedStatus =
    process.platform === "win32"
      ? "WINDOWS_PIPE_NOT_CONFIGURED"
      : process.platform === "linux"
        ? "NOT_CONFIGURED"
        : "UNSUPPORTED_OS";
  assert.equal(report.blockerRecovery.supervisor.status, expectedStatus);
  const issue = report.blockerRecovery.blockers.find(
    (entry) => entry.code === expectedCode,
  );
  assert.ok(issue, "platform-specific operator guidance must exist");
  assert.equal(report.blockerRecovery.supervisor.connectionVerified, false);
  assert.equal(report.blockerRecovery.productionOrBillingModified, false);
});

test("configured supervisor does not imply a live privileged socket", async (t) => {
  const { dispatch, scope } = fixture(
    t,
    null,
    {},
    "/run/kmj-codebridge/supervisor.sock",
  );
  const report = await dispatch("connection_doctor", scope, ["read"]);
  assert.equal(report.blockerRecovery.supervisor.configured, true);
  assert.equal(report.blockerRecovery.supervisor.connectionVerified, false);
  assert.equal(report.blockerRecovery.supervisor.connectionVerified, false);
  const os = report.blockerRecovery.supervisor.status;
  if (process.platform === "linux") {
    assert.ok(
      [
        "SOCKET_MISSING",
        "SOCKET_PRESENT_UNVERIFIED",
        "SOCKET_PROBE_UNAVAILABLE",
        "UNSAFE_SYMLINK",
        "INVALID_SOCKET_TYPE",
      ].includes(os),
      "Linux filesystem probe must distinguish actual socket state",
    );
  } else {
    assert.equal(
      os,
      process.platform === "win32"
        ? "WINDOWS_PIPE_NOT_CONFIGURED"
        : "UNSUPPORTED_OS",
    );
  }
  assert.equal(report.blockerRecovery.taskActuallyClaimed, false);
});

test("strict supervisor observation cannot invent verified health", () => {
  assert.throws(
    () => inspectBlockers({ supervisorConfigured: "yes" }),
    /INVALID_SUPERVISOR_OBSERVATION/,
  );
  const r = inspectBlockers({ supervisorConfigured: null });
  assert.equal(r.supervisor.status, "UNKNOWN");
  assert.equal(
    r.blockers.some((item) => item.code === "SUPERVISOR_NOT_CONFIGURED"),
    false,
  );
});

test("doctor requires a trusted live RPC, not a socket file alone", () => {
  const observation = {
    state: "SOCKET_PRESENT_UNVERIFIED",
    observedPlatform: "linux",
    socketExists: true,
    authenticated: false,
    noServiceMutation: true,
  };
  const unverified = inspectBlockers({
    supervisorConfigured: true,
    supervisorObservation: observation,
  });
  assert.equal(unverified.supervisor.connectionVerified, false);
  assert.equal(unverified.supervisor.status, "SOCKET_PRESENT_UNVERIFIED");
  assert.ok(
    unverified.blockers.some(
      (item) => item.code === "SUPERVISOR_HEALTH_NOT_VERIFIED",
    ),
  );

  const verified = inspectBlockers({
    supervisorConfigured: true,
    supervisorObservation: observation,
    supervisorHealthVerified: true,
  });
  assert.equal(verified.supervisor.connectionVerified, true);
  assert.equal(verified.supervisor.status, "LIVE_STATUS_VERIFIED");
  assert.equal(verified.supervisor.filesystemObservation, observation.state);
  assert.ok(
    !verified.blockers.some(
      (item) => item.code === "SUPERVISOR_HEALTH_NOT_VERIFIED",
    ),
  );
  // A verified socket does not imply AI coding, free billing or lease work.
  assert.equal(verified.autonomousCodingProven, false);
  assert.equal(verified.productionOrBillingModified, false);
  assert.equal(verified.taskActuallyClaimed, false);
});

test("doctor rejects invalid or forged live Supervisor health evidence", () => {
  const validSocket = {
    state: "SOCKET_PRESENT_UNVERIFIED",
    authenticated: false,
    noServiceMutation: true,
  };
  for (const invalid of [
    { supervisorConfigured: true, supervisorHealthVerified: "yes" },
    { supervisorConfigured: true, supervisorHealthVerified: true },
    {
      supervisorConfigured: false,
      supervisorHealthVerified: true,
      supervisorObservation: validSocket,
    },
    {
      supervisorConfigured: true,
      supervisorHealthVerified: true,
      supervisorObservation: {
        ...validSocket,
        state: "UNSAFE_SYMLINK",
      },
    },
  ])
    assert.throws(
      () => inspectBlockers(invalid),
      /INVALID_SUPERVISOR_LIVE_EVIDENCE/,
    );
});

test("Windows native Supervisor status needs trusted authenticated shape", () => {
  const ready = {
    service: "agent",
    platform: "win32",
    supervisor: "windows-native",
    installed: true,
    state: "unknown",
    runtime: { commit: "a".repeat(40), source: "git-detached" },
    restart: { supported: false },
    update: { supported: false },
  };
  assert.equal(isTrustedWindowsSupervisorStatus(ready), true);
  for (const forged of [
    null,
    { ...ready, supervisor: "linux" },
    { ...ready, platform: "linux" },
    { ...ready, service: "gateway" },
    { ...ready, installed: false },
    { ...ready, restart: { supported: "true" } },
    { ...ready, update: { supported: true } },
  ])
    assert.equal(isTrustedWindowsSupervisorStatus(forged), false);
});

test("Windows native pipe is not conflated with unsupported Linux socket", () => {
  const observation = {
    state: "WINDOWS_PIPE_CONFIGURED_UNVERIFIED",
    observedPlatform: "win32",
    socketExists: null,
    authenticated: false,
    noServiceMutation: true,
  };
  const unseen = inspectBlockers({
    supervisorConfigured: true,
    supervisorObservation: observation,
  });
  assert.equal(unseen.supervisor.connectionVerified, false);
  assert.ok(
    unseen.blockers.some(
      (entry) => entry.code === "WINDOWS_SUPERVISOR_HEALTH_NOT_VERIFIED",
    ),
  );
  const verified = inspectBlockers({
    supervisorConfigured: true,
    supervisorObservation: observation,
    supervisorHealthVerified: true,
  });
  assert.equal(verified.supervisor.status, "LIVE_STATUS_VERIFIED");
  assert.equal(verified.supervisor.connectionVerified, true);
  assert.ok(
    !verified.blockers.some((entry) =>
      entry.code.startsWith("WINDOWS_SUPERVISOR_"),
    ),
  );
  assert.equal(verified.autonomousCodingProven, false);
  assert.match(verified.supervisor.note, /does not prove/);
});

test("authenticated Windows status surfaces missing updater and process identity independently", () => {
  const status = {
    service: "agent",
    platform: "win32",
    supervisor: "windows-native",
    installed: true,
    state: "unknown",
    restart: { supported: false },
    update: { supported: false, reason: "WINDOWS_UPDATE_NOT_IMPLEMENTED" },
    activeProcessRuntime: {
      verified: false,
      reason: "PROCESS_IDENTITY_NOT_CORRELATED",
    },
  };
  const observation = {
    state: "WINDOWS_PIPE_CONFIGURED_UNVERIFIED",
    authenticated: false,
    noServiceMutation: true,
  };
  const input = {
    supervisorConfigured: true,
    supervisorObservation: observation,
    supervisorHealthVerified: true,
    windowsSupervisorStatus: status,
  };
  const result = inspectBlockers(input);
  assert.equal(result.supervisor.connectionVerified, true);
  assert.ok(
    result.blockers.some((b) => b.code === "WINDOWS_UPDATE_NOT_IMPLEMENTED"),
  );
  assert.ok(
    result.blockers.some(
      (b) => b.code === "WINDOWS_PROCESS_IDENTITY_NOT_CORRELATED",
    ),
  );
  assert.equal(result.productionOrBillingModified, false);
  assert.throws(
    () => inspectBlockers({ ...input, supervisorHealthVerified: false }),
    /INVALID_WINDOWS_SUPERVISOR_LIVE_EVIDENCE/,
  );
  assert.throws(
    () =>
      inspectBlockers({
        ...input,
        supervisorObservation: {
          ...observation,
          state: "SOCKET_PRESENT_UNVERIFIED",
        },
      }),
    /INVALID_WINDOWS_SUPERVISOR_LIVE_EVIDENCE/,
  );
});

test("Windows connection doctor validates native pipe response without starting tasks", async (t) => {
  if (process.platform !== "win32") return;
  let calls = 0;
  const supervisor = {
    request: async ({ op, service }) => {
      calls += 1;
      assert.deepEqual({ op, service }, { op: "status", service: "agent" });
      return {
        service: "agent",
        platform: "win32",
        supervisor: "windows-native",
        installed: true,
        state: "unknown",
        restart: { supported: false },
        update: {
          supported: false,
          reason: "WINDOWS_UPDATE_NOT_IMPLEMENTED",
        },
        activeProcessRuntime: {
          verified: false,
          reason: "PROCESS_IDENTITY_NOT_CORRELATED",
        },
      };
    },
  };
  const { dispatch, scope } = fixture(t, null, {}, null, supervisor);
  const report = await dispatch("connection_doctor", scope, ["read"]);
  assert.equal(calls, 1);
  assert.equal(report.blockerRecovery.supervisor.connectionVerified, true);
  assert.equal(
    report.blockerRecovery.supervisor.status,
    "LIVE_STATUS_VERIFIED",
  );
  assert.equal(report.blockerRecovery.autonomousCodingProven, false);
  assert.equal(report.blockerRecovery.productionOrBillingModified, false);
  assert.ok(
    report.blockerRecovery.blockers.some(
      (b) => b.code === "WINDOWS_UPDATE_NOT_IMPLEMENTED",
    ),
  );
  assert.ok(
    report.blockerRecovery.blockers.some(
      (b) => b.code === "WINDOWS_PROCESS_IDENTITY_NOT_CORRELATED",
    ),
  );
  supervisor.request = async () => ({ service: "agent", platform: "linux" });
  const refused = await dispatch("connection_doctor", scope, ["read"]);
  assert.equal(refused.blockerRecovery.supervisor.connectionVerified, false);
  assert.ok(
    refused.blockerRecovery.blockers.some(
      (entry) => entry.code === "WINDOWS_SUPERVISOR_HEALTH_NOT_VERIFIED",
    ),
  );
});

test("Linux socket preflight never connects, deletes files or mutates state", () => {
  const paths = [];
  const first = observeSupervisorSocket({
    platform: "linux",
    configured: true,
    lstat: (path) => {
      paths.push(path);
      return { isSocket: () => true, isSymbolicLink: () => false };
    },
  });
  assert.deepEqual(paths, ["/run/kmj-codebridge/supervisor.sock"]);
  assert.equal(first.state, "SOCKET_PRESENT_UNVERIFIED");
  assert.equal(first.authenticated, false);
  assert.equal(first.noServiceMutation, true);
  const unsafe = observeSupervisorSocket({
    platform: "linux",
    configured: true,
    lstat: () => ({ isSocket: () => true, isSymbolicLink: () => true }),
  });
  assert.equal(unsafe.state, "UNSAFE_SYMLINK");
});

test("Linux missing socket and access error are differentiated", () => {
  const absent = observeSupervisorSocket({
    platform: "linux",
    configured: true,
    lstat: () => {
      const e = new Error("not found");
      e.code = "ENOENT";
      throw e;
    },
  });
  const denied = observeSupervisorSocket({
    platform: "linux",
    configured: true,
    lstat: () => {
      const e = new Error("permission denied");
      e.code = "EACCES";
      throw e;
    },
  });
  assert.equal(absent.state, "SOCKET_MISSING");
  assert.equal(absent.socketExists, false);
  assert.equal(denied.state, "SOCKET_PROBE_UNAVAILABLE");
  assert.equal(denied.socketExists, null);
});

test("Windows agent never probes the Linux supervisor socket", () => {
  let called = false;
  const win = observeSupervisorSocket({
    platform: "win32",
    configured: false,
    lstat: () => {
      called = true;
      throw new Error("should not run");
    },
  });
  assert.equal(win.state, "UNSUPPORTED_OS");
  assert.equal(called, false);
  const report = inspectBlockers({
    supervisorConfigured: false,
    supervisorObservation: win,
  });
  assert.equal(report.supervisor.status, "UNSUPPORTED_OS");
  assert.equal(
    report.blockers.some((entry) => entry.code === "SUPERVISOR_NOT_CONFIGURED"),
    false,
  );
  assert.equal(
    report.blockers.some(
      (entry) => entry.code === "SUPERVISOR_UNSUPPORTED_PLATFORM",
    ),
    true,
  );
});

test("untrusted caller cannot forge a connected root supervisor", () => {
  assert.throws(
    () =>
      inspectBlockers({
        supervisorObservation: {
          state: "SOCKET_PRESENT_UNVERIFIED",
          authenticated: true,
          noServiceMutation: true,
        },
      }),
    /INVALID_SUPERVISOR_SOCKET_OBSERVATION/,
  );
  assert.throws(
    () =>
      inspectBlockers({
        supervisorObservation: {
          state: "CONNECTED",
          authenticated: false,
          noServiceMutation: true,
        },
      }),
    /INVALID_SUPERVISOR_SOCKET_OBSERVATION/,
  );
});

test("unknown client capture is not reported as missing", () => {
  const result = inspectBlockers();
  assert.equal(result.clientToolSnapshotProvided, false);
  assert.equal(result.clientModelToolsMissing, null);
  assert.equal(
    result.blockers.some((item) => item.code === "CLIENT_TOOL_NOT_ADVERTISED"),
    false,
  );
});

test("failed job bootstrap differs from an actually executed source test", () => {
  const missingRunner = inspectBlockers({ ciObservation: "job-no-steps" });
  const failedTest = inspectBlockers({ ciObservation: "executed-test-fail" });
  assert.equal(
    missingRunner.blockers.find((item) => item.code === "CI_NO_RUNNER_STEPS")
      ?.requiredCodeBridgeFeature,
    "FIRST_PARTY_CI_CAPACITY_AND_BOOTSTRAP_DIAGNOSTIC",
  );
  assert.equal(
    failedTest.blockers.find((item) => item.code === "CI_TEST_FAILURE")
      ?.requiredCodeBridgeFeature,
    "EXACT_HEAD_CI_FAILURE_TRIAGE",
  );
  assert.equal(
    missingRunner.blockers.some((item) => item.code === "CI_TEST_FAILURE"),
    false,
  );
});

test("configured but not started worker never implies a coder", () => {
  const report = inspectBlockers({
    workerConfiguration: { gate: true, localDraft: true },
    workerStarted: { gate: true, localDraft: false },
  });
  assert.equal(report.workerHealth.gate.loopStarted, true);
  assert.equal(report.workerHealth.localDraft.loopStarted, false);
  assert.equal(report.workerHealth.coding.configured, false);
  assert.equal(
    report.blockers.some(
      (item) =>
        item.code === "WORKER_CONFIGURED_NOT_STARTED" &&
        item.evidence.worker === "localDraft",
    ),
    true,
  );
  assert.equal(report.autonomousCodingProven, false);
});

test("unobserved worker cannot be declared stopped", () => {
  const report = inspectBlockers({
    workerConfiguration: { localDraft: true },
  });
  assert.equal(report.workerHealth.localDraft.loopStarted, null);
  assert.equal(
    report.blockers.some(
      (item) => item.code === "WORKER_CONFIGURED_NOT_STARTED",
    ),
    false,
  );
  assert.equal(
    report.blockers.some(
      (item) => item.code === "WORKER_STATUS_NOT_INSTRUMENTED",
    ),
    true,
  );
});

test("dirty project means preserve existing work and continue independently", () => {
  const report = inspectBlockers({ checkoutState: "dirty" });
  assert.equal(report.safeIndependentWorkCanContinue, true);
  assert.equal(
    report.blockers.some((item) => item.code === "CHECKOUT_DIRTY"),
    true,
  );
  assert.match(
    report.blockers.find((item) => item.code === "CHECKOUT_DIRTY").nextAction,
    /Preserve all uncommitted changes/,
  );
});

test("recovery doctor is callable from existing MCP client, remains read-only and never alters project files", async (t) => {
  const { dispatch, scope, root } = fixture(
    t,
    () => ({
      agentRunning: true,
      gate: ["project1"],
      repair: [],
      githubCiWatch: [],
      localDraft: [],
    }),
    {
      autopilotGateWorker: { enabled: true, gates: ["fast"] },
      autopilotLocalWorker: { enabled: true },
    },
  );
  assert.equal(definitions.connection_doctor.access, "read");
  const observed = await dispatch(
    "connection_doctor",
    {
      ...scope,
      clientVisibleTools: ["connection_doctor", "local_model_status"],
      ciObservation: "job-no-steps",
      checkoutState: "dirty",
    },
    ["read"],
  );
  assert.equal(observed.connection, "connected");
  assert.equal(observed.blockerRecovery.workerHealth.gate.loopStarted, true);
  assert.equal(
    observed.blockerRecovery.workerHealth.localDraft.loopStarted,
    false,
  );
  assert.deepEqual(observed.blockerRecovery.clientModelToolsMissing, []);
  assert.equal(
    observed.blockerRecovery.externalClientExecution.requiresInternalModel,
    false,
  );
  assert.equal(
    observed.blockerRecovery.blockers.some(
      (item) => item.code === "CI_NO_RUNNER_STEPS",
    ),
    true,
  );
  assert.equal(
    fs.readFileSync(path.join(root, "unchanged.txt"), "utf8"),
    "other agent work\n",
  );
  assert.deepEqual(fs.readdirSync(root), ["unchanged.txt"]);
});

test("permission and project boundary remain guarded", async (t) => {
  const { dispatch, scope } = fixture(t);
  await assert.rejects(
    dispatch("connection_doctor", scope, ["write"]),
    /ACCESS_DENIED/,
  );
  await assert.rejects(
    dispatch("connection_doctor", { ...scope, project: "someone-else" }, [
      "read",
    ]),
    /PROJECT_NOT_FOUND/,
  );
  await assert.rejects(
    dispatch(
      "connection_doctor",
      { ...scope, clientVisibleTools: ["bad tool"] },
      ["read"],
    ),
    /invalid_string|Invalid|ZodError|regex/i,
  );
});

test("falsified input cannot be mistaken for verified executor or billing authorization", () => {
  assert.throws(
    () => inspectBlockers({ clientVisibleTools: ["valid", "invalid token"] }),
    /INVALID_CLIENT_TOOL_OBSERVATION/,
  );
  assert.throws(
    () => inspectBlockers({ ciObservation: "ci-passed-forever" }),
    /INVALID_BLOCKER_OBSERVATION/,
  );
  const r = inspectBlockers({
    clientVisibleTools: [
      "local_model_status",
      "local_model_generate",
      "autopilot_local_draft",
    ],
    ciObservation: "passed",
    checkoutState: "clean",
  });
  assert.deepEqual(r.clientModelToolsMissing, []);
  assert.equal(r.autonomousCodingProven, false);
  assert.equal(r.productionOrBillingModified, false);
});

test("authorized waiting task hands off a bounded recovery feature without executing actions", async (t) => {
  const { dispatch, autopilot, scope, root } = fixture(t);
  const queued = autopilot.enqueue({
    project: "project1",
    key: "task:a",
    objective: "Review failed CI job",
  });
  const claimed = autopilot.claim("project1");
  assert.equal(claimed.id, queued.id);
  const result = await dispatch(
    "autopilot_wait",
    {
      ...scope,
      task: claimed.id,
      reason: "No GitHub Actions runner steps",
      leaseToken: claimed.leaseToken,
      blockerCode: "CI_NO_RUNNER_STEPS",
    },
    ["write"],
  );
  assert.equal(result.state, "waiting");
  assert.equal(result.remediation.queued, true);
  assert.equal(result.remediation.executionStarted, false);
  const recovery = autopilot.get(result.remediation.task, "project1");
  assert.equal(recovery.state, "queued");
  assert.equal(recovery.priority, 90);
  assert.match(
    recovery.objective,
    /FIRST_PARTY_CI_CAPACITY_AND_BOOTSTRAP_DIAGNOSTIC/,
  );
  assert.equal(recovery.dependsOn.length, 0);
  assert.equal(
    fs.readFileSync(path.join(root, "unchanged.txt"), "utf8"),
    "other agent work\n",
  );
});

test("invalid lease cannot queue a recovery task or pause another worker", async (t) => {
  const { dispatch, autopilot, scope } = fixture(t);
  autopilot.enqueue({
    project: "project1",
    key: "task:b",
    objective: "Important work",
  });
  const claimed = autopilot.claim("project1");
  await assert.rejects(
    dispatch(
      "autopilot_wait",
      {
        ...scope,
        task: claimed.id,
        reason: "Blocked",
        leaseToken: "00000000-0000-4000-8000-000000000000",
        blockerCode: "CLIENT_TOOL_NOT_ADVERTISED",
      },
      ["write"],
    ),
    /AUTOPILOT_LEASE_LOST/,
  );
  assert.equal(autopilot.get(claimed.id, "project1").state, "running");
  assert.equal(autopilot.status("project1", 50).counts.queued, 0);
});

test("recovery task IDs are scoped to source task and idempotent", (t) => {
  const { autopilot } = fixture(t);
  const uuid = "3f3f3f3f-1234-4123-8123-aaaa1234abcd";
  const spec = remediationTaskForBlocker("CHECKOUT_DIRTY", uuid);
  assert.match(spec.key, /^blocker:checkout_dirty:/);
  assert.equal(spec.key.includes("-"), false);
  const first = autopilot.enqueue({ project: "project1", ...spec });
  const repeated = autopilot.enqueue({ project: "project1", ...spec });
  assert.equal(repeated.id, first.id);
  assert.equal(spec.dependsOn.length, 0);
  assert.throws(
    () => remediationTaskForBlocker("ROOT_SHELL_OVERRIDE", uuid),
    /UNKNOWN_RECOVERY_CODE/,
  );
});

test("coding recovery respects the approved native-only route and still requires live evidence", () => {
  const report = inspectBlockers({
    workerConfiguration: { coding: true },
    workerStarted: { coding: true },
  });
  const blocker = report.blockers.find(
    (entry) => entry.code === "NO_AUTONOMOUS_CODING_EXECUTOR",
  );
  assert.match(blocker.nextAction, /native ModelFabric/);
  assert.match(blocker.nextAction, /private-source consent/);
  assert.match(blocker.nextAction, /no paid or local fallback/);
  assert.match(blocker.nextAction, /Never switch routes/);
  assert.equal(report.autonomousCodingProven, false);
  assert.equal(report.taskActuallyClaimed, false);
});

test("expanded tool catalogs retain a hard bound", async (t) => {
  const { dispatch, scope } = fixture(t);
  const clientVisibleTools = [
    "local_model_status",
    "local_model_generate",
    "autopilot_local_draft",
    ...Array.from({ length: 253 }, (_, i) => `tool_${i}`),
  ];
  const result = await dispatch(
    "connection_doctor",
    { ...scope, clientVisibleTools },
    ["read"],
  );
  assert.deepEqual(result.blockerRecovery.clientModelToolsMissing, []);
  assert.equal(result.blockerRecovery.autonomousCodingProven, false);
  const oversized = [...clientVisibleTools, "tool_extra"];
  assert.throws(
    () => inspectBlockers({ clientVisibleTools: oversized }),
    /INVALID_CLIENT_TOOL_OBSERVATION/,
  );
  await assert.rejects(
    dispatch("connection_doctor", { ...scope, clientVisibleTools: oversized }, [
      "read",
    ]),
    /256|too_big|ZodError/i,
  );
});

test("trusted supervisor failures expose only categorical status", () => {
  for (const code of [
    "SUPERVISOR_UNAVAILABLE",
    "SUPERVISOR_TIMEOUT",
    "SUPERVISOR_UNAUTHENTICATED",
    "SUPERVISOR_INVALID_RESPONSE",
    "SUPERVISOR_RESPONSE_TOO_LARGE",
  ])
    assert.equal(safeSupervisorRpcFailure({ code }), code);
  for (const unexpected of [
    null,
    new Error("private token path"),
    { code: "SUPERVISOR_INTERNAL_secret", message: "sensitive args" },
    {
      get code() {
        throw new Error("sensitive");
      },
    },
  ])
    assert.equal(
      safeSupervisorRpcFailure(unexpected),
      "SUPERVISOR_PROBE_FAILED",
    );
});

test("supervisor RPC error category cannot change after admission", () => {
  let reads = 0;
  const result = safeSupervisorRpcFailure({
    get code() {
      reads += 1;
      return reads === 1 ? "SUPERVISOR_TIMEOUT" : "PRIVATE_CREDENTIAL_TEXT";
    },
  });
  assert.equal(result, "SUPERVISOR_TIMEOUT");
  assert.equal(reads, 1);
});

test("Windows connection doctor preserves unverified state with safe RPC reason", () => {
  const input = {
    supervisorConfigured: true,
    supervisorObservation: {
      state: "WINDOWS_PIPE_CONFIGURED_UNVERIFIED",
      authenticated: false,
      noServiceMutation: true,
    },
    supervisorRpcFailure: "SUPERVISOR_UNAUTHENTICATED",
  };
  const result = inspectBlockers(input);
  assert.equal(result.supervisor.connectionVerified, false);
  assert.equal(result.supervisor.rpcFailure, "SUPERVISOR_UNAUTHENTICATED");
  const found = result.blockers.find(
    (x) => x.code === "WINDOWS_SUPERVISOR_HEALTH_NOT_VERIFIED",
  );
  assert.equal(found.evidence.rpcFailure, "SUPERVISOR_UNAUTHENTICATED");
  assert.equal(result.productionOrBillingModified, false);
  for (const wrong of [
    { ...input, supervisorRpcFailure: "PRIVATE_TOKEN_FILE" },
    { ...input, supervisorConfigured: false },
    { ...input, supervisorHealthVerified: true },
  ])
    assert.throws(
      () => inspectBlockers(wrong),
      /INVALID_SUPERVISOR_RPC_FAILURE/,
    );
});

test("Mail-only Supervisor doctor uses exact scoped device_status, never forbidden status(agent)", () => {
  const input = {
    platform: "linux",
    device: "kmj-mail-engine-kmj-elite",
    project: "kmj-mail-engine",
    supervisorSocket: "/run/kmj-codebridge-mail/supervisor.sock",
    enrolledProjects: [{ id: "kmj-mail-engine" }],
  };
  assert.deepEqual(scopedSupervisorDoctorRequest(input), {
    op: "device_status",
  });
  const invalid = [
    { device: "kmj-codebridge-elite" },
    { device: "kmj-elite-main-platform" },
    { project: "kmj-main-platform" },
    { platform: "win32" },
    { platform: "darwin" },
    { supervisorSocket: "/run/kmj-codebridge/supervisor.sock" },
    {
      supervisorSocket:
        "/run/kmj-codebridge-mail/../kmj-codebridge-mail/supervisor.sock",
    },
    { enrolledProjects: [] },
    {
      enrolledProjects: [
        { id: "kmj-mail-engine" },
        { id: "kmj-main-platform" },
      ],
    },
    { enrolledProjects: [{ id: "kmj-main-platform" }] },
    { enrolledProjects: null },
  ];
  for (const variant of invalid)
    assert.deepEqual(scopedSupervisorDoctorRequest({ ...input, ...variant }), {
      op: "status",
      service: "agent",
    });
});

test("Mail-only read-only authenticated device_status is bounded and grants no root rights", () => {
  const device = {
    platform: "linux",
    arch: "x64",
    hostname: "KMJ-elite",
    cpuCount: 16,
    totalMemoryBytes: 33702178816,
    freeMemoryBytes: 28000000000,
    loadAverage: { one: 0.11, five: 0.21, fifteen: 0.25 },
    uptimeSeconds: 2290800,
    processUptimeSeconds: 0,
    nodeVersion: "v24.21.0",
  };
  assert.equal(isTrustedMailSupervisorDeviceStatus(device), true);
  for (const variant of [
    { hostname: "different-host" },
    { platform: "win32" },
    { arch: "arm64" },
    { cpuCount: 0 },
    { totalMemoryBytes: -1 },
    { freeMemoryBytes: device.totalMemoryBytes + 1 },
    { uptimeSeconds: -1 },
    { processUptimeSeconds: -1 },
    { nodeVersion: "unknown" },
    { loadAverage: { one: -1, five: 0, fifteen: 0 } },
    { loadAverage: null },
    { loadAverage: {} },
  ])
    assert.equal(
      isTrustedMailSupervisorDeviceStatus({ ...device, ...variant }),
      false,
    );
  for (const invalid of [null, {}, "device", 42])
    assert.equal(isTrustedMailSupervisorDeviceStatus(invalid), false);
  const report = inspectBlockers({
    supervisorConfigured: true,
    supervisorObservation: {
      state: "SOCKET_PRESENT_UNVERIFIED",
      observedPlatform: "linux",
      authenticated: false,
      noServiceMutation: true,
    },
    supervisorHealthVerified: isTrustedMailSupervisorDeviceStatus(device),
  });
  assert.equal(report.supervisor.connectionVerified, true);
  assert.equal(report.autonomousCodingProven, false);
  assert.equal(report.productionOrBillingModified, false);
  assert.equal(report.taskActuallyClaimed, false);
});

test("Mail-only socket preflight observes its own fixed path, never arbitrary client path", () => {
  const observations = [];
  const lstat = (socketPath) => {
    observations.push(socketPath);
    return { isSocket: () => true, isSymbolicLink: () => false };
  };
  const mail = observeSupervisorSocket({
    platform: "linux",
    configured: true,
    fixedProfile: "mail",
    lstat,
  });
  assert.equal(mail.state, "SOCKET_PRESENT_UNVERIFIED");
  assert.deepEqual(observations, ["/run/kmj-codebridge-mail/supervisor.sock"]);
  const defaultRpc = observeSupervisorSocket({
    platform: "linux",
    configured: true,
    lstat,
  });
  assert.equal(defaultRpc.state, "SOCKET_PRESENT_UNVERIFIED");
  assert.equal(observations.at(-1), "/run/kmj-codebridge/supervisor.sock");
  assert.throws(
    () =>
      observeSupervisorSocket({
        platform: "linux",
        configured: true,
        fixedProfile: "/tmp/custom.sock",
        lstat,
      }),
    /SUPERVISOR_PROBE_INPUT_INVALID/,
  );
  const absent = observeSupervisorSocket({
    platform: "linux",
    configured: true,
    fixedProfile: "mail",
    lstat: () => {
      const err = new Error("missing");
      err.code = "ENOENT";
      throw err;
    },
  });
  assert.equal(absent.state, "SOCKET_MISSING");
  assert.equal(absent.authenticated, false);
  assert.equal(absent.noServiceMutation, true);
});

test("Elite development doctor probes only its fixed private socket", () => {
  const paths = [];
  const observed = observeSupervisorSocket({
    platform: "linux",
    configured: true,
    fixedProfile: "elite-dev",
    lstat: (socketPath) => {
      paths.push(socketPath);
      return { isSocket: () => true, isSymbolicLink: () => false };
    },
  });
  assert.deepEqual(paths, ["/run/kmj-codebridge-dev/supervisor.sock"]);
  assert.equal(observed.state, "SOCKET_PRESENT_UNVERIFIED");
  assert.equal(observed.authenticated, false);
  assert.equal(observed.noServiceMutation, true);
  assert.throws(
    () => observeSupervisorSocket({ fixedProfile: "/tmp/arbitrary.sock" }),
    /SUPERVISOR_PROBE_INPUT_INVALID/,
  );
});
