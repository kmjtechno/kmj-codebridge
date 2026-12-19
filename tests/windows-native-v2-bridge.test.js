import test from "node:test";
import assert from "node:assert/strict";
import {
  FIXED_WINDOWS_V2_CTL_PATH,
  evaluateWindowsV2Readiness,
  inspectWindowsV2ControlStatus,
  parseWindowsV2CtlStatus,
} from "../src/windows-native-v2-bridge.js";

const REV_PREV = "1111111111111111111111111111111111111111";
const REV_NEXT = "2222222222222222222222222222222222222222";
const MANIFEST_SHA =
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

test("parseWindowsV2CtlStatus parses dormant P520 output cleanly", () => {
  const parsed = parseWindowsV2CtlStatus(
    [
      "SUPERVISOR_V2_SCM_STATE=STOPPED",
      "SUPERVISOR_V2_PATH_CORRELATED_READ_ONLY=NO",
      "SUPERVISOR_V2_PID_CORRELATED=0",
      "ACTIVATION_VERIFIED=NO",
    ].join("\r\n"),
  );
  assert.equal(parsed.valid, true);
  assert.equal(parsed.blocked, false);
  assert.equal(parsed.scmState, "STOPPED");
  assert.equal(parsed.pathCorrelatedReadOnly, false);
  assert.equal(parsed.pidCorrelated, 0);
  assert.equal(parsed.activationVerified, false);
});

test("parseWindowsV2CtlStatus rejects unexpected keys and malformed values", () => {
  assert.equal(
    parseWindowsV2CtlStatus("INJECTED_KEY=YES\nACTIVATION_VERIFIED=YES").valid,
    false,
  );
  assert.equal(
    parseWindowsV2CtlStatus(
      "SUPERVISOR_V2_SCM_STATE=RUNNING\nSUPERVISOR_V2_PATH_CORRELATED_READ_ONLY=YES\nSUPERVISOR_V2_PID_CORRELATED=-1\nACTIVATION_VERIFIED=YES",
    ).valid,
    false,
  );
  assert.equal(parseWindowsV2CtlStatus("").valid, false);
});

test("evaluateWindowsV2Readiness stays BLOCKED for dormant V2 service", () => {
  const ctlStatus = parseWindowsV2CtlStatus(
    "SUPERVISOR_V2_SCM_STATE=STOPPED\nSUPERVISOR_V2_PATH_CORRELATED_READ_ONLY=NO\nSUPERVISOR_V2_PID_CORRELATED=0\nACTIVATION_VERIFIED=NO",
  );
  const view = evaluateWindowsV2Readiness({ ctlStatus });
  assert.equal(view.state, "BLOCKED");
  assert.equal(view.updateSupported, false);
  assert.equal(view.restartAuthorized, false);
  assert.equal(view.rollbackSupported, false);
  assert.ok(view.blockers.includes("WINDOWS_V2_SERVICE_NOT_ACTIVE_AND_ATTESTED"));
  assert.ok(view.blockers.includes("WINDOWS_SIGNED_CANDIDATE_NOT_ATTESTED"));
  assert.ok(view.blockers.includes("WINDOWS_DURABLE_ROLLBACK_NOT_ATTESTED"));
  assert.ok(view.blockers.includes("WINDOWS_PROCESS_RUNTIME_NOT_ATTESTED"));
});

test("evaluateWindowsV2Readiness returns READY_ATTESTED only when all 4 proofs hold", () => {
  const ctlStatus = parseWindowsV2CtlStatus(
    "SUPERVISOR_V2_SCM_STATE=RUNNING\nSUPERVISOR_V2_PATH_CORRELATED_READ_ONLY=YES\nSUPERVISOR_V2_PID_CORRELATED=4242\nACTIVATION_VERIFIED=YES",
  );
  const view = evaluateWindowsV2Readiness({
    ctlStatus,
    signedCandidate: {
      sequence: 62,
      revision: REV_NEXT,
      manifestSha256: MANIFEST_SHA,
      ed25519Verified: true,
    },
    rollbackState: {
      previousHealthySequence: 61,
      previousRevision: REV_PREV,
      journalDurable: true,
    },
    agentHealth: {
      authenticatedAgentRuntime: true,
      fixedGatewayHealth: true,
      processIdentityVerified: true,
      observationAgeMs: 400,
    },
  });
  assert.equal(view.state, "READY_ATTESTED");
  assert.equal(view.updateSupported, true);
  assert.equal(view.restartAuthorized, true);
  assert.equal(view.rollbackSupported, true);
  assert.equal(view.pidCorrelated, 4242);
  assert.deepEqual(view.blockers, []);
});

test("evaluateWindowsV2Readiness fails closed on stale health or non-monotonic rollback", () => {
  const ctlStatus = parseWindowsV2CtlStatus(
    "SUPERVISOR_V2_SCM_STATE=RUNNING\nSUPERVISOR_V2_PATH_CORRELATED_READ_ONLY=YES\nSUPERVISOR_V2_PID_CORRELATED=4242\nACTIVATION_VERIFIED=YES",
  );
  const stale = evaluateWindowsV2Readiness({
    ctlStatus,
    signedCandidate: {
      sequence: 62,
      revision: REV_NEXT,
      manifestSha256: MANIFEST_SHA,
      ed25519Verified: true,
    },
    rollbackState: {
      previousHealthySequence: 62, // Not strictly less than candidate sequence 62.
      previousRevision: REV_PREV,
      journalDurable: true,
    },
    agentHealth: {
      authenticatedAgentRuntime: true,
      fixedGatewayHealth: true,
      processIdentityVerified: true,
      observationAgeMs: 5001, // Stale!
    },
  });
  assert.equal(stale.state, "BLOCKED");
  assert.ok(stale.blockers.includes("WINDOWS_DURABLE_ROLLBACK_NOT_ATTESTED"));
  assert.ok(stale.blockers.includes("WINDOWS_PROCESS_RUNTIME_NOT_ATTESTED"));
});

test("inspectWindowsV2ControlStatus invokes only fixed binary path and status arg", async () => {
  let calledPath = null;
  let calledArgs = null;
  const fakeExec = (file, args, _opts, cb) => {
    calledPath = file;
    calledArgs = args;
    cb(
      null,
      "SUPERVISOR_V2_SCM_STATE=RUNNING\nSUPERVISOR_V2_PATH_CORRELATED_READ_ONLY=YES\nSUPERVISOR_V2_PID_CORRELATED=1234\nACTIVATION_VERIFIED=YES\n",
    );
  };
  const status = await inspectWindowsV2ControlStatus(fakeExec);
  assert.equal(calledPath, FIXED_WINDOWS_V2_CTL_PATH);
  assert.deepEqual(calledArgs, ["status"]);
  assert.equal(status.valid, true);
  assert.equal(status.scmState, "RUNNING");
  assert.equal(status.pidCorrelated, 1234);
});
