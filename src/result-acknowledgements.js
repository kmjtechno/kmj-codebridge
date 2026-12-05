import { createHash } from "node:crypto";

const digest = (result) =>
  createHash("sha256").update(JSON.stringify(result)).digest("hex");

// A bounded, process-local transport receipt cache. It retains no tool
// arguments, result text, user credentials or authorization grants. It
// neither replays work nor recovers a caller's lost result after restart.
export function createResultAcknowledgements({
  now = () => performance.now(),
  limit = 512,
  ttlMs = 300000,
} = {}) {
  const records = new Map();
  return {
    remember(job, disposition, result) {
      if (!job.delivered || job.metering || !job.credentialHash) return;
      const at = now();
      for (const [id, entry] of records) {
        if (entry.expiresAt <= at) records.delete(id);
      }
      if (records.size >= limit) records.delete(records.keys().next().value);
      records.set(job.id, {
        agent: job.agent,
        tenant: job.tenant,
        credentialHash: job.credentialHash,
        project: job.args.project,
        access: job.access,
        disposition,
        resultSha256: result === undefined ? null : digest(result),
        expiresAt: at + ttlMs,
      });
    },
    find(id, agent) {
      const entry = records.get(id);
      if (!entry) return null;
      if (entry.expiresAt <= now()) {
        records.delete(id);
        return null;
      }
      if (
        entry.agent !== agent.id ||
        entry.tenant !== agent.tenant ||
        entry.credentialHash !== agent.tokenHash
      )
        return null;
      return entry;
    },
    acknowledge(entry, result) {
      const actual = digest(result);
      if (entry.resultSha256 !== null && entry.resultSha256 !== actual)
        return null;
      entry.resultSha256 = actual;
      return entry.disposition;
    },
  };
}
