import assert from "node:assert/strict";
import test from "node:test";
import {
  stageAdmittedNativePilot,
  stageDisabledNativePilot,
} from "../src/native-coding-pilot-stage.js";
import { planNativeCodingPilot } from "../src/native-coding-pilot-plan.js";

const head = "a".repeat(40);
const scope = { head, ownerApprovedHead: head };
const fixture = () => ({
  gateway: "https://example.invalid/",
  token: "t".repeat(32),
  id: "device1",
  tenant: "tenant1",
  stateDir: "/tmp/codebridge-state",
  license: { mode: "free" },
  projects: [
    {
      id: "kmj-codebridge",
      root: "/tmp/codebridge",
      writable: true,
      gates: { existing: { command: "existing", args: [] } },
      autopilotRepairWorker: {
        enabled: true,
        recipes: {
          existing: {
            fixGate: "existing",
            verifyGate: "existing",
            paths: ["src/"],
          },
        },
      },
    },
    {
      id: "kmj-main-platform",
      root: "/tmp/platform",
      writable: true,
    },
  ],
});

test("stage only a disabled candidate without mutating unrelated state", () => {
  const original = fixture();
  const result = stageDisabledNativePilot(original, scope);
  assert.equal(result.status, "DISABLED_CANDIDATE_ONLY");
  assert.equal(result.changed, true);
  assert.deepEqual(original, fixture());
  const project = result.candidate.projects[0];
  assert.equal(project.autopilotCodingWorker.enabled, false);
  assert.equal(
    project.autopilotCodingWorker.cloudSourceTransferApproved,
    false,
  );
  assert.equal(project.gates.native_pilot_check.autopilotCodingSafe, false);
  assert.deepEqual(project.gates.existing, original.projects[0].gates.existing);
  assert.deepEqual(result.candidate.projects[1], original.projects[1]);
  assert.deepEqual(
    project.autopilotRepairWorker,
    original.projects[0].autopilotRepairWorker,
  );
  assert.equal(
    stageDisabledNativePilot(result.candidate, scope).changed,
    false,
  );
});

test("refuse mismatched revisions, ambiguous projects and existing workers", () => {
  const original = fixture();
  assert.equal(
    stageDisabledNativePilot(original, { head }).status,
    "EXACT_SOURCE_SCOPE_REVIEW_REQUIRED",
  );
  original.projects.push({ ...original.projects[0] });
  assert.equal(
    stageDisabledNativePilot(original, scope).status,
    "EXACT_WRITABLE_PROJECT_REQUIRED",
  );
  original.projects.pop();
  original.projects[0].autopilotCodingWorker = { enabled: true };
  assert.deepEqual(stageDisabledNativePilot(original, scope), {
    status: "EXISTING_CODING_CONFIG_REVIEW_REQUIRED",
  });
});

test("refuse a conflicting independent gate", () => {
  const original = fixture();
  original.projects[0].gates.native_pilot_check = { command: "other" };
  assert.deepEqual(stageDisabledNativePilot(original, scope), {
    status: "EXISTING_CODING_CONFIG_REVIEW_REQUIRED",
  });
});

test("invalid candidate config fails closed without returning private details", () => {
  const original = fixture();
  original.token = "invalid";
  assert.deepEqual(stageDisabledNativePilot(original, scope), {
    status: "CONFIG_SCHEMA_VALIDATION_FAILED",
  });
  assert.equal(original.projects[0].autopilotCodingWorker, undefined);
  const other = fixture();
  other.projects[1].root = 42;
  assert.deepEqual(stageDisabledNativePilot(other, scope), {
    status: "CONFIG_SCHEMA_VALIDATION_FAILED",
  });
});

const nativeToken = "kmjmf_" + "a".repeat(48);
const nativeNow = () => 100_000;
function admittedFixture() {
  const config = fixture();
  config.id = "kmj-codebridge-elite";
  const plan = planNativeCodingPilot(scope);
  return {
    config,
    approval: {
      ...scope,
      ownerApprovedDevice: config.id,
      ownerApprovedProject: plan.project,
      privateSourceTransferApproved: true,
      ownerApprovedSourceScope: plan.sourceScope,
      ownerApprovedGate: { ...plan.gate, autopilotCodingSafe: true },
    },
  };
}

