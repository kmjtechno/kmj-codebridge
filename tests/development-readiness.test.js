import test from "node:test";
import assert from "node:assert/strict";
import { inspectDevelopmentReadiness } from "../src/development-readiness.js";

const ok = (value) => ({ ok: true, value });
const baseline = {
  project: "kmj-calibration-studio",
  platform: "win32",
  writable: true,
  executeGranted: true,
  writeGranted: true,
  revision: { commit: "a".repeat(40), source: "release-marker" },
  supervisorVerified: false,
  windowsSupervisor: null,
  commands: ok({
    commands: [{ id: "studio_hardware", variants: ["scan"] }],
  }),
  capacity: ok({ configuredMaxConcurrent: 1, effectiveMaxConcurrent: 1 }),
  workers: ok({ processAvailable: true, workers: {} }),
  browser: ok({ fidelity: { available: true } }),
  pinnedPowerShellVariants: 0,
};

test("online Studio reports missing activation instead of full readiness", () => {
  const report = inspectDevelopmentReadiness(baseline);
  const codes = report.blockers.map((item) => item.code);
  assert.equal(report.status, "ACTION_REQUIRED");
  assert.ok(codes.includes("SUPERVISOR_NOT_VERIFIED"));
  assert.ok(codes.includes("WINDOWS_PROCESS_IDENTITY_UNVERIFIED"));
  assert.ok(codes.includes("WINDOWS_SIGNED_UPDATE_UNAVAILABLE"));
  assert.ok(codes.includes("PINNED_POWERSHELL_TASKS_NOT_CONFIGURED"));
  assert.ok(codes.includes("PARALLEL_ENTITLEMENT_LIMIT"));
  assert.ok(codes.includes("CODING_WORKER_NOT_RUNNING"));
  assert.ok(codes.includes("GATE_WORKER_NOT_RUNNING"));
  assert.ok(codes.includes("REPAIR_WORKER_NOT_RUNNING"));
  assert.ok(codes.includes("CI_WATCH_WORKER_NOT_RUNNING"));
  assert.equal(
    report.requiredProfiles.find((item) => item.command === "studio_pwsh7")
      .configured,
    false,
  );
  assert.equal(
    report.requiredProfiles.find((item) => item.command === "studio_hardware")
      .executionProven,
    false,
  );
  assert.equal(report.fullDevelopmentReady, false);
});

test("configured profiles and running worker never imply live acceptance", () => {
  const commands = inspectDevelopmentReadiness(baseline).requiredProfiles.map(
    ({ command, variant }) => ({ id: command, variants: [variant] }),
  );
  const report = inspectDevelopmentReadiness({
    ...baseline,
    commands: ok({ commands }),
    supervisorVerified: true,
    windowsSupervisor: {
      activeProcessRuntime: { verified: true },
      update: { supported: true },
      restart: { supported: true },
    },
    pinnedPowerShellVariants: 2,
    capacity: ok({ configuredMaxConcurrent: 4, effectiveMaxConcurrent: 4 }),
    workers: ok({
      processAvailable: true,
      workers: {
        gate: { loopStarted: true },
        repair: { loopStarted: true },
        githubCiWatch: { loopStarted: true },
        coding: { loopStarted: true },
      },
    }),
  });
  assert.equal(report.status, "LIVE_PROOFS_REQUIRED");
  assert.equal(report.fullDevelopmentReady, false);
  assert.equal(report.autonomousCodingProven, false);
  assert.equal(report.latestSignedReleaseVerified, false);
  assert.equal(report.fullDesktopControlProven, false);
  assert.equal(report.noPermissionOrServiceMutation, true);
});

test("failed reads remain unknown; Linux does not require Studio profiles", () => {
  const report = inspectDevelopmentReadiness({
    ...baseline,
    platform: "linux",
    project: "kmj-codebridge",
    executeGranted: false,
    writeGranted: false,
    commands: { ok: false },
    capacity: { ok: false },
    workers: { ok: false },
    browser: { ok: false },
  });
  const codes = report.blockers.map((item) => item.code);
  assert.deepEqual(report.requiredProfiles, []);
  assert.equal(report.pinnedPowerShellVariants, null);
  assert.ok(codes.includes("PROJECT_EXECUTE_NOT_GRANTED"));
  assert.ok(codes.includes("PROJECT_WRITE_NOT_GRANTED"));
  assert.ok(codes.includes("CAPACITY_UNVERIFIED"));
  assert.equal(report.executeGranted, false);
  assert.equal(report.writable, false);
});

