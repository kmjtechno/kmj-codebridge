import test from "node:test";
import assert from "node:assert/strict";
import { createReleaseIntentIngress } from "../src/universal-release-ingress.js";
import { createGitHubBridge } from "../src/github.js";
import { buildReleaseIntent } from "../src/universal-release-intent.js";
import { gatewaySchema } from "../src/config.js";

const NOW = 1_790_000_000_000;
const REV = "a".repeat(40);
const device = "kmj-codebridge-elite";
const project = "kmj-codebridge";

function fixture() {
  const settings = {
    tenant: "owner-tenant-fixture",
    ownerSubject: "owner-fixture",
    stateDir: "/fixture/private-state",
    allowedTargets: ["codebridge"],
  };
  const agent = { tenant: settings.tenant, id: device };
  const user = {
    dynamic: true,
    subject: settings.ownerSubject,
    grantedScopes: ["codebridge:read", "codebridge:write"],
    memberships: [
      {
        tenant: settings.tenant,
        permissions: ["read", "write"],
        devices: { [device]: [project] },
      },
    ],
  };
  const request = {
    requestKey: "release-01",
    projectId: "codebridge",
    mode: "one-click",
    notBefore: null,
  };
  const calls = [];
  const options = {
    config: settings,
    authorize: (_user, scope, permission) => {
      assert.equal(_user, user);
      assert.deepEqual(scope, { device, project });
      calls.push(permission);
      return agent;
    },
    observeSource: async (target) => {
      assert.equal(target, "codebridge");
      calls.push("observe");
      return {
        repository: "kmjtechno/kmj-codebridge",
        branch: "main",
        revision: REV,
        observedAt: NOW,
      };
    },
    persist: async (stateDir, request, context, observation, now) => {
      assert.equal(stateDir, settings.stateDir);
      calls.push("persist");
      return buildReleaseIntent(request, context, observation, now);
    },
    now: () => NOW,
  };
  return { settings, agent, user, request, calls, options };
}

test("Owner ingress binds server-side exact source and repeats project authorization", async () => {
  const f = fixture();
  const intent = await createReleaseIntentIngress(f.options)(f.user, f.request);
  assert.equal(intent.origin, "codebridge-mcp");
  assert.equal(intent.revision, REV);
  assert.equal(intent.authorization, "NONE");
  assert.equal(intent.execution, "NOT_PERFORMED");
  assert.deepEqual(f.calls, [
    "read",
    "write",
    "observe",
    "read",
    "write",
    "persist",
  ]);
});

