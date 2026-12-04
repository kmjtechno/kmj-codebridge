// Durable sequence ownership for the enrolled V3 channel. This ledger does not
// authorize a source revision or access a key: the installed signer must pass
// independent owner-policy, signature and protected-main checks first.
import fs from "node:fs";
import path from "node:path";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import {
  assertHeldSignerFence,
  V2_V3_SIGNER_DIR,
} from "./elite-v2-v3-shared-signer-fence.mjs";
import {
  acknowledgeOwnerArtifactPublication,
  acknowledgePrivateArtifactPublication,
  readOwnerPublicationAcknowledgment,
  readOwnerPublicationRecord,
  readPrivatePublicationRecord,
  readPrivateArtifactBundle,
  readPrivateReservedArtifactBundle,
} from "./elite-artifact-spool-v3.mjs";

export const V3_SEQUENCE_LEDGER_NAME = "release-sequence-ledger-v3.json";
export const V3_OWNER_SEQUENCE_LEDGER = path.posix.join(
  V2_V3_SIGNER_DIR,
  V3_SEQUENCE_LEDGER_NAME,
);
export const V3_ENROLLMENT_POLICY =
  "/etc/kmj-codebridge-release/artifact-v3-policy.json";
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_LEDGER_BYTES = 64000000;
const OWNER_SPKI =
  "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const reject = () => {
  throw Error("V3_SEQUENCE_LEDGER_REVIEW_REQUIRED");
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const exact = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join("\n") === keys.sort().join("\n");

function identity(value) {
  if (
    !value ||
    !Number.isSafeInteger(value.sequence) ||
    value.sequence < 1 ||
    value.sequence > 99999 ||
    !SHA.test(value.revision ?? "") ||
    !HASH.test(value.manifestSha256 ?? "") ||
    !HASH.test(value.archiveSha256 ?? "")
  )
    reject();
  return {
    sequence: value.sequence,
    revision: value.revision,
    manifestSha256: value.manifestSha256,
    archiveSha256: value.archiveSha256,
  };
}

const same = (left, right) =>
  JSON.stringify(identity(left)) === JSON.stringify(identity(right));

function validate(value) {
  if (
    !exact(value, ["schemaVersion", "channel", "baseline", "entries"]) ||
    value.schemaVersion !== 1 ||
    value.channel !== "v3" ||
    !exact(value.baseline, [
      "sequence",
      "revision",
      "manifestSha256",
      "archiveSha256",
    ]) ||
    !Array.isArray(value.entries) ||
    value.entries.length > 99999
  )
    reject();
  const baseline = identity(value.baseline);
  const seen = new Set([baseline.revision]);
  const entries = value.entries.map((entry, index) => {
    if (
      !exact(entry, [
        "state",
        "sequence",
        "revision",
        "manifestSha256",
        "archiveSha256",
      ]) ||
      entry.sequence !== baseline.sequence + index + 1 ||
      entry.sequence > 99999 ||
      !SHA.test(entry.revision ?? "") ||
      seen.has(entry.revision) ||
      !["reserved", "staged", "published"].includes(entry.state) ||
      (index < value.entries.length - 1 && entry.state !== "published")
    )
      reject();
    seen.add(entry.revision);
    if (entry.state === "reserved") {
      if (entry.manifestSha256 !== null || entry.archiveSha256 !== null)
        reject();
    } else identity(entry);
    return {
      state: entry.state,
      sequence: entry.sequence,
      revision: entry.revision,
      manifestSha256: entry.manifestSha256,
      archiveSha256: entry.archiveSha256,
    };
  });
  return { schemaVersion: 1, channel: "v3", baseline, entries };
}

function readLedger(file, ownerUid) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const st = fs.fstatSync(fd);
    if (
      !st.isFile() ||
      st.uid !== ownerUid ||
      st.nlink !== 1 ||
      (st.mode & 0o077) !== 0 ||
      st.size < 1 ||
      st.size > MAX_LEDGER_BYTES
    )
      reject();
    const raw = fs.readFileSync(fd, "utf8");
    const value = validate(JSON.parse(raw));
    if (raw !== JSON.stringify(value, null, 2) + "\n") reject();
    return value;
  } finally {
    fs.closeSync(fd);
  }
}

