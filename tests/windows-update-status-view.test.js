import assert from "node:assert/strict";
import test from "node:test";
import { boundedWindowsUpdaterStatus } from "../src/windows-update-readiness.js";

const report = {
  platform: "win32",
  supervisor: "windows-native",
  service: "agent",
  installed: true,
  state: "unknown",
  runtime: { commit: "a".repeat(40), source: "release-marker" },
  activeProcessRuntime: { verified: false },
  processIdentityObservation: {
    state: "CORRELATED_READ_ONLY",
    observationAgeMs: 100,
    processIdentityCorrelated: true,
    signedRuntimeVerified: false,
    restartAuthorized: false,
    updateActivated: false,
  },
  restart: { supported: false, mechanism: null },
  update: {
    supported: false,
    scope: "supervisor-command",
    reason: "WINDOWS_UPDATE_NOT_IMPLEMENTED",
    readiness: {
      state: "BLOCKED",
      scope: "p520-studio",
      installedMarkerPresent: true,
      processIdentityReadOnlyCorrelated: true,
      nativeAdapterInstalled: false,
      activationAuthorized: false,
      restartAuthorized: false,
      blockers: [
        "WINDOWS_NATIVE_UPDATE_ADAPTER_NOT_INSTALLED",
        "WINDOWS_SIGNED_CANDIDATE_NOT_ATTESTED",
      ],
    },
  },
};

test("native update status reports blockers without enabling activation", () => {
  const view = boundedWindowsUpdaterStatus(report);
  assert.equal(view.source, "HMAC_WINDOWS_NATIVE_SUPERVISOR");
  assert.equal(view.updateSupported, false);
  assert.equal(view.activeProcessRuntimeVerified, false);
  assert.equal(view.activationAttempted, false);
  assert.equal(view.restartAuthorized, false);
  assert.equal(view.installedReleaseMarker, "a".repeat(40));
  assert.deepEqual(view.readiness.blockers, report.update.readiness.blockers);
  assert.equal(JSON.stringify(view).includes("agent.json"), false);
});

test("older Windows supervisor status remains blocked, never updated", () => {
  const view = boundedWindowsUpdaterStatus({
    ...report,
    update: { supported: false, reason: "WINDOWS_UPDATE_NOT_IMPLEMENTED" },
  });
  assert.equal(view.readiness.state, "BLOCKED");
  assert.deepEqual(view.readiness.blockers, [
    "WINDOWS_UPDATER_READINESS_NOT_INSTALLED",
  ]);
  assert.equal(view.activationAttempted, false);
});

test("checkout revisions are never projected as installed markers", () => {
  for (const source of ["git-branch", "git-detached", "unknown"]) {
    const checkout = {
      ...report,
      runtime: { commit: "a".repeat(40), source },
      update: {
        ...report.update,
        readiness: {
          ...report.update.readiness,
          installedMarkerPresent: false,
        },
      },
    };
    const view = boundedWindowsUpdaterStatus(checkout);
    assert.equal(view.installedReleaseMarker, null);
    assert.equal(view.readiness.installedMarkerPresent, false);
    assert.equal(view.restartAuthorized, false);
    assert.equal(view.updateSupported, false);
    assert.equal(
      boundedWindowsUpdaterStatus({
        ...checkout,
        update: { supported: false },
      }).installedReleaseMarker,
      null,
    );
  }
});

test("inconsistent marker claims fail closed", () => {
  for (const poisoned of [
    { ...report, runtime: null },
    { ...report, runtime: { commit: "a".repeat(40), source: "git-detached" } },
    { ...report, runtime: { commit: "invalid", source: "release-marker" } },
    {
      ...report,
      update: {
        ...report.update,
        readiness: {
          ...report.update.readiness,
          installedMarkerPresent: false,
        },
      },
    },
  ]) {
    assert.throws(
      () => boundedWindowsUpdaterStatus(poisoned),
      /WINDOWS_UPDATE_STATUS_UNVERIFIED/,
    );
  }
});

test("malformed or forged native updater status is rejected", () => {
  for (const poisoned of [
    { ...report, supervisor: "systemd" },
    { ...report, update: { supported: true } },
    { ...report, restart: { supported: true } },
    {
      ...report,
      update: {
        ...report.update,
        readiness: { ...report.update.readiness, activationAuthorized: true },
      },
    },
    {
      ...report,
      update: {
        ...report.update,
        readiness: { ...report.update.readiness, blockers: ["../private"] },
      },
    },
    {
      ...report,
      update: {
        ...report.update,
        readiness: { ...report.update.readiness, scope: "any" },
      },
    },
  ]) {
    assert.throws(
      () => boundedWindowsUpdaterStatus(poisoned),
      /WINDOWS_UPDATE_STATUS_UNVERIFIED/,
    );
  }
});