test("Missing explicit owner, tenant, token scope or project grant denies before network and storage", async () => {
  for (const mutate of [
    (f) => (f.user.dynamic = false),
    (f) => (f.user.subject = "other-owner"),
    (f) => (f.user.grantedScopes = ["codebridge:write"]),
    (f) => (f.user.memberships[0].tenant = "other-tenant"),
    (f) => delete f.user.memberships[0].devices,
    (f) => (f.user.memberships[0].permissions = ["read"]),
    (f) => (f.user.memberships[0].devices[device] = ["other-project"]),
    (f) => (f.request.projectId = "main-platform"),
    (f) => (f.request.revision = REV),
    (f) => (f.request.context = f.user),
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(
      createReleaseIntentIngress(f.options)(f.user, f.request),
      /RELEASE_(INGRESS_SCOPE_DENIED|INTENT_REQUEST_INVALID)/,
    );
    assert.deepEqual(f.calls, []);
  }
});

test("Revoked project grant during source observation prevents request persistence", async () => {
  const f = fixture();
  const observe = f.options.observeSource;
  f.options.observeSource = async (project) => {
    const value = await observe(project);
    f.user.memberships[0].devices[device] = [];
    return value;
  };
  await assert.rejects(
    createReleaseIntentIngress(f.options)(f.user, f.request),
    /RELEASE_INGRESS_SCOPE_DENIED/,
  );
  assert.deepEqual(f.calls, ["read", "write", "observe"]);
});

test("Gateway configuration leaves release ingress absent by default", () => {
  const raw = {
    users: [
      {
        id: "owner-fixture",
        tenant: "tenant",
        tokenHash: "a".repeat(64),
        permissions: ["read", "write"],
      },
    ],
    agents: [{ id: device, tenant: "tenant", tokenHash: "b".repeat(64) }],
  };
  assert.equal(gatewaySchema.parse(raw).releaseIntentIngress, undefined);
  assert.equal(
    gatewaySchema.safeParse({
      ...raw,
      releaseIntentIngress: fixture().settings,
    }).success,
    false,
  );
});

test("Internal GitHub source witness is fixed, allowlisted and never cached", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(String(url));
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.authorization, undefined);
    return Response.json({
      ref: "refs/heads/main",
      object: { type: "commit", sha: REV },
    });
  });
  const bridge = createGitHubBridge({
    apiBase: "https://api.github.com/",
    publicReadOnly: true,
    repositories: ["kmjtechno/kmj-codebridge"],
    cacheSeconds: 300,
  });
  assert.equal((await bridge.observeReleaseSource("codebridge")).revision, REV);
  assert.equal((await bridge.observeReleaseSource("codebridge")).revision, REV);
  assert.deepEqual(calls, [
    "https://api.github.com/repos/kmjtechno/kmj-codebridge/git/ref/heads/main",
    "https://api.github.com/repos/kmjtechno/kmj-codebridge/git/ref/heads/main",
  ]);
  await assert.rejects(
    bridge.observeReleaseSource("main-platform"),
    /GITHUB_REPOSITORY_DENIED/,
  );
  await assert.rejects(
    bridge.observeReleaseSource("mail-engine"),
    /GITHUB_REPOSITORY_DENIED/,
  );
  await assert.rejects(
    bridge.observeReleaseSource("cloudos"),
    /RELEASE_INTENT_SOURCE_UNAVAILABLE/,
  );
  assert.equal(calls.length, 2);
});

test("Scoped status uses only read permission, without network or request writes", async () => {
  const f = fixture();
  f.user.grantedScopes = ["codebridge:read"];
  f.user.memberships[0].permissions = ["read"];
  f.options.lookup = async (stateDir, key, projectId, context) => {
    assert.equal(stateDir, f.settings.stateDir);
    assert.equal(key, "release-01");
    assert.equal(projectId, "codebridge");
    assert.deepEqual(context.allowedProjectIds, ["codebridge"]);
    f.calls.push("lookup");
    return {
      state: "REQUEST_RECORDED",
      authorization: "NONE",
      liveStatus: "UNVERIFIED",
    };
  };
  const ingress = createReleaseIntentIngress(f.options);
  const status = await ingress.readStatus(f.user, {
    projectId: "codebridge",
    requestKey: "release-01",
  });
  assert.equal(status.liveStatus, "UNVERIFIED");
  assert.deepEqual(f.calls, ["read", "lookup"]);
  await assert.rejects(
    ingress(f.user, f.request),
    /RELEASE_INGRESS_SCOPE_DENIED/,
  );
  await assert.rejects(
    ingress.readStatus(f.user, {
      projectId: "main-platform",
      requestKey: "release-01",
    }),
    /RELEASE_INGRESS_SCOPE_DENIED/,
  );
  assert.deepEqual(f.calls, ["read", "lookup"]);
});