test("resource constraint is distinct from entitlement and denied capacity", () => {
  for (const [slots, code] of [
    [1, "PARALLEL_RESOURCE_CONSTRAINT"],
    [0, "EXECUTION_CAPACITY_BLOCKED"],
  ]) {
    const report = inspectDevelopmentReadiness({
      ...baseline,
      capacity: ok({
        configuredMaxConcurrent: 4,
        effectiveMaxConcurrent: slots,
      }),
    });
    assert.ok(report.blockers.some((item) => item.code === code));
  }
});

test("Elite read-only development supervisor does not imply deployment authority", () => {
  const report = inspectDevelopmentReadiness({
    ...baseline,
    project: "kmj-codebridge",
    platform: "linux",
    supervisorVerified: true,
    eliteDevReadOnlySupervisor: true,
  });
  assert.deepEqual(report.releaseControl, {
    profile: "ELITE_DEV_READ_ONLY",
    deploymentViaDevelopmentSupervisor: false,
    ownerRoute: "ELITE_SIGNED_RELEASE_CONTROLLER",
    ownerRouteVerified: false,
  });
  assert.ok(
    report.blockers.some(
      (entry) => entry.code === "ELITE_DEV_SIGNED_RELEASE_OWNER_ROUTE_REQUIRED",
    ),
  );
  assert.equal(report.productionReleaseProven, false);
  assert.equal(report.noPermissionOrServiceMutation, true);
  assert.equal(inspectDevelopmentReadiness(baseline).releaseControl, undefined);
});

test("release and worker blockers do not stop scoped external development", () => {
  const report = inspectDevelopmentReadiness({
    ...baseline,
    project: "kmj-codebridge",
    platform: "linux",
    eliteDevReadOnlySupervisor: true,
    capacity: ok({
      blocked: false,
      configuredMaxConcurrent: 1,
      effectiveMaxConcurrent: 1,
    }),
  });
  assert.equal(report.independentDevelopment.canAttempt, true);
  assert.equal(report.independentDevelopment.executionProven, false);
  assert.equal(report.fullDevelopmentReady, false);
  for (const blocked of [
    { writeGranted: false },
    { executeGranted: false },
    { capacity: { ok: false } },
    {
      capacity: ok({
        blocked: true,
        configuredMaxConcurrent: 1,
        effectiveMaxConcurrent: 1,
      }),
    },
  ]) {
    const denied = inspectDevelopmentReadiness({
      ...baseline,
      ...blocked,
    });
    assert.equal(denied.independentDevelopment.canAttempt, false);
  }
});

test("Elite V5 advice neither requires the old socket for independent work nor proves runtime", () => {
  const report = inspectDevelopmentReadiness({
    ...baseline,
    project: "kmj-codebridge",
    platform: "linux",
    eliteDevReadOnlySupervisor: true,
    supervisorVerified: false,
    capacity: ok({
      blocked: false,
      configuredMaxConcurrent: 4,
      effectiveMaxConcurrent: 4,
    }),
  });
  assert.equal(report.independentDevelopment.canAttempt, true);
  assert.deepEqual(report.routineControl, {
    strategy: "V5_USER_SERVICE_MANAGER_AND_SIGNED_UPDATER",
    legacySupervisorRequiredForIndependentDevelopment: false,
    serviceManagerRuntimeVerified: false,
    signedUpdaterRuntimeVerified: false,
    toolAdmissionRequired: true,
  });
  assert.match(
    report.blockers.find((item) => item.code === "SUPERVISOR_NOT_VERIFIED")
      .nextAction,
    /Do not reinstall the legacy socket/,
  );
  assert.equal(report.releaseControl.ownerRouteVerified, false);
  assert.equal(report.productionReleaseProven, false);
  assert.equal(inspectDevelopmentReadiness(baseline).routineControl, undefined);
});
