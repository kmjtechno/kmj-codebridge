import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { windowsNativeUpdateReadiness } from "../src/windows-update-readiness.js";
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

test(
  "P520 read-only process correlation cannot grant signed update or restart",
  (t) => {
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
  },
);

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
    { ...config, pipeName: "kmj-codebridge-supervisor-foreign" },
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
  assert.ok(noMarker.blockers.includes("WINDOWS_SIGNED_INSTALL_MARKER_MISSING"));
});

test(
  "native status exposes truthful read-only blocker details without mutation",
  async (t) => {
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
  },
);
