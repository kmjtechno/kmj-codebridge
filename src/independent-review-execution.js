// Protected worker-side orchestration only. Never expose these adapters to
// general MCP callers. They must be installed and authenticated separately.
// No credentials, network implementation, signing or merge authority here.
import { createHash } from "node:crypto";
import {
  planOwnerStandingReview,
  verifyOwnerStandingReviewPolicy,
} from "./owner-standing-review-policy.js";
import { collectIndependentReviewSource } from "./independent-review-source.js";
import {
  reserveIndependentReview,
  claimIndependentReviewDispatch,
  recordIndependentReviewReadback,
} from "./independent-review-journal.js";
import { createIndependentReviewTransport } from "./independent-review-transport.js";

const DIGEST = /^[a-f0-9]{64}$/;
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const digest = (v) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const match = (p, v) => typeof v === "string" && p.exec(v)?.[0] === v;

function need(ok, reason) {
  if (!ok) throw Error(reason);
}

function outcome(state, details = {}) {
  return {
    state,
    ...details,
    mergeAuthorized: false,
    deploymentAuthorized: false,
  };
}

function checks(snapshot, head, now) {
  // Required contexts and producer identities are obtained by the trusted
  // branch-rules adapter, never from PR text or a semantic model.
  const c = snapshot.ci;
  if (
    !c ||
    c.complete !== true ||
    c.head !== head ||
    !positive(c.observedAt) ||
    c.observedAt > now ||
    now - c.observedAt > 120000 ||
    !Array.isArray(c.required) ||
    c.required.length < 1 ||
    c.required.length > 64 ||
    !Array.isArray(c.runs) ||
    c.runs.length > 256
  )
    return false;
  const names = new Set();
  for (const required of c.required) {
    if (
      typeof required?.name !== "string" ||
      required.name.length < 1 ||
      required.name.length > 255 ||
      !positive(required.producerId) ||
      names.has(required.name)
    )
      return false;
    names.add(required.name);
    const rows = c.runs.filter((run) => run?.name === required.name);
    if (
      rows.length !== 1 ||
      rows[0].producerId !== required.producerId ||
      rows[0].head !== head ||
      rows[0].status !== "completed" ||
      rows[0].conclusion !== "success"
    )
      return false;
  }
  return true;
}

function load(snapshot, repositoryPath) {
  const p = verifyOwnerStandingReviewPolicy(snapshot.enrollment);
  const o = snapshot.observation;
  const source = collectIndependentReviewSource({
    repositoryPath,
    head: o.pr.head,
    base: o.pr.base,
    changedFiles: o.pr.changedFiles,
    allowedPaths: p.allowedPaths,
    maxChangedFiles: p.maxChangedFiles,
    maxInputBytes: p.maxPatchBytes,
  });
  need(
    o.evidence?.mergeBase === source.mergeBase &&
      o.evidence?.immutableInputDigest === source.inputDigest &&
      o.evidence?.sourceObjectsVerified === true &&
      o.evidence?.confidentialRouteVerified === true &&
      o.evidence?.isolatedVerification?.passed === true &&
      o.evidence?.isolatedVerification?.head === source.head &&
      o.evidence?.isolatedVerification?.inputDigest === source.inputDigest,
    "REVIEW_SOURCE_ATTESTATION_REQUIRED",
  );
  const result = planOwnerStandingReview({
    enrollment: snapshot.enrollment,
    observation: {
      ...o,
      evidence: { ...o.evidence, files: source.files, patch: source.patch },
    },
  });
  need(
    result.state === "READY_FOR_INDEPENDENT_DOCS_REVIEW",
    "REVIEW_POLICY_ADMISSION_REQUIRED",
  );
  return { policy: p, source, observation: o };
}

