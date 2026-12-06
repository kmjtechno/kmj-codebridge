import { randomUUID } from "node:crypto";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;

function valid(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

function requireValue(condition) {
  if (!condition) throw Error("COORDINATION_INPUT_INVALID");
}

function fence(input) {
  requireValue(
    input &&
      valid(input.jobId, UUID) &&
      valid(input.leaseId, UUID) &&
      Number.isSafeInteger(input.epoch) &&
      input.epoch > 0,
  );
  return Object.freeze({
    jobId: input.jobId,
    leaseId: input.leaseId,
    epoch: input.epoch,
  });
}

// Internal, dependency-injected adapter. The eventual trusted gateway must
// bind scope from authenticated identity, verify signed entitlements and local
// capacity on every claim, and authenticate a terminal receipt before finish.
// The adapter exposes no MCP tool, credentials, arbitrary SQL or device route.
export function createPostgresCoordinationStore({ scope, query, authorize }) {
  requireValue(
    scope &&
      [scope.tenant, scope.device, scope.project].every((id) =>
        valid(id, ID),
      ) &&
      typeof query === "function" &&
      typeof authorize === "function",
  );
  const bound = Object.freeze({
    tenant: scope.tenant,
    device: scope.device,
    project: scope.project,
  });
  const params = [bound.tenant, bound.device, bound.project];

  async function checked(operation, input, sql, values, maxRows = 1) {
    if ((await authorize(operation, bound, input)) !== true)
      throw Error("COORDINATION_SCOPE_DENIED");
    let result;
    try {
      result = await query(sql, values);
    } catch {
      // Never expose driver credentials/details or automatically retry an
      // operation whose transaction may already have committed.
      throw Error("COORDINATION_QUERY_OUTCOME_UNKNOWN");
    }
    if (!Array.isArray(result?.rows) || result.rows.length > maxRows)
      throw Error("COORDINATION_RESULT_INVALID");
    return result.rows;
  }

  async function booleanResult(operation, input, sql, values) {
    const rows = await checked(operation, input, sql, values);
    if (rows.length !== 1 || typeof rows[0].accepted !== "boolean")
      throw Error("COORDINATION_RESULT_INVALID");
    return rows[0].accepted;
  }

  return Object.freeze({
    async enqueue(input) {
      requireValue(
        input &&
          typeof input.requestKey === "string" &&
          input.requestKey.length > 0 &&
          input.requestKey.length <= 128 &&
          valid(input.fingerprint, DIGEST) &&
          valid(input.sourceSha, SHA) &&
          Number.isInteger(input.priority) &&
          input.priority >= 0 &&
          input.priority <= 100,
      );
      const admitted = Object.freeze({
        requestKey: input.requestKey,
        fingerprint: input.fingerprint,
        sourceSha: input.sourceSha,
        priority: input.priority,
      });
      const rows = await checked(
        "enqueue",
        admitted,
        "SELECT codebridge_control.enqueue_job($1::uuid,$2,$3,$4,$5,$6,$7,$8::smallint) AS job_id",
        [
          randomUUID(),
          ...params,
          admitted.requestKey,
          admitted.fingerprint,
          admitted.sourceSha,
          admitted.priority,
        ],
      );
      if (rows.length !== 1 || !valid(rows[0].job_id, UUID))
        throw Error("COORDINATION_RESULT_INVALID");
      return { jobId: rows[0].job_id };
    },

    async claim() {
      const leaseId = randomUUID();
      const rows = await checked(
        "claim",
        Object.freeze({}),
        "SELECT * FROM codebridge_control.claim_job($1,$2,$3,$4::uuid)",
        [...params, leaseId],
      );
      if (rows.length === 0) return null;
      const row = rows[0];
      const epoch = Number(row.lease_epoch);
      const expires = row.expires_at;
      if (
        !valid(row.job_id, UUID) ||
        !valid(row.source_sha, SHA) ||
        !Number.isSafeInteger(epoch) ||
        epoch < 1 ||
        !(typeof expires === "string" || expires instanceof Date) ||
        !Number.isFinite(new Date(expires).getTime())
      )
        throw Error("COORDINATION_RESULT_INVALID");
      return {
        jobId: row.job_id,
        sourceSha: row.source_sha,
        leaseId,
        epoch,
        expiresAt: new Date(expires).toISOString(),
      };
    },

    async renew(input) {
      const admitted = fence(input);
      return booleanResult(
        "renew",
        admitted,
        "SELECT codebridge_control.renew_lease($1,$2,$3,$4::uuid,$5::uuid,$6::bigint) AS accepted",
        [...params, admitted.jobId, admitted.leaseId, admitted.epoch],
      );
    },

    async finish(input) {
      const lease = fence(input);
      requireValue(
        ["succeeded", "failed"].includes(input.state) &&
          valid(input.digest, DIGEST),
      );
      const admitted = Object.freeze({
        ...lease,
        state: input.state,
        digest: input.digest,
      });
      return booleanResult(
        "finish",
        admitted,
        "SELECT codebridge_control.finish_job($1,$2,$3,$4::uuid,$5::uuid,$6::bigint,$7,$8) AS accepted",
        [
          ...params,
          admitted.jobId,
          admitted.leaseId,
          admitted.epoch,
          admitted.state,
          admitted.digest,
        ],
      );
    },
  });
}