test("One-click remains off by default and requires separate exact execute scope", async () => {
  const f = fixture();
  f.options.dispatchExact = async () => {
    throw Error("MUST_NOT_REACH_PRIVILEGED_DISPATCH");
  };
  const ingress = createReleaseIntentIngress(f.options);
  await assert.rejects(
    ingress.startOneClick(f.user, f.request),
    /RELEASE_EXACT_DISPATCH_NOT_ENROLLED/,
  );
  assert.deepEqual(f.calls, []);
  f.options.config.enableExactDispatch = true;
  const withFlag = createReleaseIntentIngress(f.options);
  f.options.authorize = (_user, _scope, access) => {
    f.calls.push(access);
    if (access === "execute") throw Error("ACCESS_DENIED");
    return f.agent;
  };
  const enrolled = createReleaseIntentIngress(f.options);
  await assert.rejects(
    enrolled.startOneClick(f.user, f.request),
    /ACCESS_DENIED/,
  );
  assert.equal(f.calls.includes("persist"), false);
  await assert.rejects(
    withFlag.startOneClick(f.user, {
      ...f.request,
      projectId: "main-platform",
    }),
    /RELEASE_EXACT_REQUEST_UNSUPPORTED/,
  );
});

test("One-click exact request preserves durable intent and never claims LIVE", async () => {
  const f = fixture();
  f.options.config.enableExactDispatch = true;
  f.options.authorize = (_user, scope, permission) => {
    assert.deepEqual(scope, { device, project });
    f.calls.push(permission);
    return f.agent;
  };
  const persist = f.options.persist;
  f.options.persist = async (...args) => ({
    id: "bounded-fixture",
    intent: await persist(...args),
    state: "REQUEST_RECORDED",
    authorization: "NONE",
    execution: "NOT_PERFORMED",
  });
  f.options.dispatchExact = async (_user, revision) => {
    assert.equal(_user, f.user);
    assert.equal(revision, REV);
    f.calls.push("dispatch");
    return {
      accepted: true,
      revision,
      execution: "REQUEST_ACK_ONLY",
      liveStatus: "UNVERIFIED",
    };
  };
  const ingress = createReleaseIntentIngress(f.options);
  const receipt = await ingress.startOneClick(f.user, f.request);
  assert.equal(receipt.intent.revision, REV);
  assert.equal(receipt.dispatch, "ACKNOWLEDGED_NOT_LIVE");
  assert.equal(receipt.liveStatus, "UNVERIFIED");
  assert.equal(receipt.execution, "REQUEST_SENT_NOT_VERIFIED");
  assert.deepEqual(f.calls, [
    "read",
    "write",
    "execute",
    "read",
    "write",
    "observe",
    "read",
    "write",
    "persist",
    "read",
    "write",
    "execute",
    "dispatch",
  ]);
});

test("One-click refuses dispatch when owner scope is revoked during persistence", async () => {
  for (const revoke of [
    (f) => (f.user.grantedScopes = ["codebridge:read"]),
    (f) => (f.user.memberships[0].devices[device] = []),
    (f) => (f.user.subject = "different-owner"),
  ]) {
    const f = fixture();
    f.options.config.enableExactDispatch = true;
    const persist = f.options.persist;
    f.options.persist = async (...args) => {
      const intent = await persist(...args);
      revoke(f);
      return { intent };
    };
    f.options.dispatchExact = async () => {
      f.calls.push("dispatch");
      throw Error("UNAUTHORIZED_DISPATCH");
    };
    const ingress = createReleaseIntentIngress(f.options);
    await assert.rejects(
      ingress.startOneClick(f.user, f.request),
      /RELEASE_INGRESS_SCOPE_DENIED/,
    );
    assert.ok(f.calls.includes("persist"));
    assert.equal(f.calls.includes("dispatch"), false);
  }
});

function mailFixture() {
  const f = fixture();
  const mailDevice = "kmj-mail-engine-kmj-elite";
  const mailProject = "kmj-mail-engine";
  f.settings.allowedTargets = ["mail-engine"];
  f.agent.id = mailDevice;
  f.user.memberships[0].devices = { [mailDevice]: [mailProject] };
  f.request.projectId = "mail-engine";
  f.options.authorize = (_user, scope, access) => {
    assert.equal(_user, f.user);
    assert.deepEqual(scope, { device: mailDevice, project: mailProject });
    f.calls.push(access);
    return f.agent;
  };
  f.options.observeSource = async (projectId) => {
    assert.equal(projectId, "mail-engine");
    f.calls.push("observe");
    return {
      repository: "kmjtechno/kmj-mail-engine",
      branch: "main",
      revision: REV,
      observedAt: NOW,
    };
  };
  return f;
}

