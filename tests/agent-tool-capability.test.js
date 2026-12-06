import test from "node:test";
import assert from "node:assert/strict";
import {
  CAPABILITY_MAX_AGE_MS,
  TARGETED_AUTOPILOT_CLAIM,
  mayDeliverToAgentPoller,
  targetedClaimEvidence,
  targetedClaimReady,
} from "../src/agent-tool-capability.js";

const HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);
const NOW = 1796530000000;

test("only authenticated live agent session announces targeted claim", () => {
  const evidence = targetedClaimEvidence(TARGETED_AUTOPILOT_CLAIM, HASH, NOW);
  assert.equal(targetedClaimReady(evidence, HASH, NOW), true);
  assert.equal(
    targetedClaimReady(evidence, HASH, NOW + CAPABILITY_MAX_AGE_MS),
    true,
  );
  assert.equal(
    targetedClaimReady(evidence, HASH, NOW + CAPABILITY_MAX_AGE_MS + 1),
    false,
  );
  assert.equal(targetedClaimReady(evidence, HASH, NOW - 1), false);
  assert.equal(targetedClaimReady(evidence, OTHER_HASH, NOW), false);
  assert.equal(targetedClaimReady(evidence, "bad", NOW), false);
  assert.equal(targetedClaimReady(null, HASH, NOW), false);
});

test("legacy/malformed poll capability cannot authorize targeted claim", () => {
  for (const reported of [undefined, null, false, "1", 0, 2, {}])
    assert.equal(targetedClaimEvidence(reported, HASH, NOW), null);
  for (const credentialHash of [undefined, "", OTHER_HASH.toUpperCase(), "x"])
    assert.equal(
      targetedClaimEvidence(TARGETED_AUTOPILOT_CLAIM, credentialHash, NOW),
      null,
    );
  const evidence = targetedClaimEvidence(1, HASH, NOW);
  assert.equal(
    targetedClaimReady({ ...evidence, observedAt: 0 }, HASH, NOW),
    false,
  );
  assert.equal(targetedClaimReady({}, HASH, NOW), false);
});

test("old concurrent poller never receives a selected-task claim", () => {
  const selected = {
    tool: "autopilot_claim",
    args: { task: "b7846b7e-4e08-44fd-88b3-deb385f3e458" },
  };
  for (const signal of [undefined, false, 0, "1", null, 2])
    assert.equal(mayDeliverToAgentPoller(selected, signal), false);
  assert.equal(mayDeliverToAgentPoller(selected, 1), true);
  assert.equal(
    mayDeliverToAgentPoller({ tool: "autopilot_claim", args: {} }, null),
    true,
  );
  assert.equal(
    mayDeliverToAgentPoller({ tool: "autopilot_status", args: {} }, null),
    true,
  );
});