function identity(x) {
  return {
    repositoryId: x.policy.repositoryId,
    number: x.observation.pr.number,
    reviewerId: x.policy.reviewerId,
    head: x.source.head,
    base: x.source.base,
    policyDigest: x.policy.digest,
    inputDigest: x.source.inputDigest,
  };
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function reviewResult(result, current) {
  // The separately trusted executor authenticates provenance, completion
  // and the configured model route. A model-supplied PASS alone is not enough.
  need(
    result?.executorId === current.policy.executorId &&
      result?.inputDigest === current.source.inputDigest &&
      result?.authenticatedExecution === true &&
      result?.complete === true &&
      result?.truncated === false &&
      result?.zeroAdditionalCostVerified === true &&
      result?.privateSourceCloudTransfer === false &&
      typeof result.modelVersion === "string" &&
      result.modelVersion.length > 0 &&
      result.modelVersion.length <= 128 &&
      Array.isArray(result.reviewedFiles) &&
      same(
        result.reviewedFiles,
        current.source.files.map((file) => ({
          path: file.path,
          oldBlob: file.oldBlob,
          newBlob: file.newBlob,
        })),
      ) &&
      Array.isArray(result.findings) &&
      result.findings.length <= 32 &&
      result.findings.every(
        (finding) =>
          typeof finding === "string" &&
          finding.length > 0 &&
          finding.length <= 512,
      ) &&
      ["NO_FINDINGS", "CHANGES_REQUIRED", "UNCERTAIN"].includes(result.verdict),
    "REVIEW_EXECUTION_UNVERIFIED",
  );
  return result.verdict === "NO_FINDINGS" && result.findings.length === 0;
}

// A separate enrolled host driver provides all callbacks and protected paths.
// The supplied observation is always refreshed before and after execution;
// pending checks do not create a submission intent.
export async function runIndependentReview({
  repositoryPath,
  journalDirectory,
  observe,
  execute,
  submit,
  readback,
}) {
  need(
    [observe, execute, submit, readback].every(
      (fn) => typeof fn === "function",
    ),
    "REVIEW_HOST_ADAPTER_REQUIRED",
  );
  let first;
  let result;
  try {
    first = load(await observe(), repositoryPath);
    result = await execute(structuredClone(first.source));
    if (!reviewResult(result, first))
      return outcome("REVIEW_FINDINGS_OR_UNCERTAINTY");
  } catch {
    return outcome("REVIEW_ADMISSION_OR_EXECUTION_BLOCKED");
  }

  const original = identity(first);
  const outputDigest = digest(result);
  let fresh;
  try {
    const snapshot = await observe();
    fresh = load(snapshot, repositoryPath);
    if (!same(original, identity(fresh)))
      return outcome("REVIEW_SOURCE_OR_POLICY_DRIFT");
    if (snapshot.reviewConflictsClear !== true)
      return outcome("REVIEW_CONFLICT_UNVERIFIED");
    if (!checks(snapshot, original.head, snapshot.enrollment.now))
      return outcome("REVIEW_CI_PENDING_OR_FAILED");
  } catch {
    return outcome("REVIEW_FRESH_ADMISSION_BLOCKED");
  }

  const binding = { ...original, outputDigest };
  let reserved;
  try {
    reserved = reserveIndependentReview(journalDirectory, binding);
  } catch {
    return outcome("REVIEW_RESERVATION_BLOCKED");
  }
  if (reserved.state !== "RESERVED_NOT_SUBMITTED")
    return outcome("REVIEW_EXISTING_INTENT_RECONCILE");

  // Re-read after the durable reservation. If policy/CI changes here, do
  // not submit or clear the fence. An uncertain POST is never retried.
  try {
    const snapshot = await observe();
    fresh = load(snapshot, repositoryPath);
    need(
      same(original, identity(fresh)) &&
        snapshot.reviewConflictsClear === true &&
        checks(snapshot, original.head, snapshot.enrollment.now),
      "REVIEW_PRE_SUBMIT_DRIFT",
    );
  } catch {
    return outcome("REVIEW_RESERVED_NO_SUBMISSION");
  }

  try {
    // The enrolled independent transport must bind the authenticated reviewer
    // and exact commit ID; never use an author or generic gateway credential.
    const approval = {
      repositoryId: binding.repositoryId,
      number: binding.number,
      reviewerId: binding.reviewerId,
      commitId: binding.head,
      event: "APPROVE",
      transactionId: reserved.id,
      outputDigest,
    };
    const authorize = async (observed) => {
      const snapshot = await observe();
      const current = load(snapshot, repositoryPath);
      need(
        same(original, identity(current)) &&
          snapshot.reviewConflictsClear === true &&
          checks(snapshot, original.head, snapshot.enrollment.now) &&
          observed?.repositoryId === binding.repositoryId &&
          observed?.number === binding.number &&
          observed?.reviewerId === binding.reviewerId &&
          observed?.head === binding.head &&
          observed?.base === binding.base &&
          observed?.authorId === current.observation.pr.authorId &&
          observed?.policyDigest === binding.policyDigest &&
          observed?.transactionId === reserved.id &&
          observed?.outputDigest === outputDigest,
        "REVIEW_DISPATCH_FRESH_ADMISSION_REQUIRED",
      );
      const claim = claimIndependentReviewDispatch(journalDirectory, binding);
      need(
        claim.id === reserved.id && claim.state === "DISPATCH_CLAIMED",
        "REVIEW_DISPATCH_ALREADY_CONSUMED",
      );
      return { ...observed, authorized: true, journalReserved: true };
    };
    const ack = await submit(approval, authorize);
    need(positive(ack?.reviewId), "REVIEW_SUBMISSION_ACK_UNVERIFIED");
    const receipt = await readback(ack.reviewId);
    need(receipt?.reviewId === ack.reviewId, "REVIEW_READBACK_ID");
    const recorded = recordIndependentReviewReadback(
      journalDirectory,
      binding,
      receipt,
    );
    need(recorded.state === "READBACK_RECORDED", "REVIEW_READBACK_CONFLICT");
  } catch {
    return outcome("REVIEW_SUBMISSION_UNCERTAIN_RECONCILE");
  }

  try {
    const snapshot = await observe();
    fresh = load(snapshot, repositoryPath);
    if (
      !same(original, identity(fresh)) ||
      snapshot.reviewConflictsClear !== true ||
      !checks(snapshot, original.head, snapshot.enrollment.now)
    )
      return outcome("REVIEW_RECORDED_BUT_STALE");
  } catch {
    return outcome("REVIEW_RECORDED_BUT_STALE");
  }
  return outcome("REVIEW_EXACT_READBACK_RECORDED", {
    transactionId: reserved.id,
    head: binding.head,
  });
}

// Integrated protected worker entrypoint. No external caller supplies a
// precomputed approval authorization; the actual orchestration consumes
// the matching durable dispatch fence after a fresh evidence read.
export async function runEnrolledIndependentReview({
  repositoryPath,
  journalDirectory,
  observe,
  execute,
  enrollment,
  credential,
  request,
}) {
  let transport;
  return runIndependentReview({
    repositoryPath,
    journalDirectory,
    observe,
    execute,
    async submit(input, authorize) {
      transport = createIndependentReviewTransport({
        enrollment,
        credential,
        authorize,
        request,
      });
      return transport.submit(input);
    },
    async readback(reviewId) {
      return transport.readback(reviewId);
    },
  });
}

export const independentReviewExecutionTest = Object.freeze({ checks });
