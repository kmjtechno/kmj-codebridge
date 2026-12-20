// Owner-signed, default-off enrollment verification for independent review.
// Trust anchor, kill switch and identity observations must come from the
// separately protected host adapter, never the PR or general MCP caller.
import { createHash, verify } from "node:crypto";
import { planIndependentReview } from "./independent-review-admission.js";

const MAX_BYTES = 8192;
const MAX_LIFETIME = 30 * 86400000;
const SHA = /^[a-f0-9]{64}$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const REPO = /^kmjtechno\/[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;
const DOC = /^docs\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.md$/;
const FIELDS = [
  "schema",
  "policyId",
  "repositoryId",
  "repository",
  "baseRef",
  "reviewerId",
  "reviewerLogin",
  "executorId",
  "issuedAt",
  "expiresAt",
  "allowedPaths",
  "maxChangedFiles",
  "maxPatchBytes",
  "zeroAdditionalCost",
  "privateSourceCloudTransfer",
];

function match(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function positive(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function need(ok, code) {
  if (!ok) throw Error(code);
}

export function verifyOwnerStandingReviewPolicy({
  raw,
  signature,
  ownerPublicKey,
  enabled = false,
  now,
}) {
  need(enabled === true, "OWNER_REVIEW_DISABLED");
  need(
    Buffer.isBuffer(raw) &&
      raw.length > 0 &&
      raw.length <= MAX_BYTES &&
      Buffer.isBuffer(signature) &&
      signature.length === 64 &&
      ownerPublicKey?.type === "public" &&
      ownerPublicKey.asymmetricKeyType === "ed25519",
    "OWNER_REVIEW_POLICY_UNVERIFIED",
  );
  need(
    verify(null, raw, ownerPublicKey, signature),
    "OWNER_REVIEW_SIGNATURE_INVALID",
  );
  let p;
  try {
    p = JSON.parse(raw.toString("utf8"));
  } catch {
    throw Error("OWNER_REVIEW_POLICY_UNVERIFIED");
  }
  // Fixed canonical encoding rejects duplicate keys, unknown fields, invalid
  // UTF-8 and alternate representations of the same signed document.
  need(
    p &&
      Object.getPrototypeOf(p) === Object.prototype &&
      Object.keys(p).length === FIELDS.length &&
      FIELDS.every((key) => Object.hasOwn(p, key)) &&
      Buffer.from(
        JSON.stringify(Object.fromEntries(FIELDS.map((key) => [key, p[key]]))),
      ).equals(raw),
    "OWNER_REVIEW_POLICY_UNVERIFIED",
  );
  need(
    p.schema === "KMJ_OWNER_DOCS_REVIEW_POLICY_V1" &&
      match(SHA, p.policyId) &&
      positive(p.repositoryId) &&
      match(REPO, p.repository) &&
      p.baseRef === "main" &&
      positive(p.reviewerId) &&
      match(LOGIN, p.reviewerLogin) &&
      match(SHA, p.executorId) &&
      positive(now) &&
      positive(p.issuedAt) &&
      positive(p.expiresAt) &&
      p.issuedAt <= now &&
      now < p.expiresAt &&
      p.expiresAt - p.issuedAt <= MAX_LIFETIME &&
      Array.isArray(p.allowedPaths) &&
      p.allowedPaths.length > 0 &&
      p.allowedPaths.length <= 64 &&
      p.allowedPaths.every((path) => match(DOC, path)) &&
      new Set(p.allowedPaths).size === p.allowedPaths.length &&
      positive(p.maxChangedFiles) &&
      p.maxChangedFiles <= 16 &&
      positive(p.maxPatchBytes) &&
      p.maxPatchBytes <= 65536 &&
      p.zeroAdditionalCost === true &&
      p.privateSourceCloudTransfer === false,
    "OWNER_REVIEW_POLICY_SCOPE_OR_EXPIRY",
  );
  return Object.freeze({
    ...p,
    allowedPaths: Object.freeze([...p.allowedPaths]),
    digest: createHash("sha256").update(raw).digest("hex"),
  });
}

function denied(state) {
  return {
    state,
    approvalSubmitted: false,
    mergeAuthorized: false,
    deploymentAuthorized: false,
  };
}

// Reverify the signed policy on every invocation. This is admission to
// review work only, not a semantic verdict or permission to submit approval.
// The protected adapter must establish completeness and identity from live
// sources, and must independently recheck them before any future mutation.
export function planOwnerStandingReview({ enrollment, observation }) {
  let p;
  try {
    p = verifyOwnerStandingReviewPolicy(enrollment);
  } catch {
    return denied("OWNER_STANDING_POLICY_UNVERIFIED");
  }
  const { pr, evidence, identity, execution } = observation ?? {};
  if (
    pr?.repositoryId !== p.repositoryId ||
    pr?.repository !== p.repository ||
    pr?.baseRef !== p.baseRef ||
    identity?.accountId !== p.reviewerId ||
    identity?.login !== p.reviewerLogin ||
    identity?.reviewEligible !== true ||
    execution?.executorId !== p.executorId ||
    execution?.independentlyVerified !== true ||
    execution?.zeroAdditionalCostVerified !== true ||
    execution?.privateSourceCloudTransfer !== false ||
    evidence?.authoringProvenanceComplete !== true ||
    !positive(pr.authorId) ||
    !Array.isArray(evidence.authoringAccountIds) ||
    evidence.authoringAccountIds.length === 0 ||
    evidence.authoringAccountIds.length > 128 ||
    !evidence.authoringAccountIds.every(positive) ||
    !evidence.authoringAccountIds.includes(pr.authorId) ||
    evidence.authoringAccountIds.includes(p.reviewerId)
  )
    return denied("OWNER_STANDING_IDENTITY_OR_SCOPE_UNVERIFIED");

  if (
    !Array.isArray(evidence.files) ||
    evidence.files.length > p.maxChangedFiles ||
    evidence.files.some((file) => !p.allowedPaths.includes(file?.path)) ||
    new Set(evidence.files.map((file) => file?.path)).size !==
      evidence.files.length ||
    typeof evidence.patch !== "string" ||
    Buffer.byteLength(evidence.patch) > p.maxPatchBytes
  )
    return denied("OWNER_STANDING_CHANGE_OUTSIDE_POLICY");

  const result = planIndependentReview({
    pr,
    evidence,
    identity,
    now: enrollment.now,
    policy: {
      enabled: true,
      repository: p.repository,
      baseRef: p.baseRef,
      expiresAt: p.expiresAt,
      reviewerLogin: p.reviewerLogin,
      // Actual branch and CODEOWNER verification remains mandatory below.
      docsOnlyNoOwnerVerified:
        evidence.branchRulesVerified === true &&
        evidence.noRequiredOwnerForFiles === true,
    },
  });
  return {
    ...result,
    policyDigest: p.digest,
    deploymentAuthorized: false,
  };
}
