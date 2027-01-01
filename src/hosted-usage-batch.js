/**
 * Bounded, fail-closed Ed25519 gateway receipt batch emitter (Phase 6 Step 7).
 *
 * Collects signed execution receipts via src/hosted-usage-receipt.js with
 * exact-once executionId deduplication, replay-conflict detection, and a hard
 * MAX_USAGE_BATCH_SIZE cap matching kmj-main-platform's
 * CodeBridgeUsageReceiptIngestor::MAX_BATCH_SIZE (1000).
 *
 * Source-only contract: never performs network I/O or activates live metering
 * without separate owner approval.
 */

import {
  buildUsageReceiptPayload,
  signUsageReceipt,
} from "./hosted-usage-receipt.js";

export const USAGE_BATCH_SCHEMA = "KMJ_CODEBRIDGE_USAGE_BATCH_V1";
export const MAX_USAGE_BATCH_SIZE = 1000;

const BINDING_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const BATCH_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_SAFE_UNIX = 9007199254740991;

function payloadsEqual(a, b) {
  return (
    a.execution_id === b.execution_id &&
    a.tenant === b.tenant &&
    a.device === b.device &&
    a.tool_name === b.tool_name &&
    a.outcome === b.outcome &&
    a.executed_at === b.executed_at &&
    a.period_utc === b.period_utc &&
    a.countable === b.countable
  );
}

export function createHostedUsageBatchEmitter({
  tenant,
  privateKey,
  kid,
  maxBatchSize = MAX_USAGE_BATCH_SIZE,
} = {}) {
  if (typeof tenant !== "string" || !BINDING_RE.test(tenant)) {
    throw new Error("USAGE_BATCH_INVALID_TENANT");
  }
  if (!privateKey || typeof kid !== "string" || !KID_RE.test(kid)) {
    throw new Error("USAGE_BATCH_INVALID_KEY");
  }
  if (
    !Number.isSafeInteger(maxBatchSize) ||
    maxBatchSize < 1 ||
    maxBatchSize > MAX_USAGE_BATCH_SIZE
  ) {
    throw new Error("USAGE_BATCH_INVALID_LIMIT");
  }

  const buffered = new Map();

  function record({ executionId, device, toolName, outcome, executedAt } = {}) {
    const payload = buildUsageReceiptPayload({
      executionId,
      tenant,
      device,
      toolName,
      outcome,
      executedAt,
    });

    const existing = buffered.get(payload.execution_id);
    if (existing) {
      if (!payloadsEqual(existing.payload, payload)) {
        throw new Error("USAGE_BATCH_REPLAY_CONFLICT");
      }
      return {
        recorded: false,
        deduplicated: true,
        executionId: payload.execution_id,
        token: existing.token,
        bufferedCount: buffered.size,
      };
    }

    if (buffered.size >= maxBatchSize) {
      throw new Error("USAGE_BATCH_CAPACITY_REACHED");
    }

    const token = signUsageReceipt(
      {
        executionId: payload.execution_id,
        tenant,
        device: payload.device,
        toolName: payload.tool_name,
        outcome: payload.outcome,
        executedAt: payload.executed_at,
      },
      { privateKey, kid },
    );

    buffered.set(payload.execution_id, { payload, token });

    return {
      recorded: true,
      deduplicated: false,
      executionId: payload.execution_id,
      token,
      bufferedCount: buffered.size,
    };
  }

  function peek() {
    const entries = Array.from(buffered.values());
    return {
      schema: USAGE_BATCH_SCHEMA,
      tenant,
      kid,
      meter_live: false,
      count: entries.length,
      tokens: entries.map((e) => e.token),
      execution_ids: entries.map((e) => e.payload.execution_id),
    };
  }

  function flush({ batchId, flushedAt = Math.floor(Date.now() / 1000) } = {}) {
    if (typeof batchId !== "string" || !BATCH_ID_RE.test(batchId)) {
      throw new Error("USAGE_BATCH_INVALID_ID");
    }
    if (
      !Number.isSafeInteger(flushedAt) ||
      flushedAt < 0 ||
      flushedAt > MAX_SAFE_UNIX
    ) {
      throw new Error("USAGE_BATCH_INVALID_TIME");
    }

    const snapshot = peek();
    buffered.clear();

    return {
      ...snapshot,
      batch_id: batchId,
      flushed_at: flushedAt,
    };
  }

  function size() {
    return buffered.size;
  }

  return Object.freeze({
    record,
    peek,
    flush,
    size,
  });
}