test("Explicit Mail owner enrollment records an exact intent but never dispatches", async () => {
  const f = mailFixture();
  f.settings.enableExactDispatch = true;
  f.options.dispatchExact = async () => {
    throw Error("MAIL_MUST_NOT_DISPATCH");
  };
  const ingress = createReleaseIntentIngress(f.options);
  const intent = await ingress(f.user, f.request);
  assert.equal(intent.projectId, "mail-engine");
  assert.equal(intent.adapter, null);
  assert.equal(intent.revision, REV);
  assert.equal(intent.authorization, "NONE");
  assert.equal(intent.execution, "NOT_PERFORMED");
  assert.deepEqual(f.calls, [
    "read",
    "write",
    "observe",
    "read",
    "write",
    "persist",
  ]);
  f.calls.length = 0;
  await assert.rejects(
    ingress.startOneClick(f.user, f.request),
    /RELEASE_EXACT_REQUEST_UNSUPPORTED/,
  );
  assert.deepEqual(f.calls, []);
});

test("Mail intent requires explicit target and device grant; no scheduled execution", async () => {
  for (const mutate of [
    (f) => (f.settings.allowedTargets = ["codebridge"]),
    (f) => (f.user.memberships[0].devices = { [device]: [project] }),
    (f) => (f.user.subject = "different-owner"),
    (f) => (f.request.mode = "automatic"),
    (f) => {
      f.request.mode = "scheduled";
      f.request.notBefore = NOW + 1000;
    },
  ]) {
    const f = mailFixture();
    mutate(f);
    await assert.rejects(
      createReleaseIntentIngress(f.options)(f.user, f.request),
      /RELEASE_(INGRESS_SCOPE_DENIED|INTENT_ADAPTER_UNAVAILABLE)/,
    );
    assert.deepEqual(f.calls, []);
  }
});

test("Mail source observation uses its fixed allowlisted repository", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(String(url));
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    return Response.json({
      ref: "refs/heads/main",
      object: { type: "commit", sha: REV },
    });
  });
  const bridge = createGitHubBridge({
    apiBase: "https://api.github.com/",
    publicReadOnly: true,
    repositories: ["kmjtechno/kmj-mail-engine"],
    cacheSeconds: 300,
  });
  assert.equal(
    (await bridge.observeReleaseSource("mail-engine")).revision,
    REV,
  );
  assert.equal(
    (await bridge.observeReleaseSource("mail-engine")).revision,
    REV,
  );
  assert.deepEqual(calls, [
    "https://api.github.com/repos/kmjtechno/kmj-mail-engine/git/ref/heads/main",
    "https://api.github.com/repos/kmjtechno/kmj-mail-engine/git/ref/heads/main",
  ]);
});

