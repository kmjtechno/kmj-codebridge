import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import {
  USAGE_BATCH_SCHEMA,
  createHostedUsageBatchEmitter,
} from "../src/hosted-usage-batch.js";
import { verifyUsageReceipt } from "../src/hosted-usage-receipt.js";

function makeKeypair() {
  return crypto.generateKeyPairSync("ed25519");
}

test("records, deduplicates, verifies, and flushes signed batch", () => {
  const { privateKey, publicKey } = makeKeypair();
  const now = 1798790400; // 2027-01-01T08:00:00Z

  const emitter = createHostedUsageBatchEmitter({
    tenant: "tenant_alpha",
    privateKey,
    kid: "gw-2027-k1",
  });

  const first = emitter.record({
    executionId: "exec-001",
    device: "kmj-elite-main-platform",
    toolName: "read_file",
    outcome: "completed",
    executedAt: now,
  });
  assert.equal(first.recorded, true);
  assert.equal(first.deduplicated, false);
  assert.equal(first.bufferedCount, 1);

  const dup = emitter.record({
    executionId: "exec-001",
    device: "kmj-elite-main-platform",
    toolName: "read_file",
    outcome: "completed",
    executedAt: now,
  });
  assert.equal(dup.recorded, false);
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.token, first.token);
  assert.equal(dup.bufferedCount, 1);

  const denied = emitter.record({
    executionId: "exec-002",
    device: "kmj-elite-main-platform",
    toolName: "edit_file",
    outcome: "denied",
    executedAt: now + 2,
  });
  assert.equal(denied.recorded, true);
  assert.equal(emitter.size(), 2);

  const batch = emitter.flush({
    batchId: "batch-20270101-001",
    flushedAt: now + 5,
  });
  assert.equal(emitter.size(), 0);
  assert.equal(batch.schema, USAGE_BATCH_SCHEMA);
  assert.equal(batch.batch_id, "batch-20270101-001");
  assert.equal(batch.tenant, "tenant_alpha");
  assert.equal(batch.kid, "gw-2027-k1");
  assert.equal(batch.meter_live, false);
  assert.equal(batch.count, 2);
  assert.deepEqual(batch.execution_ids, ["exec-001", "exec-002"]);

  const v1 = verifyUsageReceipt(batch.tokens[0], {
    publicKeysByKid: { "gw-2027-k1": publicKey },
    nowUnix: now + 10,
  });
  assert.equal(v1.payload.countable, true);
  assert.equal(v1.payload.period_utc, "2027-01");

  const v2 = verifyUsageReceipt(batch.tokens[1], {
    publicKeysByKid: { "gw-2027-k1": publicKey },
    nowUnix: now + 10,
  });
  assert.equal(v2.payload.countable, false);
});

test("rejects conflicting replay and enforces maxBatchSize", () => {
  const { privateKey } = makeKeypair();
  const now = 1798790400;

  const emitter = createHostedUsageBatchEmitter({
    tenant: "tenant_alpha",
    privateKey,
    kid: "gw-2027-k1",
    maxBatchSize: 2,
  });

  emitter.record({
    executionId: "exec-1",
    device: "dev-1",
    toolName: "read_file",
    outcome: "completed",
    executedAt: now,
  });

  assert.throws(
    () =>
      emitter.record({
        executionId: "exec-1",
        device: "dev-1",
        toolName: "edit_file",
        outcome: "completed",
        executedAt: now,
      }),
    /USAGE_BATCH_REPLAY_CONFLICT/,
  );

  emitter.record({
    executionId: "exec-2",
    device: "dev-1",
    toolName: "git_status",
    outcome: "completed_error",
    executedAt: now,
  });

  assert.throws(
    () =>
      emitter.record({
        executionId: "exec-3",
        device: "dev-1",
        toolName: "git_status",
        outcome: "completed",
        executedAt: now,
      }),
    /USAGE_BATCH_CAPACITY_REACHED/,
  );
});

test("validates emitter config and flush inputs fail-closed", () => {
  const { privateKey } = makeKeypair();

  assert.throws(
    () =>
      createHostedUsageBatchEmitter({
        tenant: "bad tenant!",
        privateKey,
        kid: "gw-k1",
      }),
    /USAGE_BATCH_INVALID_TENANT/,
  );

  assert.throws(
    () =>
      createHostedUsageBatchEmitter({
        tenant: "tenant_alpha",
        privateKey,
        kid: "gw-k1",
        maxBatchSize: 1001,
      }),
    /USAGE_BATCH_INVALID_LIMIT/,
  );

  const emitter = createHostedUsageBatchEmitter({
    tenant: "tenant_alpha",
    privateKey,
    kid: "gw-k1",
  });

  assert.throws(
    () => emitter.flush({ batchId: "" }),
    /USAGE_BATCH_INVALID_ID/,
  );
});
