import { createHash } from "node:crypto";
import { parseNativeMaintenanceGrant } from "./windows-native-maintenance-grant.js";

// Pure review-only journal grammar for one-use native maintenance intents.
// No file creation, signature bypass, privileges, SCM actions or disk commits.
// A protected native writer must *independently* prove prior bytes, owner,
// signer, exclusive lock, grants, durable preimages and rollback custody.
const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 1024;
// Reserve the largest possible canonical terminal before admitting an intent.
// A pending grant with no room for a durable terminal cannot be consumed.
const MAX_TERMINAL_BYTES = Buffer.byteLength(
  JSON.stringify({
    schema: 1,
    kind: "terminal",
    grantId: "f".repeat(32),
    outcome: "reinstalled",
    receiptSha256: "f".repeat(64),
    completedAt: 253402300799,
  }) + "\n",
);
const HASH = /^[a-f0-9]{64}$/;
const NONCE = /^[a-f0-9]{32}$/;
const SCOPE = /^[A-Za-z0-9_-]{1,64}$/;
const SID =
  /^S-1-(?:5-21|12-1)-(?:0|[1-9][0-9]{0,9})-(?:0|[1-9][0-9]{0,9})-(?:0|[1-9][0-9]{0,9})-(?:0|[1-9][0-9]{0,9})$/;
const GENESIS = [
  "schema",
  "kind",
  "device",
  "project",
  "ownerSid",
  "enrollmentId",
  "protectedRootSha256",
  "createdAt",
];
const INTENT = [
  "schema",
  "kind",
  "grantId",
  "grantSha256",
  "sequence",
  "revision",
  "originalJournalSha256",
  "stoppedServicePreimageSha256",
  "predecessorBackupSha256",
  "replacementPairSha256",
  "installerSha256",
  "issuedAt",
  "expiresAt",
];
const TERMINAL = [
  "schema",
  "kind",
  "grantId",
  "outcome",
  "receiptSha256",
  "completedAt",
];

function reject() {
  throw new Error("WINDOWS_NATIVE_MAINTENANCE_INTENT_UNVERIFIED");
}
function exact(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}
function canonical(value, keys) {
  if (!exact(value, keys)) reject();
  return JSON.stringify(
    Object.fromEntries(keys.map((key) => [key, value[key]])),
  );
}
function goodHash(value) {
  return (
    typeof value === "string" && HASH.test(value) && value !== "0".repeat(64)
  );
}
function validNonce(value) {
  return (
    typeof value === "string" &&
    NONCE.test(value) &&
    value !== "0".repeat(32)
  );
}
function time(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 253402300799;
}
function validOwnerSid(value) {
  return (
    typeof value === "string" &&
    SID.test(value) &&
    value
      .split("-")
      .slice(4)
      .every((part) => Number(part) <= 0xffffffff)
  );
}
function fieldsFor(row) {
  if (row?.kind === "genesis") return GENESIS;
  if (row?.kind === "intent") return INTENT;
  if (row?.kind === "terminal") return TERMINAL;
  reject();
}
function validRow(row) {
  if (row.schema !== 1) reject();
  if (row.kind === "genesis") {
    if (
      typeof row.device !== "string" ||
      typeof row.project !== "string" ||
      !SCOPE.test(row.device) ||
      !SCOPE.test(row.project) ||
      !validOwnerSid(row.ownerSid) ||
      !validNonce(row.enrollmentId) ||
      !goodHash(row.protectedRootSha256) ||
      !time(row.createdAt)
    )
      reject();
  } else if (row.kind === "intent") {
    if (
      !validNonce(row.grantId) ||
      !goodHash(row.grantSha256) ||
      !Number.isSafeInteger(row.sequence) ||
      row.sequence < 1 ||
      typeof row.revision !== "string" ||
      !/^[a-f0-9]{40}$/.test(row.revision) ||
      !goodHash(row.originalJournalSha256) ||
      !goodHash(row.stoppedServicePreimageSha256) ||
      !goodHash(row.predecessorBackupSha256) ||
      !goodHash(row.replacementPairSha256) ||
      !goodHash(row.installerSha256) ||
      !time(row.issuedAt) ||
      !time(row.expiresAt) ||
      row.expiresAt <= row.issuedAt ||
      row.expiresAt - row.issuedAt > 600
    )
      reject();
  } else if (row.kind === "terminal") {
    if (
      !validNonce(row.grantId) ||
      !["reinstalled", "restored"].includes(row.outcome) ||
      !goodHash(row.receiptSha256) ||
      !time(row.completedAt)
    )
      reject();
  } else reject();
}
function appendPlan(record) {
  validRow(record);
  const bytes = Buffer.from(
    canonical(record, fieldsFor(record)) + "\n",
    "utf8",
  );
  if (bytes.length > 4096) reject();
  // A proposed append cannot consume a grant. The native adapter still
  // needs an atomic, exclusive, flush/readback-proven protected writer.
  return {
    proposedAppend: bytes,
    protectedIntentConsumed: false,
    mutationAuthorized: false,
    activationAuthorized: false,
  };
}