function mainPlatformPrepareFixture() {
  const f = fixture();
  const scope = {
    device: "kmj-elite-main-platform",
    project: "kmj-main-platform",
  };
  const predecessor = "platform-" + "c".repeat(12);
  const stagingSha = "b".repeat(40);
  const approvalDigest = "d".repeat(64);
  f.settings.allowedTargets = ["main-platform"];
  f.settings.enableMainPlatformPrepare = true;
  f.agent.id = scope.device;
  f.user.grantedScopes.push("codebridge:execute");
  f.user.memberships[0].permissions.push("execute");
  f.user.memberships[0].devices = { [scope.device]: [scope.project] };
  f.options.authorize = (_user, actual, access) => {
    assert.equal(_user, f.user);
    assert.deepEqual(actual, scope);
    f.calls.push(access);
    return f.agent;
  };
  const request = { candidateSha: REV, expectedLiveRelease: predecessor };
  const evidence = {
    observedAt: NOW,
    mainSha: REV,
    stagingApprovedSha: REV,
    exactCi: "pass",
    independentReview: "pass",
    ownerPolicy: "pass",
    production: {
      currentRelease: predecessor,
      nginxActive: true,
      phpFpmActive: true,
    },
    staging: {
      approvedSha: REV,
      expectedCurrentSha: stagingSha,
      currentSha: stagingSha,
      expectedProductionRelease: predecessor,
      currentProductionRelease: predecessor,
      productionUnchanged: true,
      unitInstalled: true,
      ready: true,
      blockers: [],
      stagingPolicyContract: "approval-gated-digests-v2",
      approvalDigest,
    },
  };
  const record = {
    project: scope.project,
    action: "fixed-staging-deploy",
    candidateSha: REV,
    expectedStagingSha: stagingSha,
    expectedLiveRelease: predecessor,
  };
  const ack = {
    accepted: true,
    approvedSha: REV,
    expectedStagingSha: stagingSha,
    expectedLiveRelease: predecessor,
    approvalDigest,
    deploymentVerified: false,
    productionActivation: false,
  };
  f.options.mainPlatformPrepareAdapter = {
    readEvidence: async (actual, pinned) => {
      assert.deepEqual(actual, scope);
      assert.deepEqual(pinned, request);
      assert.ok(Object.isFrozen(pinned));
      f.calls.push("observe-prepare");
      return evidence;
    },
    reserve: async (actual, value, digest) => {
      assert.deepEqual(actual, scope);
      assert.deepEqual(value, record);
      assert.equal(digest, approvalDigest);
      assert.ok(Object.isFrozen(value));
      f.calls.push("reserve-prepare");
      return true;
    },
    deployApprovedStaging: async (actual, fixed, value, digest) => {
      assert.deepEqual(actual, scope);
      assert.deepEqual(fixed, {
        approvedSha: REV,
        expectedCurrentSha: stagingSha,
        confirmation: "DEPLOY_APPROVED_STAGING_RELEASE",
      });
      assert.deepEqual(value, record);
      assert.equal(digest, approvalDigest);
      f.calls.push("dispatch-prepare");
      return ack;
    },
  };
  return { ...f, request, evidence, ack, scope };
}

test("Main Platform internal prepare is separately default off", async () => {
  const f = mainPlatformPrepareFixture();
  delete f.settings.enableMainPlatformPrepare;
  await assert.rejects(
    createReleaseIntentIngress(f.options).prepareMainPlatform(
      f.user,
      f.request,
    ),
    /MAIN_PLATFORM_PREPARE_NOT_ENROLLED/,
  );
  f.settings.enableMainPlatformPrepare = true;
  delete f.options.mainPlatformPrepareAdapter;
  await assert.rejects(
    createReleaseIntentIngress(f.options).prepareMainPlatform(
      f.user,
      f.request,
    ),
    /MAIN_PLATFORM_PREPARE_NOT_ENROLLED/,
  );
  assert.deepEqual(f.calls, []);
});

test("Main Platform prepare refuses cross-tenant and non-owner or missing execute scope", async () => {
  for (const revoke of [
    (f) => (f.user.dynamic = false),
    (f) => (f.user.subject = "other-owner"),
    (f) => (f.user.memberships[0].tenant = "other-tenant"),
    (f) => (f.user.memberships[0].devices[f.scope.device] = []),
    (f) => (f.user.memberships[0].permissions = ["read", "write"]),
    (f) => (f.user.grantedScopes = ["codebridge:read", "codebridge:write"]),
    (f) => (f.settings.allowedTargets = ["codebridge"]),
  ]) {
    const f = mainPlatformPrepareFixture();
    revoke(f);
    await assert.rejects(
      createReleaseIntentIngress(f.options).prepareMainPlatform(
        f.user,
        f.request,
      ),
      /RELEASE_INGRESS_SCOPE_DENIED|MAIN_PLATFORM_PREPARE_EXECUTE_SCOPE_DENIED/,
    );
    assert.equal(f.calls.includes("observe-prepare"), false);
  }
});

