import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresCoordinationStore } from "../src/postgres-coordination-store.js";

const scope = {
  tenant: "tenant-a",
  device: "device-a",
  project: "project-a",
};
const jobId = "00000000-0000-4000-8000-000000000001";
const leaseId = "00000000-0000-4000-8000-000000000002";
const sourceSha = "a".repeat(40);
const fingerprint = "b".repeat(64);
const digest = "c".repeat(64);

test("adapter binds trusted scope and parameterizes all job operations", async () => {
  const calls = [];
  const admissions = [];
  const replies = [
    { rows: [{ job_id: jobId }] },
    {
      rows: [
        {
          job_id: jobId,
          source_sha: sourceSha,
          lease_epoch: "1",
          expires_at: new Date("2026-12-06T11:00:00Z"),
        },
      ],
    },
    { rows: [{ accepted: true }] },
    { rows: [{ accepted: false }] },
  ];
  const store = createPostgresCoordinationStore({
    scope,
    authorize: (operation, bound, input) => {
      admissions.push({ operation, bound, input });
      return true;
    },
    query: async (sql, values) => {
      calls.push({ sql, values });
      return replies.shift();
    },
  });
  const requestKey = "request-with-'quote";
  assert.deepEqual(
    await store.enqueue({
      requestKey,
      fingerprint,
      sourceSha,
      priority: 50,
      tenant: "untrusted-tenant",
    }),
    { jobId },
  );
  const claim = await store.claim();
  assert.equal(claim.jobId, jobId);
  assert.equal(claim.sourceSha, sourceSha);
  assert.equal(claim.epoch, 1);
  assert.equal(await store.renew(claim), true);
  assert.equal(
    await store.finish({
      ...claim,
      state: "succeeded",
      digest,
      device: "untrusted-device",
    }),
    false,
  );
  assert.deepEqual(calls[0].values.slice(1, 4), Object.values(scope));
  assert.equal(calls[0].sql.includes(requestKey), false);
  assert.equal(calls[0].values[4], requestKey);
  for (const call of calls.slice(1))
    assert.deepEqual(call.values.slice(0, 3), Object.values(scope));
  assert.equal(calls[1].values[3], claim.leaseId);
  assert.equal(calls[2].values[4], claim.leaseId);
  assert.equal(calls[3].values[7], digest);
  assert.deepEqual(
    admissions.map(({ operation }) => operation),
    ["enqueue", "claim", "renew", "finish"],
  );
  assert.equal(admissions[0].input.tenant, undefined);
  assert.equal(admissions[3].input.device, undefined);
});

test("invalid input and denied admission never call the database", async () => {
  let calls = 0;
  const store = createPostgresCoordinationStore({
    scope,
    authorize: () => false,
    query: () => {
      calls++;
      return { rows: [] };
    },
  });
  await assert.rejects(store.claim(), /COORDINATION_SCOPE_DENIED/);
  await assert.rejects(
    store.finish({ jobId, leaseId, epoch: 0, state: "failed", digest }),
    /COORDINATION_INPUT_INVALID/,
  );
  assert.equal(calls, 0);
});

test("uncertain commit errors are sanitized and never automatically retried", async () => {
  let calls = 0;
  const store = createPostgresCoordinationStore({
    scope,
    authorize: () => true,
    query: () => {
      calls++;
      throw Error("fixture driver details");
    },
  });
  await assert.rejects(store.claim(), {
    message: "COORDINATION_QUERY_OUTCOME_UNKNOWN",
  });
  assert.equal(calls, 1);
});

test("unexpected result shapes fail closed instead of proving a claim", async () => {
  const store = createPostgresCoordinationStore({
    scope,
    authorize: () => true,
    query: () => ({ rows: [{ job_id: jobId }] }),
  });
  await assert.rejects(store.claim(), /COORDINATION_RESULT_INVALID/);
});
