// Local private spool transaction. Not a public publisher or a remote tool.
// The installed signer must hold its existing sequence lock and the owner
// must provision the dedicated directory before this adapter is invoked.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { assessEliteArtifactPublication } from "./elite-artifact-publication-v3.mjs";

const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const reject = () => {
  throw Error("V3_PRIVATE_SPOOL_REVIEW_REQUIRED");
};

function syncDirectory(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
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
export function stagePrivateArtifactBundle(root, admission, candidate) {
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
  let complete = false;
  // A failed/uncertain transaction deliberately retains its lock and partial
  // private files. Never overwrite or silently retry after a failure.
  writeExclusive(lock, Buffer.from(name + "\n"));
  try {
    if (fs.readdirSync(root).some((entry) => entry !== "publication.lock"))
      reject();
    const temp = fs.mkdtempSync(path.join(root, ".pending-"));
    writeExclusive(path.join(temp, "release-manifest.json"), manifest);
    writeExclusive(path.join(temp, "release-manifest.sig"), signature);
    writeExclusive(path.join(temp, "runtime.tar.gz"), archive);
    syncDirectory(temp);
    // Directory is exclusive to the local account and this one transaction.
    // No public origin is modified. Existing bundles are never overwritten.
    if (fs.existsSync(destination)) reject();
    fs.renameSync(temp, destination);
    syncDirectory(root);
    complete = true;
    return {
      state: "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED",
      revision: admission.revision,
      sequence: admission.sequence,
      manifestSha256: admission.manifestSha256,
      archiveSha256: admission.archiveSha256,
      publicationAttempted: false,
      deploymentAttempted: false,
    };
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
  const admission = assessEliteArtifactPublication(evidence);
  if (!admission.ready) reject();
  return stagePrivateArtifactBundle(root, admission, evidence.candidate);
}
