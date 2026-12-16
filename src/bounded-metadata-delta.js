// Preview only: bounded, scope-locked metadata differences between two
// independently authenticated journal snapshots. Never transfers payloads,
// approves execution, interprets a vanished record as a deletion, or changes
// the authoritative job journal.
import { createHash } from "node:crypto";

const MAX_RECORDS = 1024;
const MAX_PAGE = 32;
const SCOPE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const own = (value, keys) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === keys.slice().sort().join(",");
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function parseSnapshot(value) {
  if (
    !own(value, ["scope", "records"]) ||
    !own(value.scope, ["tenant", "device", "project"])
  )
    throw Error("DELTA_SNAPSHOT_INVALID");
  for (const field of ["tenant", "device", "project"])
    if (
      typeof value.scope[field] !== "string" ||
      !SCOPE_ID.test(value.scope[field])
    )
      throw Error("DELTA_SCOPE_INVALID");
  if (!Array.isArray(value.records) || value.records.length > MAX_RECORDS)
    throw Error("DELTA_RECORD_LIMIT");
  const records = new Map();
  for (const record of value.records) {
    if (
      !own(record, ["key", "version", "digest"]) ||
      typeof record.key !== "string" ||
      !RECORD_ID.test(record.key) ||
      !Number.isSafeInteger(record.version) ||
      record.version < 1 ||
      typeof record.digest !== "string" ||
      !DIGEST.test(record.digest)
    )
      throw Error("DELTA_RECORD_INVALID");
    if (records.has(record.key)) throw Error("DELTA_DUPLICATE_KEY");
    records.set(record.key, {
      key: record.key,
      version: record.version,
      digest: record.digest,
    });
  }
  const sorted = [...records.values()].sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  );
  const scope = {
    tenant: value.scope.tenant,
    device: value.scope.device,
    project: value.scope.project,
  };
  return { scope, records, digest: hash({ scope, records: sorted }) };
}

export function planBoundedMetadataDelta({
  previous,
  current,
  pageSize = 16,
  cursor = null,
}) {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE)
    throw Error("DELTA_PAGE_LIMIT");
  if (
    cursor !== null &&
    (typeof cursor !== "string" ||
      !/^[a-f0-9]{64}:[1-9][0-9]{0,4}$/.test(cursor))
  )
    throw Error("DELTA_CURSOR_INVALID");
  const prior = parseSnapshot(previous);
  const next = parseSnapshot(current);
  if (JSON.stringify(prior.scope) !== JSON.stringify(next.scope))
    throw Error("DELTA_SCOPE_MISMATCH");

  // A missing record requires a separate, authenticated reconciliation:
  // it is NOT permission to erase it on another device or in an archive.
  const keys = [
    ...new Set([...prior.records.keys(), ...next.records.keys()]),
  ].sort();
  const changes = [];
  for (const key of keys) {
    const old = prior.records.get(key);
    const now = next.records.get(key);
    if (!now) {
      changes.push({
        key,
        action: "MISSING_RECONCILE",
        previousVersion: old.version,
      });
      continue;
    }
    if (old && now.version < old.version)
      throw Error("DELTA_VERSION_REGRESSION");
    if (old && now.version === old.version && now.digest !== old.digest)
      throw Error("DELTA_VERSION_COLLISION");
    if (!old || now.version !== old.version)
      changes.push({
        key,
        action: "UPSERT_METADATA",
        version: now.version,
        digest: now.digest,
      });
  }
  const planDigest = hash({
    scope: next.scope,
    previousDigest: prior.digest,
    currentDigest: next.digest,
    changes,
  });
  let offset = 0;
  if (cursor !== null) {
    const [requested, start] = cursor.split(":");
    offset = Number(start);
    if (
      requested !== planDigest ||
      !Number.isSafeInteger(offset) ||
      offset % pageSize !== 0 ||
      offset >= changes.length
    )
      throw Error("DELTA_CURSOR_STALE");
  }
  const page = changes.slice(offset, offset + pageSize);
  const end = offset + page.length;
  return {
    version: 1,
    kind: "codebridge.metadata_delta_preview",
    scope: next.scope,
    previousDigest: prior.digest,
    currentDigest: next.digest,
    planDigest,
    changeCount: changes.length,
    changes: page,
    nextCursor: end < changes.length ? planDigest + ":" + end : null,
    complete: end >= changes.length,
    payloadsTransferred: false,
    deletesAuthorized: false,
    executionAuthorized: false,
    requiresAuthenticatedReadback: true,
  };
}