export function inspectNativeMaintenanceIntentLedger(raw) {
  if (
    !Buffer.isBuffer(raw) ||
    raw.length === 0 ||
    raw.length > MAX_BYTES ||
    raw[raw.length - 1] !== 10
  )
    reject();
  const text = raw.toString("utf8");
  if (Buffer.from(text, "utf8").compare(raw) !== 0) reject();
  const lines = text.slice(0, -1).split("\n");
  if (lines.length < 1 || lines.length > MAX_ROWS) reject();

  let genesis = null;
  let pending = null;
  let lastSequence = 0;
  let lastCompletedAt = 0;
  const used = new Set();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.length === 0 || line.length > 4096 || line.includes("\r"))
      reject();
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      reject();
    }
    const fields = fieldsFor(row);
    if (canonical(row, fields) !== line) reject();
    validRow(row);
    if (index === 0) {
      if (row.kind !== "genesis") reject();
      genesis = row;
      continue;
    }
    if (row.kind === "intent") {
      if (
        pending ||
        used.has(row.grantId) ||
        row.sequence <= lastSequence ||
        row.issuedAt < genesis.createdAt ||
        row.issuedAt < lastCompletedAt
      )
        reject();
      used.add(row.grantId);
      pending = row;
      lastSequence = row.sequence;
    } else if (row.kind === "terminal") {
      if (
        !pending ||
        row.grantId !== pending.grantId ||
        row.completedAt < pending.issuedAt ||
        row.completedAt < lastCompletedAt
      )
        reject();
      lastCompletedAt = row.completedAt;
      pending = null;
    } else reject();
  }
  return {
    genesis,
    pending,
    lastSequence,
    lastCompletedAt,
    rows: lines.length,
    usedGrantIds: used,
    protectedLedgerVerified: false,
    safeToApply: false,
  };
}

// Pure data proposal on an ALREADY protected and independently held ledger.
// A canonical unsigned grant is not trusted merely because it parses;
// production must separately require the pinned Elite signature, exact
// enrolled preimage identity, original journal and durable one-use commit.
export function planUnsignedNativeMaintenanceIntent(rawLedger, rawGrant) {
  const state = inspectNativeMaintenanceIntentLedger(rawLedger);
  const grant = parseNativeMaintenanceGrant(rawGrant);
  if (
    state.pending ||
    state.rows >= MAX_ROWS - 1 ||
    state.usedGrantIds.has(grant.grantId) ||
    state.genesis.device !== grant.device ||
    state.genesis.project !== grant.project ||
    state.genesis.ownerSid !== grant.ownerSid ||
    state.genesis.enrollmentId !== grant.enrollmentId ||
    grant.issuedAt < state.genesis.createdAt ||
    grant.issuedAt < state.lastCompletedAt ||
    grant.sequence <= state.lastSequence
  )
    reject();
  const digest = createHash("sha256").update(rawGrant).digest("hex");
  const row = {
    schema: 1,
    kind: "intent",
    grantId: grant.grantId,
    grantSha256: digest,
    sequence: grant.sequence,
    revision: grant.revision,
    originalJournalSha256: grant.originalJournalSha256,
    stoppedServicePreimageSha256: grant.stoppedServicePreimageSha256,
    predecessorBackupSha256: grant.predecessorBackupSha256,
    replacementPairSha256: grant.replacementPairSha256,
    installerSha256: grant.installerSha256,
    issuedAt: grant.issuedAt,
    expiresAt: grant.expiresAt,
  };
  const plan = appendPlan(row);
  if (
    rawLedger.length + plan.proposedAppend.length + MAX_TERMINAL_BYTES >
    MAX_BYTES
  )
    reject();
  return plan;
}

// A terminal proposal is never an attestation of the result or of rollback.
// The caller must independently verify a signed/held actual SCM+image receipt.
export function planUnsignedNativeMaintenanceTerminal(
  rawLedger,
  grantId,
  outcome,
  receiptSha256,
  completedAt,
) {
  const state = inspectNativeMaintenanceIntentLedger(rawLedger);
  if (
    !state.pending ||
    state.rows >= MAX_ROWS ||
    grantId !== state.pending.grantId
  )
    reject();
  const row = {
    schema: 1,
    kind: "terminal",
    grantId,
    outcome,
    receiptSha256,
    completedAt,
  };
  const plan = appendPlan(row);
  if (completedAt < state.pending.issuedAt) reject();
  if (rawLedger.length + plan.proposedAppend.length > MAX_BYTES) reject();
  return plan;
}
