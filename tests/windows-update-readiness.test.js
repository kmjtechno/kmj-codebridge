import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  boundedP520IdentityObservation,
  windowsNativeUpdateReadiness,
} from "../src/windows-update-readiness.js";
import {
  createWindowsSupervisorConfigSchema,
  createWindowsSupervisorHandler,
} from "../src/windows-supervisor.js";

const revision = { commit: "a".repeat(40), source: "release-marker" };
const correlation = {
  state: "CORRELATED_READ_ONLY",
  processIdentityCorrelated: true,
  observationAgeMs: 100,
  signedRuntimeVerified: false,
  restartAuthorized: false,
  updateActivated: false,
};

function configuration(t, override = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "p520-readiness-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return createWindowsSupervisorConfigSchema(path).parse({
    pipeName: "kmj-codebridge-supervisor-p520-studio",
    tokenFile: path.join(root, "token"),
    agent: {
      configPath: path.join(root, "agent.json"),
      installDir: path.join(root, "release"),
    },
    projects: [],
    rustProjects: [],
    readOnlyProjects: [
      { id: "kmj-calibration-studio", repoRoot: path.join(root, "rig") },
    ],
    ...override,
  });
}

test("read-only P520 identity never authorizes updates", (t) => {
  const config = configuration(t);
  const a = windowsNativeUpdateReadiness(
    config,
    revision,
    { verified: false },
    correlation,
  );
  assert.equal(a.scope, "p520-studio");
  assert.equal(a.installedMarkerPresent, true);
  assert.equal(a.processIdentityReadOnlyCorrelated, true);
  assert.equal(a.processRuntimeAttested, false);
  assert.equal(a.activationAuthorized, false);
  assert.equal(a.restartAuthorized, false);
  assert.equal(a.nativeAdapterInstalled, false);
  assert.ok(a.blockers.includes("WINDOWS_NATIVE_UPDATE_ADAPTER_NOT_INSTALLED"));
  assert.ok(a.blockers.includes("WINDOWS_SIGNED_CANDIDATE_NOT_ATTESTED"));
  assert.ok(a.blockers.includes("WINDOWS_DURABLE_ROLLBACK_NOT_ATTESTED"));
});

test("unknown marker, spoofed scope and stale correlation fail closed", (t) => {
  const config = configuration(t);
  for (const observation of [
    { ...correlation, observationAgeMs: 5001 },
    { ...correlation, observationAgeMs: -1 },
    { ...correlation, processIdentityCorrelated: false },
    { ...correlation, state: "OBSERVATION_PENDING" },
    { ...correlation, observationAgeMs: "1" },
  ]) {
    assert.equal(
      windowsNativeUpdateReadiness(config, revision, {}, observation)
        .processIdentityReadOnlyCorrelated,
      false,
    );
  }
  const wrong = windowsNativeUpdateReadiness(
    { ...config, pipeName: "untrusted-supervisor-foreign" },
    revision,
    { verified: true },
    correlation,
  );
  assert.equal(wrong.scope, "not-allowlisted");
  assert.equal(wrong.activationAuthorized, false);
  assert.ok(wrong.blockers.includes("WINDOWS_UPDATER_SCOPE_NOT_APPROVED"));
  const noMarker = windowsNativeUpdateReadiness(
    config,
    { commit: "a".repeat(40), source: "git-branch" },
    {},
    correlation,
  );
  assert.ok(
    noMarker.blockers.includes("WINDOWS_SIGNED_INSTALL_MARKER_MISSING"),
  );
});

test("supervisor updater status preserves security gates", async (t) => {
  const config = configuration(t);
  let probeCalls = 0;
  const handler = createWindowsSupervisorHandler({
    config,
    pathLib: path,
    exists: () => true,
    revision: () => revision,
    observeP520Identity: () => {
      probeCalls++;
      return correlation;
    },
  });
  const status = (await handler({ op: "status", service: "agent" })).response;
  assert.equal(probeCalls, 1);
  assert.deepEqual(status.processIdentityObservation, correlation);
  assert.equal(status.update.supported, false);
  assert.equal(status.update.reason, "WINDOWS_UPDATE_NOT_IMPLEMENTED");
  assert.equal(status.update.readiness.processIdentityReadOnlyCorrelated, true);
  assert.equal(status.update.readiness.activationAuthorized, false);
  assert.equal(status.restart.supported, false);
  await assert.rejects(
    handler({ op: "update_now" }),
    /SUPERVISOR_OPERATION_NOT_ALLOWED/,
  );
  await assert.rejects(
    handler({ op: "update_status" }),
    /SUPERVISOR_OPERATION_NOT_ALLOWED/,
  );
});

test("malicious observer fields are never returned or promoted into authority", () => {
  const suspicious = {
    ...correlation,
    processCommandLine: "--token=must-remain-private",
    executablePath: "C:\\private\\agent.exe",
    ownerSid: "S-1-5-private",
    signableByOwner: true,
  };
  const projected = boundedP520IdentityObservation(suspicious);
  assert.deepEqual(projected, correlation);
  assert.ok(!JSON.stringify(projected).includes("must-remain-private"));
  assert.ok(!JSON.stringify(projected).includes("private"));
  assert.equal(projected.restartAuthorized, false);
  assert.equal(projected.signedRuntimeVerified, false);
  assert.equal(projected.updateActivated, false);
});