function snapshot(value) {
  const last = value.entries.at(-1);
  const published = value.entries.findLast(
    (entry) => entry.state === "published",
  );
  return {
    baseline: clone(value.baseline),
    latestPublished: identity(published ?? value.baseline),
    pending: last && last.state !== "published" ? clone(last) : null,
  };
}

function openLedger(fence, baselineInput, options, production) {
  const held = assertHeldSignerFence(fence, { ownerOnly: production });
  const baseline = identity(baselineInput);
  const file = path.join(held.directory, V3_SEQUENCE_LEDGER_NAME);
  let value = readLedger(file, held.ownerUid);
  if (value && !same(value.baseline, baseline)) reject();
  value ??= { schemaVersion: 1, channel: "v3", baseline, entries: [] };
  const readOnly = options.readOnly === true || held.recovery;
  const persist = (next) => {
    if (
      readOnly ||
      assertHeldSignerFence(fence, { ownerOnly: production }).recovery
    )
      reject();
    next = validate(next);
    const bytes = Buffer.from(JSON.stringify(next, null, 2) + "\n");
    if (bytes.length > MAX_LEDGER_BYTES) reject();
    // Verify the current ledger immediately before replacement. An external
    // change or unexpected disappearance is not permission to reset sequence.
    const current = readLedger(file, held.ownerUid);
    if (current && JSON.stringify(current) !== JSON.stringify(value)) reject();
    if (!current && (value.entries.length !== 0 || fs.existsSync(file)))
      reject();
    const temporary = path.join(
      held.directory,
      ".sequence-ledger-" + randomBytes(16).toString("hex"),
    );
    const fd = fs.openSync(
      temporary,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        fs.constants.O_NOFOLLOW,
      0o600,
    );
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const dirFd = fs.openSync(
      held.directory,
      fs.constants.O_RDONLY |
        fs.constants.O_DIRECTORY |
        fs.constants.O_NOFOLLOW,
    );
    try {
      assertHeldSignerFence(fence, { ownerOnly: production });
      fs.renameSync(temporary, file);
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
    const readback = readLedger(file, held.ownerUid);
    if (JSON.stringify(readback) !== JSON.stringify(next)) reject();
    value = next;
  };
  return Object.freeze({
    get snapshot() {
      assertHeldSignerFence(fence, { ownerOnly: production });
      return snapshot(value);
    },
    reserve(request) {
      if (
        readOnly ||
        !exact(request, ["sequence", "revision"]) ||
        !SHA.test(request.revision ?? "") ||
        request.sequence !== baseline.sequence + value.entries.length + 1 ||
        request.sequence > 99999 ||
        snapshot(value).pending ||
        request.revision === baseline.revision ||
        value.entries.some((entry) => entry.revision === request.revision)
      )
        reject();
      const next = clone(value);
      next.entries.push({
        state: "reserved",
        sequence: request.sequence,
        revision: request.revision,
        manifestSha256: null,
        archiveSha256: null,
      });
      persist(next); // durable BEFORE any key use; never automatically re-sign.
      return clone(next.entries.at(-1));
    },
    recordStaged(input) {
      const staged = identity(input);
      const pending = snapshot(value).pending;
      if (
        readOnly ||
        !pending ||
        pending.sequence !== staged.sequence ||
        pending.revision !== staged.revision
      )
        reject();
      readPrivateArtifactBundle(path.join(held.directory, "v3-spool"), staged);
      if (pending.state === "staged") {
        if (!same(pending, staged)) reject();
        return clone(pending);
      }
      const next = clone(value);
      next.entries[next.entries.length - 1] = { state: "staged", ...staged };
      persist(next);
      return clone(next.entries.at(-1));
    },
    acknowledgePublished(input) {
      const published = identity(input);
      const pending = snapshot(value).pending;
      if (
        readOnly ||
        !pending ||
        pending.state !== "staged" ||
        !same(pending, published)
      )
        reject();
      const acknowledgment = production
        ? acknowledgeOwnerArtifactPublication(fence, published)
        : acknowledgePrivateArtifactPublication(
            path.join(held.directory, "v3-spool"),
            published,
            options.ackDirectory,
            {
              ackUid: options.ackUid ?? 0,
              parentDirs: options.ackParentDirs ?? [],
            },
          );
      if (!acknowledgment) reject();
      const next = clone(value);
      next.entries[next.entries.length - 1] = {
        state: "published",
        ...published,
      };
      persist(next);
      return identity(published);
    },
  });
}

// The private version is a deterministic filesystem seam, not signing or
// publication authority. Production callers cannot select ledger/spool paths.
export function openPrivateReleaseSequenceLedger(
  fence,
  baseline,
  options = {},
) {
  return openLedger(fence, baseline, options, false);
}
export function openOwnerReleaseSequenceLedger(
  fence,
  baseline,
  { readOnly = false } = {},
) {
  return openLedger(fence, baseline, { readOnly }, true);
}

export function assertOwnerSequenceReservation(fence, requested) {
  const held = assertHeldSignerFence(fence, { ownerOnly: true });
  if (held.recovery) reject();
  const value = readLedger(V3_OWNER_SEQUENCE_LEDGER, held.ownerUid);
  if (!value) reject();
  const pending = snapshot(value).pending;
  if (
    !pending ||
    pending.sequence !== requested.sequence ||
    pending.revision !== requested.revision ||
    (pending.state === "staged" && !same(pending, requested))
  )
    reject();
}

function acknowledgedReserved(fence, pending, options, production) {
  const held = assertHeldSignerFence(fence, { ownerOnly: production });
  if (
    pending?.state !== "reserved" ||
    pending.manifestSha256 !== null ||
    pending.archiveSha256 !== null
  )
    reject();
  const acknowledgment = production
    ? readOwnerPublicationRecord(fence, pending)
    : readPrivatePublicationRecord(options.ackDirectory, pending, {
        ackUid: options.ackUid ?? 0,
        parentDirs: options.ackParentDirs ?? [],
      });
  if (!acknowledgment) return null;
  const verifiedIdentity = identity(acknowledgment);
  const candidate = readPrivateArtifactBundle(
    path.join(held.directory, "v3-spool"),
    verifiedIdentity,
  );
  return { identity: verifiedIdentity, candidate };
}

export function readOwnerAcknowledgedReservedArtifact(fence, pending) {
  return acknowledgedReserved(fence, pending, {}, true);
}
export function readPrivateAcknowledgedReservedArtifact(
  fence,
  pending,
  options,
) {
  return acknowledgedReserved(fence, pending, options, false);
}

function recoverable(fence, production, options = {}) {
  try {
    const held = assertHeldSignerFence(fence, { ownerOnly: production });
    if (!held.recovery) return false;
    const spool = path.join(held.directory, "v3-spool");
    const value = readLedger(
      path.join(held.directory, V3_SEQUENCE_LEDGER_NAME),
      held.ownerUid,
    );
    if (!value || value.entries.length === 0)
      return fs.readdirSync(spool).length === 0;
    const state = snapshot(value);
    const signed = (candidate) => {
      const key = createPublicKey(options.publicKey);
      const fingerprint = createHash("sha256")
        .update(key.export({ format: "der", type: "spki" }))
        .digest("hex");
      if (
        key.asymmetricKeyType !== "ed25519" ||
        fingerprint !== (production ? OWNER_SPKI : options.expectedSpki)
      )
        return false;
      return verify(
        null,
        candidate.manifest,
        key,
        Buffer.from(candidate.signature.trim(), "base64url"),
      );
    };
    if (state.pending?.state === "reserved") {
      // A complete signed bundle proves the old transaction finished key use.
      // This recovers the fence only. Fresh source and both policies must still
      // pass before the orchestrator can mark it staged; never sign it again.
      const complete = readPrivateReservedArtifactBundle(spool, state.pending);
      return signed(complete.candidate);
    }
    const last = state.pending ?? state.latestPublished;
    if (!signed(readPrivateArtifactBundle(spool, last))) return false;
    // Fully staged bytes + durable sequence ownership are safe to resume, but
    // remain pending until the independent root publisher has acknowledged.
    const name = `seq-${last.sequence}-${last.revision}`;
    if (
      fs
        .readdirSync(spool)
        .some((entry) => !["archive", name, "publication.lock"].includes(entry))
    )
      return false;
    if (
      !state.pending &&
      production &&
      !readOwnerPublicationAcknowledgment(fence, last)
    )
      return false;
    return true;
  } catch {
    return false;
  }
}

export function canRecoverPrivateReleaseTransaction(fence, options = {}) {
  return recoverable(fence, false, options);
}
export function canRecoverOwnerReleaseTransaction(fence, { publicKey } = {}) {
  return recoverable(fence, true, { publicKey });
}