test("Main Platform prepare rejects caller paths or approval evidence", async () => {
  for (const extra of [
    { command: "anything" },
    { approvalDigest: "d".repeat(64) },
    { projectId: "mail-engine" },
  ]) {
    const f = mainPlatformPrepareFixture();
    await assert.rejects(
      createReleaseIntentIngress(f.options).prepareMainPlatform(f.user, {
        ...f.request,
        ...extra,
      }),
      /MAIN_PLATFORM_PREPARE_REQUEST_INVALID/,
    );
    assert.deepEqual(f.calls, []);
  }
});

test("Main Platform prepare binds exact digest and returns ACK only", async () => {
  const f = mainPlatformPrepareFixture();
  const result = await createReleaseIntentIngress(
    f.options,
  ).prepareMainPlatform(f.user, f.request);
  assert.equal(result.state, "STAGING_REQUEST_ACCEPTED");
  assert.equal(result.liveStatus, "UNVERIFIED");
  assert.equal(result.activation, "NOT_ATTEMPTED");
  assert.equal(result.approvalMutation, "NONE");
  assert.deepEqual(
    f.calls.filter((call) => call.endsWith("-prepare")),
    [
      "observe-prepare",
      "reserve-prepare",
      "observe-prepare",
      "dispatch-prepare",
    ],
  );
});

test("Main Platform prepare blocks revoked owner before and after reservation", async () => {
  for (const phase of ["readEvidence", "reserve"]) {
    const f = mainPlatformPrepareFixture();
    const adapter = f.options.mainPlatformPrepareAdapter;
    const original = adapter[phase];
    adapter[phase] = async (...args) => {
      const result = await original(...args);
      f.user.grantedScopes = ["codebridge:read", "codebridge:write"];
      return result;
    };
    const result = await createReleaseIntentIngress(
      f.options,
    ).prepareMainPlatform(f.user, f.request);
    assert.equal(
      result.state,
      phase === "reserve" ? "FENCED_RECONCILE_REQUIRED" : "BLOCKED",
    );
    assert.equal(f.calls.includes("dispatch-prepare"), false);
    assert.equal(f.calls.includes("reserve-prepare"), phase === "reserve");
  }
});

test("Main Platform prepare retains fence if approval bytes change", async () => {
  const f = mainPlatformPrepareFixture();
  const adapter = f.options.mainPlatformPrepareAdapter;
  const original = adapter.reserve;
  adapter.reserve = async (...args) => {
    const reserved = await original(...args);
    f.evidence.staging.approvalDigest = "e".repeat(64);
    return reserved;
  };
  const result = await createReleaseIntentIngress(
    f.options,
  ).prepareMainPlatform(f.user, f.request);
  assert.equal(result.state, "FENCED_RECONCILE_REQUIRED");
  assert.equal(f.calls.includes("dispatch-prepare"), false);
});

test("Main Platform prepare refuses an unbound or inflated root ACK", async () => {
  for (const change of [
    { approvalDigest: "e".repeat(64) },
    { expectedLiveRelease: "platform-" + "e".repeat(12) },
    { deploymentVerified: true },
    { productionActivation: true },
  ]) {
    const f = mainPlatformPrepareFixture();
    Object.assign(f.ack, change);
    const result = await createReleaseIntentIngress(
      f.options,
    ).prepareMainPlatform(f.user, f.request);
    assert.equal(result.state, "FENCED_RECONCILE_REQUIRED");
    assert.equal(result.liveStatus, "UNVERIFIED");
  }
});

test("Main Platform prepare rejects missing or noncanonical approval digest", async () => {
  for (const digest of [undefined, "d".repeat(64) + "\n", "D".repeat(64)]) {
    const f = mainPlatformPrepareFixture();
    f.evidence.staging.approvalDigest = digest;
    const result = await createReleaseIntentIngress(
      f.options,
    ).prepareMainPlatform(f.user, f.request);
    assert.equal(result.state, "BLOCKED");
    assert.equal(f.calls.includes("reserve-prepare"), false);
  }
});
