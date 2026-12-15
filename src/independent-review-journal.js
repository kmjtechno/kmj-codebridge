// Create-only local submission reservation and readback journal.
// The protected independent reviewer, not an MCP caller, owns the private
// directory. This module never submits a GitHub review or grants authority.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const FIELDS = [
  "repositoryId",
  "number",
  "reviewerId",
  "head",
  "base",
  "policyDigest",
  "inputDigest",
  "outputDigest",
];
const match = (pattern, value) =>
  typeof value === "string" && pattern.exec(value)?.[0] === value;
const positive = (n) => Number.isSafeInteger(n) && n > 0;

function need(ok, reason) {
  if (!ok) throw Error(reason);
}

function binding(value) {
  need(
    value &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.keys(value).length === FIELDS.length &&
      FIELDS.every((key) => Object.hasOwn(value, key)) &&
      ["repositoryId", "number", "reviewerId"].every((key) =>
        positive(value[key]),
      ) &&
      ["head", "base"].every((key) => match(SHA, value[key])) &&
      ["policyDigest", "inputDigest", "outputDigest"].every((key) =>
        match(DIGEST, value[key]),
      ),
    "REVIEW_JOURNAL_BINDING",
  );
  return Object.fromEntries(FIELDS.map((key) => [key, value[key]]));
}

function keyFor(b) {
  // A policy/base/diff change cannot silently enable a duplicate approval
  // for the same repository, PR, reviewer and head. Reconciliation is separate.
  return createHash("sha256")
    .update(JSON.stringify([b.repositoryId, b.number, b.reviewerId, b.head]))
    .digest("hex");
}

function privateDirectory(directory) {
  need(
    process.platform === "linux" &&
      typeof process.getuid === "function" &&
      process.getuid() > 0 &&
      typeof directory === "string" &&
      path.isAbsolute(directory) &&
      fs.realpathSync(directory) === directory,
    "REVIEW_JOURNAL_HOST",
  );
  const st = fs.lstatSync(directory);
  need(
    st.isDirectory() &&
      st.uid === process.getuid() &&
      (st.mode & 0o777) === 0o700,
    "REVIEW_JOURNAL_DIRECTORY",
  );
}

function syncDir(directory) {
  const fd = fs.openSync(
    directory,
    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
  );
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function createOnly(directory, name, value) {
  privateDirectory(directory);
  let fd;
  try {
    fd = fs.openSync(path.join(directory, name), "wx", 0o600);
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw Error("REVIEW_JOURNAL_CREATE");
  }
  try {
    fs.writeFileSync(fd, JSON.stringify(value));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  syncDir(directory);
  return true;
}

function readExact(directory, name, expected) {
  privateDirectory(directory);
  const fd = fs.openSync(
    path.join(directory, name),
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const st = fs.fstatSync(fd);
    need(
      st.isFile() &&
        st.uid === process.getuid() &&
        st.nlink === 1 &&
        (st.mode & 0o777) === 0o600 &&
        st.size > 0 &&
        st.size <= 4096 &&
        fs.readFileSync(fd, "utf8") === JSON.stringify(expected),
      "REVIEW_JOURNAL_INTENT_MISMATCH",
    );
  } finally {
    fs.closeSync(fd);
  }
}

export function reserveIndependentReview(directory, value) {
  const b = binding(value);
  const id = keyFor(b);
  const created = createOnly(directory, id + ".intent", b);
  return {
    id,
    state: created ? "RESERVED_NOT_SUBMITTED" : "EXISTING_RECONCILE_NO_REPLAY",
    approvalSubmitted: false,
    mergeAuthorized: false,
  };
}

// Claim the actual dispatch separately from intent reservation. The protected
// worker can consume this fence once, even across processes and restarts.
// A crash after consumption is deliberately not automatically retryable.
export function claimIndependentReviewDispatch(directory, value) {
  const b = binding(value);
  const id = keyFor(b);
  readExact(directory, id + ".intent", b);
  const created = createOnly(directory, id + ".dispatch", b);
  return {
    id,
    state: created ? "DISPATCH_CLAIMED" : "EXISTING_RECONCILE_NO_REPLAY",
  };
}

// Call only with independently fetched exact GitHub readback, not the
// submission response. A mismatched or uncertain receipt never clears intent.
export function recordIndependentReviewReadback(directory, value, receipt) {
  const b = binding(value);
  const id = keyFor(b);
  readExact(directory, id + ".intent", b);
  readExact(directory, id + ".dispatch", b);
  need(
    receipt &&
      Object.getPrototypeOf(receipt) === Object.prototype &&
      Object.keys(receipt).length === 6 &&
      positive(receipt.reviewId) &&
      receipt.repositoryId === b.repositoryId &&
      receipt.number === b.number &&
      receipt.reviewerId === b.reviewerId &&
      receipt.commit === b.head &&
      receipt.state === "APPROVED",
    "REVIEW_JOURNAL_RECEIPT_MISMATCH",
  );
  const recorded = createOnly(directory, id + ".receipt", {
    reviewId: receipt.reviewId,
    repositoryId: b.repositoryId,
    number: b.number,
    reviewerId: b.reviewerId,
    commit: b.head,
    state: receipt.state,
  });
  return {
    id,
    state: recorded ? "READBACK_RECORDED" : "EXISTING_RECONCILE_NO_REPLAY",
    mergeAuthorized: false,
    deploymentAuthorized: false,
  };
}
