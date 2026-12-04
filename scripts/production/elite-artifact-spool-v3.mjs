// Local private spool transaction. Not a public publisher or a remote tool.
// The installed signer must hold its existing sequence lock and the owner
// must provision the dedicated directory before this adapter is invoked.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { assessEliteArtifactPublication } from "./elite-artifact-publication-v3.mjs";
import {
  assertHeldSignerFence,
  V2_V3_SIGNER_DIR,
  withOwnerSignerFence,
} from "./elite-v2-v3-shared-signer-fence.mjs";
import { assertOwnerSequenceReservation } from "./elite-release-sequence-ledger-v3.mjs";

export const V3_OWNER_SPOOL = path.posix.join(V2_V3_SIGNER_DIR, "v3-spool");
export const V3_ROOT_ACKNOWLEDGMENTS =
  "/var/lib/kmj-codebridge-release/v3-acknowledgments";

const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const reject = () => {
  throw Error("V3_PRIVATE_SPOOL_REVIEW_REQUIRED");
};
const exists = (file) => {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
};

function syncDirectory(dir) {
  const fd = fs.openSync(
    dir,
    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
  );
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function writeExclusive(file, bytes) {
  const fd = fs.openSync(
    file,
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
}

// Filesystem-only test seam. An admission result is NOT an authority;
// production callers must use stageVerifiedEliteArtifact below. No file
// names or destination paths may originate in a remote request.
export function stagePrivateArtifactBundle(
  root,
  admission,
  candidate,
  { recoverCompleted = false } = {},
) {
  if (
    process.platform !== "linux" ||
    typeof root !== "string" ||
    !path.isAbsolute(root) ||
    path.resolve(root) !== root ||
    !admission?.ready ||
    typeof admission.revision !== "string" ||
    !SHA.test(admission.revision) ||
    !Number.isSafeInteger(admission.sequence) ||
    admission.sequence < 1 ||
    admission.sequence > 99999 ||
    !HASH.test(admission.manifestSha256 ?? "") ||
    !HASH.test(admission.archiveSha256 ?? "") ||
    !Buffer.isBuffer(candidate?.manifest) ||
    candidate.manifest.length > 4096 ||
    !Buffer.isBuffer(candidate?.archive) ||
    candidate.archive.length > 300000000 ||
    typeof candidate?.signature !== "string" ||
    !/^[A-Za-z0-9_-]{86}\n$/.test(candidate.signature)
  )
    reject();
  // Copy the verified buffers before any filesystem operation.
  const manifest = Buffer.from(candidate.manifest);
  const archive = Buffer.from(candidate.archive);
  const signature = Buffer.from(candidate.signature);
  if (
    digest(manifest) !== admission.manifestSha256 ||
    digest(archive) !== admission.archiveSha256
  )
    reject();

  const st = fs.lstatSync(root);
  if (
    !st.isDirectory() ||
    st.isSymbolicLink() ||
    st.uid !== process.getuid() ||
    (st.mode & 0o077) !== 0 ||
    fs.realpathSync(root) !== root
  )
    reject();
  const name = "seq-" + admission.sequence + "-" + admission.revision;
  const destination = path.join(root, name);
  const lock = path.join(root, "publication.lock");
  // A previous completed transaction is replayed byte-for-byte. No second key
  // use, overwrite, sequence allocation or public action is needed on restart.
  if (exists(destination)) {
    const retained = readPrivateArtifactBundle(root, admission);
    if (
      !retained.manifest.equals(manifest) ||
      !retained.archive.equals(archive) ||
      retained.signature !== candidate.signature
    )
      reject();
    if (exists(lock)) {
      if (!recoverCompleted) reject();
      clearCompletedSpoolLock(root, name);
    }
    return stagedReceipt(admission);
  }
  let complete = false;
  // A failed/uncertain transaction deliberately retains its lock and partial
  // private files. Never overwrite or silently retry after a failure.
  writeExclusive(lock, Buffer.from(name + "\n"));
  // Persist the lock's directory entry before creating any bundle files.
  // A power loss must not lose the fence while retaining a partial bundle.
  syncDirectory(root);
  try {
    if (
      fs
        .readdirSync(root)
        .some((entry) => entry !== "publication.lock" && entry !== "archive")
    )
      reject();
    if (exists(path.join(root, "archive")))
      privateDirectory(path.join(root, "archive"));
    if (exists(path.join(root, "archive", name))) reject();
    const temp = fs.mkdtempSync(path.join(root, ".pending-"));
    writeExclusive(path.join(temp, "release-manifest.json"), manifest);
    writeExclusive(path.join(temp, "release-manifest.sig"), signature);
    writeExclusive(path.join(temp, "runtime.tar.gz"), archive);
    syncDirectory(temp);
    // Verify all three private files against the exact staged bytes before
    // publishing the bundle name. Never treat a write alone as readback.
    for (const [file, bytes] of [
      ["release-manifest.json", manifest],
      ["release-manifest.sig", signature],
      ["runtime.tar.gz", archive],
    ]) {
      const fd = fs.openSync(
        path.join(temp, file),
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
      );
      try {
        const info = fs.fstatSync(fd);
        if (
          !info.isFile() ||
          info.uid !== process.getuid() ||
          info.nlink !== 1 ||
          (info.mode & 0o077) !== 0 ||
          info.size !== bytes.length ||
          digest(fs.readFileSync(fd)) !== digest(bytes)
        )
          reject();
      } finally {
        fs.closeSync(fd);
      }
    }
    // Directory is exclusive to the local account and this one transaction.
    // No public origin is modified. Existing bundles are never overwritten.
    if (exists(destination)) reject();
    fs.renameSync(temp, destination);
    syncDirectory(root);
    complete = true;
    return stagedReceipt(admission);
  } finally {
    if (complete) {
      fs.unlinkSync(lock);
      syncDirectory(root);
    }
  }
}

// This is only a local adapter entrypoint for the pinned nonroot Elite signer.
// The owner-installed adapter must independently verify the account, fixed
// spool path, policy, protected main and exclusive cross-version sequence lock.
export function stageVerifiedEliteArtifact(root, evidence) {
  if (process.platform !== "linux" || process.getuid() === 0) reject();
  const candidate = evidence?.candidate;
  if (
    !Buffer.isBuffer(candidate?.manifest) ||
    candidate.manifest.length > 4096 ||
    !Buffer.isBuffer(candidate?.archive) ||
    candidate.archive.length > 300000000 ||
    typeof candidate?.signature !== "string"
  )
    reject();
  // V2 and V3 must use the SAME owner-account single-flight lock. Source
  // evidence obtained before this lock is not by itself publication authority;
  // the installed adapter still needs a fresh under-lock signed-history read.
  if (root !== V3_OWNER_SPOOL) reject();
  return withOwnerSignerFence((fence) =>
    stageVerifiedEliteArtifactUnderFence(fence, evidence),
  );
}

export function stageVerifiedEliteArtifactUnderFence(fence, evidence) {
  if (assertHeldSignerFence(fence, { ownerOnly: true }).recovery) reject();
  const candidate = evidence?.candidate;
  if (
    !Buffer.isBuffer(candidate?.manifest) ||
    candidate.manifest.length > 4096 ||
    !Buffer.isBuffer(candidate?.archive) ||
    candidate.archive.length > 300000000 ||
    typeof candidate?.signature !== "string"
  )
    reject();
  const snapshot = {
    manifest: Buffer.from(candidate.manifest),
    archive: Buffer.from(candidate.archive),
    signature: candidate.signature,
  };
  const admission = assessEliteArtifactPublication({
    ...evidence,
    candidate: snapshot,
  });
  if (!admission.ready) reject();
  assertOwnerSequenceReservation(fence, admission);
  return stagePrivateArtifactBundle(V3_OWNER_SPOOL, admission, snapshot, {
    recoverCompleted: true,
  });
}

function stagedReceipt(identity) {
  return {
    state: "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED",
    revision: identity.revision,
    sequence: identity.sequence,
    manifestSha256: identity.manifestSha256,
    archiveSha256: identity.archiveSha256,
    publicationAttempted: false,
    deploymentAttempted: false,
  };
}

function validateIdentity(identity) {
  if (
    !identity ||
    !SHA.test(identity.revision ?? "") ||
    !Number.isSafeInteger(identity.sequence) ||
    identity.sequence < 1 ||
    identity.sequence > 99999 ||
    !HASH.test(identity.manifestSha256 ?? "") ||
    !HASH.test(identity.archiveSha256 ?? "")
  )
    reject();
}

function bundleName(identity) {
  validateIdentity(identity);
  return `seq-${identity.sequence}-${identity.revision}`;
}

function privateDirectory(directory) {
  const st = fs.lstatSync(directory);
  if (
    !st.isDirectory() ||
    st.isSymbolicLink() ||
    st.uid !== process.getuid() ||
    (st.mode & 0o077) !== 0 ||
    fs.realpathSync(directory) !== directory
  )
    reject();
  return st;
}

function privateRead(file, limit) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    const named = fs.lstatSync(file);
    if (
      !st.isFile() ||
      st.uid !== process.getuid() ||
      st.nlink !== 1 ||
      (st.mode & 0o077) !== 0 ||
      st.size < 1 ||
      st.size > limit ||
      st.dev !== named.dev ||
      st.ino !== named.ino
    )
      reject();
    const bytes = fs.readFileSync(fd);
    if (bytes.length !== st.size) reject();
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

// Exact-byte filesystem seam; signature/source authorization remains with the
// fixed production admission kernel and the root publisher.
export function readPrivateArtifactBundle(root, identity) {
  const name = bundleName(identity);
  privateDirectory(root);
  const active = path.join(root, name);
  const archived = path.join(root, "archive", name);
  const found = [active, archived].filter(exists);
  if (found.length !== 1) reject();
  if (found[0] === archived) privateDirectory(path.join(root, "archive"));
  privateDirectory(found[0]);
  if (
    fs.readdirSync(found[0]).sort().join("\n") !==
    ["release-manifest.json", "release-manifest.sig", "runtime.tar.gz"]
      .sort()
      .join("\n")
  )
    reject();
  const manifest = privateRead(
    path.join(found[0], "release-manifest.json"),
    4096,
  );
  const signature = privateRead(
    path.join(found[0], "release-manifest.sig"),
    87,
  ).toString("utf8");
  const archive = privateRead(path.join(found[0], "runtime.tar.gz"), 300000000);
  if (
    digest(manifest) !== identity.manifestSha256 ||
    digest(archive) !== identity.archiveSha256 ||
    !/^[A-Za-z0-9_-]{86}\n$/.test(signature)
  )
    reject();
  return { manifest, signature, archive };
}

export function readOwnerArtifactBundle(fence, identity) {
  assertHeldSignerFence(fence, { ownerOnly: true });
  return readPrivateArtifactBundle(V3_OWNER_SPOOL, identity);
}

export function readPrivateReservedArtifactBundle(root, pending) {
  if (
    pending?.state !== "reserved" ||
    !SHA.test(pending.revision ?? "") ||
    !Number.isSafeInteger(pending.sequence) ||
    pending.sequence < 1 ||
    pending.sequence > 99999 ||
    pending.manifestSha256 !== null ||
    pending.archiveSha256 !== null
  )
    reject();
  privateDirectory(root);
  const name = `seq-${pending.sequence}-${pending.revision}`;
  const active = path.join(root, name);
  if (
    fs
      .readdirSync(root)
      .some((entry) => ![name, "archive", "publication.lock"].includes(entry))
  )
    reject();
  privateDirectory(active);
  const manifest = privateRead(
    path.join(active, "release-manifest.json"),
    4096,
  );
  const parsed = JSON.parse(manifest);
  if (
    parsed.sequence !== pending.sequence ||
    parsed.revision !== pending.revision ||
    !HASH.test(parsed.sha256 ?? "") ||
    !Number.isSafeInteger(parsed.bytes) ||
    parsed.bytes < 1024 ||
    parsed.bytes > 300000000
  )
    reject();
  const identity = {
    sequence: pending.sequence,
    revision: pending.revision,
    manifestSha256: digest(manifest),
    archiveSha256: parsed.sha256,
  };
  const candidate = readPrivateArtifactBundle(root, identity);
  if (candidate.archive.length !== parsed.bytes) reject();
  const lock = path.join(root, "publication.lock");
  if (exists(lock) && privateRead(lock, 128).toString("utf8") !== name + "\n")
    reject();
  return { identity, candidate };
}

// Complete-byte inspection only; callers must independently verify the pinned
// signature and fresh source/policy admission before advancing the reservation.
export function readOwnerReservedArtifact(fence, pending) {
  assertHeldSignerFence(fence, { ownerOnly: true });
  return readPrivateReservedArtifactBundle(V3_OWNER_SPOOL, pending);
}

function clearCompletedSpoolLock(root, name) {
  const file = path.join(root, "publication.lock");
  const st = fs.lstatSync(file);
  if (privateRead(file, 128).toString("utf8") !== name + "\n") reject();
  const current = fs.lstatSync(file);
  if (current.dev !== st.dev || current.ino !== st.ino) reject();
  fs.unlinkSync(file);
  syncDirectory(root);
}

export function publicationAcknowledgment(identity) {
  validateIdentity(identity);
  return {
    schemaVersion: 1,
    channel: "v3",
    sequence: identity.sequence,
    revision: identity.revision,
    manifestSha256: identity.manifestSha256,
    archiveSha256: identity.archiveSha256,
    publicationVerified: true,
  };
}

// The uid override is a filesystem-test seam, never accepted by the fixed-path
// owner adapter. Root ownership is the ACK authority, not caller-supplied JSON.
export function readPrivatePublicationRecord(
  ackDirectory,
  requested,
  { ackUid = 0, parentDirs = [] } = {},
) {
  if (
    !SHA.test(requested?.revision ?? "") ||
    !Number.isSafeInteger(requested.sequence) ||
    requested.sequence < 1 ||
    requested.sequence > 99999
  )
    reject();
  const name = `seq-${requested.sequence}-${requested.revision}.json`;
  const trustedDirectory = (directory) => {
    const st = fs.lstatSync(directory);
    if (
      !st.isDirectory() ||
      st.isSymbolicLink() ||
      st.uid !== ackUid ||
      (st.mode & 0o022) !== 0 ||
      fs.realpathSync(directory) !== directory
    )
      reject();
  };
  for (const directory of parentDirs) trustedDirectory(directory);
  try {
    trustedDirectory(ackDirectory);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let fd;
  try {
    fd = fs.openSync(
      path.join(ackDirectory, name),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
    );
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const st = fs.fstatSync(fd);
    if (
      !st.isFile() ||
      st.uid !== ackUid ||
      st.nlink !== 1 ||
      (st.mode & 0o022) !== 0 ||
      st.size > 2048
    )
      reject();
    const raw = fs.readFileSync(fd, "utf8");
    const parsed = JSON.parse(raw);
    if (
      parsed.sequence !== requested.sequence ||
      parsed.revision !== requested.revision
    )
      reject();
    const expected = publicationAcknowledgment(parsed);
    if (raw !== JSON.stringify(expected) + "\n") reject();
    return expected;
  } finally {
    fs.closeSync(fd);
  }
}

export function readPrivatePublicationAcknowledgment(
  ackDirectory,
  identity,
  options = {},
) {
  validateIdentity(identity);
  const acknowledgment = readPrivatePublicationRecord(
    ackDirectory,
    identity,
    options,
  );
  if (
    acknowledgment &&
    (acknowledgment.manifestSha256 !== identity.manifestSha256 ||
      acknowledgment.archiveSha256 !== identity.archiveSha256)
  )
    reject();
  return acknowledgment;
}

const ROOT_ACK_PARENTS = [
  "/",
  "/var",
  "/var/lib",
  "/var/lib/kmj-codebridge-release",
];

export function acknowledgePrivateArtifactPublication(
  root,
  identity,
  ackDirectory,
  ackOptions = {},
) {
  if (!readPrivatePublicationAcknowledgment(ackDirectory, identity, ackOptions))
    return null;
  readPrivateArtifactBundle(root, identity);
  const name = bundleName(identity);
  const active = path.join(root, name);
  const archive = path.join(root, "archive");
  if (!exists(archive)) {
    fs.mkdirSync(archive, { mode: 0o700 });
    syncDirectory(root);
  }
  privateDirectory(archive);
  const destination = path.join(archive, name);
  if (exists(active)) {
    if (exists(destination)) reject();
    fs.renameSync(active, destination);
    syncDirectory(archive);
    syncDirectory(root);
  }
  // Crash after rename is an exact idempotent replay. Retain all three signed
  // files forever as cross-channel predecessor evidence; never delete bytes.
  readPrivateArtifactBundle(root, identity);
  const lock = path.join(root, "publication.lock");
  if (exists(lock)) clearCompletedSpoolLock(root, name);
  return {
    sequence: identity.sequence,
    revision: identity.revision,
    manifestSha256: identity.manifestSha256,
    archiveSha256: identity.archiveSha256,
  };
}

export function acknowledgeOwnerArtifactPublication(fence, identity) {
  if (assertHeldSignerFence(fence, { ownerOnly: true }).recovery) reject();
  return acknowledgePrivateArtifactPublication(
    V3_OWNER_SPOOL,
    identity,
    V3_ROOT_ACKNOWLEDGMENTS,
    { parentDirs: ROOT_ACK_PARENTS },
  );
}

export function readOwnerPublicationAcknowledgment(fence, identity) {
  assertHeldSignerFence(fence, { ownerOnly: true });
  return readPrivatePublicationAcknowledgment(
    V3_ROOT_ACKNOWLEDGMENTS,
    identity,
    { parentDirs: ROOT_ACK_PARENTS },
  );
}

export function readOwnerPublicationRecord(fence, requested) {
  assertHeldSignerFence(fence, { ownerOnly: true });
  return readPrivatePublicationRecord(V3_ROOT_ACKNOWLEDGMENTS, requested, {
    parentDirs: ROOT_ACK_PARENTS,
  });
}