function admissionResponse(options) {
  return {
    object: "list",
    modelfabric: {
      scope: "private-source-coding",
      policy: "strict-free-cloud",
      native_admission: {
        source: "kmj_native_provider_admission",
        route_model: "modelfabric-auto",
        route_kind: "verified-free-cloud",
        account_no_charge_verified: true,
        exact_route_binding_verified: true,
        no_paid_fallback: true,
        private_source_approved: true,
        input_price_usd_per_token: 0,
        output_price_usd_per_token: 0,
        request_digest: options.headers["X-ModelFabric-Request-Digest"],
        ticket: "t".repeat(64),
        requests_remaining: 1,
        issued_at_ms: nativeNow(),
        expires_at_ms: nativeNow() + 20_000,
      },
    },
  };
}

test("admitted staging prepares only the fixed native pilot after real GET admission", async () => {
  const { config, approval } = admittedFixture();
  const before = structuredClone(config);
  let calls = 0;
  const result = await stageAdmittedNativePilot(config, approval, {
    token: nativeToken,
    now: nativeNow,
    request: async (url, options) => {
      calls++;
      assert.equal(url, "https://kmjtechno.com/api/modelfabric/v1/models");
      assert.equal(options.method, "GET");
      assert.equal(options.body, undefined);
      assert.equal(options.redirect, "error");
      return Response.json(admissionResponse(options));
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "ADMITTED_CANDIDATE_ONLY");
  assert.equal(result.expectedHead, head);
  assert.deepEqual(config, before);
  const target = result.candidate.projects[0];
  assert.equal(target.autopilotCodingWorker.enabled, true);
  assert.equal(target.autopilotCodingWorker.nativeModelFabricApproved, true);
  assert.equal(target.autopilotCodingWorker.cloudSourceTransferApproved, true);
  assert.equal(target.autopilotCodingWorker.cloudProxyApproved, false);
  assert.equal(target.autopilotCodingWorker.localProcessingApproved, false);
  assert.deepEqual(target.autopilotCodingWorker.recipes.pilot.paths, [
    "src/skill-packs.js",
  ]);
  assert.equal(target.gates.native_pilot_check.autopilotCodingSafe, true);
  assert.equal(
    target.autopilotCodingWorker.recipes.pilot.approvedSourceHead,
    head,
  );
  assert.deepEqual(target.gates.existing, before.projects[0].gates.existing);
  assert.deepEqual(result.candidate.projects[1], before.projects[1]);
  assert.equal(result.candidate.token, before.token);
  assert.ok(!JSON.stringify(result).includes(nativeToken));
});

test("missing consent, wrong device, widened scope and missing token fail before network", async () => {
  for (const change of [
    ({ approval }) => (approval.privateSourceTransferApproved = false),
    ({ config }) => (config.id = "another-device"),
    ({ approval }) => approval.ownerApprovedSourceScope.push("src/tools.js"),
    ({ approval }) => (approval.ownerApprovedGate.command = "other"),
    ({ approval }) => (approval.ownerApprovedGate.autopilotCodingSafe = false),
  ]) {
    const input = admittedFixture();
    change(input);
    assert.deepEqual(
      await stageAdmittedNativePilot(input.config, input.approval, {
        token: nativeToken,
        request: () => assert.fail("unexpected request"),
      }),
      { status: "EXACT_NATIVE_PILOT_APPROVAL_REQUIRED" },
    );
  }
  const { config, approval } = admittedFixture();
  assert.deepEqual(await stageAdmittedNativePilot(config, approval), {
    status: "SCOPED_TOKEN_NOT_CONFIGURED",
  });
});

test("planning-only, zero quota, expired admission and changed preimages return no candidate", async () => {
  for (const modify of [
    (body) => delete body.modelfabric.native_admission,
    (body) => (body.modelfabric.native_admission.requests_remaining = 0),
    (body) => (body.modelfabric.native_admission.expires_at_ms = nativeNow()),
  ]) {
    const { config, approval } = admittedFixture();
    const result = await stageAdmittedNativePilot(config, approval, {
      token: nativeToken,
      now: nativeNow,
      request: async (_, options) => {
        const body = admissionResponse(options);
        modify(body);
        return Response.json(body);
      },
    });
    assert.deepEqual(result, { status: "FREE_ADMISSION_NOT_VERIFIED" });
  }
  const { config, approval } = admittedFixture();
  const result = await stageAdmittedNativePilot(config, approval, {
    token: nativeToken,
    now: nativeNow,
    request: async (_, options) => {
      approval.privateSourceTransferApproved = false;
      return Response.json(admissionResponse(options));
    },
  });
  assert.deepEqual(result, { status: "NATIVE_PILOT_PREIMAGE_CHANGED" });
});
