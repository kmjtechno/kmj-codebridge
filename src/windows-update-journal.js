import { z } from "zod";

const sequence = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const revision = z.string().regex(/^[a-f0-9]{40}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const scope = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const release = z
  .object({ sequence, revision, nativePairManifestSha256: digest.optional() })
  .strict();
const candidate = release
  .extend({
    archiveSha256: digest,
    manifestSha256: digest,
    // Exact random staging directory is an immutable part of a native V2
    // reservation. Legacy runtime-only records may omit it.
    nativePairCandidateName: z
      .string()
      .regex(/^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/)
      .optional(),
    // Runtime source/dependency slot and native binary slot are distinct.
    // Both must be pinned to the same signed release before reservation.
    nativeRuntimeCandidateName: z
      .string()
      .regex(/^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/)
      .optional(),
    archiveBytes: sequence.max(64 * 1024 * 1024),
  })
  .strict();
const base = z.object({
  schema: z.literal(1),
  device: scope,
  project: scope,
  active: release,
  highestAcceptedSequence: sequence,
});
const ready = base
  .extend({ state: z.literal("READY"), nativeBootstrap: candidate.optional() })
  .strict();
const pending = base
  .extend({ state: z.literal("PENDING"), candidate })
  .strict();
const rolledBack = base
  .extend({ state: z.literal("ROLLED_BACK"), candidate })
  .strict();
const journal = z.discriminatedUnion("state", [ready, pending, rolledBack]);

function reject() {
  throw new Error("WINDOWS_UPDATE_JOURNAL_INVALID");
}

// Pure local state contract. Parsing is not proof of the origin, ACL,
// authenticity or durability of any file. A native storage adapter must
// independently admit the protected root and commit/read back every record.
export function parseWindowsUpdateJournal(value) {
  const parsed = journal.safeParse(value);
  if (!parsed.success) reject();
  const row = parsed.data;
  if (row.state !== "READY") {
    const pair = row.candidate.nativePairManifestSha256;
    const name = row.candidate.nativePairCandidateName;
    const runtimeName = row.candidate.nativeRuntimeCandidateName;
    const prefix = `candidate-${row.candidate.revision}-`;
    // The runtime and native binary must occupy separately attested,
    // immutable slots of the SAME signed revision. Neither may be omitted,
    // aliased, or redirected to a different revision after a crash.
    if (
      (row.active.nativePairManifestSha256 && !pair) ||
      Boolean(pair) !== Boolean(name) ||
      Boolean(pair) !== Boolean(runtimeName) ||
      (name !== undefined &&
        (!name.startsWith(prefix) ||
          !runtimeName.startsWith(prefix) ||
          runtimeName.toLowerCase() === name.toLowerCase()))
    )
      reject();
  }
  if (row.state === "READY") {
    if (row.highestAcceptedSequence !== row.active.sequence) reject();
    if (row.nativeBootstrap) {
      const genesis = row.nativeBootstrap;
      const prefix = "candidate-" + genesis.revision + "-";
      if (
        !genesis.nativePairManifestSha256 ||
        !genesis.nativePairCandidateName?.startsWith(prefix) ||
        !genesis.nativeRuntimeCandidateName?.startsWith(prefix) ||
        genesis.nativePairCandidateName.toLowerCase() ===
          genesis.nativeRuntimeCandidateName.toLowerCase() ||
        genesis.sequence !== row.active.sequence ||
        genesis.revision !== row.active.revision ||
        genesis.nativePairManifestSha256 !== row.active.nativePairManifestSha256
      )
        reject();
    }
  } else if (
    row.highestAcceptedSequence !== row.candidate.sequence ||
    row.candidate.sequence <= row.active.sequence ||
    row.candidate.revision === row.active.revision
  ) {
    reject();
  }
  return row;
}

// Reservation consumes the sequence before process activation. A pending
// or rolled-back journal cannot be silently reset or retried.
export function reserveWindowsUpdateJournal(value, next) {
  const row = parseWindowsUpdateJournal(value);
  const parsed = candidate.safeParse(next);
  if (
    row.state !== "READY" ||
    !parsed.success ||
    parsed.data.sequence <= row.highestAcceptedSequence ||
    parsed.data.revision === row.active.revision
  )
    reject();
  // Native first-install custody is recorded once; later reservations
  // recover its identity from immutable history rather than repeating it.
  const current = { ...row };
  delete current.nativeBootstrap;
  return parseWindowsUpdateJournal({
    ...current,
    state: "PENDING",
    candidate: parsed.data,
    highestAcceptedSequence: parsed.data.sequence,
  });
}

// The trusted local adapter must supply independent process/health evidence.
// This function only checks exact identity and legal state transitions.
export function finishWindowsUpdateJournal(value, outcome) {
  const row = parseWindowsUpdateJournal(value);
  if (row.state !== "PENDING") reject();
  if (outcome?.state !== "ACTIVATED" && outcome?.state !== "ROLLED_BACK")
    reject();
  const target = outcome.state === "ACTIVATED" ? row.candidate : row.active;
  if (
    outcome.active?.sequence !== target.sequence ||
    outcome.active?.revision !== target.revision ||
    outcome.device !== row.device ||
    outcome.project !== row.project
  )
    reject();
  if (outcome.state === "ROLLED_BACK") {
    return parseWindowsUpdateJournal({ ...row, state: "ROLLED_BACK" });
  }
  const { candidate: accepted, ...rest } = row;
  return parseWindowsUpdateJournal({
    ...rest,
    state: "READY",
    active: {
      sequence: accepted.sequence,
      revision: accepted.revision,
      ...(accepted.nativePairManifestSha256
        ? { nativePairManifestSha256: accepted.nativePairManifestSha256 }
        : {}),
    },
  });
}