test("invalid, stale, spoofed or unsafe identity observations fail closed", () => {
  for (const observation of [
    null,
    [],
    "CORRELATED_READ_ONLY",
    { ...correlation, observationAgeMs: 5001 },
    { ...correlation, observationAgeMs: -1 },
    { ...correlation, observationAgeMs: "100" },
    { ...correlation, signedRuntimeVerified: true },
    { ...correlation, restartAuthorized: true },
    { ...correlation, updateActivated: true },
    { ...correlation, state: "UNKNOWN_PRIVATE_STATUS" },
    { state: "CORRELATED_READ_ONLY", processIdentityCorrelated: true },
  ]) {
    const projected = boundedP520IdentityObservation(observation);
    assert.equal(projected.processIdentityCorrelated, false);
    assert.equal(projected.state, "UNVERIFIED");
    assert.equal(projected.restartAuthorized, false);
    assert.equal(projected.signedRuntimeVerified, false);
    assert.equal(projected.updateActivated, false);
    assert.ok(Object.keys(projected).length <= 6);
  }
});

test("any Windows CMake, Rust or read-only device has bounded generic readiness", (t) => {
  for (const profile of ["cmake", "rust", "read-only"]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "windows-fleet-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const project = {
      id: `customer_${profile.replaceAll("-", "_")}`,
      repoRoot: root,
    };
    const groups =
      profile === "cmake"
        ? {
            projects: [
              {
                ...project,
                worktreeRoot: root,
                gitExe: path.join(root, "git"),
                cmakeExe: path.join(root, "cmake"),
                ctestExe: path.join(root, "ctest"),
                generator: "Ninja",
              },
            ],
            rustProjects: [],
            readOnlyProjects: [],
          }
        : profile === "rust"
          ? {
              projects: [],
              rustProjects: [
                {
                  ...project,
                  worktreeRoot: root,
                  gitExe: path.join(root, "git"),
                  cargoExe: path.join(root, "cargo"),
                  cargoHome: root,
                  rustupHome: root,
                },
              ],
              readOnlyProjects: [],
            }
          : { projects: [], rustProjects: [], readOnlyProjects: [project] };
    const config = createWindowsSupervisorConfigSchema(path).parse({
      pipeName: "kmj-codebridge-supervisor-customer-a",
      tokenFile: path.join(root, "token"),
      agent: {
        configPath: path.join(root, "agent.json"),
        installDir: path.join(root, "release"),
      },
      ...groups,
    });
    const report = windowsNativeUpdateReadiness(
      config,
      revision,
      { verified: false },
      correlation,
    );
    assert.equal(report.scope, "windows-configured-readonly");
    assert.equal(report.processIdentityReadOnlyCorrelated, true);
    assert.equal(report.nativeAdapterInstalled, false);
    assert.equal(report.restartAuthorized, false);
    assert.equal(report.activationAuthorized, false);
    assert.ok(
      report.blockers.includes("WINDOWS_NATIVE_UPDATE_ADAPTER_NOT_INSTALLED"),
    );
    assert.ok(!report.blockers.includes("WINDOWS_UPDATER_SCOPE_NOT_APPROVED"));
  }
});

test("generic Windows observer uses fixed bounded data without signed-update authority", async (t) => {
  const config = configuration(t, {
    pipeName: "kmj-codebridge-supervisor-other-owner-pc",
    readOnlyProjects: [
      {
        id: "customer_project",
        repoRoot: path.join(os.tmpdir(), "read-only-customer"),
      },
    ],
  });
  let invoked = 0;
  const handler = createWindowsSupervisorHandler({
    config,
    pathLib: path,
    exists: () => true,
    revision: () => revision,
    observeWindowsIdentity: () => {
      invoked++;
      return { ...correlation, privateToken: "secret-must-not-leak" };
    },
  });
  const report = (await handler({ op: "status", service: "agent" })).response;
  assert.equal(invoked, 1);
  assert.equal(report.update.readiness.scope, "windows-configured-readonly");
  assert.equal(report.update.readiness.processIdentityReadOnlyCorrelated, true);
  assert.equal(report.update.supported, false);
  assert.equal(report.restart.supported, false);
  assert.ok(!JSON.stringify(report).includes("secret-must-not-leak"));
  await assert.rejects(
    handler({ op: "update_now" }),
    /SUPERVISOR_OPERATION_NOT_ALLOWED/,
  );
});

test("unconfigured, duplicated or malformed Windows profiles never gain generic scope", (t) => {
  const config = configuration(t);
  for (const malformed of [
    { ...config, pipeName: "generic-non-hmac-pipe" },
    { ...config, projects: [], rustProjects: [], readOnlyProjects: [] },
    { ...config, agent: { ...config.agent, installDir: "" } },
    {
      ...config,
      readOnlyProjects: [
        { id: "duplicate", repoRoot: path.join(os.tmpdir(), "a") },
        { id: "duplicate", repoRoot: path.join(os.tmpdir(), "b") },
      ],
    },
    {
      ...config,
      readOnlyProjects: [
        { id: "../../other", repoRoot: path.join(os.tmpdir(), "a") },
      ],
    },
  ]) {
    const report = windowsNativeUpdateReadiness(
      malformed,
      revision,
      {},
      correlation,
    );
    assert.equal(report.scope, "not-allowlisted");
    assert.equal(report.processIdentityReadOnlyCorrelated, false);
    assert.equal(report.activationAuthorized, false);
    assert.ok(report.blockers.includes("WINDOWS_UPDATER_SCOPE_NOT_APPROVED"));
  }
});
