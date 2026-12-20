import test from "node:test";
import assert from "node:assert/strict";
import { createResultAcknowledgements } from "../src/result-acknowledgements.js";

const agent = { id: "d1", tenant: "t1", tokenHash: "a".repeat(64) };
const job = {
  id: "one",
  agent: agent.id,
  tenant: agent.tenant,
  credentialHash: agent.tokenHash,
  args: { project: "p1", content: "PRIVATE_ARGUMENT" },
  access: "execute",
  delivered: true,
};
const result = { content: [{ type: "text", text: "PRIVATE_RESULT" }] };

test("acknowledgements bind the exact agent credential, project and original result", () => {
  const receipts = createResultAcknowledgements();
  receipts.remember(job, "RESULT_ALREADY_ACCEPTED", result);
  for (const foreign of [
    { ...agent, id: "d2" },
    { ...agent, tenant: "t2" },
    { ...agent, tokenHash: "b".repeat(64) },
  ])
    assert.equal(receipts.find(job.id, foreign), null);
  const receipt = receipts.find(job.id, agent);
  assert.equal(receipt.project, "p1");
  assert.equal(receipt.access, "execute");
  assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE_/);
  assert.equal(
    receipts.acknowledge(receipt, result),
    "RESULT_ALREADY_ACCEPTED",
  );
  assert.equal(receipts.acknowledge(receipt, { content: [] }), null);
});

test("late results remain discarded, and receipts expire and stay bounded", () => {
  let at = 0;
  const receipts = createResultAcknowledgements({
    now: () => at,
    ttlMs: 100,
    limit: 2,
  });
  receipts.remember(job, "CALLER_TIMEOUT_RESULT_DISCARDED");
  const receipt = receipts.find(job.id, agent);
  assert.equal(receipt.resultSha256, null);
  assert.equal(
    receipts.acknowledge(receipt, result),
    "CALLER_TIMEOUT_RESULT_DISCARDED",
  );
  receipts.remember({ ...job, id: "two" }, "RESULT_ALREADY_ACCEPTED", result);
  receipts.remember({ ...job, id: "three" }, "RESULT_ALREADY_ACCEPTED", result);
  assert.equal(receipts.find(job.id, agent), null);
  assert.ok(receipts.find("two", agent));
  at = 100;
  assert.equal(receipts.find("two", agent), null);
  assert.equal(receipts.find("three", agent), null);
});

test("undelivered or metered operations never receive a cached acknowledgement", () => {
  const receipts = createResultAcknowledgements();
  for (const blocked of [
    { ...job, delivered: false },
    { ...job, metering: { id: "metered" } },
    { ...job, credentialHash: undefined },
  ]) {
    receipts.remember(blocked, "RESULT_ALREADY_ACCEPTED", result);
    assert.equal(receipts.find(job.id, agent), null);
  }
});