test("blocked native updater rejects invented signer, ACL, process and rollback proof", () => {
  for (const key of [
    "processRuntimeAttested",
    "signedCandidateAttested",
    "independentAclAttested",
    "durableRollbackAttested",
  ]) {
    // A legacy field may be absent, but a present proof must be exactly false
    // until the trusted native update adapter has independent evidence.
    for (const claimed of [true, 1, "true", null]) {
      const forged = {
        ...report,
        update: {
          ...report.update,
          readiness: {
            ...report.update.readiness,
            [key]: claimed,
          },
        },
      };
      assert.throws(
        () => boundedWindowsUpdaterStatus(forged),
        /WINDOWS_UPDATE_STATUS_UNVERIFIED/,
        `${key}=${String(claimed)}`,
      );
    }
  }
  const stillBlocked = {
    ...report,
    update: {
      ...report.update,
      readiness: {
        ...report.update.readiness,
        processRuntimeAttested: false,
        signedCandidateAttested: false,
        independentAclAttested: false,
        durableRollbackAttested: false,
      },
    },
  };
  assert.equal(boundedWindowsUpdaterStatus(stillBlocked).status, "BLOCKED");
});

test("unsupported native updater rejects fabricated control scope or reason", () => {
  for (const update of [
    { ...report.update, scope: "owner-activated" },
    { ...report.update, reason: "WINDOWS_UPDATE_VERIFIED" },
    { ...report.update, reason: null },
    { ...report.update, scope: null },
  ]) {
    assert.throws(
      () => boundedWindowsUpdaterStatus({ ...report, update }),
      /WINDOWS_UPDATE_STATUS_UNVERIFIED/,
    );
  }
  // Preserve older Supervisor responses which lack the optional fields.
  assert.equal(
    boundedWindowsUpdaterStatus({ ...report, update: { supported: false } })
      .status,
    "BLOCKED",
  );
});

test("read-only correlation cannot be projected without matching fresh observer proof", () => {
  const observed = report.processIdentityObservation;
  for (const poisoned of [
    { ...report, processIdentityObservation: undefined },
    {
      ...report,
      processIdentityObservation: { ...observed, observationAgeMs: 5001 },
    },
    {
      ...report,
      processIdentityObservation: { ...observed, signedRuntimeVerified: true },
    },
    {
      ...report,
      processIdentityObservation: { ...observed, restartAuthorized: true },
    },
    {
      ...report,
      activeProcessRuntime: { verified: true },
    },
    {
      ...report,
      update: {
        ...report.update,
        readiness: {
          ...report.update.readiness,
          processIdentityReadOnlyCorrelated: false,
        },
      },
    },
  ]) {
    assert.throws(
      () => boundedWindowsUpdaterStatus(poisoned),
      /WINDOWS_UPDATE_STATUS_UNVERIFIED/,
    );
  }
});

test("uncorrelated native observer remains visible only as a blocked diagnostic", () => {
  const uncorrelated = {
    ...report,
    processIdentityObservation: {
      state: "UNVERIFIED",
      observationAgeMs: 100,
      processIdentityCorrelated: false,
      signedRuntimeVerified: false,
      restartAuthorized: false,
      updateActivated: false,
    },
    update: {
      ...report.update,
      readiness: {
        ...report.update.readiness,
        processIdentityReadOnlyCorrelated: false,
      },
    },
  };
  const projected = boundedWindowsUpdaterStatus(uncorrelated);
  assert.equal(projected.readiness.processIdentityReadOnlyCorrelated, false);
  assert.equal(projected.readiness.state, "BLOCKED");
  assert.equal(projected.activeProcessRuntimeVerified, false);
  assert.equal(projected.updateSupported, false);
});

test("generic Windows workstation readiness projects only authenticated blocked facts", () => {
  const generic = {
    ...report,
    update: {
      ...report.update,
      readiness: {
        ...report.update.readiness,
        scope: "windows-configured-readonly",
      },
    },
  };
  const view = boundedWindowsUpdaterStatus(generic);
  assert.equal(view.readiness.scope, "windows-configured-readonly");
  assert.equal(view.readiness.processIdentityReadOnlyCorrelated, true);
  assert.equal(view.updateSupported, false);
  assert.equal(view.activationAttempted, false);
  assert.equal(view.restartAuthorized, false);
});

test("generic Windows scope refuses stale correlation and spoofed activation", () => {
  for (const update of [
    {
      ...report.update,
      readiness: {
        ...report.update.readiness,
        scope: "windows-configured-readonly",
        activationAuthorized: true,
      },
    },
    {
      ...report.update,
      readiness: {
        ...report.update.readiness,
        scope: "windows-configured-readonly",
        processIdentityReadOnlyCorrelated: false,
      },
    },
    {
      ...report.update,
      readiness: { ...report.update.readiness, scope: "all-platforms" },
    },
  ]) {
    assert.throws(
      () => boundedWindowsUpdaterStatus({ ...report, update }),
      /WINDOWS_UPDATE_STATUS_UNVERIFIED/,
    );
  }
});
